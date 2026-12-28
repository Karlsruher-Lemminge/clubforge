"""Verwaltung › Mitgliederquelle (F-ADM-03/04): Quelle wählen und einrichten, Probelauf, Abgleich, Bericht, Konflikte.

Nur Vereins-Admins, nur online über REST (wie die Meldungs-Warteschlange): Die Daten enthalten Namen und Adressen aller
Mitglieder und gehen nie an Geräte. Die API legt Läufe nur an; ausgeführt werden sie im Worker (member_sync), der die
Rechte für Sitzungen, Push-Abos und iCal-Tokens hat. Schutz: Ohne Probelauf mit der aktuellen Konfiguration kein
regelmäßiger Abgleich; ein CSV wird nur übernommen, wenn genau diese Datei vorher als Probelauf lief.
"""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text

from . import audit, authz, member_sync
from .auth import CurrentPrincipal
from .chats import _iso
from .crypto import encrypt
from .db import tx
from .errors import Problem
from .ids import uuid7
from .member_source import (
    CSV_COLUMNS,
    CSV_REQUIRED,
    CSV_TEMPLATE,
    SourceConfig,
    csv_header,
    mail_key,
    normalize_email,
)
from .member_sync import hash_input

router = APIRouter(prefix="/api/v1/admin/member-source")
CSV_MAX_CHARS = 2_000_000


def _admin(conn: Connection, p) -> None:
    if not authz.db_is_club_admin(conn, p.member_id):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


def _source(conn: Connection):
    return conn.execute(text("SELECT * FROM member_source WHERE id = 1")).one()


def _dry_run_ok(conn: Connection, src, input_hash: str | None = None) -> bool:
    """Gibt es einen erfolgreichen Probelauf mit der aktuellen Konfiguration (bei CSV: mit genau dieser Datei)?"""
    return bool(conn.execute(text("""
        SELECT 1 FROM sync_run WHERE source = :k AND dry_run AND trigger <> 'inspect' AND status = 'ok'
          AND created_at >= :since
          AND (CAST(:h AS text) IS NULL OR input_hash = :h) LIMIT 1"""),
        {"k": src.kind, "since": src.config_changed_at, "h": input_hash}).first())


def _run_out(r, full: bool = False) -> dict:
    out = {"id": str(r.id), "source": r.source, "dry_run": r.dry_run, "trigger": r.trigger, "status": r.status,
           "stats": r.stats, "error": r.error, "created_at": _iso(r.created_at), "started_at": _iso(r.started_at),
           "finished_at": _iso(r.finished_at), "can_apply": False}
    if full:
        out["report"] = r.report
    return out


@router.get("")
def get_source(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        src = _source(conn)
        runs = conn.execute(text("""SELECT id, source, dry_run, trigger, status, stats, error, created_at, started_at,
                                           finished_at, input_hash, input IS NOT NULL AS has_input
                                    FROM sync_run WHERE trigger <> 'inspect'
                                    ORDER BY created_at DESC LIMIT 10""")).all()
        open_conflicts = conn.execute(text("SELECT count(*) FROM sync_conflict WHERE resolved_at IS NULL")).scalar()
        departments = conn.execute(text("SELECT id, name FROM department ORDER BY sort, name")).all()
        # Felder und Gruppen der Quelle, solange Zugang und Quelle dieselben sind
        seen = conn.execute(text("""SELECT report FROM sync_run
                                    WHERE trigger = 'inspect' AND status = 'ok' AND source = :k
                                      AND created_at >= coalesce(CAST(:t AS timestamptz), '-infinity')
                                    ORDER BY created_at DESC LIMIT 1"""),
                            {"k": src.kind, "t": src.secret_set_at}).scalar()
        accounts = conn.execute(text("""
            SELECT id, name FROM service_account WHERE 'members:sync' = ANY (scopes) AND disabled_at IS NULL
              AND rudel_id IS NULL
            ORDER BY lower(name)""")).all()
        applied = conn.execute(text("""SELECT max(finished_at) FROM sync_run
                                       WHERE NOT dry_run AND status = 'ok' AND source = :k"""),
                               {"k": src.kind}).scalar()
        delivered = conn.execute(text("""SELECT max(created_at) FROM sync_run WHERE trigger = 'service'
                                         AND account_id::text = :a"""),
                                 {"a": (src.config or {}).get("service_account")}).scalar()
        access = conn.execute(text("""
            SELECT count(*) AS active, count(*) FILTER (WHERE m.first_login_at IS NOT NULL) AS seen,
                   count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM member_email e WHERE e.member_id = m.id))
                     AS no_email
            FROM member m WHERE m.status = 'active'""")).one()
        can_enable = src.kind in ("easyverein", "service") and _dry_run_ok(conn, src)
        out_runs = []
        for r in runs:
            o = _run_out(r)
            # CSV übernehmen: der neueste erfolgreiche Probelauf mit Inhalt, nach der letzten Änderung der Konfiguration
            o["can_apply"] = (r.source == src.kind and src.kind in ("csv", "service") and r.dry_run and r.status == "ok"
                              and r.has_input and r.created_at >= src.config_changed_at)
            out_runs.append(o)
    return {"kind": src.kind, "enabled": src.enabled, "config": src.config, "has_token": src.secret_enc is not None,
            "token_set_at": _iso(src.secret_set_at), "token_refreshed_at": _iso(src.secret_refreshed_at),
            "config_changed_at": _iso(src.config_changed_at), "can_enable": can_enable, "runs": out_runs,
            "open_conflicts": open_conflicts, "inspected": seen,
            "services": [{"id": str(a.id), "name": a.name} for a in accounts], "delivered_at": _iso(delivered),
            "applied_at": _iso(applied),
            "access": {"active": access.active, "seen": access.seen, "no_email": access.no_email},
            "departments": [{"id": str(d.id), "name": d.name} for d in departments]}


class SourceIn(BaseModel):
    kind: Literal["none", "csv", "easyverein", "service"]
    config: SourceConfig = Field(default_factory=SourceConfig)
    # nur zum Setzen oder Ersetzen; fehlt es, bleibt das gespeicherte
    token: str | None = Field(default=None, min_length=20, max_length=4000)


def _normal(config: dict | None) -> dict:
    return SourceConfig.model_validate(config or {}).model_dump(mode="json")


# ändern nicht, wen der Abgleich anlegt oder deaktiviert: weder neuer Probelauf noch Abschalten nötig
_HARMLESS = ("interval_hours", "import_address", "import_phone", "import_traits", "import_birthday")


def _relevant(config: dict | None) -> dict:
    # über das Modell normalisiert: fehlt ein Schlüssel in der gespeicherten Konfiguration, gilt sein Standard
    return {k: v for k, v in _normal(config).items() if k not in _HARMLESS}


@router.put("")
def put_source(body: SourceIn, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        src = _source(conn)
        cfg = body.config.model_dump(mode="json")
        # verglichen wird die ergänzte Fassung: Ein Schlüssel, den es beim Speichern noch nicht gab, ist keine Änderung
        old = _normal(src.config)
        changed = src.kind != body.kind or old != cfg or body.token is not None
        harmless = (src.kind == body.kind and body.token is None and old != cfg
                    and _relevant(src.config) == _relevant(cfg))
        # das Token gilt für genau diese easyVerein-Adresse: neue Adresse ohne neues Token heißt kein Token (M3)
        drop_token = body.token is None and old["easyverein_url"] != cfg["easyverein_url"]
        if body.kind == "service" and (body.config.service_account is None or not conn.execute(
                text("""SELECT 1 FROM service_account WHERE id = :a AND disabled_at IS NULL
                          AND rudel_id IS NULL AND 'members:sync' = ANY (scopes)"""),
                {"a": body.config.service_account}).first()):
            raise Problem(422, "service_missing", "Dieser Dienst darf keine Mitglieder liefern")
        if harmless:
            conn.execute(text("""UPDATE member_source SET config = CAST(:c AS jsonb), updated_by = :m,
                                   updated_at = now() WHERE id = 1"""),
                         {"c": body.config.model_dump_json(), "m": p.member_id})
            audit.write(conn, p.member_id, "member_source.update", "member_source", None,
                        before={k: old[k] for k in _HARMLESS if old[k] != cfg[k]},
                        after={k: cfg[k] for k in _HARMLESS if old[k] != cfg[k]})
        elif changed:
            # neue Konfiguration: der geplante Abgleich ruht bis zum nächsten erfolgreichen Probelauf
            conn.execute(text("""
                UPDATE member_source SET kind = :k, config = CAST(:c AS jsonb), enabled = false,
                  config_changed_at = now(), updated_by = :m, updated_at = now(),
                  secret_enc = CASE WHEN :drop THEN NULL WHEN CAST(:t AS text) IS NULL THEN secret_enc ELSE :t END,
                  secret_set_at = CASE WHEN :drop THEN NULL WHEN CAST(:t AS text) IS NULL THEN secret_set_at
                                       ELSE now() END,
                  secret_refreshed_at = CASE WHEN CAST(:t AS text) IS NULL AND NOT :drop THEN secret_refreshed_at END
                WHERE id = 1"""),
                {"k": body.kind, "c": body.config.model_dump_json(), "m": p.member_id, "drop": drop_token,
                 "t": encrypt(body.token.strip()) if body.token else None})
            audit.write(conn, p.member_id, "member_source.update", "member_source", None,
                        before={"kind": src.kind, "config": src.config, "enabled": src.enabled},
                        after={"kind": body.kind, "config": cfg, "enabled": False},
                        note=("Token ersetzt" if body.token else
                              "Token verworfen (neue Adresse)" if drop_token else None))
    return get_source(p)


class EnableIn(BaseModel):
    enabled: bool


@router.post("/enable")
def enable(body: EnableIn, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        src = _source(conn)
        if body.enabled:
            if src.kind not in ("easyverein", "service"):
                raise Problem(409, "not_scheduled",
                              "Eine CSV-Datei gleicht nicht regelmäßig ab; sie wird je Datei übernommen")
            if not _dry_run_ok(conn, src):
                raise Problem(409, "dry_run_required",
                              "Vor dem Einschalten ist ein erfolgreicher Probelauf mit dieser Konfiguration nötig")
        if src.enabled != body.enabled:
            conn.execute(text("""UPDATE member_source SET enabled = :e, updated_by = :m, updated_at = now()
                                 WHERE id = 1"""), {"e": body.enabled, "m": p.member_id})
            audit.write(conn, p.member_id, "member_source.enable", "member_source", None,
                        before={"enabled": src.enabled}, after={"enabled": body.enabled})
    return get_source(p)


class RunIn(BaseModel):
    dry_run: bool = True
    # nur Felder und Gruppen der Quelle ermitteln (Einrichtung)
    inspect: bool = False
    # CSV-Inhalt für einen Probelauf; zum Übernehmen die ID des Probelaufs
    csv: str | None = Field(default=None, max_length=CSV_MAX_CHARS)
    from_run: UUID | None = None
    # bestätigte Zahl der Deaktivierungen aus dem Probelauf: hebt den Löschschutz für diesen Lauf auf
    confirm_deactivations: int | None = Field(default=None, ge=0)


@router.post("/runs")
def start_run(body: RunIn, p: CurrentPrincipal) -> dict:
    if body.inspect:
        body.dry_run = True
    with tx(p.member_id) as conn:
        _admin(conn, p)
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_member_sync_queue'))"))
        src = _source(conn)
        if src.kind == "none":
            raise Problem(409, "source_none", "Keine Mitgliederquelle eingerichtet")
        if conn.execute(text("SELECT 1 FROM sync_run WHERE status IN ('queued', 'running') LIMIT 1")).first():
            raise Problem(409, "run_pending", "Es läuft schon ein Abgleich")
        content = None
        if src.kind == "service" and body.dry_run:
            # noch einmal über die letzte Lieferung rechnen, z. B. nach einer neuen Zuordnung der Gruppen
            content = conn.execute(text("""SELECT input FROM sync_run WHERE trigger = 'service' AND input IS NOT NULL
                                             AND account_id::text = :a ORDER BY created_at DESC LIMIT 1"""),
                                   {"a": (src.config or {}).get("service_account")}).scalar()
            if content is None:
                raise Problem(409, "no_delivery", "Der Dienst hat in den letzten sieben Tagen keine Liste geliefert")
        elif src.kind in ("csv", "service"):
            if body.dry_run:
                if not body.csv or not body.csv.strip():
                    raise Problem(422, "csv_missing", "Bitte eine CSV-Datei wählen")
                content = body.csv
            else:
                base = conn.execute(text("""SELECT input, input_hash, created_at FROM sync_run
                                            WHERE id = :id AND source = :k AND dry_run AND status = 'ok'
                                              AND trigger <> 'inspect'"""),
                                    {"id": body.from_run, "k": src.kind}).one_or_none()
                if base is None or base.input is None or base.created_at < src.config_changed_at:
                    raise Problem(409, "dry_run_required", "Übernommen wird nur, was vorher als Probelauf lief")
                content = base.input
        elif not body.dry_run:
            if src.secret_enc is None:
                raise Problem(409, "token_missing", "Kein easyVerein-Token eingetragen")
            if not src.enabled:
                raise Problem(409, "dry_run_required", "Der Abgleich ist noch nicht eingeschaltet (erst Probelauf)")
        elif src.secret_enc is None:
            raise Problem(409, "token_missing", "Kein easyVerein-Token eingetragen")
        rid = uuid7()
        conn.execute(text("""INSERT INTO sync_run (id, source, dry_run, trigger, requested_by, input, input_hash,
                                                   confirm_deactivations)
                             VALUES (:id, :s, :d, :t, :m, :i, :h, :c)"""),
                     {"id": rid, "s": src.kind, "t": "inspect" if body.inspect else "manual", "d": body.dry_run,
                      "m": p.member_id, "i": content,
                      "h": hash_input(content) if content is not None else None, "c": body.confirm_deactivations})
        if not body.dry_run:
            audit.write(conn, p.member_id, "member_source.run", "sync_run", rid,
                        after={"source": src.kind, "confirm_deactivations": body.confirm_deactivations})
        conn.execute(text("SELECT pg_notify('cf_outbox', '')"))  # weckt den Worker
    return {"id": str(rid)}


@router.get("/runs/{run_id}")
def get_run(run_id: UUID, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        r = conn.execute(text("""SELECT id, source, dry_run, trigger, status, stats, report, error, created_at,
                                        started_at, finished_at FROM sync_run WHERE id = :id"""),
                         {"id": run_id}).one_or_none()
    if r is None:
        raise Problem(404, "not_found", "Lauf nicht gefunden")
    return _run_out(r, full=True)


@router.get("/conflicts")
def conflicts(p: CurrentPrincipal, resolved: bool = False) -> dict:
    """Offene Konflikte (F-ADM-04); mit `resolved` auch die der letzten 30 Tage."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        rows = conn.execute(text("""
            SELECT c.*, coalesce((SELECT jsonb_agg(jsonb_build_object(
                                      'id', m.id, 'name', m.display_name, 'status', m.status,
                                      'login_email', (SELECT e.email_normalized FROM member_email e
                                                      WHERE e.member_id = m.id AND c.kind = 'duplicate_email'
                                                        AND cf_email_login_member(e.email_normalized, NULL) = m.id
                                                      ORDER BY e.priority, e.email_normalized LIMIT 1),
                                      'linked', c.kind = 'duplicate_email' AND EXISTS (
                                        SELECT 1 FROM member_identity i WHERE i.member_id = m.id))
                                    ORDER BY m.display_name)
                                  FROM member m WHERE m.id = ANY(c.member_ids)), '[]') AS members
            FROM sync_conflict c
            WHERE c.resolved_at IS NULL OR (:r AND c.resolved_at > now() - interval '30 days')
            ORDER BY c.resolved_at IS NOT NULL, c.last_seen_at DESC LIMIT 500"""), {"r": resolved}).all()
        owners = conn.execute(text("""
            SELECT o.email_normalized AS email, m.id, m.display_name,
                   (SELECT jsonb_agg(x.display_name ORDER BY x.display_name) FROM member_email e
                    JOIN member x ON x.id = e.member_id AND x.status = 'active'
                    WHERE e.email_normalized = o.email_normalized AND x.id <> m.id) AS others
            FROM email_owner o JOIN member m ON m.id = o.member_id AND m.status = 'active'
            WHERE EXISTS (SELECT 1 FROM member_email e WHERE e.member_id = m.id
                            AND e.email_normalized = o.email_normalized)
            ORDER BY o.email_normalized LIMIT 500""")).all()
    return {"conflicts": [{"id": str(c.id), "kind": c.kind, "email": c.email, "zitadel_sub": c.zitadel_sub,
                           "detail": c.detail, "members": c.members, "first_seen_at": _iso(c.first_seen_at),
                           "last_seen_at": _iso(c.last_seen_at), "resolved_at": _iso(c.resolved_at),
                           "resolution": c.resolution,
                           "resolvable": c.kind == "login_rejected" or _linkable(c)} for c in rows],
            "owners": [{"email": o.email, "member": {"id": str(o.id), "name": o.display_name}, "others": o.others or []}
                       for o in owners if o.others]}


def _linkable(c) -> bool:
    """Ein Datensatz der Quelle, der auf vorhandene Personen passt und auf eine Bestätigung wartet"""
    return c.kind == "ambiguous_match" and c.key.startswith("ext:") and bool(c.member_ids)


def _link(conn: Connection, p, c, body: "ResolveIn") -> None:
    """Datensatz und Person sind dieselbe: externe ID eintragen, den Rest übernimmt der nächste Abgleich"""
    if body.member_id is not None and body.member_id not in c.member_ids:
        raise Problem(422, "not_a_candidate", "Diese Person passt nicht zu dem Datensatz")
    ext = c.key.removeprefix("ext:")
    if body.member_id and not conn.execute(text("SELECT cf_link_external(:m, :x)"),
                                           {"m": body.member_id, "x": ext}).scalar():
        raise Problem(409, "external_id_taken", "Die Person oder der Datensatz ist schon verknüpft")
    conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolved_by = :a, resolution = :r
                         WHERE id = :id"""),
                 {"a": p.member_id, "id": c.id, "r": "verknüpft" if body.member_id else member_sync.DISTINCT})
    for m in [body.member_id] if body.member_id else c.member_ids:
        audit.write(conn, p.member_id, "member_source.link" if body.member_id else "member_source.distinct", "member",
                    m, before={"external_id": None}, after={"external_id": ext}, note=body.reason)


def split_login_key(key: str) -> tuple[str, str]:
    """Schlüssel einer abgelehnten Anmeldung (`cf_note_login_rejection`) in Weg und Kennung."""
    provider, sep, subject = key.partition(":")
    if not sep or not provider.replace("-", "").isalnum() or not provider[:1].isalpha():
        return "zitadel", key
    return provider, subject


class ResolveIn(BaseModel):
    # null: keine der genannten Personen (nur bei Datensätzen der Quelle)
    member_id: UUID | None
    reason: str = Field(min_length=3, max_length=300)


@router.post("/conflicts/{conflict_id}/resolve")
def resolve(conflict_id: UUID, body: ResolveIn, p: CurrentPrincipal) -> dict:
    """Konflikt manuell auflösen (F-ADM-04): die Kennung einer abgelehnten Anmeldung einem Mitglied zuordnen.
    Die Zuordnung ist eine protokollierte Zeile in member_identity (`origin = admin`); die Anmeldung prüft sie vor der
    Adresse. Schlüssel abgelehnter Anmeldungen: `<weg>:<kennung>`, ältere ohne Weg stammen von Zitadel."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        c = conn.execute(text("SELECT * FROM sync_conflict WHERE id = :id FOR UPDATE"), {"id": conflict_id}
                         ).one_or_none()
        if c is None:
            raise Problem(404, "not_found", "Konflikt nicht gefunden")
        if c.resolved_at is None and _linkable(c):
            _link(conn, p, c, body)
            return {"ok": True}
        if c.kind != "login_rejected" or not c.zitadel_sub:
            raise Problem(409, "not_resolvable", "Dieser Konflikt löst sich mit dem nächsten Abgleich, sobald die "
                                                 "Daten in der Quelle stimmen")
        provider, subject = split_login_key(c.key)
        m = conn.execute(text("SELECT id, display_name, status FROM member WHERE id = :m"),
                         {"m": body.member_id}).one_or_none()
        if m is None or m.status != "active":
            raise Problem(422, "member_inactive", "Nur aktive Mitglieder können zugeordnet werden")
        if conn.execute(text("SELECT 1 FROM auth_provider WHERE id = :p"), {"p": provider}).first() is None:
            raise Problem(409, "not_resolvable", "Diesen Anmeldeweg gibt es nicht mehr")
        before = conn.execute(text("SELECT member_id FROM member_identity WHERE provider = :p AND subject = :s"),
                              {"p": provider, "s": subject}).scalar()
        if before is not None and before != m.id and conn.execute(
                text("SELECT 1 FROM member_identity WHERE provider = :p AND subject = :s AND origin <> 'admin'"),
                {"p": provider, "s": subject}).first():
            raise Problem(409, "identity_taken", "Diese Anmeldung gehört schon zu einem anderen Mitglied")
        if before is None:
            conn.execute(text("""INSERT INTO member_identity (id, provider, subject, member_id, email, origin,
                                                              by_admin, reason)
                                 VALUES (:id, :p, :s, :m, :e, 'admin', :a, :r)"""),
                         {"id": uuid7(), "p": provider, "s": subject, "m": m.id, "e": c.email, "a": p.member_id,
                          "r": body.reason})
        else:
            conn.execute(text("""UPDATE member_identity SET member_id = :m, by_admin = :a, reason = :r,
                                   origin = 'admin', created_at = now() WHERE provider = :p AND subject = :s"""),
                         {"p": provider, "s": subject, "m": m.id, "a": p.member_id, "r": body.reason})
        conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolved_by = :a, resolution = :res
                             WHERE id = :id"""),
                     {"a": p.member_id, "res": f"zugeordnet: {m.display_name}", "id": c.id})
        audit.write(conn, p.member_id, "identity_override.set", "member", m.id,
                    before={"provider": provider, "subject": subject, "member_id": before},
                    after={"provider": provider, "subject": subject, "member_id": m.id}, note=body.reason)
    return {"ok": True}


class OwnerIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    # null hebt die Festlegung auf
    member_id: UUID | None


@router.put("/address-owner")
def set_address_owner(body: OwnerIn, p: CurrentPrincipal) -> dict:
    """Festlegen, wer eine Adresse benutzt, die mehrere aktive Mitglieder haben (`email_owner`). Die Anmeldung landet
    dann bei dieser Person; die anderen brauchen eine eigene Adresse. Wirkt sofort, nicht erst mit dem nächsten
    Abgleich."""
    email = normalize_email(body.email)
    with tx(p.member_id) as conn:
        _admin(conn, p)
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_member_sync'))"))
        names = dict(conn.execute(text("""SELECT m.id, m.display_name FROM member_email e
                                          JOIN member m ON m.id = e.member_id AND m.status = 'active'
                                          WHERE e.email_normalized = :e"""), {"e": email}).tuples().all())
        before = conn.execute(text("SELECT member_id FROM email_owner WHERE email_normalized = :e"),
                              {"e": email}).scalar()
        if body.member_id is None:
            conn.execute(text("DELETE FROM email_owner WHERE email_normalized = :e"), {"e": email})
            if len(names) > 1:
                conn.execute(text("""UPDATE sync_conflict SET resolved_at = NULL, resolved_by = NULL, resolution = NULL
                                     WHERE kind = 'duplicate_email' AND key = :e"""), {"e": email})
        else:
            if len(names) < 2 or body.member_id not in names:
                raise Problem(409, "address_not_shared", "Diese Adresse teilen sich diese Mitglieder nicht mehr")
            if before is None:
                conn.execute(text("INSERT INTO email_owner (email_normalized, member_id, set_by) VALUES (:e, :m, :a)"),
                             {"e": email, "m": body.member_id, "a": p.member_id})
            else:
                conn.execute(text("""UPDATE email_owner SET member_id = :m, set_by = :a, created_at = now()
                                     WHERE email_normalized = :e"""),
                             {"e": email, "m": body.member_id, "a": p.member_id})
            conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolved_by = :a,
                                   resolution = 'festgelegt'
                                 WHERE kind = 'duplicate_email' AND key = :e AND resolved_at IS NULL"""),
                         {"e": email, "a": p.member_id})
        if before != body.member_id:
            # ohne die Adresse: Das Protokoll überlebt die Anonymisierung
            audit.write(conn, p.member_id, "address_owner.set" if body.member_id else "address_owner.unset", "member",
                        body.member_id or before, before={"member_id": before}, after={"member_id": body.member_id})
    return {"ok": True}


class CsvIn(BaseModel):
    csv: str = Field(min_length=1, max_length=CSV_MAX_CHARS)


@router.post("/csv-columns")
def read_csv_columns(body: CsvIn, p: CurrentPrincipal) -> dict:
    """Überschriften einer Datei und was davon erkannt ist; gespeichert wird nichts."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        chosen = SourceConfig.model_validate(_source(conn).config or {}).csv_columns
    header, columns = csv_header(body.csv, chosen)
    return {"header": header, "columns": columns, "fields": list(CSV_COLUMNS), "required": list(CSV_REQUIRED)}


@router.get("/without-address")
def without_address(p: CurrentPrincipal) -> dict:
    """Aktive Mitglieder, die sich mangels Adresse nicht anmelden können."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        rows = conn.execute(text("""SELECT m.id, m.display_name FROM member m WHERE m.status = 'active'
                                      AND NOT EXISTS (SELECT 1 FROM member_email e WHERE e.member_id = m.id)
                                    ORDER BY m.display_name LIMIT 1000""")).all()
    return {"members": [{"id": str(r.id), "name": r.display_name} for r in rows]}


class ProbeIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)


@router.post("/check-address")
def check_address(body: ProbeIn, p: CurrentPrincipal) -> dict:
    """Wem eine Adresse gehört, mit denselben Regeln wie die Anmeldung (`cf_match_identity`): genau vor ähnlich."""
    email = normalize_email(body.email)
    if email is None:
        raise Problem(422, "invalid_email", "Bitte gib eine E-Mail-Adresse ein")
    with tx(p.member_id) as conn:
        _admin(conn, p)
        rows = conn.execute(text("""SELECT m.id, m.display_name, m.status, m.app_blocked_at IS NOT NULL AS blocked,
                                           e.email_normalized AS email
                                    FROM member_email e JOIN member m ON m.id = e.member_id
                                    WHERE cf_mail_key(e.email_normalized) = :k ORDER BY m.display_name"""),
                            {"k": mail_key(email)}).all()
        owners = dict(conn.execute(text("SELECT email_normalized, member_id FROM email_owner")).tuples().all())
    active = [r for r in rows if r.status == "active"]
    held = {r.email for r in active if owners.get(r.email) == r.id}  # festgelegt, wer die Adresse benutzt
    active = [r for r in active if r.email not in held or owners[r.email] == r.id]
    exact = [r for r in active if r.email == email]
    hits = {r.id: r for r in (exact or active)}
    if not rows:
        state = "unknown"
    elif not hits:
        state = "inactive"
    elif len(hits) > 1:
        state = "shared"
    else:
        state = "blocked" if next(iter(hits.values())).blocked else "ok"
    shown = hits or {r.id: r for r in rows}
    return {"state": state, "email": email,
            "members": [{"id": str(r.id), "name": r.display_name, "email": r.email} for r in shown.values()]}


@router.get("/csv-template")
def csv_template(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
    return {"filename": "mitglieder-vorlage.csv", "content": CSV_TEMPLATE}
