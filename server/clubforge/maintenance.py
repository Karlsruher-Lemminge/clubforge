"""Wartungsfenster und Systemhinweise (F-ADM-10, NF-AVAIL-01): Commands für Vereins-Admins und Kommandozeile.

Die App entscheidet ohne Server, was gilt (synchronisierte Fenster gegen Gerätezeit): vorher ein Hinweis, während des
Fensters „Wartungsarbeiten im Gange“. Der Server antwortet während eines Fensters normal, solange er läuft; die Wartung
beginnt mit dem Herunterfahren (dann antwortet Caddy für /api/* mit 503, siehe deploy/caddy/Caddyfile).

Kommandozeile im Container mit Datenbankzugang (deploy/maintenance.sh):
  python -m clubforge.maintenance add --start "2026-10-20 22:00" --end "2026-10-20 23:00" [--message …] [--notify]
  python -m clubforge.maintenance list
  python -m clubforge.maintenance cancel <id>
  python -m clubforge.maintenance close <id>      # Ende auf jetzt (z. B. nach einem Update)
  python -m clubforge.maintenance extend <id> [--minutes 30]   # Ende später (z. B. Update fehlgeschlagen)
Zeiten in Vereinszeit (Europe/Berlin), dazu `now` und relative Angaben wie `+10m`, `+2h`. Geschrieben wird über
dieselben Commands wie aus der App, als die Admin-Person aus `--by` (Standard: die erste aktive Vereins-Admin-Person).
"""

import argparse
import re
import sys
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import AwareDatetime, BaseModel, StringConstraints, model_validator
from sqlalchemy import Connection, text

from . import audit, authz
from .errors import Problem
from .outbox import emit

TZ = ZoneInfo("Europe/Berlin")
MAX_DURATION = timedelta(days=7)

Text500 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]


class MaintenanceCreate(BaseModel):
    id: UUID
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    message: Text500 | None = None
    notify: bool = False  # alle per Glocke benachrichtigen (Regel maintenance_announced)

    @model_validator(mode="after")
    def _order(self) -> "MaintenanceCreate":
        _check_times(self.starts_at, self.ends_at)
        return self


class MaintenanceUpdate(BaseModel):
    id: UUID
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    message: Text500 | None = None

    @model_validator(mode="after")
    def _order(self) -> "MaintenanceUpdate":
        _check_times(self.starts_at, self.ends_at)
        return self


class MaintenanceRef(BaseModel):
    id: UUID


class NoticeSet(BaseModel):
    id: UUID
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    level: Literal["info", "warning"] = "info"
    expires_at: AwareDatetime | None = None


class NoticeRef(BaseModel):
    id: UUID


def _check_times(start: datetime, end: datetime) -> None:
    if end <= start:
        raise ValueError("Das Ende liegt vor dem Beginn")
    if end - start > MAX_DURATION:
        raise ValueError("Ein Wartungsfenster dauert höchstens 7 Tage")


def _admin(conn: Connection, actor: UUID) -> None:
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")


def _clean(message: str | None) -> str | None:
    return message or None


def maintenance_create(conn: Connection, actor: UUID, cmd: MaintenanceCreate) -> dict:
    _admin(conn, actor)
    if cmd.ends_at <= datetime.now(UTC):
        raise Problem(422, "invalid_command", "Das Ende liegt in der Vergangenheit")
    row = conn.execute(text("SELECT starts_at, ends_at, message FROM maintenance_window WHERE id = :id"),
                       {"id": cmd.id}).one_or_none()
    if row is not None:
        if (row.starts_at, row.ends_at, row.message) == (cmd.starts_at, cmd.ends_at, _clean(cmd.message)):
            return {"id": str(cmd.id)}  # gleiche Anfrage noch einmal
        raise Problem(409, "conflict", "ID bereits vergeben")
    conn.execute(text("""INSERT INTO maintenance_window (id, starts_at, ends_at, message, created_by)
                         VALUES (:id, :s, :e, :m, :by)"""),
                 {"id": cmd.id, "s": cmd.starts_at, "e": cmd.ends_at, "m": _clean(cmd.message), "by": actor})
    emit(conn, "MaintenanceScheduled", "maintenance_window", cmd.id, actor,
         {"starts_at": cmd.starts_at.isoformat(), "ends_at": cmd.ends_at.isoformat(), "message": _clean(cmd.message),
          "notify": cmd.notify})
    audit.write(conn, actor, "maintenance.create", "maintenance_window", cmd.id,
                after={"starts_at": cmd.starts_at, "ends_at": cmd.ends_at, "message": _clean(cmd.message)})
    return {"id": str(cmd.id)}


def _window(conn: Connection, wid: UUID):
    row = conn.execute(text("""SELECT id, starts_at, ends_at, cancelled_at FROM maintenance_window
                               WHERE id = :id FOR UPDATE"""), {"id": wid}).one_or_none()
    if row is None:
        raise Problem(404, "not_found", "Wartungsfenster nicht gefunden")
    return row


def maintenance_update(conn: Connection, actor: UUID, cmd: MaintenanceUpdate) -> dict:
    _admin(conn, actor)
    w = _window(conn, cmd.id)
    if w.cancelled_at is not None:
        raise Problem(409, "maintenance_cancelled", "Das Wartungsfenster ist abgesagt")
    conn.execute(text("""UPDATE maintenance_window SET starts_at = :s, ends_at = :e, message = :m, updated_at = now()
                         WHERE id = :id"""),
                 {"id": cmd.id, "s": cmd.starts_at, "e": cmd.ends_at, "m": _clean(cmd.message)})
    emit(conn, "MaintenanceUpdated", "maintenance_window", cmd.id, actor,
         {"starts_at": cmd.starts_at.isoformat(), "ends_at": cmd.ends_at.isoformat()})
    audit.write(conn, actor, "maintenance.update", "maintenance_window", cmd.id,
                before={"starts_at": w.starts_at, "ends_at": w.ends_at},
                after={"starts_at": cmd.starts_at, "ends_at": cmd.ends_at, "message": _clean(cmd.message)})
    return {"id": str(cmd.id)}


def maintenance_cancel(conn: Connection, actor: UUID, cmd: MaintenanceRef) -> dict:
    _admin(conn, actor)
    w = _window(conn, cmd.id)
    if w.cancelled_at is None:
        conn.execute(text("UPDATE maintenance_window SET cancelled_at = now(), updated_at = now() WHERE id = :id"),
                     {"id": cmd.id})
        emit(conn, "MaintenanceCancelled", "maintenance_window", cmd.id, actor, {})
        audit.write(conn, actor, "maintenance.cancel", "maintenance_window", cmd.id)
    return {"id": str(cmd.id)}


def maintenance_close(conn: Connection, actor: UUID, cmd: MaintenanceRef) -> dict:
    """Wartung vorzeitig beenden: Ende auf jetzt (nach einem Update, update.sh --announce)."""
    _admin(conn, actor)
    w = _window(conn, cmd.id)
    now = datetime.now(UTC)
    if w.cancelled_at is None and w.ends_at > now:
        # noch nicht begonnen: absagen statt ein leeres Fenster zu hinterlassen
        if w.starts_at >= now:
            conn.execute(text("UPDATE maintenance_window SET cancelled_at = now(), updated_at = now() WHERE id = :id"),
                         {"id": cmd.id})
        else:
            conn.execute(text("UPDATE maintenance_window SET ends_at = now(), updated_at = now() WHERE id = :id"),
                         {"id": cmd.id})
        emit(conn, "MaintenanceClosed", "maintenance_window", cmd.id, actor, {})
        audit.write(conn, actor, "maintenance.close", "maintenance_window", cmd.id,
                    before={"starts_at": w.starts_at, "ends_at": w.ends_at})
    return {"id": str(cmd.id)}


def notice_set(conn: Connection, actor: UUID, cmd: NoticeSet) -> dict:
    """Systemhinweis anlegen oder ändern (F-ADM-10)."""
    _admin(conn, actor)
    row = conn.execute(text("""SELECT message, level, expires_at, cancelled_at FROM system_notice
                               WHERE id = :id FOR UPDATE"""),
                       {"id": cmd.id}).one_or_none()
    if row is None:
        conn.execute(text("""INSERT INTO system_notice (id, message, level, expires_at, created_by)
                             VALUES (:id, :m, :l, :x, :by)"""),
                     {"id": cmd.id, "m": cmd.message, "l": cmd.level, "x": cmd.expires_at, "by": actor})
    elif row.cancelled_at is not None:
        raise Problem(409, "notice_removed", "Der Hinweis wurde schon entfernt")
    else:
        conn.execute(text("""UPDATE system_notice SET message = :m, level = :l, expires_at = :x, updated_at = now()
                             WHERE id = :id"""), {"id": cmd.id, "m": cmd.message, "l": cmd.level, "x": cmd.expires_at})
    emit(conn, "SystemNoticeSet", "system_notice", cmd.id, actor, {"level": cmd.level})
    audit.write(conn, actor, "notice.set", "system_notice", cmd.id,
                before=None if row is None else {"message": row.message, "level": row.level,
                                                 "expires_at": row.expires_at},
                after={"message": cmd.message, "level": cmd.level, "expires_at": cmd.expires_at})
    return {"id": str(cmd.id)}


def notice_remove(conn: Connection, actor: UUID, cmd: NoticeRef) -> dict:
    _admin(conn, actor)
    done = conn.execute(text("""UPDATE system_notice SET cancelled_at = now(), updated_at = now()
                                WHERE id = :id AND cancelled_at IS NULL"""), {"id": cmd.id}).rowcount
    if done:
        emit(conn, "SystemNoticeRemoved", "system_notice", cmd.id, actor, {})
        audit.write(conn, actor, "notice.remove", "system_notice", cmd.id)
    elif not conn.execute(text("SELECT 1 FROM system_notice WHERE id = :id"), {"id": cmd.id}).first():
        raise Problem(404, "not_found", "Hinweis nicht gefunden")
    return {"id": str(cmd.id)}


HANDLERS = {
    "maintenance.create": (MaintenanceCreate, maintenance_create),
    "maintenance.update": (MaintenanceUpdate, maintenance_update),
    "maintenance.cancel": (MaintenanceRef, maintenance_cancel),
    "maintenance.close": (MaintenanceRef, maintenance_close),
    "notice.set": (NoticeSet, notice_set),
    "notice.remove": (NoticeRef, notice_remove),
}


# ---------------------------------------------------------------- Kommandozeile

_REL = re.compile(r"^\+(\d+)([mh])$")


def parse_time(v: str, now: datetime | None = None) -> datetime:
    """`now`, `+10m`, `+2h` oder „JJJJ-MM-TT HH:MM“ in Vereinszeit."""
    now = now or datetime.now(UTC)
    v = v.strip()
    if v == "now":
        return now
    if m := _REL.match(v):
        n = int(m.group(1))
        return now + (timedelta(minutes=n) if m.group(2) == "m" else timedelta(hours=n))
    try:
        local = datetime.strptime(v, "%Y-%m-%d %H:%M")
    except ValueError:
        raise SystemExit(f"Zeit nicht lesbar: {v!r} (erwartet „JJJJ-MM-TT HH:MM“, now oder +10m)") from None
    return local.replace(tzinfo=TZ).astimezone(UTC)


def _fmt(dt: datetime) -> str:
    return dt.astimezone(TZ).strftime("%d.%m.%Y %H:%M")


def main(argv: list[str]) -> int:
    from . import commands
    from .db import engine
    from .ids import uuid7

    ap = argparse.ArgumentParser(prog="clubforge.maintenance", description="Wartungsfenster verwalten")
    ap.add_argument("--by", help="E-Mail-Adresse der Vereins-Admin-Person (Standard: die erste aktive)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    add = sub.add_parser("add", help="Wartungsfenster anlegen")
    add.add_argument("--start", required=True)
    add.add_argument("--end", required=True)
    add.add_argument("--message")
    add.add_argument("--notify", action="store_true", help="alle per Glocke benachrichtigen")
    sub.add_parser("list", help="kommende und laufende Fenster")
    for name in ("cancel", "close"):
        sub.add_parser(name).add_argument("id", type=UUID)
    ext = sub.add_parser("extend", help="Ende verschieben: ab dem bisherigen Ende bzw. ab jetzt")
    ext.add_argument("id", type=UUID)
    ext.add_argument("--minutes", type=int, default=30)
    a = ap.parse_args(argv)

    with engine.begin() as conn:
        where = "lower(email) = lower(:by)" if a.by else "true"
        actor = conn.execute(text(f"""SELECT id FROM member WHERE is_club_admin AND status = 'active' AND {where}
                                      ORDER BY created_at, id LIMIT 1"""), {"by": a.by}).scalar()
        w = conn.execute(text("SELECT starts_at, ends_at, message FROM maintenance_window WHERE id = :id"),
                         {"id": a.id}).one_or_none() if a.cmd == "extend" else None
        if a.cmd == "list":
            rows = conn.execute(text("""SELECT id, starts_at, ends_at, message, cancelled_at FROM maintenance_window
                                        WHERE ends_at > now() - interval '1 day' ORDER BY starts_at""")).all()
            for r in rows:
                state = "abgesagt" if r.cancelled_at else "läuft" if r.starts_at <= datetime.now(UTC) else "geplant"
                print(f"{r.id}  {_fmt(r.starts_at)} – {_fmt(r.ends_at)}  {state}  {r.message or ''}")
            return 0
    if actor is None:
        print("Keine aktive Vereins-Admin-Person gefunden" + (f" für {a.by}" if a.by else ""), file=sys.stderr)
        return 1
    if a.cmd == "add":
        wid = uuid7()
        payload = {"id": str(wid), "starts_at": parse_time(a.start).isoformat(),
                   "ends_at": parse_time(a.end).isoformat(), "message": a.message, "notify": a.notify}
        name = "maintenance.create"
    elif a.cmd == "extend":
        if w is None:
            print("Wartungsfenster nicht gefunden", file=sys.stderr)
            return 1
        end = max(w.ends_at, datetime.now(UTC)) + timedelta(minutes=a.minutes)
        wid, name = a.id, "maintenance.update"
        payload = {"id": str(a.id), "starts_at": w.starts_at.isoformat(), "ends_at": end.isoformat(),
                   "message": w.message}
    else:
        wid, payload, name = a.id, {"id": str(a.id)}, f"maintenance.{a.cmd}"
    try:
        status, result = commands.run(name, actor, payload, uuid7())
    except Problem as p:
        status, result = p.status, p.body()
    if status != 202:
        print(f"Fehler {status}: {result.get('detail') or result.get('title')}", file=sys.stderr)
        return 1
    print(wid)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
