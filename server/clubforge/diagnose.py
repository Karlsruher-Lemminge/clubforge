"""Diagnose (Entwurf docs/superpowers/specs/2026-12-22-push-diagnose-store-design.md § 3): Versionen im Einsatz und
Fehlerberichte.

- Verwaltung › System zählt die aktiven Sitzungen je Version und Plattform, ohne Namen, abgerundet und unter 5 ohne Zahl
  (`_usage`).
  Aktiv heißt wie in SPEC-v2 § 9.5: in den letzten 14 Tagen benutzt. Sitzungen ohne Angabe (Apps vor
  0.8.0) zählen als unbekannt und nie als aktuell, sonst sähe der Anteil vor dem Anheben von
  `min_app_version` zu gut aus.
- „Fehler melden“ kommt über REST statt als Command: Eine festhängende Warteschlange ist ein typischer Grund für den
  Bericht. Die ID erzeugt das Gerät, die Kennung folgt daraus; ein erneutes Senden legt deshalb nichts doppelt an.
- Die App schickt nur feste Codes und Zahlen (packages/core/src/diag-log.ts). Der Server prüft die Form noch einmal,
  damit keine Adresse und kein freier Text außerhalb von `note` in die Tabelle kommt.
"""

import json
import re
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import AfterValidator, BaseModel, BeforeValidator, Field, StringConstraints
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from . import audit, authz
from .auth import CurrentPrincipal
from .chats import _iso
from .config import SERVER_BUILD, SERVER_VERSION, settings
from .db import tx
from .errors import Problem, say
from .login_broker import AUTH_MIN_APP_VERSION
from .manifest import _version_max
from .outbox import emit

router = APIRouter(prefix="/api/v1")

ACTIVE_DAYS = 14
REPORTS_PER_DAY = 5
# Weniger Sitzungen als diese zeigt System nur als „unter 5“: In einem kleinen Verein verriete die Zahl eine Person
FEW = 5
STEP = 5  # sichtbare Zahlen auf diese Stufe abgerundet


def _admin(conn: Connection, actor: UUID) -> None:
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


# ---------------------------------------------------------------- Versionen im Einsatz


def _key(version: str) -> tuple[int, ...]:
    return tuple(int(x) for x in version.split("-", 1)[0].split("."))


def _floor(n: int) -> int:
    return n - n % STEP


def _usage(rows: list[tuple[str | None, str | None, int]], systems: list[tuple[str | None, int, int]],
           minimum: tuple[int, ...]) -> dict:
    """Zahlen für die Anzeige. Verdeckt ist jede unter 5, und aus den übrigen darf sie sich nicht errechnen lassen:
    - Sichtbares ist auf `STEP` abgerundet, also „mindestens“: Zwischen zwei Abrufen fällt ein einzelner Wechsel
      nur auf, wenn er über eine Stufe oder die Grenze `FEW` geht (hingenommen, docs/betrieb/datenschutz.md).
    - Summen addieren die abgerundeten Zeilen und verraten so nichts darüber hinaus; aus der abgerundeten echten Summe
      ließe sich ablesen, wie viel in den Zeilen fehlt. `partial` sagt, dass Zeilen ohne Zahl dabei sind.
    - Versionen und Betriebssysteme zählen dieselben Sitzungen. Ist auf einer Plattform eine Zahl verdeckt oder nennen 1
      bis 4 Sitzungen keine Hauptversion, fehlen ihre Betriebssysteme ganz: Schon „mindestens 5“ verriete den Rest."""
    found: dict[tuple, int] = {}
    for version, platform, n in rows:
        try:
            known = bool(version and _key(version))
        except ValueError:  # vor 0.8.0 ungeprüft gespeichert
            known = False
        k = (version if known else None, platform)
        found[k] = found.get(k, 0) + n
    versions = [{"version": v, "platform": p, "count": _floor(n) if n >= FEW else None,
                 "supported": v is not None and _key(v) >= minimum} for (v, p), n in found.items()]
    versions.sort(key=lambda x: (_key(x["version"]) if x["version"] else (), x["count"] or 0, x["platform"] or ""),
                  reverse=True)
    unnamed: dict[str | None, int] = {}  # Sitzungen ohne Hauptversion je Plattform
    for (_, p), n in found.items():
        unnamed[p] = unnamed.get(p, 0) + n
    for p, _, n in systems:
        unnamed[p] = unnamed.get(p, 0) - n
    hidden = ({p for (_, p), n in found.items() if n < FEW} | {p for p, _, n in systems if n < FEW}
              | {p for p, n in unnamed.items() if 0 < n < FEW})

    def total(rows: list[dict]) -> int:
        return sum(x["count"] or 0 for x in rows)

    return {"active": total(versions), "supported": total([x for x in versions if x["supported"]]),
            "unknown": total([x for x in versions if x["version"] is None]),
            "partial": any(x["count"] is None for x in versions), "versions": versions,
            "systems": [{"platform": p, "os_major": v, "count": _floor(n)}
                        for p, v, n in sorted(systems, key=lambda x: (x[0] or "", -x[1])) if p not in hidden]}


@router.get("/admin/system")
def admin_system(p: CurrentPrincipal) -> dict:
    minimum = _version_max(settings.club.min_app_version, AUTH_MIN_APP_VERSION)
    active = """FROM session s JOIN member m ON m.id = s.member_id
                WHERE m.status = 'active' AND s.revoked_at IS NULL AND s.expires_at > now()
                  AND s.max_expires_at > now() AND s.last_used_at > now() - make_interval(days => :days)"""
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        rows = conn.execute(text(f"SELECT s.app_version, s.platform, count(*) AS n {active} GROUP BY 1, 2"),
                            {"days": ACTIVE_DAYS}).all()
        systems = conn.execute(text(f"""SELECT s.platform, s.os_major, count(*) AS n {active}
                                        AND s.os_major IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2 DESC"""),
                               {"days": ACTIVE_DAYS}).all()
    return {"server_version": SERVER_VERSION, "server_build": SERVER_BUILD, "min_app_version": minimum,
            "days": ACTIVE_DAYS, "few": FEW, "step": STEP,
            **_usage([tuple(r) for r in rows], [tuple(r) for r in systems], _key(minimum))}


# ---------------------------------------------------------------- Fehlerberichte

# Kein @ und kein //: Adressen und URLs passen in kein Feld außer `note`
Token = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.+()\[\]*:/ -]*$", max_length=80),
                  AfterValidator(lambda v: _no_url(v))]
Line = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.+()\[\]*:/<>$?= -]*$", max_length=240),
                 AfterValidator(lambda v: _no_url(v))]
# Aufrufe nur aus eigenen Dateien (`isStackLine` in packages/core/src/diag-log.ts), Build nur als Commit. Ein
# Buchstabe muss dabei sein, sonst passte eine Telefonnummer
STACK = re.compile(r"[\w$.<>?\[\]]{1,60} (other|sw\.js|main\.jsbundle|index\.android\.bundle"
                   r"|[A-Za-z_][A-Za-z_-]{0,40}-[0-9a-f]{8}\.js):\d{1,7}:\d{1,9}", re.ASCII)
BUILD = re.compile(r"(?=\d*[a-f])[0-9a-f]{7,40}(-dirty)?")


def _own_lines(v: object) -> object:
    """Was die App nicht selbst so schreibt, fällt weg, statt den Bericht abzulehnen."""
    return [x for x in v if isinstance(x, str) and STACK.fullmatch(x)] if isinstance(v, list) else v


Count = Annotated[int, Field(ge=0, le=10_000_000)]


def _no_url(value: str) -> str:
    if "//" in value:
        raise ValueError("Der Bericht enthält eine Angabe, die nicht hineingehört")
    return value


# Unbekannte Felder einer neueren App fallen weg, statt den Bericht abzulehnen
class AppPart(BaseModel):
    version: Token
    build: Annotated[Token | None, BeforeValidator(
        lambda v: v if isinstance(v, str) and BUILD.fullmatch(v) else None)] = None
    platform: Token
    os: Token | None = None
    locale: Token | None = None


class ServerPart(BaseModel):
    version: Token | None = None
    modules: list[Token] = Field(default=[], max_length=60)


class FailedCommand(BaseModel):
    command: Token
    code: Token
    at: Token


class SyncPart(BaseModel):
    connected: bool
    first_sync_done: bool
    last_synced_at: Token | None = None
    download_error: Token | None = None
    upload_error: Token | None = None
    pending: Count | Literal["unknown"] | None = None  # unknown: Die Datenbank auf dem Gerät antwortet nicht
    oldest_pending: Token | None = None
    oldest_pending_min: Count | None = None
    db_error: bool | None = None
    failed: list[FailedCommand] = Field(default=[], max_length=20)


class CrashPart(BaseModel):
    at: Token
    kind: Token
    type: Token
    code: Token | None = None
    stack: Annotated[list[Line], BeforeValidator(_own_lines)] = Field(default=[], max_length=20)


class ReportData(BaseModel):
    app: AppPart
    server: ServerPart | None = None
    sync: SyncPart | None = None
    crash: CrashPart | None = None
    log: list[Line] | None = Field(default=None, max_length=600)


class ReportIn(ReportData):
    id: UUID
    # Wessen Protokoll das ist: Ein alter Tab der vorigen Person sendet mit dem Cookie der neuen
    member_id: UUID
    note: str | None = Field(default=None, max_length=2000)


def report_ref(report_id: UUID) -> str:
    """Kennung zum Weitersagen, gleiche Formel wie `reportRef` in packages/core/src/problem-report.ts."""
    tail = report_id.hex[-8:].upper()
    return f"{tail[:4]}-{tail[4:]}"


@router.post("/problem-reports")
def create_report(body: ReportIn, p: CurrentPrincipal) -> dict:
    if body.member_id != p.member_id:
        raise Problem(409, "report_wrong_member", "Dieser Bericht gehört zu einer anderen Person")
    out = {"id": str(body.id), "ref": report_ref(body.id)}
    data = body.model_dump(mode="json", exclude={"id", "member_id", "note"}, exclude_unset=True)
    note = (body.note or "").replace("\0", "").strip() or None  # NUL nimmt Postgres nicht an
    with tx(p.member_id) as conn:
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_problem_report'), hashtext(:m))"),
                     {"m": str(p.member_id)})
        mine = {"m": p.member_id}
        old = conn.execute(text("SELECT note, data FROM problem_report WHERE id = :id AND member_id = :m"),
                           {**mine, "id": body.id}).one_or_none()
        if old and (old.note, old.data) == (note, data):
            return out  # Antwort ging verloren, die App hat noch einmal gesendet
        if old:  # geändert: nicht still die alte Fassung behalten, die App vergibt dafür eine neue Kennung
            raise Problem(409, "id_taken", "Diese Kennung gibt es schon")
        recent = conn.execute(text("""SELECT count(*) FROM problem_report
                                      WHERE member_id = :m AND created_at > now() - interval '1 day'"""), mine).scalar()
        if recent >= REPORTS_PER_DAY:
            raise Problem(429, "problem_report_limit",
                          say("detail.problem_report_limit", "Höchstens {max} Fehlerberichte in 24 Stunden",
                              max=REPORTS_PER_DAY))
        try:
            with conn.begin_nested():
                conn.execute(text("""INSERT INTO problem_report (id, member_id, note, data)
                                     VALUES (:id, :m, :n, CAST(:d AS jsonb))"""),
                             {**mine, "id": body.id, "n": note, "d": json.dumps(data)})
        except IntegrityError:
            raise Problem(409, "id_taken", "Diese Kennung gibt es schon") from None
        emit(conn, "ProblemReported", "problem_report", body.id, p.member_id, {"ref": out["ref"]})
    return out


@router.get("/admin/problem-reports")
def admin_reports(p: CurrentPrincipal, status: Literal["open", "all"] = "open") -> dict:
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        rows = conn.execute(text("""
            SELECT r.id, r.member_id, m.display_name, r.note, r.data, r.status, r.created_at, r.done_at
            FROM problem_report r JOIN member m ON m.id = r.member_id
            WHERE :all OR r.status = 'open' ORDER BY r.created_at DESC, r.id LIMIT 200"""),
            {"all": status == "all"}).all()
    return {"reports": [{"id": str(r.id), "ref": report_ref(r.id), "member_id": str(r.member_id),
                         "name": r.display_name, "note": r.note, "data": r.data, "status": r.status,
                         "created_at": _iso(r.created_at), "done_at": _iso(r.done_at)} for r in rows]}


class StatusIn(BaseModel):
    status: Literal["open", "done"]


@router.post("/admin/problem-reports/{report_id}/status")
def admin_report_status(report_id: UUID, body: StatusIn, p: CurrentPrincipal) -> dict:
    done = body.status == "done"
    with tx(p.member_id) as conn:
        _admin(conn, p.member_id)
        old = conn.execute(text("SELECT status FROM problem_report WHERE id = :id FOR UPDATE"),
                           {"id": report_id}).scalar()
        if old is None:
            raise Problem(404, "not_found", "Bericht nicht gefunden")
        if old != body.status:
            conn.execute(text("""UPDATE problem_report SET status = :s, done_at = CASE WHEN :d THEN now() END,
                                   done_by = CASE WHEN :d THEN CAST(:a AS uuid) END WHERE id = :id"""),
                         {"s": body.status, "d": done, "a": p.member_id, "id": report_id})
            audit.write(conn, p.member_id, "problem_report.done" if done else "problem_report.reopen",
                        "problem_report", report_id, before={"status": old}, after={"status": body.status},
                        note=report_ref(report_id))
    return {"status": body.status}
