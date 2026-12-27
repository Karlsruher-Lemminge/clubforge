"""Melden und Moderation (SPEC.md F-CHAT-08, F-ADM-06, SPEC-v2 § 4.5): `report.create` (offline), `report.decide`,
`sanction.lift`, Verhaltensregeln (`rules.update`, `rules.accept`), dazu Warteschlange und Prüfansicht über REST
(nur online, SPEC-v2 § 2.3) und die Worker-Jobs Eskalation nach 24 h und Aufbewahrung (§ 10.4).

Meldeziele stehen in `TARGETS` (je Ziel: Zuständigkeit, Kopie, Entfernen); ein neues Ziel ist ein Eintrag hier plus
eine Zeile in `report_target_type` (Migration). Umfragen sind Nachrichten und werden als `message` gemeldet.
Gemeldete Inhalte lesen und entfernen die Prüfenden über DEFINER-Funktionen (Migration 0021), weil sie die Unterhaltung
oft nicht sehen (Direktnachricht, fremdes Rudel); die Funktionen prüfen selbst, ob die Person die Meldung bearbeitet.
"""

import json
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal, Protocol
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from . import audit, authz, chats, club_config, conduct, default_rules
from .auth import CurrentPrincipal, end_login_tickets
from .config import settings
from .db import engine, tx
from .errors import Problem, say
from .ids import stable, uuid7
from .outbox import emit

router = APIRouter(prefix="/api/v1")

Reason = Literal["insult", "hate", "threat", "sexual", "personal_data", "spam", "other"]
REASON_LABEL = {
    "insult": "Beleidigung oder Belästigung",
    "hate": "Hass oder Diskriminierung",
    "threat": "Drohung oder Gewalt",
    "sexual": "Sexuelle Inhalte",
    "personal_data": "Persönliche Daten ohne Einwilligung",
    "spam": "Spam oder Werbung",
    "other": "Sonstiges",
}
OUTCOME_TEXT = {  # F-CHAT-08 AK7: das Ergebnis, keine Details zu Maßnahmen gegen andere
    "removed": "Inhalt entfernt",
    "violation": "Verstoß festgestellt",
    "no_violation": "Kein Verstoß festgestellt",
}
DAILY_LIMIT = 10  # AK9
ESCALATE_AFTER = timedelta(hours=24)  # AK4; Entwurf 2026-12-22 § 4.3
CONTEXT = 5  # AK5: je 5 Nachrichten davor und danach
PENDING = ("open", "escalated")


def report_id(target_type: str, target_id: UUID, reporter: UUID) -> UUID:
    """Eine Meldung je Person und Inhalt (AK9), gleiche ID auf Gerät und Server."""
    return stable("report", target_type, target_id, reporter)


# ---------------------------------------------------------------- Meldeziele


@dataclass
class Resolved:
    """Was `report.create` über ein Ziel wissen muss, gelesen mit den Rechten der meldenden Person."""

    author_id: UUID | None
    scope: Literal["rudel", "club"]
    rudel_id: UUID | None
    conversation_id: UUID | None
    snapshot: dict


class Target(Protocol):
    def resolve(self, conn: Connection, actor: UUID, target_id: UUID) -> Resolved: ...

    def remove(self, conn: Connection, report: UUID) -> bool: ...

    def clear(self, conn: Connection, report: UUID) -> None: ...


def _scope(conn: Connection, author: UUID | None, rudel_id: UUID | None) -> tuple[str, UUID | None]:
    """AK4: im Rudel dessen Admins, außer die Meldung richtet sich gegen eine:n von ihnen. Ist die Person zugleich die
    einzige Vereins-Admin, bleibt die Meldung bei den übrigen Rudel-Admins; sonst prüfte sie niemand (gemeldete
    Personen prüfen nie selbst, cf_reviews). Ohne aktive Rudel-Admins prüfen die Vereins-Admins (G6)."""
    scope = conn.execute(text("SELECT cf_report_scope(:m, :r)"), {"m": author, "r": rudel_id}).scalar_one()
    return ("rudel", rudel_id) if scope == "rudel" else ("club", None)


class MessageTarget:
    """Nachrichten aller Unterhaltungsarten, auch Umfragen (Frage = Text) und Kommentare zu Neuigkeiten. Kanal und Thema
    gehören dem Rudel, ebenso Event-Chats von Terminen und Kommentare zu Neuigkeiten genau eines Rudels;
    Direktnachrichten, Fahrt-Chats, Vereinstermine und -neuigkeiten und solche mehrerer Rudel prüfen die
    Vereins-Admins."""

    def resolve(self, conn: Connection, actor: UUID, target_id: UUID) -> Resolved:
        m = conn.execute(
            text("""SELECT x.id, x.author_id, x.body, x.created_at, x.edited_at, x.deleted_at, x.system_type,
                           x.conversation_id, c.kind, c.rudel_id, c.aud_club, c.aud_rudel, c.subject,
                           coalesce(a.display_name, x.source_name) AS author_name,
                           (SELECT question FROM poll WHERE id = x.id) AS question
                    FROM message x JOIN conversation c ON c.id = x.conversation_id
                    LEFT JOIN member a ON a.id = x.author_id WHERE x.id = :t"""), {"t": target_id}).one_or_none()
        if m is None:
            raise Problem(404, "not_found", "Nachricht nicht gefunden")  # RLS: nur sichtbare
        if m.deleted_at is not None:
            raise Problem(409, "message_deleted", "Die Nachricht wurde gelöscht")
        if m.system_type is not None:
            raise Problem(422, "invalid_command", "Systemnachrichten lassen sich nicht melden")
        scope, rudel = _scope(conn, m.author_id, chats.conduct_rudel(m))
        attachments = conn.execute(text("""SELECT id::text, kind, name FROM attachment
                                           WHERE owner_type = 'message' AND owner_id = :t ORDER BY sort, id"""),
                                   {"t": target_id}).mappings().all()
        snapshot = {"body": m.body, "author_id": m.author_id, "author_name": m.author_name,
                    "created_at": chats._iso(m.created_at), "edited_at": chats._iso(m.edited_at),
                    "conversation_kind": m.kind, "subject": m.subject, "poll": m.question is not None,
                    "attachments": [dict(a) for a in attachments]}
        return Resolved(m.author_id, scope, rudel, m.conversation_id, snapshot)  # type: ignore[arg-type]

    def remove(self, conn: Connection, report: UUID) -> bool:
        return bool(conn.execute(text("SELECT cf_moderate_message(:r, 'remove')"), {"r": report}).scalar_one())

    def clear(self, conn: Connection, report: UUID) -> None:
        conn.execute(text("SELECT cf_moderate_message(:r, 'clear')"), {"r": report})


class ProfileTarget:
    """Profile (AK1: Foto und freie Profiltexte). Gemeldet wird, was die meldende Person sieht (Projektionen für alle
    Mitglieder und für gemeinsame Rudel, beide unter ihrer RLS); entfernt werden „Über mich“, freie eigene
    Felder des Vereins und das Profilbild. Zuständig sind die Vereins-Admins."""

    def resolve(self, conn: Connection, actor: UUID, target_id: UUID) -> Resolved:
        p = conn.execute(text("SELECT display_name, fields FROM sync_member_public WHERE id = :t"),
                         {"t": target_id}).one_or_none()
        if p is None:
            raise Problem(404, "not_found", "Person nicht gefunden")
        about = (p.fields or {}).get("about")
        if about is None:  # Freigabe „nur meine Rudel“ (M5)
            about = conn.execute(text("""SELECT fields -> 'about' FROM sync_member_rudel_field
                                         WHERE member_id = :t AND fields -> 'about' IS NOT NULL LIMIT 1"""),
                                 {"t": target_id}).scalar()
        return Resolved(target_id, "club", None, None,
                        {"author_name": p.display_name,
                         "about": self._with_own(conn, target_id, p.fields or {}, about)})

    def _with_own(self, conn: Connection, member: UUID, public: dict, about: str | None) -> str | None:
        """Freie eigene Felder des Vereins stehen mit ihrem Namen unter „Über mich“: So zeigt sie auch eine ältere
        App."""
        shared = conn.execute(text("SELECT fields FROM sync_member_rudel_field WHERE member_id = :t LIMIT 1"),
                              {"t": member}).scalar() or {}
        seen = {**shared, **public}
        own = [f"{f['label']}: {seen[k]}" for k, f in club_config.own_fields(club_config.load(conn)).items()
               if f["kind"] == "text" and k in seen]
        return "\n".join([*([about] if about else []), *own]) or None

    def remove(self, conn: Connection, report: UUID) -> bool:
        return bool(conn.execute(text("SELECT cf_moderate_profile(:r)"), {"r": report}).scalar_one())

    def clear(self, conn: Connection, report: UUID) -> None:
        pass


class NewsTarget:
    """Neuigkeiten (F-NEWS): an den Verein prüfen die Vereins-Admins, an genau ein Rudel dessen Admins, an mehrere Rudel
    wieder die Vereins-Admins (wie bei Terminen; eine Meldung hat einen Bereich). Entfernen zieht die Neuigkeit zurück
    und leert den Text (`cf_moderate_news`); „Wird geprüft“ gibt es für Neuigkeiten nicht."""

    def resolve(self, conn: Connection, actor: UUID, target_id: UUID) -> Resolved:
        n = conn.execute(
            text("""SELECT p.id, p.title, p.body, p.audience, p.published, p.published_at, p.edited_at, p.author_id,
                           a.display_name AS author_name,
                           ARRAY(SELECT rudel_id FROM news_post_rudel WHERE news_post_id = p.id) AS rudel_ids
                    FROM news_post p JOIN member a ON a.id = p.author_id WHERE p.id = :t"""),
            {"t": target_id}).one_or_none()
        if n is None or not n.published:
            raise Problem(404, "not_found", "Neuigkeit nicht gefunden")  # RLS: nur sichtbare
        rudel = n.rudel_ids[0] if n.audience == "rudel" and len(n.rudel_ids) == 1 else None
        scope, rudel = _scope(conn, n.author_id, rudel)
        snapshot = {"title": n.title, "body": n.body, "author_id": n.author_id, "author_name": n.author_name,
                    "created_at": chats._iso(n.published_at), "edited_at": chats._iso(n.edited_at),
                    "audience": n.audience}
        return Resolved(n.author_id, scope, rudel, None, snapshot)  # type: ignore[arg-type]

    def remove(self, conn: Connection, report: UUID) -> bool:
        removed = bool(conn.execute(text("SELECT cf_moderate_news(:r)"), {"r": report}).scalar_one())
        if removed:  # Bilder und Dateien gehen mit; Dateien bleiben wie bei Nachrichten 30 Tage, dann löscht der Worker
            conn.execute(text("""SELECT cf_drop_attachments('news_post', ARRAY[target_id], interval '30 days')
                                 FROM report WHERE id = :r"""), {"r": report})
        return removed

    def clear(self, conn: Connection, report: UUID) -> None:
        pass


class AttachmentTarget:
    """Anhänge (Bild, Datei, Strecke): zuständig wie für den Besitzer – Nachricht in Kanal oder Thema das Rudel,
    Termin, Event und Neuigkeit genau eines Rudels dessen Admins, sonst und bei Profilbildern die Vereins-Admins. Das
    Bild einer Gruppe prüfen deren Admins; lud es eine:r von ihnen hoch, eskaliert `_scope` an den Verein.
    Gemeldet wird, wer angehängt hat. Auch ein schon ausgeblendetes Bild lässt sich melden (offline, jemand war
    schneller): Grund und Kommentar gehen nicht verloren. Entfernen löscht den Anhang
    (`cf_remove_attachment`, Datei sofort vorgemerkt)."""

    def resolve(self, conn: Connection, actor: UUID, target_id: UUID) -> Resolved:
        from . import files  # files importiert chats; spät wie in _attachment_view

        source = "attachment"  # RLS: nur sichtbare
        if conn.execute(text("SELECT 1 FROM attachment WHERE id = :t"), {"t": target_id}).first() is None:
            if files.held_image(conn, target_id) is None:
                raise Problem(404, "not_found", "Anhang nicht gefunden")
            source = "cf_held_image(:t)"
        a = conn.execute(
            text(f"""SELECT a.owner_type, a.owner_id, a.kind, a.mime, a.name, a.created_by, a.created_at, a.aud_club,
                           a.aud_rudel, a.conversation_id, m.display_name AS author_name, c.kind AS conversation_kind,
                           c.rudel_id AS conversation_rudel
                    FROM {source} a JOIN member m ON m.id = a.created_by
                    LEFT JOIN conversation c ON c.id = a.conversation_id WHERE a.id = :t"""),
            {"t": target_id}).one_or_none()
        if a is None:
            raise Problem(404, "not_found", "Anhang nicht gefunden")
        rudel = None
        if a.owner_type == "message":
            if a.conversation_kind in ("channel", "topic"):
                rudel = a.conversation_rudel
            elif a.conversation_kind in ("event", "news") and not a.aud_club and len(a.aud_rudel) == 1:
                rudel = UUID(str(a.aud_rudel[0]))
        elif a.owner_type == "rudel":
            rudel = a.owner_id
        elif a.owner_type != "member" and not a.aud_club and len(a.aud_rudel) == 1:
            rudel = UUID(str(a.aud_rudel[0]))
        scope, rudel = _scope(conn, a.created_by, rudel)
        snapshot = {"name": a.name, "kind": a.kind, "mime": a.mime, "owner_type": a.owner_type,
                    "owner_id": a.owner_id, "author_id": a.created_by, "author_name": a.author_name,
                    "created_at": chats._iso(a.created_at), "conversation_kind": a.conversation_kind}
        return Resolved(a.created_by, scope, rudel, a.conversation_id, snapshot)  # type: ignore[arg-type]

    def remove(self, conn: Connection, report: UUID) -> bool:
        return bool(conn.execute(text("SELECT cf_moderate_attachment(:r)"), {"r": report}).scalar_one())

    def clear(self, conn: Connection, report: UUID) -> None:
        pass


# Neue Ziele: hier eintragen und in report_target_type ergänzen
TARGETS: dict[str, Target] = {
    "message": MessageTarget(),
    "member_profile": ProfileTarget(),
    "news_post": NewsTarget(),
    "attachment": AttachmentTarget(),
}


# ---------------------------------------------------------------- Commands


class ReportCreate(BaseModel):
    target_type: str = Field(min_length=1, max_length=40)
    target_id: UUID
    reason: Reason
    comment: str | None = Field(default=None, max_length=500)
    block: bool = False  # AK2: „Person außerdem blockieren“ (F-CHAT-06 AK3)


class Measure(BaseModel):
    reason: str = Field(min_length=1, max_length=300)  # AK6: jede Maßnahme braucht eine kurze Begründung


class Mute(Measure):
    days: Literal[1, 7, 30]
    club: bool = False  # vereinsweit (nur Vereins-Admins), sonst im Rudel der Meldung


class ReportDecide(BaseModel):
    report_id: UUID
    dismiss: bool = False
    remove: Measure | None = None
    warn: Measure | None = None
    mute: Mute | None = None
    block: Measure | None = None  # App-Zugang sperren, nur Vereins-Admins
    note: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def _one_way(self) -> "ReportDecide":
        measures = [self.remove, self.warn, self.mute, self.block]
        if self.dismiss == any(m is not None for m in measures):
            raise ValueError("Entweder verwerfen oder mindestens eine Maßnahme")
        return self


class SanctionLift(BaseModel):
    sanction_id: UUID


class RulesUpdate(BaseModel):
    body: str = Field(min_length=1, max_length=20000)
    contact: str | None = Field(default=None, max_length=300)


class RulesAccept(BaseModel):
    version: int = Field(ge=1)


def _lock_target(conn: Connection, target_type: str, target_id: UUID) -> None:
    """Alle Meldungen zu einem Inhalt nacheinander (Schwelle zählen, gemeinsam entscheiden; G2, G3)."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('report.target'), hashtext(:k))"),
                 {"k": f"{target_type}/{target_id}"})


def report_create(conn: Connection, actor: UUID, cmd: ReportCreate) -> dict:
    """AK2/AK9: eine Meldung je Person und Inhalt (Wiederholung = Erfolg), höchstens 10 in 24 Stunden."""
    target = TARGETS.get(cmd.target_type)
    if target is None:
        raise Problem(422, "invalid_command", "Das lässt sich nicht melden")
    rid = report_id(cmd.target_type, cmd.target_id, actor)
    # G2: je meldender Person (Tageslimit, Duplikat) und dann je Ziel (Schwelle) nacheinander; report.decide sperrt nur
    # das Ziel, also keine Verklemmung
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('report.reporter'), hashtext(:a))"), {"a": str(actor)})
    # Die eigenen Meldungen liest die meldende Person nicht per RLS (Migration 0043), nur Duplikat und Tageslimit
    info = conn.execute(text("SELECT own, recent FROM cf_my_report_info(:id)"), {"id": rid}).one()
    if info.own:
        return {"id": str(rid), "duplicate": True}
    r = target.resolve(conn, actor, cmd.target_id)
    if r.author_id == actor:
        raise Problem(422, "invalid_command", "Eigene Inhalte lassen sich nicht melden")
    if info.recent >= DAILY_LIMIT:
        raise Problem(429, "report_limit",
                      say("detail.report_limit", "Du kannst höchstens {max} Meldungen am Tag abschicken",
                          max=DAILY_LIMIT))
    _lock_target(conn, cmd.target_type, cmd.target_id)
    try:
        with conn.begin_nested():
            conn.execute(
                text("""INSERT INTO report (id, target_type, target_id, target_author_id, conversation_id, reporter_id,
                                            reason, comment, scope, rudel_id, snapshot)
                        VALUES (:id, :tt, :t, :au, :c, :a, :re, :co, :s, :r, CAST(:sn AS jsonb))"""),
                {"id": rid, "tt": cmd.target_type, "t": cmd.target_id, "au": r.author_id, "c": r.conversation_id,
                 "a": actor, "re": cmd.reason, "co": (cmd.comment or "").strip() or None, "s": r.scope,
                 "r": r.rudel_id, "sn": json.dumps(r.snapshot, default=str)})
    except IntegrityError:
        return {"id": str(rid), "duplicate": True}  # gleichzeitig dieselbe Meldung
    if cmd.block and r.author_id is not None:
        chats.member_block(conn, actor, chats.MemberRef(member_id=r.author_id))
    count = conn.execute(text("SELECT cf_report_threshold(:tt, :t, :n)"),
                         {"tt": cmd.target_type, "t": cmd.target_id,
                          "n": settings.report_review_threshold}).scalar_one()
    emit(conn, "ReportCreated", "report", rid, actor,
         {"target_type": cmd.target_type, "target_id": cmd.target_id, "scope": r.scope, "rudel_id": r.rudel_id,
          "reason": cmd.reason, "target_author_id": r.author_id, "count": count})
    # Ist die einzige zuständige Person selbst gemeldet, bleibt der Inhalt sichtbar (Migration 0061): offen sagen
    if not conn.execute(text("SELECT cf_report_decidable(:s, :r, :a)"),
                        {"s": r.scope, "r": r.rudel_id, "a": r.author_id}).scalar_one():
        return {"id": str(rid), "no_reviewer": True}
    return {"id": str(rid)}


def _reviewable(conn: Connection, actor: UUID, rid: UUID, lock: bool = False):
    """Die Meldung, wenn die Person sie prüfen darf; wer gemeldet hat, sieht die eigene Zeile, prüft sie aber nicht,
    wer gemeldet wurde, sieht sie gar nicht (cf_reviews mit Autor)."""
    rep = conn.execute(text(f"""SELECT r.*, cf_reviews(r.scope, r.rudel_id, r.target_author_id) AS reviews
                                FROM report r WHERE r.id = :r {'FOR UPDATE' if lock else ''}"""),
                       {"r": rid}).one_or_none()
    if rep is None or not rep.reviews:
        raise Problem(404, "not_found", "Meldung nicht gefunden")
    return rep


def _sanction(conn: Connection, actor: UUID, member: UUID, kind: str, reason: str, report: UUID,
              rudel_id: UUID | None = None, until: datetime | None = None) -> dict:
    sid = uuid7()
    conn.execute(text("""INSERT INTO member_sanction (id, member_id, kind, rudel_id, until, reason, report_id,
                                                      created_by)
                         VALUES (:id, :m, :k, :r, :u, :re, :rep, :a)"""),
                 {"id": sid, "m": member, "k": kind, "r": rudel_id, "u": until, "re": reason.strip(), "rep": report,
                  "a": actor})
    out = {"id": sid, "member_id": member, "kind": kind, "rudel_id": rudel_id, "until": until, "reason": reason.strip()}
    emit(conn, "SanctionImposed", "member_sanction", sid, actor, out)
    return out


def report_decide(conn: Connection, actor: UUID, cmd: ReportDecide) -> dict:
    """AK6: Verwerfen oder Maßnahmen (kombinierbar). Entschieden werden alle offenen Meldungen zum selben Inhalt, die
    die Person prüft; jede meldende Person erfährt das Ergebnis (AK7). Jede Entscheidung kommt ins Audit-Log (AK11)."""
    rep = _reviewable(conn, actor, cmd.report_id)
    _lock_target(conn, rep.target_type, rep.target_id)  # G3: erst das Ziel, dann die Zeilen
    rep = _reviewable(conn, actor, cmd.report_id, lock=True)
    if rep.status not in PENDING:
        return {"id": str(rep.id), "status": rep.status, "duplicate": True}
    if rep.target_author_id == actor:
        raise Problem(403, "forbidden", "Über Meldungen gegen dich entscheiden andere")
    club_admin = authz.db_is_club_admin(conn, actor)
    if (cmd.block or (cmd.mute and cmd.mute.club)) and not club_admin:
        raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
    if rep.target_author_id is None and (cmd.warn or cmd.mute or cmd.block):
        raise Problem(422, "invalid_command", "Zu diesem Inhalt gibt es keine Person")
    target = TARGETS[rep.target_type]
    group = conn.execute(
        text("""SELECT id FROM report WHERE target_type = :tt AND target_id = :t AND status IN ('open', 'escalated')
                  AND cf_reviews(scope, rudel_id, target_author_id) ORDER BY created_at FOR UPDATE"""),
        {"tt": rep.target_type, "t": rep.target_id}).scalars().all()
    author, sanctions, removed = rep.target_author_id, [], False
    if cmd.remove:
        removed = target.remove(conn, rep.id)
        if removed:
            emit(conn, "ContentModerated", rep.target_type, rep.target_id, actor,
                 {"report_id": rep.id, "member_id": author, "target_type": rep.target_type,
                  "conversation_id": rep.conversation_id, "reason": cmd.remove.reason.strip()})
    if not removed:  # verworfen, verwarnt oder gesperrt: „Wird geprüft“ wieder aufheben (M3)
        target.clear(conn, rep.id)
    if cmd.warn:
        sanctions.append(_sanction(conn, actor, author, "warning", cmd.warn.reason, rep.id, rep.rudel_id))
    if cmd.mute:
        rudel = None if cmd.mute.club or rep.rudel_id is None else rep.rudel_id
        until = datetime.now(UTC) + timedelta(days=cmd.mute.days)
        sanctions.append(_sanction(conn, actor, author, "mute", cmd.mute.reason, rep.id, rudel, until))
    if cmd.block:
        sanctions.append(_sanction(conn, actor, author, "block", cmd.block.reason, rep.id))
        conn.execute(text("SELECT cf_set_app_access(:m, true, :r)"), {"m": author, "r": cmd.block.reason})
        end_login_tickets(conn, author)
    status = "dismissed" if cmd.dismiss else "actioned"
    outcome = "no_violation" if cmd.dismiss else ("removed" if cmd.remove else "violation")
    conn.execute(text("""UPDATE report SET status = :s, outcome = :o, decided_by = :a, decided_at = now(),
                           decision_note = :n, updated_at = now() WHERE id = ANY(:ids)"""),
                 {"s": status, "o": outcome, "a": actor, "n": cmd.note, "ids": list(group)})
    reporters = dict(conn.execute(text("SELECT id, reporter_id FROM report WHERE id = ANY(:ids)"),
                                  {"ids": list(group)}).all())
    for r in group:
        emit(conn, "ReportDecided", "report", r, actor, {"reporter_id": reporters[r], "outcome": outcome})
    audit.write(conn, actor, "report.decide", rep.target_type, rep.target_id, rudel_id=rep.rudel_id,
                before={"status": rep.status, "reports": [str(r) for r in group]},
                after={"status": status, "outcome": outcome, "removed": removed,
                       "measures": cmd.model_dump(exclude={"report_id", "note"}, exclude_none=True),
                       "sanctions": [str(s["id"]) for s in sanctions]},
                note=cmd.note)
    return {"id": str(rep.id), "status": status, "outcome": outcome, "reports": len(group), "removed": removed,
            "sanctions": [str(s["id"]) for s in sanctions]}


def sanction_lift(conn: Connection, actor: UUID, cmd: SanctionLift) -> dict:
    """Sperre oder Verwarnung aufheben: Vereins-Admins alle, Rudel-Admins die ihres Rudels; nie die eigene (G1)."""
    s = conn.execute(text("SELECT * FROM member_sanction WHERE id = :s"), {"s": cmd.sanction_id}).one_or_none()
    if s is None:
        raise Problem(404, "not_found", "Maßnahme nicht gefunden")
    if not (authz.db_is_club_admin(conn, actor) or authz.db_is_rudel_admin(conn, actor, s.rudel_id)):
        raise Problem(403, "forbidden", "Dafür fehlt dir die Berechtigung")
    if s.member_id == actor:
        raise Problem(403, "forbidden", "Eine Maßnahme gegen dich selbst hebt jemand anderes auf")
    if s.lifted_at is not None:
        return {"id": str(s.id), "duplicate": True}
    conn.execute(text("UPDATE member_sanction SET lifted_at = now(), lifted_by = :a, updated_at = now() WHERE id = :s"),
                 {"a": actor, "s": s.id})
    if s.kind == "block" and not conn.execute(
            text("SELECT 1 FROM member_sanction WHERE member_id = :m AND kind = 'block' AND lifted_at IS NULL"),
            {"m": s.member_id}).first():
        conn.execute(text("SELECT cf_set_app_access(:m, false, NULL)"), {"m": s.member_id})
    emit(conn, "SanctionLifted", "member_sanction", s.id, actor, {"member_id": s.member_id, "kind": s.kind})
    audit.write(conn, actor, "sanction.lift", "member_sanction", s.id, rudel_id=s.rudel_id,
                before={"kind": s.kind, "until": s.until}, after={"lifted": True})
    return {"id": str(s.id)}


def rules_update(conn: Connection, actor: UUID, cmd: RulesUpdate) -> dict:
    """Verhaltensregeln pflegen (F-ADM-06, nur Vereins-Admins). Ein geänderter Text ist eine neue Version, die alle
    erneut bestätigen (AK10); der Kontakt allein nicht."""
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
    body, contact = cmd.body.strip(), (cmd.contact or "").strip() or None
    if not body:
        raise Problem(422, "invalid_command", "Die Verhaltensregeln dürfen nicht leer sein")
    old = conn.execute(text("SELECT id, version, body, contact FROM club_rules")).one_or_none()
    if old is None:
        version = 1
        conn.execute(text("""INSERT INTO club_rules (id, version, body, contact, updated_by)
                             VALUES (:id, 1, :b, :c, :a)"""), {"id": stable("club_rules"), "b": body, "c": contact,
                                                                "a": actor})
    else:
        version = old.version + (1 if body != old.body else 0)
        if (version, contact) == (old.version, old.contact):
            return {"version": version, "changed": False}
        conn.execute(text("""UPDATE club_rules SET version = :v, body = :b, contact = :c, updated_by = :a,
                               updated_at = now() WHERE id = :id"""),
                     {"v": version, "b": body, "c": contact, "a": actor, "id": old.id})
    emit(conn, "RulesUpdated", "club_rules", stable("club_rules"), actor, {"version": version})
    audit.write(conn, actor, "rules.update", "club_rules", stable("club_rules"),
                before=None if old is None else {"version": old.version, "body": old.body, "contact": old.contact},
                after={"version": version, "body": body, "contact": contact})
    return {"version": version, "changed": True}


def rules_accept(conn: Connection, actor: UUID, cmd: RulesAccept) -> dict:
    """Bestätigung der aktuellen Version (AK10), offline möglich; eine ältere Version zählt nicht."""
    current = conduct.current_rules_version(conn)
    if current is None or cmd.version != current:
        raise Problem(409, "rules_outdated", "Die Verhaltensregeln wurden inzwischen geändert")
    aid = stable("rules_acceptance", actor, cmd.version)
    if not conn.execute(text("SELECT 1 FROM rules_acceptance WHERE id = :id"), {"id": aid}).first():
        conn.execute(text("INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (:id, :a, :v)"),
                     {"id": aid, "a": actor, "v": cmd.version})
    return {"version": cmd.version}


HANDLERS: dict = {
    "report.create": (ReportCreate, report_create),
    "report.decide": (ReportDecide, report_decide),
    "sanction.lift": (SanctionLift, sanction_lift),
    "rules.update": (RulesUpdate, rules_update),
    "rules.accept": (RulesAccept, rules_accept),
}


# ---------------------------------------------------------------- REST: Warteschlange und Prüfansicht (F-ADM-06)

STATUS_FILTER = {
    "pending": "r.status IN ('open', 'escalated')",
    "open": "r.status = 'open'",
    "escalated": "r.status = 'escalated'",
    "done": "r.status IN ('dismissed', 'actioned')",
    "all": "true",
}


def _preview(snapshot: dict) -> str | None:
    body = snapshot.get("title") or snapshot.get("body") or snapshot.get("about") or snapshot.get("name")
    return None if not body else (body if len(body) <= 140 else body[:139] + "…")


@router.get("/reports")
def queue(p: CurrentPrincipal, status: Literal["pending", "open", "escalated", "done", "all"] = "pending",
          rudel_id: UUID | None = None, reason: Reason | None = None,
          limit: int = Query(default=100, ge=1, le=500)) -> dict:
    """Meldungen je Inhalt, die die Person prüft: Vereins-Admins alle, Rudel-Admins die ihrer Rudel. Offene zuerst,
    die am längsten wartende oben."""
    with tx(p.member_id) as conn:
        rows = conn.execute(
            text(f"""SELECT r.id, r.target_type, r.target_id, r.target_author_id, r.scope, r.rudel_id, r.reason,
                            r.status, r.outcome, r.snapshot, r.created_at, r.decided_at, rd.name AS rudel_name,
                            a.display_name AS author_name
                     FROM report r LEFT JOIN rudel rd ON rd.id = r.rudel_id
                     LEFT JOIN member a ON a.id = r.target_author_id
                     WHERE cf_reviews(r.scope, r.rudel_id, r.target_author_id) AND {STATUS_FILTER[status]}
                       AND (CAST(:rudel AS uuid) IS NULL OR r.rudel_id = :rudel)
                     ORDER BY r.created_at"""), {"rudel": rudel_id}).all()
    groups: dict[tuple, dict] = {}
    for r in rows:
        g = groups.setdefault((r.target_type, r.target_id), {
            "id": str(r.id), "target_type": r.target_type, "target_id": str(r.target_id),
            "target_author_id": str(r.target_author_id) if r.target_author_id else None,
            "target_author_name": r.author_name, "scope": r.scope,
            "rudel_id": str(r.rudel_id) if r.rudel_id else None, "rudel_name": r.rudel_name,
            "conversation_kind": r.snapshot.get("conversation_kind"), "preview": _preview(r.snapshot),
            "count": 0, "reasons": defaultdict(int), "statuses": set(), "outcome": r.outcome,
            "waiting_since": None, "decided_at": chats._iso(r.decided_at)})
        g["count"] += 1
        g["reasons"][r.reason] += 1
        g["statuses"].add(r.status)
        if r.status in PENDING and g["waiting_since"] is None:
            g["id"], g["waiting_since"] = str(r.id), chats._iso(r.created_at)
    out = []
    for g in groups.values():
        if reason and reason not in g["reasons"]:
            continue
        st = g.pop("statuses")
        g["status"] = next((s for s in ("escalated", "open", "actioned", "dismissed") if s in st), "open")
        g["reasons"] = dict(g["reasons"])
        out.append(g)
    out.sort(key=lambda g: (g["waiting_since"] is None, g["waiting_since"] or "", g["decided_at"] or ""))
    return {"reports": out[:limit]}


def _context(conn: Connection, conversation_id: UUID, at: datetime, mid: UUID) -> list[dict]:
    """Je 5 Nachrichten davor und danach (AK5), nur soweit die prüfende Person die Unterhaltung ohnehin sieht (RLS)."""
    sql = """SELECT x.id, x.author_id, coalesce(m.display_name, x.source_name) AS author_name,
                    CASE WHEN x.deleted_at IS NULL THEN x.body ELSE '' END AS body, x.created_at, x.deleted_at
             FROM message x LEFT JOIN member m ON m.id = x.author_id
             WHERE x.conversation_id = :c AND x.id <> :m AND (x.expires_at IS NULL OR x.expires_at > now())
               AND (x.created_at, x.id) {op} (CAST(:at AS timestamptz), CAST(:m AS uuid))
             ORDER BY x.created_at {dir}, x.id {dir} LIMIT :n"""
    p = {"c": conversation_id, "m": mid, "at": at, "n": CONTEXT}
    before = conn.execute(text(sql.format(op="<", dir="DESC")), p).mappings().all()
    after = conn.execute(text(sql.format(op=">", dir="ASC")), p).mappings().all()
    return [{"id": str(r["id"]), "author_id": r["author_id"] and str(r["author_id"]), "author_name": r["author_name"],
             "body": r["body"], "created_at": chats._iso(r["created_at"]), "deleted": r["deleted_at"] is not None}
            for r in [*reversed(before), *after]]


def _attachment_view(a) -> dict:
    """Gemeldeter Anhang für Prüfende: Bilder als Vorschau, andere Dateien zum Herunterladen, über eine kurzlebige URL
    wie `GET /files/{id}/url`. Die Rechte prüfte `cf_reported_attachments` (Prüfende sehen den Anhang oft nicht)."""
    from . import files  # files importiert chats; spät wie in chats.message_send

    view = {"id": str(a.id), "name": a.name, "kind": a.kind, "mime": a.mime, "url": None}
    if a.kind == "video":
        view["status"] = a.video_status  # abspielen lässt es sich erst nach dem Umwandeln
        if files.enabled() and a.video_status == "ok":
            view["url"] = files.file_url(a, "full", False, held=True)[0]
    elif files.enabled():
        image = a.kind == "image"
        variant = ("512" if a.owner_type in files.AVATAR_OWNERS else "preview") if image else "full"
        view["url"] = files.file_url(a, variant, not image, held=True)[0]
    return view


@router.get("/reports/{rid}")
def review(rid: UUID, p: CurrentPrincipal) -> dict:
    """Prüfansicht (AK5): Inhalt im aktuellen Stand bzw. als Kopie, Gründe und Zahl der Meldungen, die meldenden
    Personen (AK3: nur für Prüfende), frühere bestätigte Meldungen gegen dieselbe Person, Kontext nur in Gruppen."""
    with tx(p.member_id) as conn:
        rep = _reviewable(conn, p.member_id, rid)
        club_admin = authz.db_is_club_admin(conn, p.member_id)
        group = conn.execute(
            text("""SELECT r.id, r.reporter_id, m.display_name AS reporter_name, r.reason, r.comment, r.status,
                           r.created_at
                    FROM report r JOIN member m ON m.id = r.reporter_id
                    WHERE r.target_type = :tt AND r.target_id = :t
                      AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
                    ORDER BY r.created_at"""), {"tt": rep.target_type, "t": rep.target_id}).all()
        current, context = None, []
        if rep.target_type == "message":
            m = conn.execute(text("SELECT * FROM cf_reported_message(:r)"), {"r": rid}).one_or_none()
            if m is not None:
                current = {"body": m.body if m.deleted_at is None else (m.deleted_body or ""),
                           "edited_at": chats._iso(m.edited_at), "deleted_at": chats._iso(m.deleted_at),
                           "moderation_state": m.moderation_state,
                           "edits": [{"body": e.old_body, "at": chats._iso(e.at)} for e in conn.execute(
                               text("SELECT * FROM cf_reported_message_edits(:r)"), {"r": rid})],
                           "attachments": [_attachment_view(a) for a in conn.execute(
                               text("SELECT * FROM cf_reported_attachments(:r)"), {"r": rid})]}
                if rep.snapshot.get("conversation_kind") != "dm":
                    context = _context(conn, m.conversation_id, m.created_at, m.id)
        elif rep.target_type == "news_post":
            n = conn.execute(text("SELECT * FROM cf_reported_news(:r)"), {"r": rid}).one_or_none()
            current = {"title": n.title, "body": n.body, "published": n.published,
                       "edited_at": chats._iso(n.edited_at),
                       "attachments": [_attachment_view(a) for a in conn.execute(
                           text("SELECT * FROM cf_reported_attachments(:r)"), {"r": rid})]} if n else None
        elif rep.target_type == "attachment":
            a = conn.execute(text("SELECT * FROM cf_reported_attachments(:r)"), {"r": rid}).one_or_none()
            current = _attachment_view(a) if a else None
        elif rep.target_type == "member_profile":
            current = {"about": conn.execute(text("SELECT cf_reported_profile(:r)"), {"r": rid}).scalar_one()}
            if photo := conn.execute(text("SELECT * FROM cf_reported_attachments(:r)"), {"r": rid}).all():
                current["attachments"] = [_attachment_view(a) for a in photo]
        author = rep.target_author_id
        prior = conn.execute(
            text("""SELECT count(DISTINCT (target_type, target_id)) FROM report
                    WHERE target_author_id = :a AND status = 'actioned'
                      AND NOT (target_type = :tt AND target_id = :t)
                      AND cf_reviews(scope, rudel_id, target_author_id)"""),
            {"a": author, "tt": rep.target_type, "t": rep.target_id}).scalar_one() if author else 0
        sanctions = conn.execute(
            text("""SELECT id, kind, rudel_id, until, reason, created_at FROM member_sanction
                    WHERE member_id = :a AND lifted_at IS NULL AND (until IS NULL OR until > now())
                    ORDER BY created_at DESC"""), {"a": author}).mappings().all() if author else []
        # AK9: gehäufte unbegründete Meldungen sehen die Vereins-Admins
        dismissed: dict = {}
        if club_admin:
            dismissed = dict(conn.execute(
                text("""SELECT reporter_id, count(*) FROM report WHERE reporter_id = ANY(:ids) AND status = 'dismissed'
                          AND created_at > now() - interval '90 days' GROUP BY reporter_id"""),
                {"ids": [g.reporter_id for g in group]}).all())
        rudel_name = conn.execute(text("SELECT name FROM rudel WHERE id = :r"),
                                  {"r": rep.rudel_id}).scalar_one_or_none() if rep.rudel_id else None
    pending = [g for g in group if g.status in PENDING]
    return {
        "id": str(rep.id), "target_type": rep.target_type, "target_id": str(rep.target_id),
        "target_author_id": str(author) if author else None, "target_author_name": rep.snapshot.get("author_name"),
        "conversation_id": str(rep.conversation_id) if rep.conversation_id else None,
        "scope": rep.scope, "rudel_id": str(rep.rudel_id) if rep.rudel_id else None, "rudel_name": rudel_name,
        "status": "escalated" if any(g.status == "escalated" for g in pending) else (
            "open" if pending else rep.status),
        "outcome": rep.outcome, "snapshot": rep.snapshot, "current": current, "context": context,
        "reports": [{"id": str(g.id), "reporter_id": str(g.reporter_id), "reporter_name": g.reporter_name,
                     "reason": g.reason, "comment": g.comment, "status": g.status,
                     "created_at": chats._iso(g.created_at),
                     **({"reporter_dismissed": dismissed.get(g.reporter_id, 0)} if club_admin else {})}
                    for g in group],
        "prior_actioned": prior,
        "sanctions": [{"id": str(s["id"]), "kind": s["kind"], "rudel_id": str(s["rudel_id"]) if s["rudel_id"] else None,
                       "until": chats._iso(s["until"]), "reason": s["reason"]} for s in sanctions],
        "can": {"decide": bool(pending) and author != p.member_id, "block": club_admin, "mute_club": club_admin},
    }


@router.get("/admin/rules-proposal")
def rules_proposal(p: CurrentPrincipal) -> dict:
    """Standardtext als Vorschlag für Vereine ohne Regeln; in Kraft setzt ihn erst `rules.update`."""
    with tx(p.member_id) as conn:
        if not authz.db_is_club_admin(conn, p.member_id):
            raise Problem(403, "forbidden", "Nur für Vereins-Admins")
    return {"body": default_rules.BODY}


# ---------------------------------------------------------------- Worker


def refresh_decidable(conn: Connection) -> None:
    """`report.decidable` nachziehen, wenn Admins gehen, gesperrt werden oder dazukommen; der Trigger `report_images`
    blendet die Bilder dann aus oder wieder ein."""
    conn.execute(text("""UPDATE report SET decidable = NOT decidable, updated_at = now()
                         WHERE status IN ('open', 'escalated')
                           AND decidable <> cf_report_decidable(scope, rudel_id, target_author_id)"""))


def escalate_reports(conn: Connection, now: datetime, only: list[UUID] | None = None) -> int:
    """AK4: nach 24 h noch offen → zusätzlich an die Vereins-Admins, genau einmal (der Status ist die Sperre).
    Kann gerade niemand entscheiden, wartet die Eskalation: Sie erreicht dann die erste Person, die es kann.
    `only` beschränkt auf bestimmte Meldungen (Tests)."""
    rows = conn.execute(
        text("""UPDATE report SET status = 'escalated', escalated_at = :now, updated_at = :now
                WHERE status = 'open' AND decidable AND created_at <= :limit
                  AND (CAST(:only AS uuid[]) IS NULL OR id = ANY(:only))
                RETURNING id, scope, rudel_id, reason"""),
        {"now": now, "limit": now - ESCALATE_AFTER, "only": only}).all()
    for r in rows:
        emit(conn, "ReportEscalated", "report", r.id, None,
             {"scope": r.scope, "rudel_id": r.rudel_id, "reason": r.reason})
    return len(rows)


CONTENT_KEYS = ("body", "title", "about")  # Text im snapshot; der Rest (Autor, Zeitpunkt, Art) bleibt


def housekeeping(conn: Connection, now: datetime) -> None:
    """Aufbewahrung (SPEC.md § 10.4): Meldungen 12 Monate nach Abschluss, Sperren und Verwarnungen 12 Monate nach
    Ablauf, Audit-Log 2 Jahre. Entfernte Inhalte selbst gehen wie gelöschte Nachrichten nach 30 Tagen, ebenso ihr Text
    in der Meldung (G5)."""
    year = now - timedelta(days=365)
    conn.execute(text("""UPDATE report SET snapshot = snapshot - CAST(:keys AS text[]), updated_at = now()
                         WHERE outcome = 'removed' AND decided_at < :m
                           AND snapshot <> snapshot - CAST(:keys AS text[])"""),
                 {"m": now - timedelta(days=30), "keys": list(CONTENT_KEYS)})
    conn.execute(text("""DELETE FROM member_sanction
                         WHERE coalesce(lifted_at, until, CASE WHEN kind = 'warning' THEN created_at END) < :y"""),
                 {"y": year})
    conn.execute(text("DELETE FROM report WHERE status IN ('dismissed', 'actioned') AND decided_at < :y"), {"y": year})
    conn.execute(text("DELETE FROM audit_log WHERE at < :t"), {"t": now - timedelta(days=730)})


def moderation_once(now: datetime | None = None) -> None:
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        refresh_decidable(conn)
        escalate_reports(conn, now)
        housekeeping(conn, now)
