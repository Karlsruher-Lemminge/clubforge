"""Abgleich mit der Mitgliederquelle (SPEC.md § 8.2 Schritte 1–7, F-MEM-05, F-RUD-04, F-AUTH-02 AK5, F-ADM-03/04).

`plan()` vergleicht die Datensätze der Quelle mit dem Bestand und liefert Änderungen und Konflikte, `apply()` führt sie
in derselben Transaktion aus. Ein Probelauf ist `plan()` allein. Schutz (wie in sync-easyverein):
- Probelauf vor der ersten Aktivierung bzw. vor der Übernahme eines CSV (prüft die API),
- Löschschutz: mehr als 5 % Deaktivierungen → Abbruch und Alarm an die Vereins-Admins, außer eine Admin-Person hat
  genau diese Zahl für diesen Lauf bestätigt,
- Mehrdeutigkeiten (eine Adresse passt auf mehrere Mitglieder ohne externe ID) nie automatisch auflösen,
- Vereins-Admins, die nicht (mehr) in der Quelle stehen, nicht automatisch deaktivieren: Sonst sperrte der erste Lauf
  die Person aus, die die Quelle eingerichtet hat (Konflikt `admin_missing`; Austritt in der Quelle wirkt dagegen).
Mitglieder werden über die externe ID zugeordnet; Bestandsmitglieder ohne externe ID (Admin/CLI, frühere Importe)
einmalig über eine eindeutige Adresse verknüpft. Anzeigename, Bild und Profilfelder gehören der App (F-MEM-05 AK2).
"""

import hashlib
import json
import logging
import math
import re
import unicodedata
from collections.abc import Mapping, Sequence
from contextlib import nullcontext
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import Connection, text

from . import account_block, google_groups
from .account_block import Block
from .auth import end_login_tickets
from .config import settings
from .crypto import decrypt, encrypt
from .db import engine
from .ids import stable, uuid7
from .member_source import (
    EasyVerein,
    SourceConfig,
    SourceError,
    SourceRecord,
    easyverein_record,
    inspect_easyverein,
    inspect_records,
    parse_csv,
    parse_service,
)
from .outbox import emit

log = logging.getLogger("clubforge.member_sync")
MAX_DEACTIVATE = 0.05
BLOCK_EXPIRES_AFTER_DAYS = 30  # so lange muss eine Person in der Quelle fehlen, bis ihr Sperreintrag verfällt
REPORT_LIMIT = 1000
# Konfliktarten, die ein Lauf selbst feststellt und auch wieder als behoben markiert
DISTINCT = "andere Person"  # sync_conflict.resolution: Datensatz und genannte Personen sind verschieden
RUN_CONFLICTS = ("duplicate_email", "no_email", "ambiguous_match", "admin_missing", "apply_error", "account_block")


def hash_input(content: str) -> str:
    return hashlib.sha256(content.encode()).hexdigest()


@dataclass(frozen=True)
class Current:
    id: UUID
    external_id: str | None
    first_name: str
    last_name: str
    status: str
    joined_year: int | None
    is_club_admin: bool
    emails: tuple[tuple[str, str], ...]
    departments: frozenset[UUID]


@dataclass
class Change:
    op: str  # new | update | deactivate | reactivate
    member_id: UUID
    name: str
    record: SourceRecord | None = None
    fields: dict[str, tuple] = field(default_factory=dict)


@dataclass
class Plan:
    changes: list[Change]
    conflicts: list[dict]
    unmapped_groups: list[str]
    skipped_inactive: int
    active_before: int
    unchanged: int
    # Sperreinträge gelöschter App-Konten (Migration 0050): nicht neu angelegt, bei altem Schlüssel zurückgehalten,
    # über die Adresse erkannt (Eintrag → externe ID), zurückgeholt (Person → Eintrag), Person fehlt in der Quelle
    suppressed: int = 0
    held_back: int = 0
    learned: dict[UUID, str] = field(default_factory=dict)
    returning: dict[UUID, UUID] = field(default_factory=dict)
    # Einträge, deren Person fehlt bzw. da ist; `expired` fehlt schon BLOCK_EXPIRES_AFTER_DAYS
    missing: list[UUID] = field(default_factory=list)
    present: list[UUID] = field(default_factory=list)
    expired: list[UUID] = field(default_factory=list)
    # aktive Mitglieder nach dem Lauf und wie viele davon eine eigene Adresse haben
    active_after: int = 0
    can_login: int = 0

    def count(self, op: str) -> int:
        return sum(1 for c in self.changes if c.op == op)

    @property
    def deactivations(self) -> int:
        return self.count("deactivate")

    @property
    def limit(self) -> int:
        return math.floor(self.active_before * MAX_DEACTIVATE)

    def blocked(self, confirmed: int | None = None) -> bool:
        """Löschschutz: mehr als 5 % der aktiven Mitglieder würden deaktiviert und niemand hat genau das bestätigt."""
        return self.deactivations > self.limit and confirmed != self.deactivations

    def stats(self) -> dict:
        return {"new": self.count("new"), "updated": self.count("update"), "deactivated": self.deactivations,
                "reactivated": self.count("reactivate"), "unchanged": self.unchanged, "conflicts": len(self.conflicts),
                "skipped_inactive": self.skipped_inactive, "active_before": self.active_before,
                "suppressed": self.suppressed, "held_back": self.held_back, "blocks_expired": len(self.expired),
                "active_after": self.active_after, "can_login": self.can_login, "deactivate_limit": self.limit,
                "would_abort": self.blocked()}


def load_current(conn: Connection) -> dict[UUID, Current]:
    rows = conn.execute(text("""
        SELECT m.id, m.external_id, m.first_name, m.last_name, m.status, m.joined_year, m.is_club_admin,
               coalesce((SELECT array_agg(e.source || ' ' || e.email_normalized ORDER BY e.priority, e.email_normalized)
                         FROM member_email e WHERE e.member_id = m.id), '{}') AS emails,
               coalesce((SELECT array_agg(d.department_id) FROM member_department d WHERE d.member_id = m.id),
                        '{}') AS departments
        FROM member m""")).all()
    return {r.id: Current(r.id, r.external_id, r.first_name, r.last_name, r.status, r.joined_year, r.is_club_admin,
                          tuple(tuple(e.split(" ", 1)) for e in r.emails), frozenset(r.departments))  # type: ignore[misc]
            for r in rows}


def _name(first: str, last: str, fallback: str = "") -> str:
    return f"{first} {last}".strip() or fallback


def _word(s: str) -> str:
    plain = unicodedata.normalize("NFKD", s.casefold()).encode("ascii", "ignore").decode()  # casefold: ß → ss
    return re.sub(r"[^a-z]+", " ", plain).strip()


def same_name(rec: SourceRecord, cur: Current) -> bool:
    """Gleicher Nachname und Vorname, auch gekürzt („Max“ und „Maximilian“, erster von mehreren)"""
    a, b = _word(rec.first_name).split(), _word(cur.first_name).split()
    return (_word(rec.last_name) == _word(cur.last_name) != "" and bool(a and b)
            and (a[0].startswith(b[0]) or b[0].startswith(a[0])))


def match_blocks(records: list[SourceRecord], blocks: Sequence[Block]) -> tuple[dict[str, list[Block]], set[UUID]]:
    """Welche Sperreinträge auf welche Datensätze passen (externe ID → Einträge) und welche Adress-Einträge auf mehrere
    Datensätze passen, also niemanden eindeutig meinen."""
    by_hash: dict[str, list[Block]] = {}
    for b in blocks:
        for h in ([b.ext_hash] if b.ext_hash else b.mail_hashes) if b.readable else ():
            by_hash.setdefault(h, []).append(b)
    hits: dict[str, list[Block]] = {}
    count: dict[UUID, int] = {}
    for rec in records if by_hash else ():
        found = by_hash.get(account_block.ext_hash(rec.external_id), [])
        if not found:
            found = [b for _, a in rec.emails for b in by_hash.get(account_block.mail_hash(a), ())]
        if found:
            hits[rec.external_id] = list({b.id: b for b in found}.values())
            for b in hits[rec.external_id]:
                count[b.id] = count.get(b.id, 0) + 1
    return hits, {i for i, n in count.items() if n > 1}


def plan(current: dict[UUID, Current], records: list[SourceRecord], mapping: dict[str, UUID],
         blocks: Sequence[Block] = (), owners: Mapping[str, UUID] | None = None,
         distinct: Mapping[str, set[UUID]] | None = None) -> Plan:
    """Reine Funktion: Bestand + Quelle → Änderungen und Konflikte (SPEC.md § 8.2 Schritte 2–7). `blocks`: gelöschte
    App-Konten; wer dazu passt, wird nicht angelegt, und im Zweifel niemand (Konflikt `account_block`).
    `owners`: festgelegt, wer eine geteilte Adresse benutzt (`email_owner`); dann ist sie kein Konflikt.
    `distinct`: externe ID → Personen, die laut Vereins-Admin jemand anderes sind."""
    owners, distinct = owners or {}, distinct or {}
    lower_map = {k.strip().lower(): v for k, v in mapping.items()}
    by_ext = {c.external_id: c for c in current.values() if c.external_id}
    unlinked: dict[str, set[UUID]] = {}
    for c in current.values():
        if c.external_id is None:
            for _, addr in c.emails:
                unlinked.setdefault(addr, set()).add(c.id)
    changes: list[Change] = []
    conflicts: list[dict] = []
    unmapped: set[str] = set()
    seen: set[UUID] = set()
    claimed: set[UUID] = set()  # wartet auf Bestätigung: bleibt unverändert, auch nicht deaktiviert
    skipped_inactive = unchanged = suppressed = held_back = 0
    learned: dict[UUID, str] = {}
    returning: dict[UUID, UUID] = {}

    def candidates(r: SourceRecord) -> set[UUID]:
        return {m for _, a in r.emails for m in unlinked.get(a, ())} - distinct.get(r.external_id, set())

    # Mehrere Datensätze (auch ausgetretene) nennen dieselbe Person: Der erste bekäme sonst ihr Konto
    claims: dict[UUID, int] = {}
    for r in records:
        for m in candidates(r) if r.external_id not in by_ext else ():
            claims[m] = claims.get(m, 0) + 1
    hits, shared = match_blocks([r for r in records if r.active and r.external_id not in by_ext], blocks)
    # Ein alter Schlüssel (CF_SECRET_KEY gewechselt): Jede neue Person könnte ein gelöschtes Konto sein
    unreadable = sum(not b.readable for b in blocks)
    # Endzustand je aktivem Mitglied für die Adress-Konflikte: id → (Name, Adressen, Schlüssel)
    final: dict[UUID, tuple[str, tuple[tuple[str, str], ...], str]] = {}

    def departments(rec: SourceRecord) -> frozenset[UUID]:
        out = set()
        for g in rec.groups:
            d = lower_map.get(g.lower())
            if d is None:
                unmapped.add(g)
            else:
                out.add(d)
        return frozenset(out)

    for rec in records:
        cur = by_ext.get(rec.external_id)
        linked = False
        if cur is None:
            cands = sorted(candidates(rec) - seen)
            hit = hits.get(rec.external_id, [])
            if hit and (len(hit) > 1 or hit[0].id in shared or (cands and not hit[0].released)):
                conflicts.append({"kind": "account_block", "key": f"ext:{rec.external_id}",
                                  "member_ids": [str(m) for m in cands], "email": None,
                                  "detail": f"{_name(rec.first_name, rec.last_name)} (externe ID {rec.external_id}) "
                                            "teilt eine Adresse mit einem gelöschten App-Konto und wird nicht "
                                            "übernommen, bis die Adressen in der Quelle eindeutig sind"})
                seen.update(cands)  # bleiben unverändert, auch nicht deaktiviert
                continue
            if hit and not hit[0].released:
                suppressed += 1
                if hit[0].ext_hash is None:
                    learned[hit[0].id] = rec.external_id
                continue
            if len(cands) > 1:
                conflicts.append({"kind": "ambiguous_match", "key": f"ext:{rec.external_id}",
                                  "member_ids": [str(m) for m in cands], "email": rec.emails[0][1],
                                  "detail": f"{_name(rec.first_name, rec.last_name)} (externe ID {rec.external_id}) "
                                            f"passt auf {len(cands)} Mitglieder ohne externe ID"})
                seen.update(cands)  # bleiben unverändert, auch nicht deaktiviert
                continue
            # Eine Adresse aus der Quelle belegt nicht, dass sie der Person gehört: Dort trägt sie sie oft selbst ein.
            # Von selbst geht ein Konto nur bei gleichem Namen über, das eines Admins nie; sonst bestätigt es ein
            # Vereins-Admin
            target = current[cands[0]] if cands else None
            if target and (target.is_club_admin or claims[target.id] > 1 or not same_name(rec, target)):
                if not rec.active:
                    skipped_inactive += 1
                    continue
                conflicts.append({"kind": "ambiguous_match", "key": f"ext:{rec.external_id}",
                                  "member_ids": [str(target.id)], "email": rec.emails[0][1],
                                  "detail": f"{_name(rec.first_name, rec.last_name)} (externe ID {rec.external_id}) "
                                            f"nennt eine Adresse von {_name(target.first_name, target.last_name)}"})
                claimed.add(target.id)
                continue
            if cands:
                cur, linked = current[cands[0]], True
        if cur is None:
            if not rec.active:
                skipped_inactive += 1
                continue
            if unreadable and not hit:
                held_back += 1
                continue
            mid = stable("member_ext", rec.external_id)
            if mid in current:  # Wiedereintritt nach der Anonymisierung: die alte Person bleibt anonym (H1)
                mid = uuid7()
            name = _name(rec.first_name, rec.last_name, f"Mitglied {rec.external_id}")
            changes.append(Change("new", mid, name, rec, {
                "first_name": (None, rec.first_name), "last_name": (None, rec.last_name),
                "joined_year": (None, rec.joined_year), "emails": ((), rec.emails),
                "departments": (frozenset(), departments(rec))}))
            final[mid] = (name, rec.emails, f"ext:{rec.external_id}")
            if hit:
                returning[mid] = hit[0].id
            continue
        if linked and hit:
            returning[cur.id] = hit[0].id
        seen.add(cur.id)
        fields: dict[str, tuple] = {}
        if linked:
            fields["external_id"] = (None, rec.external_id)
        for key, new in (("first_name", rec.first_name), ("last_name", rec.last_name),
                         ("joined_year", rec.joined_year), ("emails", rec.emails), ("departments", departments(rec))):
            old = getattr(cur, key)
            if old != new:
                fields[key] = (old, new)
        name = _name(rec.first_name, rec.last_name, f"Mitglied {rec.external_id}")
        if rec.active and cur.status == "inactive":
            changes.append(Change("reactivate", cur.id, name, rec, {**fields, "status": ("inactive", "active")}))
        elif not rec.active and cur.status == "active":
            changes.append(Change("deactivate", cur.id, name, rec, {**fields, "status": ("active", "inactive")}))
        elif fields:
            changes.append(Change("update", cur.id, name, rec, fields))
        else:
            unchanged += 1
        if rec.active and cur.status in ("active", "inactive"):
            final[cur.id] = (name, rec.emails, f"ext:{rec.external_id}")

    for c in current.values():
        if c.id in seen or c.id in claimed or c.status != "active":
            continue
        name = _name(c.first_name, c.last_name)
        if c.is_club_admin:
            conflicts.append({"kind": "admin_missing", "key": f"member:{c.id}", "member_ids": [str(c.id)],
                              "email": c.emails[0][1] if c.emails else None,
                              "detail": f"{name} ist Vereins-Admin, steht aber nicht in der Quelle; bleibt aktiv"})
            final[c.id] = (name, c.emails, f"member:{c.id}")
            continue
        changes.append(Change("deactivate", c.id, name, None, {"status": ("active", "inactive")}))

    # Adress-Konflikte im Endzustand (Schritt 7): geteilte Adresse, keine Adresse
    holders: dict[str, list[UUID]] = {}
    for mid, (name, emails, key) in final.items():
        if not emails:
            conflicts.append({"kind": "no_email", "key": key, "member_ids": [str(mid)], "email": None,
                              "detail": f"{name} hat keine E-Mail-Adresse und kann sich nicht anmelden"})
        for _, addr in emails:
            holders.setdefault(addr, []).append(mid)
    for addr, mids in sorted(holders.items()):
        if len(mids) > 1 and owners.get(addr) not in mids:
            names = ", ".join(sorted(final[m][0] for m in mids))
            conflicts.append({"kind": "duplicate_email", "key": addr, "member_ids": sorted(str(m) for m in mids),
                              "email": addr, "detail": f"Adresse gehört mehreren aktiven Mitgliedern: {names}"})
    if held_back:
        conflicts.append({"kind": "account_block", "key": "unreadable", "member_ids": [], "email": None,
                          "detail": f"{held_back} neue Personen nicht übernommen: {unreadable} Sperreinträge "
                                    "gelöschter App-Konten stammen von einem früheren CF_SECRET_KEY und sind "
                                    "nicht mehr lesbar"})
    active_before = sum(1 for c in current.values() if c.status == "active")
    # Verfall nur, wenn die Quelle überhaupt jemanden liefert; ein Eintrag mit fremdem Schlüssel verfällt nie von selbst
    present = {b.id for found in hits.values() for b in found}
    gone = [b for b in blocks if b.readable and b.id not in present] if any(r.active for r in records) else []
    # Ein einzelner Lauf ohne die Person (Fehler in der Quelle) darf ihre Sperren nicht löschen
    expired = [b.id for b in gone if b.missing_days is not None and b.missing_days >= BLOCK_EXPIRES_AFTER_DAYS]
    missing = [b.id for b in gone if b.id not in expired]
    return Plan(changes, conflicts, sorted(unmapped), skipped_inactive, active_before, unchanged, suppressed, held_back,
                learned, returning, missing, sorted(present), expired, len(final),
                sum(any(len(holders[a]) == 1 or owners.get(a) == mid for _, a in emails)
                    for mid, (_, emails, _) in final.items()))


# ---------------------------------------------------------------- Ausführen


def _set_emails(conn: Connection, member_id: UUID, emails: tuple[tuple[str, str], ...]) -> None:
    # Eine bestätigte Adresse bleibt es, auch mit anderer Reihenfolge oder Herkunft (Migration 0070)
    confirmed = dict(conn.execute(text("DELETE FROM member_email WHERE member_id = :m "
                                       "RETURNING email_normalized, confirmed_at"), {"m": member_id}).tuples().all())
    for prio, (kind, addr) in enumerate(emails, start=1):
        conn.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority, confirmed_at)
                             VALUES (:id, :m, :e, :s, :p, :c)"""),
                     {"id": stable("member_email", member_id, addr), "m": member_id, "e": addr, "s": kind, "p": prio,
                      "c": confirmed.get(addr)})


def _set_departments(conn: Connection, member_id: UUID, departments: frozenset[UUID]) -> None:
    conn.execute(text("DELETE FROM member_department WHERE member_id = :m AND NOT (department_id = ANY(:d))"),
                 {"m": member_id, "d": list(departments)})
    for d in departments:
        conn.execute(text("""INSERT INTO member_department (id, member_id, department_id) VALUES (:id, :m, :d)
                             ON CONFLICT (member_id, department_id) DO NOTHING"""),
                     {"id": stable("member_department", member_id, d), "m": member_id, "d": d})


def deactivate_access(conn: Connection, member_id: UUID) -> None:
    """Zugang sofort beenden (§ 10.4): Sitzungen widerrufen, Einmal-Codes und Push-Abos löschen, iCal-Tokens ungültig
    machen."""
    conn.execute(text("""UPDATE session SET revoked_at = now(), revoked_reason = 'inactive'
                         WHERE member_id = :m AND revoked_at IS NULL"""), {"m": member_id})
    end_login_tickets(conn, member_id)
    conn.execute(text("DELETE FROM push_subscription WHERE member_id = :m"), {"m": member_id})
    conn.execute(text("UPDATE ical_token SET revoked_at = now() WHERE member_id = :m AND revoked_at IS NULL"),
                 {"m": member_id})


def sync_department_rudel(conn: Connection) -> tuple[int, int]:
    """Abteilungs-Rudel (F-RUD-04 AK2): aktive Mitglieder der Abteilung automatisch aufnehmen (source `auto`), bei
    Wechsel oder Austritt entfernen. Rudel-Admins bleiben (sonst stünde das Rudel ohne Admin da). Wer sein App-Konto
    gelöscht hat (Migration 0050), wird in der Bedenkzeit nicht neu aufgenommen, bleibt aber drin. Führt auch Google die
    Gruppe, geht niemand hier hinaus, sondern wechselt die Herkunft (`google_groups.hand_over`)."""
    want = set(conn.execute(text("""
        SELECT r.id, md.member_id FROM rudel r
        JOIN member_department md ON md.department_id = r.department_id
        JOIN member m ON m.id = md.member_id AND m.status = 'active'
        WHERE r.kind = 'department_auto' AND r.archived_at IS NULL""")).tuples().all())
    have = conn.execute(text("""
        SELECT rm.rudel_id, rm.member_id, rm.source, rm.role FROM rudel_membership rm
        JOIN rudel r ON r.id = rm.rudel_id AND r.kind = 'department_auto' AND r.archived_at IS NULL""")).all()
    present = {(h.rudel_id, h.member_id) for h in have}
    gone = set(conn.execute(text("SELECT id FROM member WHERE app_deletion_at IS NOT NULL")).scalars())
    added = sorted((r, m) for r, m in want - present if m not in gone)
    removed = sorted((h.rudel_id, h.member_id) for h in have
                     if (h.rudel_id, h.member_id) not in want and h.source == "auto" and h.role == "member")
    for rid, mid in added:
        conn.execute(text("""INSERT INTO rudel_membership (id, rudel_id, member_id, role, source)
                             VALUES (:id, :r, :m, 'member', 'auto') ON CONFLICT (rudel_id, member_id) DO NOTHING"""),
                     {"id": stable("rudel_membership", rid, mid), "r": rid, "m": mid})
        emit(conn, "RudelMemberJoined", "rudel", rid, None, {"member_id": mid, "source": "auto"})
    google = google_groups.hand_over(conn) if removed else set()
    handed = [(r, m) for r, m in removed if r in google]
    for rid, mid in handed:
        conn.execute(text("""UPDATE rudel_membership SET source = 'google', updated_at = now()
                             WHERE rudel_id = :r AND member_id = :m"""), {"r": rid, "m": mid})
    if handed:
        google_groups.soon(conn)
    removed = [x for x in removed if x[0] not in google]
    for rid, mid in removed:
        conn.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"), {"r": rid, "m": mid})
        emit(conn, "RudelMemberLeft", "rudel", rid, None, {"member_id": mid, "removed_by": None, "source": "auto"})
    return len(added), len(removed)


def _apply_change(conn: Connection, c: Change, run_id: UUID) -> None:
    f = c.fields
    if c.op == "new":
        rec = c.record
        assert rec is not None
        conn.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, email, status,
                                                 joined_year, external_id)
                             VALUES (:id, :dn, :fn, :ln, :e, 'active', :y, :x)"""),
                     {"id": c.member_id, "dn": c.name, "fn": rec.first_name, "ln": rec.last_name,
                      "e": rec.emails[0][1] if rec.emails else None, "y": rec.joined_year,
                      "x": rec.external_id})
        _set_emails(conn, c.member_id, rec.emails)
        _set_departments(conn, c.member_id, f["departments"][1])
        emit(conn, "MemberProvisioned", "member", c.member_id, None,
             {"external_id": rec.external_id, "run_id": run_id})
        return
    sets = {k: f[k][1] for k in ("first_name", "last_name", "joined_year", "external_id") if k in f}
    if "emails" in f:
        sets["email"] = f["emails"][1][0][1] if f["emails"][1] else None
        _set_emails(conn, c.member_id, f["emails"][1])
        end_login_tickets(conn, c.member_id)  # ein Link an die alte Adresse gilt nicht weiter
    if "departments" in f:
        _set_departments(conn, c.member_id, f["departments"][1])
    if c.op == "deactivate":
        sets |= {"status": "inactive", "deactivated_at": datetime.now(UTC)}
    elif c.op == "reactivate":
        sets |= {"status": "active", "deactivated_at": None}
    if sets:
        assign = ", ".join(f"{k} = :{k}" for k in sets)
        conn.execute(text(f"UPDATE member SET {assign}, updated_at = now() WHERE id = :id"),
                     {**sets, "id": c.member_id})
    if c.op == "deactivate":
        deactivate_access(conn, c.member_id)
        emit(conn, "MemberDeactivated", "member", c.member_id, None, {"run_id": run_id})
    elif c.op == "reactivate":
        emit(conn, "MemberReactivated", "member", c.member_id, None, {"run_id": run_id})
    else:
        emit(conn, "MemberUpdated", "member", c.member_id, None, {"fields": sorted(f), "run_id": run_id})


def apply(conn: Connection, p: Plan, run_id: UUID) -> dict:
    """Führt einen Plan aus (in der Transaktion des Aufrufers); liefert die neu aufgetretenen Konflikte. Jede Person in
    einem eigenen Savepoint: Ein unerwarteter Fehler bei einer Person hält die anderen nicht auf und wird ein Konflikt
    mit Person und Fehlerart (H1), statt den ganzen Lauf scheitern zu lassen."""
    errors = []
    for c in p.changes:
        try:
            with conn.begin_nested():
                _apply_change(conn, c, run_id)
                if c.member_id in p.returning:
                    account_block.give_back(conn, p.returning[c.member_id], c.member_id)
        except Exception as e:
            log.exception("Abgleich: %s (%s) nicht übernommen", c.member_id, c.op)
            rec = c.record
            errors.append({"kind": "apply_error", "key": f"ext:{rec.external_id}" if c.op == "new" and rec
                           else f"member:{c.member_id}", "member_ids": [str(c.member_id)],
                           "email": rec.emails[0][1] if rec and rec.emails else None,
                           "detail": f"{c.name}: nicht übernommen ({type(e).__name__}), bitte prüfen"})
    for block, ext in p.learned.items():
        account_block.learn(conn, block, ext)
    account_block.note_missing(conn, p.missing, p.present)
    conn.execute(text("DELETE FROM app_account_block WHERE id = ANY(:i)"), {"i": p.expired})
    added, removed = sync_department_rudel(conn)
    new_conflicts = record_conflicts(conn, p.conflicts + errors)
    return {"rudel_added": added, "rudel_removed": removed, "new_conflicts": new_conflicts, "apply_errors": len(errors)}


def sync_identities(conn: Connection, records: list[SourceRecord], providers: list[str]) -> dict:
    """Kennungen aus der Quelle (SPEC-anmeldung § 3) als `member_identity (origin = source)`, nur für die Wege, die
    die Konfiguration nennt und die es gibt. Je Person ersetzt; eine Kennung, die schon jemand anderem gehört, bleibt
    dort (gezählt als `taken`)."""
    out = {"added": 0, "removed": 0, "taken": 0}
    known = set(conn.execute(text("SELECT id FROM auth_provider WHERE id = ANY(:p)"),
                             {"p": providers}).scalars().all())
    if not known:
        return out
    ids = dict(conn.execute(text("SELECT external_id, id FROM member WHERE external_id = ANY(:x)"),
                            {"x": [r.external_id for r in records]}).tuples().all())
    for rec in records:
        mid = ids.get(rec.external_id)
        if mid is None:
            continue
        want = {(p, s) for p, s in rec.identities if p in known}
        have = set(conn.execute(text("""SELECT provider, subject FROM member_identity
                                        WHERE member_id = :m AND origin = 'source' AND provider = ANY(:p)"""),
                                {"m": mid, "p": list(known)}).tuples().all())
        for p, s in have - want:
            conn.execute(text("""DELETE FROM member_identity WHERE member_id = :m AND provider = :p AND subject = :s
                                 AND origin = 'source'"""), {"m": mid, "p": p, "s": s})
            out["removed"] += 1
        for p, s in want - have:
            n = conn.execute(text("""INSERT INTO member_identity AS i (id, provider, subject, member_id, origin)
                                     VALUES (:id, :p, :s, :m, 'source') ON CONFLICT (provider, subject)
                                     DO UPDATE SET origin = 'source' WHERE i.member_id = excluded.member_id"""),
                             {"id": stable("member_identity", p, s), "p": p, "s": s, "m": mid}).rowcount
            out["added" if n else "taken"] += 1
    return out


# Profilfeld → Zahlen im Bericht, Hinweis ohne Werte
FROM_SOURCE = {
    "address": ("addresses", "Die Quelle liefert keine vollständigen Adressen: vorhandene bleiben unverändert"),
    "phone": ("phones", "Die Quelle liefert keine Telefonnummern: vorhandene bleiben unverändert"),
    "birthday": ("birthdays", "Die Quelle liefert keine Geburtsdaten: vorhandene bleiben unverändert"),
}


def sync_field(conn: Connection, records: list[SourceRecord], name: str) -> dict | None:
    """Anschrift, Telefon oder Geburtstag der Quelle ins Profilfeld (F-MEM-05 AK4), None ohne eingeschaltete Übernahme.
    Neu immer
    mit Freigabe „niemand“; eine vorhandene Freigabe und selbst Eingetragenes bleiben. Zurück gehen nur Zahlen: Die
    Werte stehen weder im Bericht noch in Ereignissen. Liefert die Quelle gar keine, fehlen ihr Spalten oder Rechte:
    Dann bleibt alles, sonst gingen alle Freigaben verloren."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_address_import'))"))
    if not conn.execute(text(f"SELECT cf_{name}_import()")).scalar():
        return None
    want = {r.external_id: getattr(r, name) for r in records}
    out = {"delivered": sum(a is not None for a in want.values()), "added": 0, "changed": 0, "removed": 0, "own": 0}
    if not out["delivered"]:
        return out
    ids = conn.execute(text("""SELECT id, external_id FROM member WHERE external_id = ANY(:x) AND status = 'active'
                                 AND anonymized_at IS NULL AND app_deletion_at IS NULL"""),
                       {"x": list(want)}).all()
    have = {r.member_id: r for r in conn.execute(
        text("""SELECT member_id, value, origin FROM member_profile_field
                WHERE field = :f AND member_id = ANY(:m)"""), {"f": name, "m": [r.id for r in ids]})}
    for mid, ext in ids:
        new, row = want[ext], have.get(mid)
        if new and row is not None and name == "birthday":  # ob andere das Jahr sehen, bestimmt die Person
            new = {**new, "day_month_only": row.value.get("day_month_only", True)}
        p = {"id": stable("profile_field", mid, name), "m": mid, "f": name,
             "v": json.dumps(new, ensure_ascii=False) if new else None}
        if row is not None and row.origin == "self":
            out["own"] += 1
        elif row is None and new:
            out["added"] += conn.execute(text("""
                INSERT INTO member_profile_field (id, member_id, field, value, visibility, origin)
                VALUES (:id, :m, :f, CAST(:v AS jsonb), 'nobody', 'source') ON CONFLICT DO NOTHING"""),
                p).rowcount
        elif row is not None and not new:
            out["removed"] += conn.execute(text("""DELETE FROM member_profile_field
                                                   WHERE id = :id AND origin = 'source'"""), p).rowcount
        elif row is not None and row.value != new:
            out["changed"] += conn.execute(text("""UPDATE member_profile_field SET value = CAST(:v AS jsonb),
                                                     updated_at = now() WHERE id = :id AND origin = 'source'"""),
                                           p).rowcount
    return out


def sync_traits(conn: Connection, records: list[SourceRecord]) -> dict | None:
    """Jahrgang und Geschlecht nach `member_trait` (F-MEM-05 AK6), None ohne eingeschaltete Übernahme. Zurück gehen nur
    Zahlen. Wer in der Quelle fehlt oder ausgetreten ist, verliert die Zeile; liefert sie gar nichts, bleibt alles."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_address_import'))"))
    if not conn.execute(text("SELECT cf_traits_import()")).scalar():
        return None
    want = {r.external_id: r.traits for r in records if r.traits}
    out = {"delivered": len(want), "changed": 0, "removed": 0}
    if not want:
        return out
    ids = conn.execute(text("""SELECT id, external_id FROM member WHERE external_id = ANY(:x) AND status = 'active'
                                 AND anonymized_at IS NULL AND app_deletion_at IS NULL"""), {"x": list(want)}).all()
    for mid, ext in ids:
        year, gender = want[ext]
        out["changed"] += conn.execute(text("""
            INSERT INTO member_trait AS t (member_id, birth_year, gender) VALUES (:m, :y, :g)
            ON CONFLICT (member_id) DO UPDATE SET birth_year = excluded.birth_year, gender = excluded.gender
            WHERE (t.birth_year, t.gender) IS DISTINCT FROM (excluded.birth_year, excluded.gender)"""),
            {"m": mid, "y": year, "g": gender}).rowcount
    out["removed"] = conn.execute(text("DELETE FROM member_trait WHERE member_id <> ALL(:m)"),
                                  {"m": [mid for mid, _ in ids]}).rowcount
    return out


def record_conflicts(conn: Connection, conflicts: list[dict]) -> int:
    """Konflikte festhalten (einer je Ursache); was ein Lauf nicht mehr findet, gilt als behoben."""
    new = 0
    for c in conflicts:
        row = conn.execute(text("""
            INSERT INTO sync_conflict (id, kind, key, member_ids, email, detail)
            VALUES (:id, :k, :key, CAST(:m AS uuid[]), :e, :d)
            ON CONFLICT (kind, key) DO UPDATE SET member_ids = excluded.member_ids, email = excluded.email,
              detail = excluded.detail, last_seen_at = now(),
              first_seen_at = CASE WHEN sync_conflict.resolved_at IS NULL THEN sync_conflict.first_seen_at
                                   ELSE now() END,
              resolved_at = NULL, resolved_by = NULL, resolution = NULL
            RETURNING (xmax = 0) AS inserted, first_seen_at = last_seen_at AS fresh"""),
            {"id": uuid7(), "k": c["kind"], "key": c["key"], "m": c["member_ids"], "e": c["email"],
             "d": c["detail"]}).one()
        new += bool(row.inserted or row.fresh)
    keys = [f"{c['kind']}/{c['key']}" for c in conflicts]
    conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolution = 'behoben'
                         WHERE resolved_at IS NULL AND kind = ANY(:kinds) AND NOT (kind || '/' || key = ANY(:keys))"""),
                 {"kinds": list(RUN_CONFLICTS), "keys": keys})
    return new


def load_distinct(conn: Connection) -> dict[str, set[UUID]]:
    """„Jemand anderes“ aus den Konflikten: gilt, bis der nächste Abgleich die Person mit eigener externer ID anlegt"""
    return {r.key.removeprefix("ext:"): set(r.member_ids) for r in conn.execute(text(
        "SELECT key, member_ids FROM sync_conflict WHERE kind = 'ambiguous_match' AND resolution = :r"),
        {"r": DISTINCT})}


def report(p: Plan, names: dict[UUID, str]) -> dict:
    """Bericht für die Admin-Seite (F-ADM-03): Änderungen mit Vorher/Nachher, Konflikte, unbekannte Gruppen."""

    def show(key: str, v: object) -> object:
        if key == "emails":
            return [addr for _, addr in v]  # type: ignore[attr-defined]
        if key == "departments":
            return sorted(names.get(d, str(d)) for d in v)  # type: ignore[attr-defined]
        return v

    order = {"deactivate": 0, "reactivate": 1, "new": 2, "update": 3}
    changes = [{"op": c.op, "member_id": str(c.member_id), "name": c.name,
                "external_id": c.record.external_id if c.record else None,
                "fields": {k: [show(k, old), show(k, new)] for k, (old, new) in c.fields.items()}}
               for c in sorted(p.changes, key=lambda c: (order[c.op], c.name))]
    return {"changes": changes[:REPORT_LIMIT], "changes_truncated": max(0, len(changes) - REPORT_LIMIT),
            "conflicts": p.conflicts[:REPORT_LIMIT], "unmapped_groups": p.unmapped_groups}


# ---------------------------------------------------------------- Läufe (Worker)


def _source_row(conn: Connection):
    return conn.execute(text("SELECT * FROM member_source WHERE id = 1")).one()


def store_token(token: str) -> None:
    """Neues easyVerein-Token speichern (eigene Transaktion: das alte ist ab jetzt ungültig)."""
    with engine.begin() as conn:
        conn.execute(text("""UPDATE member_source SET secret_enc = :s, secret_refreshed_at = now(), updated_at = now()
                             WHERE id = 1"""), {"s": encrypt(token)})
    log.info("easyVerein-Token erneuert")


def easyverein_client(src, transport=None) -> EasyVerein:
    if not src.secret_enc:
        raise SourceError("Kein easyVerein-Token eingetragen")
    cfg = SourceConfig.model_validate(src.config)
    return EasyVerein(cfg.easyverein_url, decrypt(src.secret_enc), store_token, transport=transport)


def fetch_records(src, run, transport=None) -> tuple[list[SourceRecord], list[dict], list[dict]]:
    """Datensätze der Quelle (außerhalb jeder Transaktion: easyVerein kann dauern)."""
    if run.source == "csv":
        res = parse_csv(run.input or "", SourceConfig.model_validate(src.config).csv_columns)
        return res.records, res.errors, res.warnings
    if run.source == "service":
        res = parse_service(run.input or "")
        return res.records, res.errors, res.warnings
    cfg = SourceConfig.model_validate(src.config)
    client = easyverein_client(src, transport)
    today = datetime.now(ZoneInfo(settings.tz)).date()  # Austritt „heute“ nach Vereinszeit
    with engine.connect() as conn:
        wanted = conn.execute(text(
            "SELECT cf_address_import(), cf_phone_import(), cf_traits_import(), cf_birthday_import()")).one()
    raw = client.members(today, *wanted)
    client.refresh_if_needed()
    records, warnings = [], []
    for m in raw:
        rec = easyverein_record(m, today, cfg.workspace_field, cfg.email_fields, cfg.identity_fields,
                                cfg.skip_fields)
        if rec is None:
            continue
        if not rec.first_name and not rec.last_name:
            warnings.append({"external_id": rec.external_id, "warning": "ohne Namen"})
        records.append(rec)
    return records, [], warnings


def inspect(src, run, transport=None) -> dict:
    """Felder und Gruppen der Quelle, damit die Verwaltung sie zur Auswahl stellt (keine Personen im Bericht)."""
    if run.source == "easyverein":
        client = easyverein_client(src, transport)
        raw = client.members(datetime.now(ZoneInfo(settings.tz)).date())
        client.refresh_if_needed()
        return inspect_easyverein(raw)
    records, errors, _ = fetch_records(src, run)
    return inspect_records(records) | {"errors": errors[:50]}


def execute(run_id: UUID, transport=None) -> str:
    """Einen angelegten Lauf ausführen: Quelle lesen, planen, Schutz prüfen, übernehmen, Zitadel nachziehen."""
    with engine.begin() as conn:
        run = conn.execute(text("""UPDATE sync_run SET status = 'running', started_at = now()
                                   WHERE id = :id AND status = 'queued' RETURNING *"""), {"id": run_id}).one_or_none()
        if run is None:
            return "skipped"
        src = _source_row(conn)
    if run.source == "service" and not run.dry_run and (
            src.kind != "service" or not src.enabled
            or (src.config or {}).get("service_account") != str(run.account_id)):
        why = "Die Quelle wurde inzwischen geändert oder abgeschaltet: nichts übernommen"
        return _finish(run, "failed", {}, {"errors": [{"error": why}]}, why)
    try:
        if run.trigger == "inspect":
            return _finish(run, "ok", {}, inspect(src, run, transport), None)
        records, errors, warnings = fetch_records(src, run, transport)
    except SourceError as e:
        return _finish(run, "failed", {}, {"errors": [{"error": str(e)}]}, str(e))
    cfg = SourceConfig.model_validate(src.config)
    with engine.begin() as conn:
        # ein Abgleich zur Zeit; Probeläufe und Abgleich sehen denselben Bestand
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('cf_member_sync'))"))
        names = dict(conn.execute(text("SELECT id, name FROM department")).tuples().all())
        p = plan(load_current(conn), records, cfg.departments, account_block.load(conn),
                 dict(conn.execute(text("SELECT email_normalized, member_id FROM email_owner")).tuples().all()),
                 load_distinct(conn))
        rep = report(p, names) | {"errors": errors, "warnings": warnings[:REPORT_LIMIT]}
        stats = p.stats() | {"records": len(records)}
        if errors:
            status, error = "failed", f"{len(errors)} fehlerhafte Zeilen: nichts übernommen"
        elif run.dry_run:
            status, error = "ok", None
        elif p.blocked(run.confirm_deactivations):
            status = "aborted"
            error = (f"Löschschutz: {p.deactivations} von {p.active_before} aktiven Mitgliedern würden deaktiviert "
                     f"(erlaubt sind {p.limit}); nichts übernommen")
        else:
            stats |= apply(conn, p, run.id)
            stats["identities"] = sync_identities(conn, records, [f.provider for f in cfg.identity_fields])
            for name, (key, none) in FROM_SOURCE.items():
                if (n := sync_field(conn, records, name)) is not None:
                    stats[key] = n
                    if not n["delivered"]:
                        rep["warnings"] = [{"warning": none}, *rep["warnings"]]
            if (n := sync_traits(conn, records)) is not None:
                stats["traits"] = n
                if not n["delivered"]:
                    rep["warnings"] = [{"warning": "Die Quelle liefert weder Geburtsdatum noch Geschlecht: vorhandene "
                                                   "Angaben bleiben unverändert"}, *rep["warnings"]]
            status, error = "ok", None
        # in derselben Transaktion: Ein übernommener Abgleich ohne Bericht sähe wie ein gescheiterter aus
        _finish(run, status, stats, rep, error, conn)
    if status == "ok" and not run.dry_run and cfg.provision_zitadel:
        from .zitadel import provision

        try:
            rep["provisioning"] = provision(cfg)
        except Exception as e:  # der Abgleich selbst ist übernommen, der Lauf bleibt `ok`
            log.exception("Provisionierung nach dem Abgleich %s gescheitert", run.id)
            rep["provisioning"] = {"errors": [{"error": type(e).__name__}]}
        errors = len(rep["provisioning"]["errors"])
        with engine.begin() as conn:
            conn.execute(text("""UPDATE sync_run SET report = CAST(:r AS jsonb), stats = stats || CAST(:s AS jsonb)
                                 WHERE id = :id"""), {"r": json.dumps(rep, default=str), "id": run.id,
                                                      "s": json.dumps({"provisioning_errors": errors})})
            if errors:
                emit(conn, "MemberSyncConflict", "sync_run", run.id, run.requested_by,
                     {"new_conflicts": 0, "provisioning_errors": errors})
    return status


def _finish(run, status: str, stats: dict, rep: dict, error: str | None, conn: Connection | None = None) -> str:
    with engine.begin() if conn is None else nullcontext(conn) as conn:
        conn.execute(text("""UPDATE sync_run SET status = :s, stats = CAST(:st AS jsonb), report = CAST(:r AS jsonb),
                                                 error = :e, finished_at = now() WHERE id = :id"""),
                     {"s": status, "st": json.dumps(stats, default=str), "r": json.dumps(rep, default=str),
                      "e": error, "id": run.id})
        if status in ("failed", "aborted"):
            emit(conn, "MemberSyncFailed", "sync_run", run.id, run.requested_by,
                 {"status": status, "error": error, "dry_run": run.dry_run})
        elif not run.dry_run and stats.get("new_conflicts"):
            emit(conn, "MemberSyncConflict", "sync_run", run.id, run.requested_by,
                 {"new_conflicts": stats["new_conflicts"], "provisioning_errors": 0})
    log.info("Abgleich %s (%s): %s", run.id, "Probelauf" if run.dry_run else run.source, status)
    return status


def schedule_due(last: datetime | None, now: datetime, hours: int) -> bool:
    return last is None or now - last >= timedelta(hours=hours)


def sync_once(now: datetime | None = None) -> int:
    """Worker: angelegte Läufe ausführen; im eingestellten Takt (`interval_hours`) einen Abgleich anlegen, wenn die
    Quelle aktiv ist."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        src = _source_row(conn)
        if src.kind == "easyverein" and src.enabled:
            last = conn.execute(text("""SELECT max(created_at) FROM sync_run
                                        WHERE trigger = 'schedule'""")).scalar()
            if schedule_due(last, now, SourceConfig.model_validate(src.config).interval_hours):
                conn.execute(text("""INSERT INTO sync_run (id, source, dry_run, trigger)
                                     VALUES (:id, 'easyverein', false, 'schedule')"""), {"id": uuid7()})
        queued = conn.execute(text("""SELECT id FROM sync_run WHERE status = 'queued'
                                      ORDER BY created_at LIMIT 5""")).scalars().all()
    for rid in queued:
        try:
            execute(rid)
        except Exception as e:  # ein Fehler darf den Worker nicht aufhalten; der Lauf steht dann auf „failed“
            log.exception("Abgleich %s gescheitert", rid)
            with engine.begin() as conn:
                conn.execute(text("""UPDATE sync_run SET status = 'failed', error = :e, finished_at = now()
                                     WHERE id = :id AND status = 'running'"""),
                             {"e": f"Interner Fehler: {type(e).__name__}", "id": rid})
                emit(conn, "MemberSyncFailed", "sync_run", rid, None, {"status": "failed", "error": type(e).__name__})
    return len(queued)


def check_token(now: datetime | None = None) -> bool:
    """Täglich: easyVerein meldet den bevorstehenden Ablauf auf jeder Antwort; dann sofort erneuern. Läuft auch, wenn
    der Abgleich noch nicht aktiv ist (sonst verfiele das Token zwischen Einrichtung und Aktivierung)."""
    now = now or datetime.now(UTC)
    with engine.begin() as conn:
        src = _source_row(conn)
    if src.kind != "easyverein" or not src.secret_enc:
        return False
    checked = src.secret_refreshed_at or src.secret_set_at
    if checked and now - checked < timedelta(days=1):
        return False
    try:
        client = easyverein_client(src)
        client.check()
        refreshed = client.refresh_if_needed()
        if not refreshed:
            with engine.begin() as conn:
                conn.execute(text("UPDATE member_source SET secret_refreshed_at = now() WHERE id = 1"))
        return refreshed
    except SourceError as e:
        log.warning("easyVerein-Token: %s", e)
        return False


def cleanup(conn: Connection) -> None:
    """CSV-Inhalte nach 7 Tagen leeren, Läufe nach einem Jahr löschen, Login-Konflikte nach 30 Tagen schließen
    (SPEC F-ADM-04: die Liste zeigt die letzten 30 Tage) und erledigte Konflikte 30 Tage danach löschen (M4)."""
    conn.execute(text("""UPDATE sync_run SET input = NULL
                         WHERE input IS NOT NULL AND created_at < now() - interval '7 days'"""))
    conn.execute(text("DELETE FROM sync_run WHERE created_at < now() - interval '1 year'"))
    conn.execute(text("DELETE FROM sync_conflict WHERE resolved_at < now() - interval '30 days'"))
    conn.execute(text("""UPDATE sync_conflict SET resolved_at = now(), resolution = 'abgelaufen'
                         WHERE kind = 'login_rejected' AND resolved_at IS NULL
                           AND last_seen_at < now() - interval '30 days'"""))


def forget(conn: Connection, member_id: UUID, external_id: str | None, subs: list[str]) -> None:
    """Anonymisierung: Konflikte behalten nur IDs (Text, Adresse und adressbasierter Schlüssel weg), aus den
    Berichten der Abgleiche fallen alle Einträge der Person."""
    conn.execute(text("""
        UPDATE sync_conflict SET email = NULL, detail = NULL,
          key = CASE WHEN kind = 'duplicate_email' THEN 'anonymisiert:' || id ELSE key END
        WHERE CAST(:m AS uuid) = ANY(member_ids) OR zitadel_sub = ANY(:s)"""), {"m": str(member_id), "s": subs})

    def mine(x: object) -> bool:
        if not isinstance(x, dict):
            return False
        return (x.get("member_id") == str(member_id) or str(member_id) in (x.get("member_ids") or [])
                or (external_id is not None and x.get("external_id") == external_id))

    def strip(v: object) -> object:
        if isinstance(v, list):
            return [strip(x) for x in v if not mine(x)]
        if isinstance(v, dict):
            return {k: strip(x) for k, x in v.items()}
        return v

    pat = [f"%{member_id}%"] + ([f'%"{external_id}"%'] if external_id else [])
    for r in conn.execute(text("SELECT id, report FROM sync_run WHERE CAST(report AS text) LIKE ANY(:p)"),
                          {"p": pat}).all():
        conn.execute(text("UPDATE sync_run SET report = CAST(:r AS jsonb) WHERE id = :id"),
                     {"id": r.id, "r": json.dumps(strip(r.report))})

