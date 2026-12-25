"""Benachrichtigungen eines Plugins an einzelne Personen und an seine Rollen (Schnittstellen § 4).

Zwei Wege: der Dienst mit eigenem Text (`POST /integration/notify` mit `to`) und eine Seite des Plugins (`notify.send`).
Die Seite wählt nur eine Vorlage aus dem Manifest. Sonst könnte jedes Mitglied über ein Plugin beliebige Nachrichten
verschicken, unter fremdem Namen.

Wer etwas bekommt, entscheidet der Worker (`notify_recipients.plugin_message`). Das Plugin erfährt weder wer noch wie
viele."""

import hashlib
import json
from datetime import timedelta
from uuid import UUID

from sqlalchemy import Connection, text

from .. import conduct
from ..errors import Problem, say
from ..ids import uuid7
from ..outbox import emit
from . import registry
from .manifest import NOTIFY
from .registry import Plugin
from .session import PluginUser

HOUR, DAY = timedelta(hours=1), timedelta(days=1)
MAX_PERSONS = 20  # je Anfrage
PERSONS_PER_HOUR = 30  # Empfänger des Dienstes, über alle Anfragen
ROLE_PER_HOUR = 6  # Dienst, je Rolle
PAGE_PER_HOUR, PAGE_PER_DAY = 5, 10  # Seite, je Person, die sie benutzt


class Limited(Problem):
    def __init__(self, detail: str, retry_after: int) -> None:
        super().__init__(429, "notify_limit", detail)
        self.retry_after = retry_after


def _sent(conn: Connection, p: Plugin) -> tuple:
    """Der letzte Tag. Unter einem Lock, sonst zählen gleichzeitige Anfragen aneinander vorbei."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('plugin_notify'), hashtext(:p))"), {"p": str(p.id)})
    now = conn.execute(text("SELECT now()")).scalar_one()
    return now, conn.execute(text("SELECT * FROM cf_plugin_notices(:p)"), {"p": p.id}).all()


def _wait(at, span: timedelta, now) -> int:
    return max(1, int((at + span - now).total_seconds()) + 1)


def _send(conn: Connection, p: Plugin, digest: str, recipients: int, actor: UUID | None, payload: dict) -> UUID:
    nid = uuid7()
    target = f"role:{payload['role']}" if "role" in payload else payload["to"]
    conn.execute(text("SELECT cf_plugin_notice_add(:i, :p, :t, :d, :n)"),
                 {"i": nid, "p": p.id, "t": target, "d": digest, "n": recipients})
    emit(conn, "PluginNotice", "plugin", p.id, actor,
         {"notice_id": nid, "name": p.name.model_dump(exclude_none=True), **payload})
    return nid


def _digest(*parts) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()


def _filled(conn: Connection, p: Plugin, role: str) -> None:
    if role not in {r.id for r in p.manifest.roles}:
        raise Problem(422, "invalid_role", "Diese Rolle hat das Plugin nicht")
    if not conn.execute(text("SELECT cf_plugin_role_filled(:p, :r)"), {"p": p.id, "r": role}).scalar_one():
        raise Problem(422, "empty_role", "Diese Rolle hat gerade niemand")


def from_service(conn: Connection, p: Plugin, *, title: str, body: str | None, url: str | None,
                 persons: list[UUID] | None, role: str | None) -> tuple[UUID, bool]:
    """ID und ob es eine Dublette war (dann ging nichts Neues hinaus)."""
    if role is not None:
        _filled(conn, p, role)
        payload = {"role": role}
    else:
        members = []
        for person in dict.fromkeys(persons or []):
            m = registry.member_of(conn, p.id, person)
            # wer nicht (mehr) zugestimmt hat oder das Plugin nicht nutzen darf, klingt wie eine Kennung, die es nie gab
            if m is None or not conn.execute(
                    text("SELECT cf_plugin_consent(:p, :m, 'identity', false) AND cf_may_use('plugin', :p, :m)"),
                    {"p": p.id, "m": m}).scalar_one():
                raise Problem(422, "unknown_person", "Eine genannte Person gibt es nicht")
            members.append(m)
        payload = {"to": "person", "members": sorted(members, key=str)}
    now, sent = _sent(conn, p)
    hour = [r for r in sent if r.service and r.at > now - HOUR]
    digest = _digest(title, body, url, payload)
    if dup := next((r for r in hour if r.digest == digest), None):
        return dup.id, True
    if role is not None:
        same = [r for r in hour if r.target == f"role:{role}"]
        if len(same) >= ROLE_PER_HOUR:
            raise Limited(say("detail.notify_role_limit", "Höchstens {n} Benachrichtigungen je Rolle und Stunde",
                              n=ROLE_PER_HOUR), _wait(same[-ROLE_PER_HOUR].at, HOUR, now))
    else:
        people = [r for r in hour if r.target == "person"]
        if sum(r.recipients for r in people) + len(payload["members"]) > PERSONS_PER_HOUR:
            raise Limited(say("detail.notify_person_limit", "Höchstens {n} benachrichtigte Personen je Stunde",
                              n=PERSONS_PER_HOUR), _wait(people[0].at, HOUR, now) if people else 3600)
    n = len(payload.get("members", ()))
    return _send(conn, p, digest, n, None, {**payload, "title": title, "body": body, "url": url}), False


def from_page(conn: Connection, u: PluginUser, notice: str, target: str | None) -> None:
    """Vorlage aus dem Manifest, im Kontext der Person. Eine Wiederholung binnen einer Stunde schickt nichts Neues."""
    p = u.plugin
    n = next((x for x in p.manifest.notices if x.id == notice), None)
    if n is None:
        raise Problem(404, "notice_not_found", "Diese Vorlage gibt es im Plugin nicht")
    if target is not None and n.page is None:
        raise Problem(422, "invalid_target", "Ein Ziel braucht eine Vorlage mit page")
    kind, _, role = n.to.partition(":")
    p.need(NOTIFY[kind])
    if role:
        try:
            conduct.check_can_write(conn, u.member_id, None)
        except Problem:  # eine Schreibsperre geht das Plugin nichts an
            raise Problem(403, "forbidden", "Das darfst du hier nicht") from None
        _filled(conn, p, role)
    now, sent = _sent(conn, p)
    mine = [r for r in sent if r.mine and not r.service]
    digest = _digest(n.id, target)
    if any(r.digest == digest and r.at > now - HOUR for r in mine):
        return
    for limit, span in ((PAGE_PER_HOUR, HOUR), (PAGE_PER_DAY, DAY)):
        same = [r for r in mine if r.at > now - span]
        if len(same) >= limit:
            raise Limited("Von hier gingen gerade schon viele Benachrichtigungen hinaus", _wait(same[-limit].at, span,
                                                                                                now))
    url = f"/erweiterung/{p.slug}/{n.page}" + (f"?ziel={target}" if target else "") if n.page else None
    _send(conn, p, digest, 1, u.member_id,
          {**({"role": role} if role else {"to": "self", "members": [u.member_id]}),
           "title": n.title.model_dump(exclude_none=True),
           "body": n.body and n.body.model_dump(exclude_none=True), "url": url})
