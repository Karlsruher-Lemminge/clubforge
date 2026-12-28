"""Profil (SPEC.md § 3.2 F-MEM-02…05, SPEC-v2 § 4.5): optionale Felder mit Freigabe pro Feld, Anzeigename.

Commands (offline-fähig, letzte Änderung gewinnt): `profile.set_field`, `profile.clear_field`,
`profile.set_display_name`. Die Rohdaten stehen in `member_profile_field` (nur für die Person selbst lesbar); alle
anderen sehen die Projektionen `sync_member_public` / `sync_member_rudel_field` (Migration 0009), die Trigger pflegen.
Den Nachweis jeder Änderung einer Freigabe (`consent_log`) schreibt ein Trigger in derselben Transaktion; der Handler
meldet nur das fachliche Ereignis (ohne den Wert: Telefonnummern gehören nicht in die Outbox).

Name, Status, Abteilungen und Eintrittsjahr kommen aus easyVerein und haben hier keinen Command (F-MEM-05 AK1).
Eine Adresse aus der Mitgliederquelle (`origin = source`, Migration 0102) ist ebenso nur lesbar; ihre Freigabe
bestimmt allein die Person.
Anschrift, Telefon und Geburtstag kann die Mitgliederquelle liefern (`origin = source`, F-MEM-05 AK4), hier nur lesbar.
"""

import json
import re
from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import Connection, text

from . import address, authz, club_config, conduct, wordfilter
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem, say
from .ids import stable
from .outbox import emit

router = APIRouter(prefix="/api/v1")

# feste Felder oder ein eigenes des Vereins (`own.<id>`, club_config.OwnField)
FieldName = (Literal["phone", "contact_email", "birthday", "city", "address", "strava", "instagram", "about",
                     "disciplines"]
             | Annotated[str, Field(pattern=r"^own\.[a-z0-9][a-z0-9_-]{0,39}$")])
OWN_MAX = 200
Visibility = Literal["nobody", "members", "my_rudel"]
ABOUT_MAX = 500
TEXT_FIELDS = ("about",)  # freier Text, den andere lesen (F-CHAT-08 AK10)
FILTERED_FIELDS = (*TEXT_FIELDS, "city")  # Wortfilter: jede freie Eingabe

EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")
HANDLE = re.compile(r"^[A-Za-z0-9._]{1,30}$")
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _text(v: Any, label: str, max_len: int) -> str:
    if not isinstance(v, str):
        raise ValueError(f"{label}: Text erwartet")
    v = v.strip()
    if not v or len(v) > max_len or CONTROL.search(v):
        raise ValueError(f"{label}: 1 bis {max_len} Zeichen")
    return v


def _phone(v: Any) -> str:
    v = _text(v, "Telefon", 30)
    if not address.is_phone(v):
        raise ValueError("Telefon: Ziffern, Leerzeichen und + ( ) / . - erlaubt")
    return v


def _email(v: Any) -> str:
    v = _text(v, "E-Mail", 254)
    if not EMAIL.match(v):
        raise ValueError("E-Mail: keine gültige Adresse")
    return v


def _address(v: Any) -> dict[str, str]:
    out = address.clean(v) if isinstance(v, dict) else None
    if out is None:
        raise ValueError("Adresse: Straße mit Hausnummer, Postleitzahl und Ort angeben")
    return out


def _strava(v: Any) -> str:
    v = _text(v, "Strava", 200)
    parts = urlsplit(v if "//" in v else f"https://{v}")
    if parts.scheme != "https" or (parts.hostname or "") not in ("strava.com", "www.strava.com") \
            or len(parts.path.strip("/")) == 0:
        raise ValueError("Strava: Link zum Profil auf strava.com erwartet")
    return f"https://www.strava.com{parts.path.rstrip('/')}"


def _instagram(v: Any) -> str:
    v = _text(v, "Instagram", 200)
    if "instagram.com" in v:
        parts = urlsplit(v if "//" in v else f"https://{v}")
        if (parts.hostname or "") not in ("instagram.com", "www.instagram.com"):
            raise ValueError("Instagram: Name oder Link auf instagram.com erwartet")
        v = parts.path.strip("/").split("/")[0]
    v = v.lstrip("@")
    if not HANDLE.match(v):
        raise ValueError("Instagram: 1 bis 30 Zeichen (Buchstaben, Ziffern, Punkt, Unterstrich)")
    return v


def _birthday(v: Any) -> dict:
    """{day, month, year?, day_month_only}. Ohne Jahr gilt „nur Tag und Monat“; mit Jahr entscheidet das Kennzeichen,
    was andere sehen (der Server gibt das Jahr dann nicht heraus)."""
    if not isinstance(v, dict) or any(not isinstance(v.get(k), int) or isinstance(v.get(k), bool)
                                      for k in ("day", "month")):
        raise ValueError("Geburtstag: Tag und Monat erwartet")
    if not (1 <= v["day"] <= 31 and 1 <= v["month"] <= 12):  # vor date(): riesige Zahlen werfen OverflowError
        raise ValueError("Geburtstag: kein gültiges Datum")
    year = v.get("year")
    if year is not None and (not isinstance(year, int) or isinstance(year, bool)
                             or not 1900 <= year <= datetime.now(UTC).year):
        raise ValueError("Geburtstag: Jahr ungültig")
    try:
        date(year or 2000, v["month"], v["day"])  # 2000 ist ein Schaltjahr: der 29.2. bleibt ohne Jahr möglich
    except ValueError:
        raise ValueError("Geburtstag: kein gültiges Datum") from None
    only = bool(v.get("day_month_only")) or year is None
    return {"day": v["day"], "month": v["month"], "day_month_only": only, **({"year": year} if year else {})}


def _disciplines(v: Any) -> list[str]:
    from . import club_config  # Auswahl aus der Vereinskonfiguration (Admin-Bereich)

    allowed = club_config.disciplines(club_config.cached())
    if not allowed:
        raise ValueError("Disziplinen: Für diesen Verein sind keine Sportarten eingerichtet")
    if not isinstance(v, list) or not 1 <= len(v) <= len(allowed) or any(x not in allowed for x in v):
        raise ValueError("Disziplinen: eine bis mehrere aus der Liste")
    return list(dict.fromkeys(v))


NORMALIZE = {
    "phone": _phone,
    "contact_email": _email,
    "birthday": _birthday,
    "city": lambda v: _text(v, "Wohnort", 80),
    "address": _address,
    "strava": _strava,
    "instagram": _instagram,
    "about": lambda v: _text(v, "Über mich", ABOUT_MAX),
    "disciplines": _disciplines,
}


class SetField(BaseModel):
    """Wert und/oder Freigabe eines Feldes. Ohne `value` ändert der Command nur die Freigabe eines vorhandenen."""

    field: FieldName
    value: Any = None
    visibility: Visibility | None = None

    @model_validator(mode="after")
    def _check(self) -> "SetField":
        if self.value is None and self.visibility is None:
            raise ValueError("Wert oder Freigabe angeben")
        if self.value is not None and self.field in NORMALIZE:  # eigene Felder prüft der Command mit ihrer Definition
            self.value = NORMALIZE[self.field](self.value)
        return self


class ClearField(BaseModel):
    field: FieldName


class SetDisplayName(BaseModel):
    display_name: Annotated[str, Field(min_length=2, max_length=40)]

    @model_validator(mode="after")
    def _check(self) -> "SetDisplayName":
        self.display_name = _text(self.display_name, "Anzeigename", 40)
        if len(self.display_name) < 2:
            raise ValueError("Anzeigename: mindestens 2 Zeichen")
        return self


def _own(f: dict, v: Any) -> str:
    v = v.strip() if isinstance(v, str) else ""
    bad = not v or len(v) > OWN_MAX or CONTROL.search(v) or (f["kind"] == "select" and v not in f["options"])
    if f["kind"] == "date" and not bad:
        try:
            v = date.fromisoformat(v).isoformat()
        except ValueError:
            bad = True
    if bad:
        raise Problem(422, "field_invalid", {
            "text": lambda: say("detail.own_text", "{label}: 1 bis {max} Zeichen", label=f["label"], max=OWN_MAX),
            "select": lambda: say("detail.own_select", "{label}: Bitte eine der Möglichkeiten wählen",
                                  label=f["label"]),
            "date": lambda: say("detail.own_date", "{label}: kein gültiges Datum", label=f["label"])}[f["kind"]]())
    return v


def field_id(member_id: UUID, field: str) -> UUID:
    """Gerät und Server erzeugen dieselbe Zeile (packages/core: stableId('profile_field', …))."""
    return stable("profile_field", member_id, field)


def from_source() -> Problem:
    return Problem(409, "from_source", "Diese Angabe kommt aus der Mitgliederverwaltung und lässt sich hier nicht "
                                       "ändern. Wer sie sieht, bestimmst du.")


def profile_set_field(conn: Connection, actor: UUID, cmd: SetField) -> dict:
    from . import club_config

    cfg = club_config.load(conn)
    own = club_config.own_fields(cfg).get(cmd.field)
    if cmd.value is not None and own is None and cmd.field not in club_config.profile_fields(cfg):
        raise Problem(422, "field_disabled", "Dieses Profilfeld bietet der Verein nicht an")
    if cmd.value is not None and own is not None:
        cmd.value = _own(own, cmd.value)
    free = own is not None and own["kind"] == "text"
    if cmd.value is not None and (free or cmd.field in TEXT_FIELDS):
        conduct.check_can_write(conn, actor, None)  # Freitext für andere: Schreibsperre, Verhaltensregeln
    if (free or cmd.field in FILTERED_FIELDS) and isinstance(cmd.value, str):
        wordfilter.check(conn, cmd.value)
    if cmd.field == "address" and cmd.value is not None:
        wordfilter.check(conn, *cmd.value.values())
    fid = field_id(actor, cmd.field)
    # Eigene Zeile, sichtbar unter RLS: ON CONFLICT ist hier unbedenklich (AGENTS.md, Falle bei fremd sichtbaren Zeilen)
    prev = conn.execute(text("SELECT visibility, origin FROM member_profile_field WHERE id = :id"),
                        {"id": fid}).one_or_none()
    if cmd.value is None:
        if prev is None:
            raise Problem(422, "value_missing", "Für dieses Feld ist noch kein Wert gespeichert")
        conn.execute(text("UPDATE member_profile_field SET visibility = :v, updated_at = now() WHERE id = :id"),
                     {"v": cmd.visibility, "id": fid})
        new = cmd.visibility
    else:
        new = cmd.visibility or (prev.visibility if prev else "nobody")
        # `WHERE origin`: Der Abgleich kann die Zeile gerade eben angelegt haben. Am übernommenen Geburtstag bleibt
        # wählbar, ob andere das Jahr sehen
        saved = conn.execute(
            text("""INSERT INTO member_profile_field (id, member_id, field, value, visibility)
                    VALUES (:id, :m, :f, CAST(:val AS jsonb), :v)
                    ON CONFLICT (id) DO UPDATE SET value = excluded.value, visibility = excluded.visibility,
                      updated_at = now() WHERE member_profile_field.origin = 'self'
                        OR (member_profile_field.field = 'birthday'
                            AND member_profile_field.value - 'day_month_only' = excluded.value - 'day_month_only')"""),
            {"id": fid, "m": actor, "f": cmd.field, "val": json.dumps(cmd.value, ensure_ascii=False), "v": new})
        if not saved.rowcount:
            raise from_source()
    emit(conn, "ProfileFieldChanged", "member", actor, actor,
         {"field": cmd.field, "old_visibility": prev.visibility if prev else None, "new_visibility": new})
    return {"field": cmd.field, "visibility": new}


def profile_clear_field(conn: Connection, actor: UUID, cmd: ClearField) -> dict:
    fid = field_id(actor, cmd.field)
    if conn.execute(text("SELECT origin FROM member_profile_field WHERE id = :id"), {"id": fid}).scalar() == "source":
        raise from_source()
    prev = conn.execute(text("DELETE FROM member_profile_field WHERE id = :id RETURNING visibility"),
                        {"id": fid}).one_or_none()
    if prev is not None:  # unbekanntes Feld löschen ist ein Nichts, auch bei Wiederholung
        emit(conn, "ProfileFieldChanged", "member", actor, actor,
             {"field": cmd.field, "old_visibility": prev.visibility, "new_visibility": None})
    return {"field": cmd.field}


def profile_set_display_name(conn: Connection, actor: UUID, cmd: SetDisplayName) -> dict:
    conduct.check_can_write(conn, actor, None)
    if club_config.real_names(conn):
        me = conn.execute(text("SELECT first_name, last_name FROM member WHERE id = :id"), {"id": actor}).one()
        # Ohne Vor- oder Nachnamen gibt es keinen Klarnamen, dann bleibt der Anzeigename wählbar
        if (me.first_name or "").strip() and (me.last_name or "").strip():
            raise Problem(409, "real_names", "Der Name kommt aus der Mitgliederverwaltung und lässt sich hier nicht "
                                             "ändern")
    wordfilter.check(conn, cmd.display_name)
    # member hat keine RLS; der Command ändert nur die eigene Zeile
    conn.execute(text("UPDATE member SET display_name = :n, updated_at = now() WHERE id = :id"),
                 {"n": cmd.display_name, "id": actor})
    emit(conn, "ProfileUpdated", "member", actor, actor, {"fields": ["display_name"]})
    return {"display_name": cmd.display_name}


HANDLERS: dict = {
    "profile.set_field": (SetField, profile_set_field),
    "profile.clear_field": (ClearField, profile_clear_field),
    "profile.set_display_name": (SetDisplayName, profile_set_display_name),
}


# ---------------------------------------------------------------- REST


@router.get("/members/{member_id}/consent-log")
def consent_log(member_id: UUID, p: CurrentPrincipal) -> dict:
    """Einwilligungsnachweis (F-MEM-03 AK4): die Person selbst (auch über den Sync) und Vereins-Admins, nur online."""
    cols = "id, field, old_visibility, new_visibility, at"
    with tx(p.member_id) as conn:
        if member_id == p.member_id:  # RLS: eigene Zeilen
            rows = conn.execute(text(f"SELECT {cols} FROM consent_log WHERE member_id = :m ORDER BY at DESC, id"),
                                {"m": member_id}).all()
        elif authz.db_is_club_admin(conn, p.member_id):
            rows = conn.execute(text(f"SELECT {cols} FROM cf_consent_log_admin(:m)"), {"m": member_id}).all()
        else:
            raise Problem(403, "forbidden", "Nur die Person selbst und Vereins-Admins sehen den Nachweis")
    return {"member_id": str(member_id),
            "entries": [{"id": str(r.id), "field": r.field, "old": r.old_visibility, "new": r.new_visibility,
                         "at": r.at.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")}
                        for r in rows]}
