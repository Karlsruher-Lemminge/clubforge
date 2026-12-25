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

from . import audit, authz
from .auth import CurrentPrincipal
from .chats import _iso
from .crypto import encrypt
from .db import tx
from .errors import Problem
from .ids import uuid7
from .member_source import CSV_TEMPLATE, SourceConfig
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
        SELECT 1 FROM sync_run WHERE source = :k AND dry_run AND status = 'ok' AND created_at >= :since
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
                                    FROM sync_run ORDER BY created_at DESC LIMIT 10""")).all()
        open_conflicts = conn.execute(text("SELECT count(*) FROM sync_conflict WHERE resolved_at IS NULL")).scalar()
        departments = conn.execute(text("SELECT id, name FROM department ORDER BY sort, name")).all()
        can_enable = src.kind == "easyverein" and _dry_run_ok(conn, src)
        out_runs = []
        for r in runs:
            o = _run_out(r)
            # CSV übernehmen: der neueste erfolgreiche Probelauf mit Inhalt, nach der letzten Änderung der Konfiguration
            o["can_apply"] = (r.source == "csv" == src.kind and r.dry_run and r.status == "ok" and r.has_input
                              and r.created_at >= src.config_changed_at)
            out_runs.append(o)
    return {"kind": src.kind, "enabled": src.enabled, "config": src.config, "has_token": src.secret_enc is not None,
            "token_set_at": _iso(src.secret_set_at), "token_refreshed_at": _iso(src.secret_refreshed_at),
            "config_changed_at": _iso(src.config_changed_at), "can_enable": can_enable, "runs": out_runs,
            "open_conflicts": open_conflicts,
            "departments": [{"id": str(d.id), "name": d.name} for d in departments]}


class SourceIn(BaseModel):
    kind: Literal["none", "csv", "easyverein"]
    config: SourceConfig = Field(default_factory=SourceConfig)
    # nur zum Setzen oder Ersetzen; fehlt es, bleibt das gespeicherte
    token: str | None = Field(default=None, min_length=20, max_length=4000)


def _without_interval(config: dict | None) -> dict:
    # über das Modell normalisiert: fehlt ein Schlüssel in der gespeicherten Konfiguration, gilt sein Standard
    return {k: v for k, v in SourceConfig.model_validate(config or {}).model_dump(mode="json").items()
            if k != "interval_hours"}


@router.put("")
def put_source(body: SourceIn, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        src = _source(conn)
        cfg = body.config.model_dump(mode="json")
        changed = src.kind != body.kind or src.config != cfg or body.token is not None
        # nur der Takt geändert: ändert kein Ergebnis, also weder Probelauf noch Abschalten nötig
        only_interval = (src.kind == body.kind and body.token is None and src.config != cfg
                         and _without_interval(src.config) == _without_interval(cfg))
        # das Token gilt für genau diese easyVerein-Adresse: neue Adresse ohne neues Token heißt kein Token (M3)
        drop_token = body.token is None and (src.config or {}).get("easyverein_url") != cfg.get("easyverein_url")
        if only_interval:
            conn.execute(text("""UPDATE member_source SET config = CAST(:c AS jsonb), updated_by = :m,
                                   updated_at = now() WHERE id = 1"""),
                         {"c": body.config.model_dump_json(), "m": p.member_id})
            audit.write(conn, p.member_id, "member_source.update", "member_source", None,
                        before={"interval_hours": (src.config or {}).get("interval_hours", 24)},
                        after={"interval_hours": cfg["interval_hours"]})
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
            if src.kind != "easyverein":
                raise Problem(409, "not_scheduled",
                              "Nur easyVerein gleicht regelmäßig ab; CSV wird je Datei übernommen")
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
    # CSV-Inhalt für einen Probelauf; zum Übernehmen die ID des Probelaufs
    csv: str | None = Field(default=None, max_length=CSV_MAX_CHARS)
    from_run: UUID | None = None
    # bestätigte Zahl der Deaktivierungen aus dem Probelauf: hebt den Löschschutz für diesen Lauf auf
    confirm_deactivations: int | None = Field(default=None, ge=0)


@router.post("/runs")
def start_run(body: RunIn, p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_member_sync_queue'))"))
        src = _source(conn)
        if src.kind == "none":
            raise Problem(409, "source_none", "Keine Mitgliederquelle eingerichtet")
        if conn.execute(text("SELECT 1 FROM sync_run WHERE status IN ('queued', 'running') LIMIT 1")).first():
            raise Problem(409, "run_pending", "Es läuft schon ein Abgleich")
        content = None
        if src.kind == "csv":
            if body.dry_run:
                if not body.csv or not body.csv.strip():
                    raise Problem(422, "csv_missing", "Bitte eine CSV-Datei wählen")
                content = body.csv
            else:
                base = conn.execute(text("""SELECT input, input_hash, created_at FROM sync_run
                                            WHERE id = :id AND source = 'csv' AND dry_run AND status = 'ok'"""),
                                    {"id": body.from_run}).one_or_none()
                if base is None or base.input is None or base.created_at < src.config_changed_at:
                    raise Problem(409, "dry_run_required", "Übernommen wird nur ein CSV, das vorher als Probelauf lief")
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
                             VALUES (:id, :s, :d, 'manual', :m, :i, :h, :c)"""),
                     {"id": rid, "s": src.kind, "d": body.dry_run, "m": p.member_id, "i": content,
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
            SELECT c.*, coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'name', m.display_name,
                                                                       'status', m.status) ORDER BY m.display_name)
                                  FROM member m WHERE m.id = ANY(c.member_ids)), '[]') AS members
            FROM sync_conflict c
            WHERE c.resolved_at IS NULL OR (:r AND c.resolved_at > now() - interval '30 days')
            ORDER BY c.resolved_at IS NOT NULL, c.last_seen_at DESC LIMIT 500"""), {"r": resolved}).all()
    return {"conflicts": [{"id": str(c.id), "kind": c.kind, "email": c.email, "zitadel_sub": c.zitadel_sub,
                           "detail": c.detail, "members": c.members, "first_seen_at": _iso(c.first_seen_at),
                           "last_seen_at": _iso(c.last_seen_at), "resolved_at": _iso(c.resolved_at),
                           "resolution": c.resolution, "resolvable": c.kind == "login_rejected"} for c in rows]}


def split_login_key(key: str) -> tuple[str, str]:
    """Schlüssel einer abgelehnten Anmeldung (`cf_note_login_rejection`) in Weg und Kennung."""
    provider, sep, subject = key.partition(":")
    if not sep or not provider.replace("-", "").isalnum() or not provider[:1].isalpha():
        return "zitadel", key
    return provider, subject


class ResolveIn(BaseModel):
    member_id: UUID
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


@router.get("/csv-template")
def csv_template(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p)
    return {"filename": "mitglieder-vorlage.csv", "content": CSV_TEMPLATE}
