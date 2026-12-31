"""Empfänger-Funktionen der Regel-Matrix (SPEC.md § 5): pro Ereignis die Personen und die Texte.

Sie lesen mit der Worker-Verbindung (ohne RLS) und liefern `Notice`s. Was alle Regeln gemeinsam betrifft, macht
`notify.deliver`: Urheber:in selbst nie, nur aktive Mitglieder, Kanäle und Ruhezeit. Hier steht nur die fachliche Frage
„wer ist betroffen“.
"""

from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Connection, text

from . import club_config, meeting
from .config import settings
from .i18n import member_locale, t
from .markdown import to_plain
from .moderation import OUTCOME_TEXT, REASON_LABEL
from .notify_model import APP_BLOCKED_TAG, TZ, Notice, fmt_when, result_bundle, urgent

COMMITMENT_TEXT = {"going": "Dabei", "maybe": "Vielleicht", "declined": "Nicht dabei", "waitlist": "Warteliste"}


def _L(locale: str | None, key: str, german: str, **vars: object) -> str:
    """Übersetzung. None wird wie in einem f-String zu „None“, damit der deutsche Satz gleich bleibt."""
    safe = {k: ("None" if v is None else v) for k, v in vars.items()}
    return t(locale, key, german, **safe)


def _loc(ctx: "Ctx", member_id) -> str:
    key = ("locale", str(member_id))
    hit = ctx.cache.get(key)
    if isinstance(hit, str):
        return hit
    hit = member_locale(ctx.conn, member_id)
    ctx.cache[key] = hit
    return hit


def _group(locale: str | None):
    """Deutsch: der konfigurierte Begriff mit Fällen. Englisch nur, wenn die Person Englisch liest."""
    if locale == "en":
        return club_config.term("group", club_config.cached(), locale="en")
    return settings.club.group


def _event_fallback(locale: str | None) -> str:
    if locale == "en":
        return club_config.term("event", club_config.cached(), locale="en").one
    return "Termin"


def _status(locale: str | None, code: str) -> str:
    german = COMMITMENT_TEXT.get(code)
    if german is None:
        return code
    return _L(locale, f"notify.status_{code}", german)


def _when(dt, locale: str | None) -> str:
    return fmt_when(dt, locale)


@dataclass
class Ctx:
    """Ein Ereignis, die Uhrzeit und ein Zwischenspeicher (eine Nachricht ergibt mehrere Regeln, aber eine Abfrage)."""

    conn: Connection
    ev: object
    now: datetime
    cache: dict = field(default_factory=dict)

    @property
    def payload(self) -> dict:
        return self.ev.payload

    @property
    def aggregate_id(self) -> UUID:
        return self.ev.aggregate_id

    @property
    def actor_id(self) -> UUID | None:
        return getattr(self.ev, "actor_id", None)


def _uuid(v) -> UUID:
    return v if isinstance(v, UUID) else UUID(str(v))


def _snippet(body: str | None) -> str | None:
    return body[:140] if body else body


def attachment_preview(kinds: list[str], locale: str | None = None) -> str | None:
    """Vorschau einer Nachricht ohne Text (wie `attachmentPreview` in packages/core): „📷 Foto“, „📷 3 Fotos“,
    „🎬 Video“, „📎 Datei“, „📎 3 Anhänge“. Ohne Sprache bleibt das Deutsche."""
    if not kinds:
        return None
    n = len(kinds)
    if all(k == "image" for k in kinds):
        if n == 1:
            return _L(locale, "notify.preview_photo", "📷 Foto")
        return _L(locale, "notify.preview_photos", "📷 {count} Fotos", count=n)
    if all(k == "video" for k in kinds):
        if n == 1:
            return _L(locale, "notify.preview_video", "🎬 Video")
        return _L(locale, "notify.preview_videos", "🎬 {count} Videos", count=n)
    if n == 1:
        return _L(locale, "notify.preview_file", "📎 Datei")
    return _L(locale, "notify.preview_files", "📎 {count} Anhänge", count=n)


def _message_snippet(conn: Connection, message_id: UUID, body: str | None, locale: str | None = None) -> str | None:
    """Text der Nachricht (schon Klartext, `to_plain`), ohne Text die Anhänge (F-CHAT-03 AK7)."""
    if body and body.strip():
        return _snippet(body)
    kinds = conn.execute(text("SELECT kind FROM attachment WHERE owner_type = 'message' AND owner_id = :m"),
                         {"m": message_id}).scalars().all()
    return attachment_preview(list(kinds), locale) or _snippet(body)


# ---------------------------------------------------------------- Termine


def occurrence_info(conn: Connection, occ_id: UUID):
    return conn.execute(
        text("""SELECT o.id, o.event_id, o.start_at, o.cancelled_at, o.rsvp_opens_at,
                       coalesce(o.title_override, e.title) AS title,
                       coalesce(o.location_override, e.location) AS location,
                       coalesce(o.meeting_override, e.meeting) AS meeting
                FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = :o"""), {"o": occ_id}).one_or_none()


# Wer an einem Termin hängt: Zusage dabei / vielleicht / Warteliste, dazu Fahrer:innen und Mitfahrende von Fahrten, die
# nicht abgesagt sind (SPEC.md § 5; Fahrer:innen erfahren so auch von der Terminabsage, F-RIDE-03 AK3)
ATTENDEES = """SELECT occurrence_id, member_id FROM commitment WHERE status IN ('going', 'maybe', 'waitlist')
               UNION SELECT occurrence_id, driver_id FROM ride WHERE status <> 'cancelled'
               UNION SELECT r.occurrence_id, p.member_id FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
                     WHERE r.status <> 'cancelled'"""


def attendees(conn: Connection, occ_id: UUID) -> list[UUID]:
    rows = conn.execute(text(f"SELECT DISTINCT member_id FROM ({ATTENDEES}) a WHERE occurrence_id = :o ORDER BY 1"),
                        {"o": occ_id})
    return [r[0] for r in rows]


def drivers(conn: Connection, occ_id: UUID) -> set[UUID]:
    return set(conn.execute(text("SELECT driver_id FROM ride WHERE occurrence_id = :o AND status <> 'cancelled'"),
                            {"o": occ_id}).scalars())


def occurrence_changed(ctx: Ctx) -> Iterable[Notice]:
    """Zeit oder Ort geändert (Änderung einzelner Termine, Verschiebung durch die Serienregel, neuer Ort der Serie)."""
    ev, p = ctx.ev, ctx.payload
    if ev.type == "EventLocationChanged":
        yield from _series_location_changed(ctx)
        return
    fields = set(p.get("fields", [])) if ev.type == "OccurrenceChanged" else {"time"}
    fields &= {"time", "location"}
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    if not fields or occ is None or occ.cancelled_at is not None:
        return
    place = meeting.label(occ.meeting, occ.location)
    details = {"old": _old_values(ev.type, p, occ.meeting)}
    for m in attendees(ctx.conn, occ.id):
        loc = _loc(ctx, m)
        parts = []
        if "time" in fields:
            parts.append(_L(loc, "notify.new_time", "neue Zeit {when}", when=_when(occ.start_at, loc)))
        if "location" in fields:
            parts.append(_L(loc, "notify.place", "Ort: {place}", place=place) if place
                         else _L(loc, "notify.place_gone", "Ort entfällt"))
        body = _L(loc, "notify.changed_body", "{title}: {parts}", title=occ.title, parts=", ".join(parts))
        yield Notice(m, _L(loc, "notify.event_changed", "Termin geändert"), body, f"/events/{occ.id}",
                     starts_at=occ.start_at, details=details)


def _old_values(kind: str, p: dict, link: dict | None) -> dict:
    """Bisherige Zeit und bisheriger Ort für die Mail; fehlt beides, nennt sie nur den neuen Stand."""
    changes = p.get("changes") or {}
    was = p.get("old") if kind == "OccurrenceRescheduled" else (changes.get("time") or [None])[0]
    old: dict = {"start": was[0]} if was else {}
    if "location" in changes:
        old["place"] = meeting.label(link, changes["location"][0])
    return old


def _series_location_changed(ctx: Ctx) -> Iterable[Notice]:
    """Neuer Ort über `event.update`: gilt für die künftigen Termine ohne eigenen Ort. Eine Meldung je Person, mit dem
    nächsten Termin, für den sie zugesagt hat (nicht eine je Termin)."""
    rows = ctx.conn.execute(
        text(f"""SELECT o.id, o.start_at, coalesce(o.title_override, e.title) AS title, e.location,
                       coalesce(o.meeting_override, e.meeting) AS meeting, c.member_id
                FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
                JOIN ({ATTENDEES}) c ON c.occurrence_id = o.id
                WHERE o.event_id = :e AND o.start_at > :now AND o.cancelled_at IS NULL
                  AND o.location_override IS NULL
                ORDER BY o.start_at, c.member_id"""), {"e": ctx.aggregate_id, "now": ctx.now}).all()
    per_member: dict[UUID, list] = {}
    for r in rows:
        per_member.setdefault(r.member_id, []).append(r)
    for m, occs in sorted(per_member.items(), key=lambda kv: str(kv[0])):
        first = occs[0]
        loc = _loc(ctx, m)
        place = meeting.label(first.meeting, first.location)
        where = (_L(loc, "notify.place", "Ort: {place}", place=place) if place
                 else _L(loc, "notify.place_gone", "Ort entfällt"))
        when = _when(first.start_at, loc)
        if len(occs) > 1:
            body = _L(loc, "notify.series_many", "{title}: {where} (gilt für {count} Termine ab {when})",
                      title=first.title, where=where, count=len(occs), when=when)
        else:
            body = _L(loc, "notify.series_one", "{title}, {when}: {where}", title=first.title, when=when, where=where)
        yield Notice(m, _L(loc, "notify.event_changed", "Termin geändert"), body, f"/events/{first.id}",
                     starts_at=first.start_at,
                     details={"old": {"place": meeting.label(first.meeting, ctx.payload.get("old"))},
                              "count": len(occs)})


def track_changed(ctx: Ctx) -> Iterable[Notice]:
    """Strecke an einem Termin hinzugefügt oder geändert (SPEC.md § 5, F-EVT-11): an alle mit Zusage „Dabei“. Hängt
    die Strecke am Event, je Person der nächste kommende Termin ohne eigene Strecken (die ersetzen die des Events)."""
    route = ctx.conn.execute(text("SELECT name FROM route WHERE id = :r"),
                             {"r": _uuid(ctx.payload["route_id"])}).one_or_none()
    if route is None:
        return
    at_event = ctx.ev.aggregate_type == "event"
    rows = ctx.conn.execute(
        text(f"""SELECT DISTINCT ON (c.member_id) o.id, o.start_at, coalesce(o.title_override, e.title) AS title,
                        c.member_id
                 FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
                 JOIN commitment c ON c.occurrence_id = o.id AND c.status = 'going'
                 WHERE {'o.event_id' if at_event else 'o.id'} = :x AND o.start_at > :now AND o.cancelled_at IS NULL
                   {"AND NOT EXISTS (SELECT 1 FROM route r WHERE r.owner_type = 'occurrence' AND r.owner_id = o.id "
                    "AND r.status = 'ok')"
                    if at_event else ""}
                 ORDER BY c.member_id, o.start_at"""), {"x": ctx.aggregate_id, "now": ctx.now}).all()
    added = ctx.ev.type == "RouteAdded"
    for r in sorted(rows, key=lambda x: str(x.member_id)):
        loc = _loc(ctx, r.member_id)
        title = _L(loc, "notify.track_added" if added else "notify.track_changed",
                   "Strecke hinzugefügt" if added else "Strecke geändert")
        body = _L(loc, "notify.track_body", "{title}, {when}: {name}",
                  title=r.title, when=_when(r.start_at, loc), name=route.name)
        yield Notice(r.member_id, title, body, f"/events/{r.id}", starts_at=r.start_at)


def occurrence_cancelled(ctx: Ctx) -> Iterable[Notice]:
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    if occ is None:
        return
    reason = ctx.payload.get("reason")
    driving = drivers(ctx.conn, occ.id)
    for m in attendees(ctx.conn, occ.id):
        loc = _loc(ctx, m)
        body = f"{occ.title}, {_when(occ.start_at, loc)}" + (f": {reason}" if reason else "")
        if m in driving:
            body += _L(loc, "notify.ride_marked", " Deine Fahrt ist als „Termin abgesagt“ gekennzeichnet.")
        yield Notice(m, _L(loc, "notify.cancelled", "Termin abgesagt"), body, f"/events/{occ.id}",
                     priority=urgent(occ.start_at, ctx.now), starts_at=occ.start_at)


def occurrence_uncancelled(ctx: Ctx) -> Iterable[Notice]:
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    if occ is None:
        return
    for m in attendees(ctx.conn, occ.id):
        loc = _loc(ctx, m)
        yield Notice(m, _L(loc, "notify.uncancelled", "Absage zurückgenommen"),
                     _L(loc, "notify.uncancelled_body", "{title}, {when}: Der Termin findet statt.",
                        title=occ.title, when=_when(occ.start_at, loc)),
                     f"/events/{occ.id}", starts_at=occ.start_at)


def waitlist_promoted(ctx: Ctx) -> Iterable[Notice]:
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    member = _uuid(ctx.payload["member_id"])
    loc = _loc(ctx, member)
    title = occ.title if occ else _event_fallback(loc)
    yield Notice(member, _L(loc, "notify.promoted", "Du bist nachgerückt"),
                 _L(loc, "notify.promoted_body", "{title}: Ein Platz ist frei geworden – du bist jetzt dabei.",
                    title=title),
                 f"/events/{ctx.aggregate_id}", priority="high", starts_at=occ.start_at if occ else None)


def commitment_set_for_me(ctx: Ctx) -> Iterable[Notice]:
    p = ctx.payload
    if not p.get("set_by") or str(p["set_by"]) == str(p["member_id"]):
        return
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    member = _uuid(p["member_id"])
    loc = _loc(ctx, member)
    title = occ.title if occ else _event_fallback(loc)
    status = _status(loc, p["status"])
    yield Notice(member, _L(loc, "notify.commitment_set", "Zusage für dich gesetzt"),
                 _L(loc, "notify.commitment_body", "{title}: {status}", title=title, status=status),
                 f"/events/{ctx.aggregate_id}", starts_at=occ.start_at if occ else None)


def commitment_rejected(ctx: Ctx) -> Iterable[Notice]:
    """Eigene Zusage nicht wie gewünscht angekommen (Issue #7): abgelehnt oder Warteliste statt „Dabei“. Das Ereignis
    legt `commands.commitment_outcome` nur für eigene Zusagen an. Hat das Gerät das Ergebnis schon gemeldet
    (`command.seen`), ist die Glocke gleich gelesen; Push und Mail verwirft der Zustell-Job (`_precheck`)."""
    p = ctx.payload
    member, outcome = _uuid(p["member_id"]), p.get("outcome")
    # `not_found`: Der Worker sieht den Termin womöglich noch, die Person nicht mehr; Titel und Zeit bleiben deshalb weg
    occ = occurrence_info(ctx.conn, ctx.aggregate_id) if outcome != "not_found" else None
    loc = _loc(ctx, member)
    head = f"{occ.title}, {_when(occ.start_at, loc)}" if occ else _event_fallback(loc)
    title = _L(loc, "notify.rejected", "Zusage hat nicht geklappt")
    if outcome == "capacity_full":
        body = _L(loc, "notify.rejected_full",
                  "{head}: Der Termin ist inzwischen voll. Deine Zusage kam zu spät, du bist nicht dabei.", head=head)
    elif outcome == "rsvp_closed":
        body = _L(loc, "notify.rejected_closed",
                  "{head}: Die Anmeldefrist ist abgelaufen. Deine Antwort kam zu spät und wurde nicht übernommen.",
                  head=head)
    elif outcome == "rsvp_not_open":
        if occ is None or occ.rsvp_opens_at is None:
            return
        body = _L(loc, "notify.rejected_not_open",
                  "{head}: Zusagen sind erst ab {opens} möglich, deine Antwort wurde nicht übernommen.", head=head,
                  opens=_when(occ.rsvp_opens_at, loc))
    elif outcome == "occurrence_cancelled":
        body = _L(loc, "notify.rejected_cancelled",
                  "{head}: Der Termin ist abgesagt, deine Antwort wurde nicht übernommen.", head=head)
    elif outcome == "not_found":
        body = _L(loc, "notify.rejected_gone", "Ein Termin, auf den du geantwortet hast, ist gelöscht oder für dich "
                  "nicht mehr sichtbar. Deine Antwort wurde nicht übernommen.")
    elif outcome == "guests_full":
        body = _L(loc, "notify.rejected_guests_full", "{head}: Für weitere Gäste ist kein Platz mehr frei. Du bist "
                  "weiter dabei, die neuen Gäste nicht.", head=head)
    elif outcome == "guests_not_allowed":
        body = _L(loc, "notify.rejected_guests_limit",
                  "{head}: Deine neuen Gäste wurden nicht übernommen, es sind mehr als erlaubt.", head=head)
    elif outcome == "maybe_not_allowed":
        body = _L(loc, "notify.rejected_maybe",
                  "{head}: „Vielleicht“ ist hier nicht mehr möglich, deine Antwort wurde nicht übernommen.", head=head)
    elif outcome == "waitlist":
        title = _L(loc, "notify.rejected_waitlist", "Auf der Warteliste")
        body = _L(loc, "notify.rejected_waitlist_body",
                  "{head}: Der Termin ist voll, du stehst auf Platz {pos} der Warteliste.",
                  head=head, pos=p.get("waitlist_pos"))
    else:
        return
    command = _uuid(p["command_id"]) if p.get("command_id") else None
    seen = command is not None and bool(ctx.conn.execute(
        text("SELECT seen_at IS NOT NULL FROM command_log WHERE id = :c AND member_id = :m"),
        {"c": command, "m": member}).scalar())
    yield Notice(member, title, body, f"/events/{ctx.aggregate_id}",
                 priority=urgent(occ.start_at, ctx.now) if occ else "normal",
                 starts_at=occ.start_at if occ else None, command_id=command, read=seen,
                 bundle=result_bundle(command) if command else None)


def commitment_removed(ctx: Ctx) -> Iterable[Notice]:
    """§ 10.4: Die Anonymisierung und das Löschen des App-Kontos entfernen künftige Zusagen; die
    Verantwortlichen des Termins erfahren es, ohne Namen (die Person ist dann nicht mehr sichtbar). Absagen
    ändern an der Planung nichts."""
    p = ctx.payload
    if p.get("source") not in ("anonymized", "app_deletion") or p.get("previous") not in ("going", "maybe", "waitlist"):
        return
    occ = occurrence_info(ctx.conn, ctx.aggregate_id)
    if occ is None or occ.cancelled_at is not None:
        return
    who = ctx.conn.execute(text("""SELECT member_id FROM event_responsible WHERE event_id = :e
                                   UNION SELECT member_id FROM occurrence_responsible WHERE occurrence_id = :o"""),
                           {"e": occ.event_id, "o": occ.id}).scalars().all()
    for m in sorted(who, key=str):
        loc = _loc(ctx, m)
        body = _L(loc, "notify.commitment_removed_body",
                  "{title}, {when}: Ein Mitglied hat die App verlassen und ist nicht mehr angemeldet (war „{status}“).",
                  title=occ.title, when=_when(occ.start_at, loc), status=_status(loc, p["previous"]))
        yield Notice(m, _L(loc, "notify.commitment_removed", "Zusage entfernt"), body, f"/events/{occ.id}",
                     starts_at=occ.start_at)


def _event_url(conn: Connection, event_id: UUID, now: datetime) -> str:
    """Ein Termin des Events für den Link: der nächste kommende, sonst der letzte."""
    row = conn.execute(
        text("""SELECT id FROM occurrence WHERE event_id = :e
                ORDER BY (start_at >= :n) DESC, CASE WHEN start_at >= :n THEN start_at END, start_at DESC LIMIT 1"""),
        {"e": event_id, "n": now}).first()
    return f"/events/{row[0]}" if row else "/"


def responsible_assigned(ctx: Ctx) -> Iterable[Notice]:
    p = ctx.payload
    if (p.get("via") or {}).get("kind") == "service":
        return  # sammelt `service_events.collect_responsible`, gemeldet wird `ResponsiblesBundled`
    if p.get("count", 1) > 1:
        member = _uuid(p["member_id"])
        loc = _loc(ctx, member)
        yield Notice(member, _L(loc, "notify.responsible", "Du bist als Verantwortliche:r eingetragen"),
                     _L(loc, "notify.responsible_many", "Bei {count} Terminen, über {name}", count=p["count"],
                        name=p["name"]), "/calendar")
        return
    if p.get("occurrence_id"):
        occ = occurrence_info(ctx.conn, _uuid(p["occurrence_id"]))
        if occ is None:
            return
        title, url, starts = occ.title, f"/events/{occ.id}", occ.start_at
    else:
        row = ctx.conn.execute(text("SELECT title FROM event WHERE id = :e AND deleted_at IS NULL"),
                               {"e": _uuid(p["event_id"])}).first()
        if row is None:
            return
        title, url, starts = row[0], _event_url(ctx.conn, _uuid(p["event_id"]), ctx.now), None
    member = _uuid(p["member_id"])
    loc = _loc(ctx, member)
    yield Notice(member, _L(loc, "notify.responsible", "Du bist als Verantwortliche:r eingetragen"), title, url,
                 starts_at=starts)


def event_audience(conn: Connection, event_id: UUID) -> set[UUID]:
    """Wer das Event sehen darf (wie `cf_visible_event_base_ids`), nur aktive Mitglieder."""
    rows = conn.execute(text("""
        SELECT m.id FROM member m JOIN event e ON e.id = :e WHERE m.status = 'active' AND (
          e.visibility = 'club'
          OR (e.visibility = 'rudel' AND EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm
                                                  ON rm.rudel_id = er.rudel_id
                                                 WHERE er.event_id = e.id AND rm.member_id = m.id))
          OR (e.visibility = 'private' AND EXISTS (SELECT 1 FROM event_invitee ei
                                                    WHERE ei.event_id = e.id AND ei.member_id = m.id))
          OR EXISTS (SELECT 1 FROM event_responsible r WHERE r.event_id = e.id AND r.member_id = m.id)
          OR e.created_by = m.id)"""), {"e": event_id})
    return {r[0] for r in rows}


def event_created(ctx: Ctx) -> Iterable[Notice]:
    """Neuer Termin im Rudel (Einzeltermin oder neue Serie): Mitglieder der Ziel-Rudel bzw. des Vereins."""
    ev = ctx.conn.execute(text("SELECT id, title, visibility FROM event WHERE id = :e AND deleted_at IS NULL"),
                          {"e": ctx.aggregate_id}).one_or_none()
    first = ctx.conn.execute(text("SELECT id, start_at FROM occurrence WHERE event_id = :e ORDER BY start_at LIMIT 1"),
                             {"e": ctx.aggregate_id}).one_or_none()
    if ev is None or first is None or ev.visibility == "private" or ctx.payload.get("quiet"):
        return
    series = ctx.payload.get("occurrences", 1) > 1
    targets = []
    if ev.visibility == "rudel":
        targets = ctx.conn.execute(text("""SELECT r.id, r.name, r.visibility = 'private' AS private
                                           FROM event_rudel er JOIN rudel r ON r.id = er.rudel_id
                                           WHERE er.event_id = :e ORDER BY r.name"""), {"e": ev.id}).all()
    mine: dict[UUID, set[UUID]] = {}
    if any(t.private for t in targets):
        for r in ctx.conn.execute(text("SELECT member_id, rudel_id FROM rudel_membership WHERE rudel_id = ANY(:r)"),
                                  {"r": [t.id for t in targets if t.private]}):
            mine.setdefault(r.member_id, set()).add(r.rudel_id)
    for m in sorted(event_audience(ctx.conn, ev.id), key=str):
        # Namen privater Ziel-Gruppen nur für deren Mitglieder (CLAUDE.md: IDs ja, Namen nicht)
        names = [t.name for t in targets if not t.private or t.id in mine.get(m, set())]
        where = f" · {', '.join(names)}" if names else ""
        loc = _loc(ctx, m)
        when = _when(first.start_at, loc)
        if series:
            title = _L(loc, "notify.new_series", "Neue Terminserie")
            body = _L(loc, "notify.new_series_body", "{title}, ab {when}{where}",
                      title=ev.title, when=when, where=where)
        else:
            title = _L(loc, "notify.new_event", "Neuer Termin")
            body = _L(loc, "notify.new_event_body", "{title}, {when}{where}", title=ev.title, when=when, where=where)
        yield Notice(m, title, body, f"/events/{first.id}", starts_at=first.start_at)


def helpers_missing(ctx: Ctx) -> Iterable[Notice]:
    """Helferplan: Es fehlt noch jemand. An die ganze Gruppe; das Ereignis entsteht nur, solange es so ist."""
    o = ctx.conn.execute(text("""SELECT o.id, coalesce(o.title_override, e.title) AS title, o.start_at
                                 FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
                                 WHERE e.id = :e AND o.cancelled_at IS NULL ORDER BY o.start_at LIMIT 1"""),
                         {"e": ctx.aggregate_id}).one_or_none()
    if o is None:
        return
    n = ctx.payload["missing"]
    for m in sorted(event_audience(ctx.conn, ctx.aggregate_id), key=str):
        loc = _loc(ctx, m)
        title = _L(loc, "notify.helpers_missing_one", "Eine Person fehlt noch: {title}", title=o.title) if n == 1 else \
            _L(loc, "notify.helpers_missing", "{count} Personen fehlen noch: {title}", count=n, title=o.title)
        yield Notice(m, title, _when(o.start_at, loc), f"/events/{o.id}", starts_at=o.start_at)


def series_new_occurrence(ctx: Ctx) -> Iterable[Notice]:
    """F-NOT-02 AK4: wer „über neue Termine dieser Serie benachrichtigen“ gewählt hat."""
    p = ctx.payload
    event_id = _uuid(p["event_id"])
    ev = ctx.conn.execute(text("SELECT title FROM event WHERE id = :e AND deleted_at IS NULL"),
                          {"e": event_id}).one_or_none()
    if ev is None:
        return
    subscribers = {r[0] for r in ctx.conn.execute(
        text("SELECT member_id FROM event_notification_pref WHERE event_id = :e AND notify_new_occurrences"),
        {"e": event_id})}
    start = datetime.fromisoformat(p["first_start"]).astimezone(UTC)
    n = p["count"]
    for m in sorted(subscribers & event_audience(ctx.conn, event_id), key=str):
        loc = _loc(ctx, m)
        when = _when(start, loc)
        if n > 1:
            body = _L(loc, "notify.series_more", "{title}: {count} neue Termine, nächster {when}",
                      title=ev.title, count=n, when=when)
        else:
            body = _L(loc, "notify.series_next", "{title}, {when}", title=ev.title, when=when)
        yield Notice(m, _L(loc, "notify.series_new", "Neuer Termin in deiner Serie"), body,
                     f"/events/{p['first_occurrence_id']}", starts_at=start)


# ---------------------------------------------------------------- Unterhaltungen


def _chat(ctx: Ctx) -> dict[str, list[Notice]]:
    """Alles zu einer Nachricht in einem Durchgang: Erwähnung/Antwort, Direktnachricht, abonnierte Unterhaltung.

    Stufe je Person (`conversation_participant.notify_level`, F-NOT-02 AK2, F-CHAT-03 AK4): Erwähnungen und Antworten
    kommen immer, auch bei „Stumm“; alles andere nur bei „Alles“. Ohne eigene Wahl gilt der Standard der Art:
    Kanal nur Erwähnungen, Thema alles für die, die es angelegt oder darin geschrieben haben, Event-Chat alles bei
    Zusage „dabei“, Direktnachricht und Fahrt-Chat alles."""
    if "chat" in ctx.cache:
        return ctx.cache["chat"]
    out: dict[str, list[Notice]] = {"mention": [], "direct_message": [], "chat_message": []}
    ctx.cache["chat"] = out
    conn = ctx.conn
    msg = conn.execute(
        text("""SELECT m.id, m.body, m.mention_ids, m.deleted_at, m.reply_to_id, m.author_id, m.system_type,
                       m.participant_ids, c.id AS conv, c.kind, c.subject, c.created_by, o.id AS occurrence_id,
                       c.message_ttl IS NOT NULL AS ttl, coalesce(a.display_name, m.source_name) AS author,
                       m.source_plugin_id, r.name AS rudel_name, coalesce(o.title_override, e.title) AS event_title,
                       c.news_post_id, np.title AS news_title, np.author_id AS news_author
                FROM message m JOIN conversation c ON c.id = m.conversation_id
                LEFT JOIN member a ON a.id = m.author_id
                LEFT JOIN rudel r ON r.id = c.rudel_id
                LEFT JOIN ride rd ON rd.id = c.ride_id
                LEFT JOIN occurrence o ON o.id = coalesce(c.occurrence_id, rd.occurrence_id)
                LEFT JOIN event e ON e.id = o.event_id
                LEFT JOIN news_post np ON np.id = c.news_post_id
                WHERE m.id = :m"""), {"m": _uuid(ctx.payload["message_id"])}).one_or_none()
    if msg is None or msg.deleted_at is not None or msg.system_type is not None:
        return out
    blocked = {r[0] for r in conn.execute(
        text("SELECT member_id FROM member_block WHERE blocked_member_id = :a"), {"a": msg.author_id})}
    readers = {r[0] for r in conn.execute(text("SELECT cf_conversation_readers(:c)"), {"c": msg.conv})}
    if msg.kind in ("dm", "ride"):  # wer erst nach der Nachricht dazukam, sieht sie nicht (wie die RLS)
        readers &= {UUID(str(m)) for m in msg.participant_ids}
    readers -= {msg.author_id} | blocked
    if msg.source_plugin_id is not None:
        readers -= set(conn.execute(text("SELECT member_id FROM plugin_mute WHERE plugin_id = :p"),
                                    {"p": msg.source_plugin_id}).scalars())
    mentioned = readers if "*" in msg.mention_ids else {UUID(x) for x in msg.mention_ids if x != "*"} & readers
    replied = None
    if msg.reply_to_id is not None:
        replied = conn.execute(text("SELECT author_id FROM message WHERE id = :m"), {"m": msg.reply_to_id}).scalar()
    # Kommentare zu Neuigkeiten stehen auf der Seite der Neuigkeit
    url = f"/news/{msg.news_post_id}" if msg.kind == "news" else f"/chats/{msg.conv}"
    common = {"message_id": msg.id, "conversation_id": msg.conv, "no_preview": msg.ttl}
    plain = to_plain(msg.body, chat=True)  # einmal je Nachricht, nicht je Person

    def label_for(loc: str):
        if msg.kind == "ride":
            return _L(loc, "notify.ride_to", "Fahrt zu {title}", title=msg.event_title)
        if msg.kind == "topic":
            return msg.subject
        base = msg.event_title or msg.news_title or msg.rudel_name
        return base or _L(loc, "notify.chat", "Chat")

    def bundle_for(loc: str, label) -> dict:
        if msg.kind == "dm":
            title = _L(loc, "notify.bundle_dm", "{n} neue Nachrichten von {author}", author=msg.author)
        else:
            title = _L(loc, "notify.bundle_chat", "{n} neue Nachrichten in {label}", label=label)
        return {"bundle_title": title}

    for m in sorted(mentioned | ({replied} & readers if replied else set()), key=str):
        loc = _loc(ctx, m)
        if m in mentioned:
            title = _L(loc, "notify.mentioned", "{author} hat dich erwähnt", author=msg.author)
        else:
            title = _L(loc, "notify.replied", "{author} hat dir geantwortet", author=msg.author)
        label = label_for(loc)
        out["mention"].append(Notice(m, title, _message_snippet(conn, msg.id, plain, loc), url,
                                     tag=str(msg.conv), details={"reply": m not in mentioned},
                                     **bundle_for(loc, label), **common))
    others = readers - mentioned - ({replied} if replied else set())
    if not others:
        return out
    explicit = dict(conn.execute(
        text("""SELECT member_id, notify_level FROM conversation_participant
                WHERE conversation_id = :c AND notify_level IS NOT NULL"""), {"c": msg.conv}).all())
    default_all: set[UUID] = set()
    if msg.kind in ("dm", "ride"):
        default_all = others
    elif msg.kind == "topic":
        default_all = {msg.created_by} | {r[0] for r in conn.execute(
            text("SELECT DISTINCT author_id FROM message WHERE conversation_id = :c AND system_type IS NULL"),
            {"c": msg.conv})}
    elif msg.kind == "event":
        default_all = {r[0] for r in conn.execute(
            text("SELECT member_id FROM commitment WHERE occurrence_id = :o AND status = 'going'"),
            {"o": msg.occurrence_id})}
    elif msg.kind == "news":  # F-CHAT-01: abonniert, wer kommentiert hat; die verfassende Person immer
        default_all = {msg.news_author} | {r[0] for r in conn.execute(
            text("SELECT DISTINCT author_id FROM message WHERE conversation_id = :c AND system_type IS NULL"),
            {"c": msg.conv})}
    for m in sorted(others, key=str):
        if (explicit.get(m) or ("all" if m in default_all else "mentions")) != "all":
            continue
        loc = _loc(ctx, m)
        label = label_for(loc)
        snippet = _message_snippet(conn, msg.id, plain, loc)
        bundled = bundle_for(loc, label)
        if msg.kind == "dm":
            if msg.subject:
                title = _L(loc, "notify.dm_in", "Neue Nachricht von {author} in {subject}",
                           author=msg.author, subject=msg.subject)
            else:
                title = _L(loc, "notify.dm", "Neue Nachricht von {author}", author=msg.author)
            out["direct_message"].append(Notice(m, title, snippet, url, tag=str(msg.conv), **bundled, **common))
        else:
            out["chat_message"].append(Notice(
                m, _L(loc, "notify.chat_in", "{author} in {label}", author=msg.author, label=label), snippet, url,
                tag=str(msg.conv), **bundled, **common))
    return out


def mention(ctx: Ctx) -> Iterable[Notice]:
    return _chat(ctx)["mention"]


def direct_message(ctx: Ctx) -> Iterable[Notice]:
    return _chat(ctx)["direct_message"]


def chat_message(ctx: Ctx) -> Iterable[Notice]:
    return _chat(ctx)["chat_message"]


def reaction(ctx: Ctx) -> Iterable[Notice]:
    """Reaktion auf meine Nachricht: ein gebündelter Glocken-Eintrag je Nachricht („Ada und 2 weitere haben reagiert“).
    Text und Zahl kommen aus `message_reaction`, nicht aus einem Zähler: erneutes Abspielen ändert nichts."""
    msg = ctx.conn.execute(
        text("""SELECT m.id, m.author_id, m.conversation_id, m.body, m.deleted_at,
                       c.message_ttl IS NOT NULL OR m.expires_at IS NOT NULL AS ttl
                FROM message m JOIN conversation c ON c.id = m.conversation_id WHERE m.id = :m"""),
        {"m": ctx.aggregate_id}).one_or_none()
    if msg is None or msg.deleted_at is not None or msg.author_id is None:
        return
    # Wer dort nicht mehr mitliest, erfährt auch nicht, wer heute dabei ist
    if not ctx.conn.execute(text("SELECT :a IN (SELECT cf_conversation_readers(:c))"),
                            {"a": msg.author_id, "c": msg.conversation_id}).scalar():
        return
    names = ctx.conn.execute(
        text("""SELECT m.display_name FROM message_reaction r JOIN member m ON m.id = r.member_id
                WHERE r.message_id = :m AND r.member_id <> :a AND m.status = 'active'
                GROUP BY m.id ORDER BY min(r.created_at), m.display_name"""), {"m": msg.id, "a": msg.author_id}
    ).scalars().all()
    if not names:
        return
    loc = _loc(ctx, msg.author_id)
    if len(names) == 1:
        title = _L(loc, "notify.reacted", "{name} hat reagiert", name=names[0])
    elif len(names) == 2:
        title = _L(loc, "notify.reacted_two", "{a} und {b} haben reagiert", a=names[0], b=names[1])
    else:
        title = _L(loc, "notify.reacted_more", "{name} und {count} weitere haben reagiert",
                   name=names[0], count=len(names) - 1)
    yield Notice(msg.author_id, title, _message_snippet(ctx.conn, msg.id, to_plain(msg.body, chat=True), loc),
                 f"/chats/{msg.conversation_id}", priority="low",
                 message_id=msg.id, bundle=f"reaction/{msg.id}", no_preview=msg.ttl)


# ---------------------------------------------------------------- Mitfahrten (F-RIDE)


def ride_info(conn: Connection, ride_id: UUID):
    return conn.execute(
        text("""SELECT r.id, r.occurrence_id, r.driver_id, r.depart_at, r.meeting_point, r.seats, r.status,
                       r.cancel_reason, d.display_name AS driver, o.start_at, o.cancelled_at,
                       coalesce(o.title_override, e.title) AS title,
                       r.taken
                FROM ride r JOIN member d ON d.id = r.driver_id JOIN occurrence o ON o.id = r.occurrence_id
                JOIN event e ON e.id = o.event_id WHERE r.id = :r"""), {"r": ride_id}).one_or_none()


def ride_passengers(conn: Connection, ride_id: UUID) -> list[UUID]:
    return list(conn.execute(text("SELECT member_id FROM ride_passenger WHERE ride_id = :r ORDER BY member_id"),
                             {"r": ride_id}).scalars())


def _free(r, locale: str | None = None) -> str:
    free = r.seats - r.taken
    if free <= 0:
        return _L(locale, "notify.full", "voll")
    if free == 1:
        return _L(locale, "notify.one_seat", "1 Platz frei")
    return _L(locale, "notify.seats_free", "{count} Plätze frei", count=free)


def _name(conn: Connection, member_id) -> str:
    return conn.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": _uuid(member_id)}).scalar() or ""


def carpool_new(ctx: Ctx) -> Iterable[Notice]:
    """Neue Mitfahrt zu meinem Termin: Zusage „dabei“, ohne selbst zu fahren oder schon mitzufahren. Wer die Person,
    die fährt, blockiert hat, bekommt nichts (wie bei Nachrichten, F-CHAT-06)."""
    r = ride_info(ctx.conn, ctx.aggregate_id)
    if r is None or r.status != "active" or r.cancelled_at is not None or r.start_at < ctx.now:
        return
    rows = ctx.conn.execute(
        text("""SELECT c.member_id FROM commitment c WHERE c.occurrence_id = :o AND c.status = 'going'
                AND NOT EXISTS (SELECT 1 FROM ride x LEFT JOIN ride_passenger p ON p.ride_id = x.id
                                WHERE x.occurrence_id = :o AND x.status = 'active'
                                  AND c.member_id IN (x.driver_id, p.member_id))
                  AND NOT EXISTS (SELECT 1 FROM member_block b WHERE b.member_id = c.member_id
                                    AND b.blocked_member_id = :d)
                ORDER BY c.member_id"""), {"o": r.occurrence_id, "d": r.driver_id}).scalars()
    for m in rows:
        loc = _loc(ctx, m)
        body = _L(loc, "notify.ride_new_body", "{title}: {driver} fährt {when} ab {point}, {free}",
                  title=r.title, driver=r.driver, when=_when(r.depart_at, loc), point=r.meeting_point,
                  free=_free(r, loc))
        yield Notice(m, _L(loc, "notify.ride_new", "Neue Mitfahrt"), body, f"/events/{r.occurrence_id}",
                     starts_at=r.start_at)


def carpool_joined(ctx: Ctx) -> Iterable[Notice]:
    """Jemand fährt bei mir mit / steigt aus: an die Person, die fährt, außer sie hat die andere blockiert."""
    r = ride_info(ctx.conn, ctx.aggregate_id)
    if r is None or r.status == "cancelled":
        return
    if ctx.conn.execute(text("SELECT 1 FROM member_block WHERE member_id = :d AND blocked_member_id = :m"),
                        {"d": r.driver_id, "m": _uuid(ctx.payload["member_id"])}).first():
        return
    who = _name(ctx.conn, ctx.payload["member_id"])
    loc = _loc(ctx, r.driver_id)
    if ctx.ev.type == "RidePassengerJoined":
        title = _L(loc, "notify.ride_joined", "{who} fährt bei dir mit", who=who)
    else:
        title = _L(loc, "notify.ride_left", "{who} steigt aus", who=who)
    body = _L(loc, "notify.ride_free_body", "{title}, {when}: {free}",
              title=r.title, when=_when(r.start_at, loc), free=_free(r, loc))
    yield Notice(r.driver_id, title, body, f"/events/{r.occurrence_id}", starts_at=r.start_at)


def carpool_changed(ctx: Ctx) -> Iterable[Notice]:
    """Fahrt geändert (Abfahrt, Treffpunkt, Plätze, Notiz): an die Mitfahrenden."""
    r = ride_info(ctx.conn, ctx.aggregate_id)
    if r is None or r.status != "active":
        return
    for m in ride_passengers(ctx.conn, r.id):
        loc = _loc(ctx, m)
        body = _L(loc, "notify.ride_changed_body", "{title}: {driver} fährt {when} ab {point}",
                  title=r.title, driver=r.driver, when=_when(r.depart_at, loc), point=r.meeting_point)
        yield Notice(m, _L(loc, "notify.ride_changed", "Fahrt geändert"), body, f"/events/{r.occurrence_id}",
                     starts_at=r.start_at)


def carpool_cancelled(ctx: Ctx) -> Iterable[Notice]:
    """Fahrt abgesagt (an die Mitfahrenden) bzw. „ich wurde entfernt“ (an die Person). Priorität hoch, wenn die Abfahrt
    in weniger als 12 Stunden ist."""
    r = ride_info(ctx.conn, ctx.aggregate_id)
    if r is None:
        return
    prio, url = urgent(r.depart_at, ctx.now), f"/events/{r.occurrence_id}"
    if ctx.ev.type == "RidePassengerRemoved":
        member = _uuid(ctx.payload["member_id"])
        loc = _loc(ctx, member)
        body = _L(loc, "notify.ride_removed_body",
                  "{driver} hat dich aus der Fahrt zu {title} ({when}) genommen.",
                  driver=r.driver, title=r.title, when=_when(r.start_at, loc))
        yield Notice(member, _L(loc, "notify.ride_removed", "Du fährst nicht mehr mit"), body, url,
                     priority=prio, starts_at=r.start_at)
        return
    reason = ctx.payload.get("reason")
    for m in ride_passengers(ctx.conn, r.id):
        loc = _loc(ctx, m)
        body = _L(loc, "notify.ride_cancelled_body", "{title}, {when}: {driver} fährt nicht",
                  title=r.title, when=_when(r.start_at, loc), driver=r.driver)
        if reason:
            body += f" – {reason}"
        yield Notice(m, _L(loc, "notify.ride_cancelled", "Fahrt abgesagt"), body, url, priority=prio,
                     starts_at=r.start_at)


# ---------------------------------------------------------------- Rudel


def _rudel(ctx: Ctx):
    return ctx.conn.execute(text("SELECT name FROM rudel WHERE id = :id"), {"id": ctx.aggregate_id}).one_or_none()


def rudel_join_request(ctx: Ctx) -> Iterable[Notice]:
    rudel = _rudel(ctx)
    if rudel is None:
        return
    who = ctx.conn.execute(text("SELECT display_name FROM member WHERE id = :id"),
                           {"id": _uuid(ctx.payload["member_id"])}).scalar_one()
    admins = ctx.conn.execute(text("SELECT member_id FROM rudel_membership WHERE rudel_id = :r AND role = 'admin'"),
                              {"r": ctx.aggregate_id}).scalars().all()
    for admin in sorted(admins, key=str):
        loc = _loc(ctx, admin)
        group = _group(loc).the["dat"]
        yield Notice(admin, _L(loc, "notify.join_request", "Neue Beitrittsanfrage"),
                     _L(loc, "notify.join_request_body", "{who} möchte {group} {name} beitreten.",
                        who=who, group=group, name=rudel.name),
                     f"/groups/{ctx.aggregate_id}")


def rudel_join_decided(ctx: Ctx) -> Iterable[Notice]:
    """Beitritt bestätigt/abgelehnt und „ins Rudel/in die Gruppe geholt“ (nur, wenn es nicht die Person selbst war)."""
    rudel, p, url = _rudel(ctx), ctx.payload, f"/groups/{ctx.aggregate_id}"
    if rudel is None:
        return
    member = _uuid(p["member_id"])
    if ctx.ev.type == "RudelJoinDecided":
        loc = _loc(ctx, member)
        ok = p["approved"]
        if ok:
            title = _L(loc, "notify.join_ok", "Beitritt bestätigt")
            body = _L(loc, "notify.now_member", "{name}: Du bist jetzt Mitglied.", name=rudel.name)
        else:
            title = _L(loc, "notify.join_no", "Beitrittsanfrage abgelehnt")
            body = _L(loc, "notify.join_declined_body", "{name}: Deine Anfrage wurde abgelehnt.", name=rudel.name)
        yield Notice(member, title, body, url)
    elif str(p["member_id"]) != str(p["added_by"]):
        loc = _loc(ctx, member)
        yield Notice(member, _L(loc, "notify.added", "Du wurdest {into} geholt", into=_group(loc).into),
                     _L(loc, "notify.now_member", "{name}: Du bist jetzt Mitglied.", name=rudel.name), url)


# ---------------------------------------------------------------- Umfragen


def poll_new(ctx: Ctx) -> Iterable[Notice]:
    """Neue Umfrage (F-POLL, SPEC.md § 5): dieselben Personen wie bei einer neuen Nachricht in der Unterhaltung
    (Stufe „Alles“ bzw. Standard der Art), aber eigene Regel. Die Umfrage ist eine Nachricht ohne Erwähnungen."""
    out = _chat(ctx)
    if not out["chat_message"] and not out["direct_message"]:
        return
    author = ctx.conn.execute(text("SELECT display_name FROM member WHERE id = :a"), {"a": ctx.actor_id}).scalar()
    for n in out["chat_message"] + out["direct_message"]:
        loc = _loc(ctx, n.member_id)
        yield replace(n, title=_L(loc, "notify.poll_started", "{author} hat eine Umfrage gestartet", author=author),
                      bundle_title=None)


# ---------------------------------------------------------------- Moderation (F-CHAT-08)


def _club_admins(conn: Connection) -> list[UUID]:
    return conn.execute(text("SELECT id FROM member WHERE is_club_admin AND status = 'active' ORDER BY id")
                        ).scalars().all()


def _report_text(conn: Connection, p: dict, locale: str | None = None) -> str:
    """Grund und Bereich, nie der gemeldete Inhalt (Mail und Push verlassen den Server)."""
    where = _L(locale, "notify.clubwide", "vereinsweit")
    if p.get("rudel_id"):
        name = conn.execute(text("SELECT name FROM rudel WHERE id = :r"), {"r": _uuid(p["rudel_id"])}).scalar()
        if name:
            where = _L(locale, "notify.group_named", "{group} {name}", group=_group(locale).one, name=name)
    code = p.get("reason")
    german = REASON_LABEL.get(code, "Meldung")
    key = f"notify.reason_{code}" if code in REASON_LABEL else "notify.reason_default"
    reason = _L(locale, key, german)
    return _L(locale, "notify.report_line", "{reason} · {where}", reason=reason, where=where)


def report_new(ctx: Ctx) -> Iterable[Notice]:
    """AK4: die Rudel-Admins des Rudels bzw. die Vereins-Admins; nie die gemeldete Person selbst."""
    p = ctx.payload
    if p.get("scope") == "rudel" and p.get("rudel_id"):
        to = ctx.conn.execute(text("""SELECT member_id FROM rudel_membership WHERE rudel_id = :r AND role = 'admin'
                                      ORDER BY member_id"""), {"r": _uuid(p["rudel_id"])}).scalars().all()
    else:
        to = _club_admins(ctx.conn)
    author = str(p.get("target_author_id"))
    for m in to:
        if str(m) != author:
            loc = _loc(ctx, m)
            yield Notice(m, _L(loc, "notify.report_new", "Neue Meldung"), _report_text(ctx.conn, p, loc),
                         f"/reports/{ctx.aggregate_id}")


def report_escalated(ctx: Ctx) -> Iterable[Notice]:
    """AK4: nach 24 h noch offen, zusätzlich an die Vereins-Admins."""
    author = ctx.conn.execute(text("SELECT target_author_id FROM report WHERE id = :r"),
                              {"r": ctx.aggregate_id}).scalar()
    for m in _club_admins(ctx.conn):
        if m != author:
            loc = _loc(ctx, m)
            yield Notice(m, _L(loc, "notify.report_open", "Meldung seit 24 Stunden offen"),
                         _report_text(ctx.conn, ctx.payload, loc), f"/reports/{ctx.aggregate_id}")


def image_pending(ctx: Ctx) -> Iterable[Notice]:
    """Bild oder Video wartet auf Freigabe: an alle, die es prüfen, ein Eintrag je Nachricht, Neuigkeit, Termin oder
    Profil. Ist schon entschieden, gibt es nichts mehr zu melden."""
    img = ctx.conn.execute(text("""SELECT a.kind, a.created_by, m.display_name AS author, s.scope, s.rudel_id
                                   FROM attachment a JOIN member m ON m.id = a.created_by
                                   CROSS JOIN LATERAL cf_image_scope(a.id) s
                                   WHERE a.id = :a AND a.review_state = 'pending'"""),
                           {"a": ctx.aggregate_id}).one_or_none()
    if img is None:
        return
    to = set(_club_admins(ctx.conn))
    if img.scope == "rudel":
        to = set(ctx.conn.execute(text("SELECT member_id FROM rudel_membership WHERE rudel_id = :r AND role = 'admin'"),
                                  {"r": img.rudel_id}).scalars())
    url = f"/groups/{img.rudel_id}" if img.scope == "rudel" else "/admin/reports"
    for m in sorted(to - {img.created_by}, key=str):
        loc = _loc(ctx, m)
        title = (_L(loc, "notify.video_pending", "Video wartet auf Freigabe") if img.kind == "video"
                 else _L(loc, "notify.image_pending", "Bild wartet auf Freigabe"))
        yield Notice(m, title,
                     _L(loc, "notify.image_pending_by", "von {author}", author=img.author), url,
                     bundle=f"image_pending/{ctx.payload['owner_type']}/{ctx.payload['owner_id']}")


def report_result(ctx: Ctx) -> Iterable[Notice]:
    """AK7: das Ergebnis an die meldende Person, ohne Details zu Maßnahmen gegen andere."""
    p = ctx.payload
    member = _uuid(p["reporter_id"])
    loc = _loc(ctx, member)
    german = OUTCOME_TEXT.get(p["outcome"], "")
    key = f"notify.outcome_{p['outcome']}" if p["outcome"] in OUTCOME_TEXT else "notify.report_result"
    outcome = _L(loc, key, german) if german else german
    yield Notice(member, _L(loc, "notify.report_result", "Ergebnis deiner Meldung"), outcome,
                 f"/profile/reports?id={ctx.aggregate_id}", priority="low")


def moderation_action(ctx: Ctx) -> Iterable[Notice]:
    """AK6: Moderation betrifft mich – entfernter Inhalt, Verwarnung, Schreibsperre oder App-Sperre mit Grund. Nach
    einer App-Sperre verwirft die Zustellung Push und Mail (delivery._precheck); nur die Mail über die Sperre selbst
    (`APP_BLOCKED_TAG`) geht noch hinaus."""
    p = ctx.payload
    if not p.get("member_id"):
        return
    member, reason = _uuid(p["member_id"]), p.get("reason") or ""
    loc = _loc(ctx, member)
    if ctx.ev.type == "ContentModerated":
        whats = {"member_profile": ("notify.what_profile", "Dein Profiltext"),
                 "news_post": ("notify.what_news", "Deine Neuigkeit"),
                 "attachment": ("notify.what_attachment", "Dein Anhang")}
        key, german = whats.get(p.get("target_type"), ("notify.what_post", "Dein Beitrag"))
        what = _L(loc, key, german)
        url = f"/chats/{p['conversation_id']}" if p.get("conversation_id") else "/profile"
        if p.get("target_type") == "news_post":
            url = f"/news/{ctx.aggregate_id}"  # bleibt ein Entwurf der verfassenden Person
        yield Notice(member, _L(loc, "notify.mod_removed", "Von der Moderation entfernt"),
                     _L(loc, "notify.mod_removed_body", "{what} wurde entfernt. Grund: {reason}",
                        what=what, reason=reason), url)
    elif p.get("kind") == "warning":
        yield Notice(member, _L(loc, "notify.warning", "Verwarnung von {club}", club=settings.club_name),
                     _L(loc, "notify.reason_line", "Grund: {reason}", reason=reason), "/profile/rules")
    elif p.get("kind") == "mute":
        where = _L(loc, "notify.in_club", "im Verein")
        if p.get("rudel_id"):
            name = ctx.conn.execute(text("SELECT name FROM rudel WHERE id = :r"), {"r": _uuid(p["rudel_id"])}).scalar()
            where = _L(loc, "notify.in_group", "in {group} {name}", group=_group(loc).the["dat"], name=name)
        until = datetime.fromisoformat(str(p["until"]))
        yield Notice(member, _L(loc, "notify.mute", "Schreibsperre"),
                     _L(loc, "notify.mute_body", "Du kannst bis {when} {where} nicht schreiben. Grund: {reason}",
                        when=_when(until, loc), where=where, reason=reason), "/profile/rules")
    elif p.get("kind") == "block":
        contact = ctx.conn.execute(text("SELECT contact FROM club_rules")).scalar()
        if contact:
            ask = _L(loc, "notify.blocked_ask", " Fragen an: {contact}", contact=contact)
        else:
            ask = _L(loc, "notify.blocked_ask_club", " Bei Fragen wende dich an den Verein.")
        yield Notice(member, _L(loc, "notify.blocked_title", "App-Zugang bei {club} gesperrt", club=settings.club_name),
                     _L(loc, "notify.blocked_body", "Dein Zugang zur App ist gesperrt (Grund: {reason}).{ask}",
                        reason=reason, ask=ask),
                     "/profile/rules", tag=APP_BLOCKED_TAG)



# ---------------------------------------------------------------- Neuigkeiten


def _news(ctx: Ctx):
    """Die veröffentlichte Neuigkeit, ihre Zielgruppe (ohne verfassende Person, das macht `deliver`) und der Text als
    Klartext, einmal je Neuigkeit (nicht je Person)."""
    if "news" in ctx.cache:
        return ctx.cache["news"]
    post = ctx.conn.execute(
        text("""SELECT p.id, p.title, p.body, p.audience, p.important, p.published, m.display_name AS author
                FROM news_post p JOIN member m ON m.id = p.author_id WHERE p.id = :n"""),
        {"n": ctx.aggregate_id}).one_or_none()
    members: list[UUID] = []
    if post is not None and post.published:
        rudel = ctx.conn.execute(text("SELECT rudel_id FROM news_post_rudel WHERE news_post_id = :n"),
                                 {"n": post.id}).scalars().all()
        members = sorted(ctx.conn.execute(text("SELECT cf_news_audience(:a, CAST(:r AS uuid[]))"),
                                          {"a": post.audience, "r": list(rudel)}).scalars(), key=str)
    ctx.cache["news"] = (post, members, to_plain(post.body) if post is not None else "")
    return ctx.cache["news"]


def news_new(ctx: Ctx) -> Iterable[Notice]:
    post, members, plain = _news(ctx)
    if post is None or post.important:
        return
    snippet = _snippet(plain)
    # Blockierte Person: keine Benachrichtigung, die App klappt die Neuigkeit zu. „Wichtig“ (`news_important`) kommt
    # trotzdem an, es ist eine Mitteilung des Vereins und nicht der Person.
    blockers = set(ctx.conn.execute(text("""SELECT b.member_id FROM member_block b JOIN news_post n
                                              ON n.author_id = b.blocked_member_id WHERE n.id = :n"""),
                                    {"n": post.id}).scalars())
    for m in members:
        if m in blockers:
            continue
        loc = _loc(ctx, m)
        if snippet:
            body = _L(loc, "notify.news_snippet", "{author}: {snippet}", author=post.author, snippet=snippet)
        else:
            body = _L(loc, "notify.news_by", "von {author}", author=post.author)
        yield Notice(m, _L(loc, "notify.news", "Neuigkeit: {title}", title=post.title), body,
                     f"/news/{post.id}")


def news_important(ctx: Ctx) -> Iterable[Notice]:
    """„Wichtig“: Mail an alle in der Zielgruppe (die Regel erzwingt sie); der Text steht vollständig in der Mail,
    Glocke und Push bekommen den Anfang."""
    post, members, plain = _news(ctx)
    if post is None or not post.important:
        return
    for m in members:
        loc = _loc(ctx, m)
        yield Notice(m, _L(loc, "notify.important", "Wichtig: {title}", title=post.title), _snippet(plain) or None,
                     f"/news/{post.id}", mail_body=plain or None)


def news_not_published(ctx: Ctx) -> Iterable[Notice]:
    """Geplante Neuigkeit nicht veröffentlicht, weil das Recht inzwischen fehlt: an die verfassende Person."""
    title = ctx.conn.execute(text("SELECT title FROM news_post WHERE id = :n"), {"n": ctx.aggregate_id}).scalar()
    if title is not None:
        member = _uuid(ctx.payload["author_id"])
        loc = _loc(ctx, member)
        yield Notice(member, _L(loc, "notify.news_failed", "Neuigkeit nicht veröffentlicht: Berechtigung fehlt"),
                     _L(loc, "notify.news_draft", "„{title}“ ist wieder ein Entwurf.", title=title),
                     f"/news/{ctx.aggregate_id}")


# ---------------------------------------------------------------- Verein (F-ADM-10)


def maintenance_announced(ctx: Ctx) -> Iterable[Notice]:
    """Wartung angekündigt, geändert oder abgesagt: an alle aktiven Mitglieder, nur wenn beim Anlegen „alle
    benachrichtigen“ gewählt war. Ein Glocken-Eintrag je Fenster, Änderung und Absage aktualisieren ihn (G9)."""
    notify = ctx.payload.get("notify") if ctx.ev.type == "MaintenanceScheduled" else ctx.conn.execute(
        text("""SELECT (payload ->> 'notify')::boolean FROM domain_event
                WHERE aggregate_id = :id AND type = 'MaintenanceScheduled'"""), {"id": ctx.aggregate_id}).scalar()
    if not notify:
        return
    w = ctx.conn.execute(text("""SELECT starts_at, ends_at, message, cancelled_at FROM maintenance_window
                                 WHERE id = :id"""), {"id": ctx.aggregate_id}).one_or_none()
    cancelled = ctx.ev.type == "MaintenanceCancelled"
    if w is None or (w.cancelled_at is not None) != cancelled or w.ends_at < ctx.now:
        return
    start, end = w.starts_at.astimezone(TZ), w.ends_at.astimezone(TZ)
    titles = {"MaintenanceScheduled": ("notify.maint_scheduled", "Wartung angekündigt"),
              "MaintenanceUpdated": ("notify.maint_updated", "Wartung geändert"),
              "MaintenanceCancelled": ("notify.maint_cancelled", "Wartung abgesagt")}
    key, german = titles[ctx.ev.type]
    for m in ctx.conn.execute(text("SELECT id FROM member WHERE status = 'active' ORDER BY id")).scalars():
        loc = _loc(ctx, m)
        # gleicher Tag: nur die Uhrzeit; mehrtägig mit Datum
        if end.date() == start.date():
            clock = f"{end.hour:02d}:{end.minute:02d}"
            until = clock if loc == "en" else clock + " Uhr"
        else:
            until = _when(end, loc)
        body = _L(loc, "notify.maint_span", "{start} bis {until}", start=_when(start, loc), until=until)
        if w.message:
            body += f": {w.message}"
        yield Notice(m, _L(loc, key, german), body, "/", bundle=f"maintenance/{ctx.aggregate_id}")


# ---------------------------------------------------------------- Mitgliederquelle (F-ADM-03/04)


def sync_conflict(ctx: Ctx) -> Iterable[Notice]:
    """Abgleich mit Konflikten, abgebrochen (Löschschutz) oder gescheitert: an alle aktiven Vereins-Admins. Probeläufe
    melden nur, wenn sie scheitern; neue Konflikte nur einmal (beim ersten Auftreten)."""
    p = ctx.payload
    for m in ctx.conn.execute(text("""SELECT id FROM member WHERE status = 'active' AND is_club_admin
                                      ORDER BY id""")).scalars():
        loc = _loc(ctx, m)
        if ctx.ev.type == "MemberSyncFailed":
            if p.get("status") == "aborted":
                title = _L(loc, "notify.sync_aborted", "Abgleich abgebrochen: Löschschutz")
            elif p.get("dry_run"):
                title = _L(loc, "notify.sync_dry_fail", "Probelauf fehlgeschlagen")
            else:
                title = _L(loc, "notify.sync_fail", "Abgleich fehlgeschlagen")
            body = p.get("error") or None
        else:
            parts = []
            if p.get("new_conflicts"):
                n = p["new_conflicts"]
                parts.append(_L(loc, "notify.sync_conflicts", "{count} neue Konflikte", count=n))
            if p.get("provisioning_errors"):
                parts.append(_L(loc, "notify.sync_zitadel", "{count} Fehler bei der Anmeldung (Zitadel)",
                                count=p["provisioning_errors"]))
            title = _L(loc, "notify.sync_title", "Abgleich der Mitglieder: {parts}", parts=", ".join(parts))
            body = _L(loc, "notify.sync_body", "Bitte in der Verwaltung prüfen.")
        yield Notice(m, title, body, "/admin/member-source")


def integration_notice(ctx: Ctx) -> Iterable[Notice]:
    """Benachrichtigung einer Integration (`notify:send`, SPEC-plattform § 4.4) an den Verein oder Rudel, mit festem
    Absender „Integration <Name>“; Ziel nur innerhalb der App. Von einem Plugin nur an Personen mit Freigabe."""
    p = ctx.payload
    plugin = ctx.conn.execute(text("SELECT id FROM plugin WHERE account_id = :i"), {"i": ctx.aggregate_id}).scalar()
    to = ctx.conn.execute(text("""SELECT m FROM cf_news_audience(:a, CAST(:r AS uuid[])) m
                                  WHERE CAST(:p AS uuid) IS NULL OR (cf_may_use('plugin', :p, m) AND NOT EXISTS (
                                    SELECT 1 FROM plugin_mute x WHERE x.plugin_id = :p AND x.member_id = m))"""),
                          {"a": p["audience"], "r": p.get("rudel_ids") or [], "p": plugin}).scalars()
    for m in sorted(to, key=str):
        loc = _loc(ctx, m)
        yield Notice(m, _L(loc, "notify.integration", "Integration {name}: {title}", name=p["name"], title=p["title"]),
                     p.get("body"), p.get("url") or "/", plugin_id=plugin)


# Benachrichtigungen eines Plugins je Person am Tag, darüber still verworfen. Von der Seite und vom Dienst zählen
# getrennt, und wer die Seite benutzt, füllt allein nur die Hälfte: Sonst nähme eine Person einer Rolle alle weiteren
PLUGIN_PER_PERSON, PLUGIN_PER_SENDER = 10, 5


def plugin_message(ctx: Ctx) -> Iterable[Notice]:
    """Von einem Plugin an einzelne Personen oder an eine seiner Rollen (`PluginNotice`), aus dem Dienst oder von einer
    Seite. Absender im Titel ist immer das Plugin; wer die Seite benutzt hat, steht nirgends. Wer diese Person blockiert
    hat, bekommt nichts von ihr."""
    p, plugin = ctx.payload, ctx.aggregate_id
    if ctx.conn.execute(text("SELECT status FROM plugin WHERE id = :p"), {"p": plugin}).scalar() != "enabled":
        return
    if p.get("role"):
        to, found = f"role:{p['role']}", ctx.conn.execute(
            text("SELECT * FROM cf_plugin_role_members(:p, :r)"), {"p": plugin, "r": p["role"]}).scalars()
    else:
        to, found = p["to"], ctx.conn.execute(text("""
            SELECT m FROM unnest(CAST(:m AS uuid[])) m
            WHERE cf_may_use('plugin', :p, m) AND (:own OR cf_plugin_consent(:p, m, 'identity', false))"""),
            {"m": p["members"], "p": plugin, "own": p["to"] == "self"}).scalars()
    actor = getattr(ctx.ev, "actor_id", None)
    allowed = ctx.conn.execute(text("""
        SELECT m FROM unnest(CAST(:m AS uuid[])) m
        WHERE NOT EXISTS (SELECT 1 FROM plugin_mute x WHERE x.plugin_id = :p AND x.member_id = m)
          AND NOT EXISTS (SELECT 1 FROM member_block b WHERE b.member_id = m AND b.blocked_member_id = :a)
          AND (SELECT count(*) < :n AND (:own OR count(*) FILTER (WHERE s.member_id = :a) < :sender)
               FROM plugin_notice_to t LEFT JOIN plugin_notice s ON s.id = t.notice_id
               WHERE t.plugin_id = :p AND t.member_id = m AND t.event_id <> :e
                 AND t.created_at > now() - interval '1 day'
                 AND (s.member_id IS NULL) = (CAST(:a AS uuid) IS NULL))"""),
        {"m": list(found), "p": plugin, "a": actor, "e": ctx.ev.id, "n": PLUGIN_PER_PERSON,
         "sender": PLUGIN_PER_SENDER, "own": to == "self"}).scalars().all()
    if to != "self":
        allowed = [m for m in allowed if m != actor]
    if not allowed:
        return
    ctx.conn.execute(text("""INSERT INTO plugin_notice_to (event_id, member_id, plugin_id, notice_id)
                             SELECT :e, m, :p, (SELECT id FROM plugin_notice WHERE id = CAST(:n AS uuid))
                             FROM unnest(CAST(:m AS uuid[])) m ON CONFLICT DO NOTHING"""),
                     {"e": ctx.ev.id, "p": plugin, "m": allowed, "n": p.get("notice_id")})
    for m in sorted(allowed, key=str):
        loc = _loc(ctx, m)

        def own(v: dict | str | None, loc: str = loc) -> str | None:  # Vorlagen aus dem Manifest gibt es je Sprache
            return (v.get(loc) or v["de"]) if isinstance(v, dict) else v

        yield Notice(m, f"{own(p['name'])}: {own(p['title'])}", own(p.get("body")), p.get("url") or "/",
                     plugin_id=plugin, plugin_to=to)


def plugin_token_expiring(ctx: Ctx) -> Iterable[Notice]:
    """Der Dienst eines Plugins verliert in weniger als 30 Tagen den Zugang: an alle aktiven Vereins-Admins."""
    p = ctx.payload
    for m in ctx.conn.execute(text("""SELECT id FROM member WHERE status = 'active' AND is_club_admin
                                      ORDER BY id""")).scalars():
        loc = _loc(ctx, m)
        name = (p["name"].get("en") if loc == "en" else None) or p["name"]["de"]
        yield Notice(m, _L(loc, "notify.plugin_token", "Zugang des Plugins {name} läuft ab", name=name),
                     _L(loc, "notify.plugin_token_body", "Bitte bis {when} in der Verwaltung ein neues Token erzeugen.",
                        when=_when(datetime.fromisoformat(p["expires_at"]), loc)), "/admin/plugins")


def config_backup_failing(ctx: Ctx) -> Iterable[Notice]:
    """Die verschlüsselte Kopie der Einstellungen gelingt seit zwei Tagen nicht: an alle aktiven Vereins-Admins."""
    for m in ctx.conn.execute(text("""SELECT id FROM member WHERE status = 'active' AND is_club_admin
                                      ORDER BY id""")).scalars():
        loc = _loc(ctx, m)
        yield Notice(m, _L(loc, "notify.config_backup", "Kopie der Einstellungen gelingt nicht"),
                     _L(loc, "notify.config_backup_body", "Seit {when} kam keine Kopie an. Der Grund steht in der "
                        "Verwaltung unter Änderungsverlauf.",
                        when=_when(datetime.fromisoformat(ctx.payload["since"]), loc)), "/admin/config-history")


def plugin_review(ctx: Ctx) -> Iterable[Notice]:
    """Wer Plugins nur betreut, hat eine Fassung hochgeladen, die neu ist oder mehr darf: an alle, die freigeben."""
    p = ctx.payload
    for m in ctx.conn.execute(text("""SELECT id FROM member WHERE status = 'active' AND is_club_admin
                                      ORDER BY id""")).scalars():
        loc = _loc(ctx, m)
        name = (p["name"].get("en") if loc == "en" else None) or p["name"]["de"]
        yield Notice(m, _L(loc, "notify.plugin_review", "Plugin {name} wartet auf Freigabe", name=name),
                     _L(loc, "notify.plugin_review_body", "Bitte Fassung {version} in der Verwaltung ansehen.",
                        version=p["version"]), "/admin/plugins")


def plugin_submission(ctx: Ctx) -> Iterable[Notice]:
    """Einsendung aus einem öffentlichen Formular (plugins/public_form.py): an alle, die sie prüfen. Der Text nennt nur
    das Plugin, nie den Inhalt: Den schreibt irgendwer aus dem Netz."""
    p = ctx.payload
    r = ctx.conn.execute(text("""SELECT p.slug, v.manifest
                                 FROM plugin p JOIN plugin_version v ON v.id = p.active_version
                                 WHERE p.id = :p AND p.status = 'enabled'"""), {"p": ctx.aggregate_id}).one_or_none()
    form = next((f for f in r.manifest.get("public_forms", []) if f["id"] == p["form"]), None) if r else None
    if form is None:
        return
    for m in ctx.conn.execute(text("""SELECT id FROM member
                                      WHERE status = 'active' AND cf_plugin_member_roles(:p, id) && CAST(:r AS text[])
                                      ORDER BY id"""), {"p": ctx.aggregate_id, "r": form["review"]}).scalars():
        loc = _loc(ctx, m)
        title = (form["title"].get("en") if loc == "en" else None) or form["title"]["de"]
        yield Notice(m, _L(loc, "notify.plugin_submission", "Neue Einsendung: {form}", form=title),
                     _L(loc, "notify.plugin_submission_body", "Sie wartet darauf, dass du sie prüfst."),
                     f"/submissions/{r.slug}")


def service_events_blocked(ctx: Ctx) -> Iterable[Notice]:
    """Notbremse für `events:write` gezogen: an alle aktiven Vereins-Admins."""
    p = ctx.payload
    for m in ctx.conn.execute(text("""SELECT id FROM member WHERE status = 'active' AND is_club_admin
                                      ORDER BY id""")).scalars():
        loc = _loc(ctx, m)
        name = (p["name"].get("en") if loc == "en" else None) or p["name"]["de"]
        yield Notice(m, _L(loc, "notify.events_blocked", "{name} darf vorerst keine Termine ändern", name=name),
                     _L(loc, "notify.events_blocked_body", "In einer Stunde kamen zu viele Absagen, Verschiebungen "
                        "oder Löschungen. Bitte prüfen und in der Verwaltung freigeben."),
                     "/admin/plugins" if p["plugin"] else "/admin/integrations")


def deletion_request(ctx: Ctx) -> Iterable[Notice]:
    """„Konto und Daten löschen“ aus der App (SPEC-v2 § 3.7): an alle aktiven Vereins-Admins außer der Person selbst."""
    p = ctx.payload
    name = ctx.conn.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": ctx.aggregate_id}).scalar()
    for m in ctx.conn.execute(text("""SELECT id FROM member WHERE status = 'active' AND is_club_admin AND id <> :me
                                      ORDER BY id"""), {"me": ctx.aggregate_id}).scalars():
        loc = _loc(ctx, m)
        who = name or _L(loc, "notify.a_member", "Ein Mitglied")
        body = _L(loc, "notify.deletion_body", "{name} bittet darum, Konto und Daten zu löschen", name=who)
        if p.get("erase_messages"):
            body += _L(loc, "notify.deletion_messages", " – auch die Inhalte der eigenen Nachrichten.")
        else:
            body += "."
        yield Notice(m, _L(loc, "notify.deletion", "Löschanfrage"), body, "/admin/deletion-requests")


def problem_report(ctx: Ctx) -> Iterable[Notice]:
    """„Fehler melden“: an alle aktiven Vereins-Admins außer der Person selbst, ohne Freitext und Namen. Beide
    stehen unter Verwaltung › Fehlerberichte und gehen dort mit der Anonymisierung; hier lägen sie bis zu 90 Tage
    bei anderen."""
    sender = ctx.conn.execute(text("SELECT member_id FROM problem_report WHERE id = :id"),
                              {"id": ctx.aggregate_id}).scalar()
    if sender is None:
        return
    for m in ctx.conn.execute(text("""SELECT id FROM member WHERE status = 'active' AND is_club_admin AND id <> :me
                                      ORDER BY id"""), {"me": sender}).scalars():
        loc = _loc(ctx, m)
        yield Notice(m, _L(loc, "notify.problem_report", "Fehlerbericht"),
                     _L(loc, "notify.problem_report_body", "Ein Mitglied hat einen Fehler gemeldet (Kennung {ref}).",
                        ref=ctx.payload.get("ref", "")), "/admin/problem-reports")


def data_export_ready(ctx: Ctx) -> Iterable[Notice]:
    loc = _loc(ctx, ctx.aggregate_id)
    yield Notice(ctx.aggregate_id, _L(loc, "notify.export_ready", "Datenexport bereit"),
                 _L(loc, "notify.export_body", "Dein Export liegt 48 Stunden zum Herunterladen bereit."),
                 "/profile/data")


def personal_key_created(ctx: Ctx) -> Iterable[Notice]:
    """An die Person selbst. Der Key steht nirgends, nur sein Name."""
    k = ctx.conn.execute(text("SELECT member_id, name, expires_at FROM personal_key WHERE id = :k"),
                         {"k": ctx.aggregate_id}).one_or_none()
    if k is None:
        return
    loc = _loc(ctx, k.member_id)
    yield Notice(k.member_id, _L(loc, "notify.personal_key", "Neuer Schlüssel „{name}“", name=k.name),
                 _L(loc, "notify.personal_key_body",
                    "Ein Programm kann damit bis {day} in deinem Namen auf den Verein zugreifen. Warst du das nicht? "
                    "Dann widerrufe ihn unter Ich › Zugriff für Programme und sag dem Verein Bescheid.",
                    day=k.expires_at.astimezone(TZ).strftime("%d.%m.%Y")),
                 "/profile/programs")


def identity_changed(ctx: Ctx) -> Iterable[Notice]:
    """An die Person selbst, wenn ein Anmeldeweg dazukommt oder wegfällt."""
    if ctx.ev.type == "SecondFactorChanged":  # type: ignore[attr-defined]
        yield from _second_factor(ctx)
        return
    loc, label = _loc(ctx, ctx.aggregate_id), ctx.payload.get("label", "")
    if ctx.ev.type == "IdentityLinked":  # type: ignore[attr-defined]
        title = _L(loc, "notify.identity_linked", "Neuer Anmeldeweg verknüpft")
        body = _L(loc, "notify.identity_linked_body",
                  "„{label}“ gehört jetzt zu deinem Konto: Wer sich dort anmeldet, kommt als du in die App. Warst du "
                  "das nicht? Dann löse die Verknüpfung unter Ich › Anmeldewege und sag dem Verein Bescheid.",
                  label=label)
        details = {"subject": _L(loc, "mail.linked_subject", "{label} ist jetzt mit deinem Konto verknüpft",
                                 label=label),
                   "heading": _L(loc, "mail.linked_heading", "Du kannst dich jetzt mit {label} anmelden", label=label)}
    else:
        title = _L(loc, "notify.identity_unlinked", "Anmeldeweg entfernt")
        details = {"subject": _L(loc, "mail.unlinked_subject", "{label} gehört nicht mehr zu deinem Konto",
                                 label=label)}
        if ctx.payload.get("by_admin"):
            body = _L(loc, "notify.identity_unlinked_admin_body",
                      "Die Vereinsverwaltung hat dich überall abgemeldet und „{label}“ von deinem Konto gelöst. Du "
                      "kannst den Weg unter Ich › Anmeldewege wieder verknüpfen.", label=label)
        else:
            body = _L(loc, "notify.identity_unlinked_body",
                      "„{label}“ gehört nicht mehr zu deinem Konto. Warst du das nicht? Dann sag dem Verein Bescheid.",
                      label=label)
    yield Notice(ctx.aggregate_id, title, body, "/profile/sign-in", details=details)


def _second_factor(ctx: Ctx) -> Iterable[Notice]:
    """Zweiter Schritt beim Anmelden (second_factor.py): eingerichtet, entfernt oder zurückgesetzt"""
    loc, change = _loc(ctx, ctx.aggregate_id), ctx.payload.get("change")
    if change == "reset":
        title = _L(loc, "notify.second_factor_reset", "Zweiter Schritt zurückgesetzt")
        body = _L(loc, "notify.second_factor_reset_body",
                  "Du bist auf allen Geräten abgemeldet und kannst dich jetzt ohne den zweiten Schritt anmelden. "
                  "Richte ihn danach neu ein. Warst du das nicht? Dann sag dem Verein sofort Bescheid.")
    else:
        way = (_L(loc, "notify.second_factor_passkey", "ein Passkey") if ctx.payload.get("kind") == "passkey" else
               _L(loc, "notify.second_factor_totp", "eine Authenticator-App"))
        added = change == "added"
        title = (_L(loc, "notify.second_factor_added", "Zweiter Schritt eingerichtet") if added else
                 _L(loc, "notify.second_factor_removed", "Zweiter Schritt entfernt"))
        body = (_L(loc, "notify.second_factor_added_body",
                   "Zu deinem Konto gehört jetzt {way}. Warst du das nicht? Dann sag dem Verein sofort Bescheid.",
                   way=way) if added else
                _L(loc, "notify.second_factor_removed_body",
                   "Von deinem Konto wurde {way} entfernt. Warst du das nicht? Dann sag dem Verein sofort Bescheid.",
                   way=way))
    yield Notice(ctx.aggregate_id, title, body, "/profile/sign-in")


def assistant_connected(ctx: Ctx) -> Iterable[Notice]:
    """An die Person selbst: Wer an ihrem offenen Gerät zugestimmt hat, bleibt so nicht unbemerkt."""
    c = ctx.conn.execute(text("SELECT member_id, client_name, app_id FROM oauth_connection WHERE id = :c"),
                         {"c": ctx.aggregate_id}).one_or_none()
    if c is None:
        return
    loc = _loc(ctx, c.member_id)
    if c.app_id is not None:  # eine App des Vereins (oidc/api.py)
        yield Notice(c.member_id,
                     _L(loc, "notify.assistant", "„{name}“ ist mit deinem Konto verbunden", name=c.client_name),
                     _L(loc, "notify.app_acts_body",
                        "„{name}“ darf jetzt in deinem Namen auf den Verein zugreifen, bis du dich abmeldest. Warst du "
                        "das nicht? Dann beende den Zugriff unter Ich › Apps und sag dem Verein Bescheid.",
                        name=c.client_name),
                     "/profile/apps")
        return
    yield Notice(c.member_id,
                 _L(loc, "notify.assistant", "„{name}“ ist mit deinem Konto verbunden", name=c.client_name),
                 _L(loc, "notify.assistant_body",
                    "Der Assistent kann ab jetzt in deinem Namen auf den Verein zugreifen. Warst du das nicht? Dann "
                    "trenne ihn unter Ich › Zugriff für Programme und sag dem Verein Bescheid."),
                 "/profile/programs")
