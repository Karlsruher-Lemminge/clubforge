"""Serienlogik ohne Datenbank (SPEC.md F-EVT-04/05, SPEC-v2 § 5.1).

Termine einer Serie werden über das lokale Kalenderdatum zugeordnet (`original_local_date`, höchstens ein
Termin pro Tag). Nach jeder Änderung von Regel, Uhrzeit oder Ende berechnet `reconcile` aus Soll (Regel) und
Ist (gespeicherte Termine) einen Plan. Vergangene Termine bleiben unberührt. Termine mit Abhängigkeiten
(Zusagen, Nachrichten, Mitfahrten) werden nie gelöscht, sondern abgesagt.
"""

from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from uuid import UUID

from .recurrence import Occ, expand

SERIES_CHANGED = "Serie geändert"
HORIZON_DAYS = 548  # 18 Monate vorausberechnet


@dataclass(frozen=True)
class Rule:
    """Stammdaten einer Serie bzw. eines Einzeltermins (rrule None)."""

    local_start: datetime  # Wandzeit des ersten Termins, ohne Zeitzone
    duration_min: int
    rrule: str | None  # RFC 5545 ohne DTSTART/UNTIL; COUNT ist erlaubt
    tzid: str = "Europe/Berlin"
    until_local: date | None = None

    def expand(self, window_from: date, window_to: date) -> list[Occ]:
        return expand(self.local_start, self.duration_min, self.rrule, self.tzid, window_from, window_to,
                      self.until_local)


@dataclass(frozen=True)
class Existing:
    id: UUID
    original_local_date: date
    start_at: datetime
    end_at: datetime
    start_overridden: bool = False  # einzeln verschoben (F-EVT-04 AK1): Zeit bleibt bei Regeländerung
    has_dependencies: bool = False
    cancelled: bool = False
    cancel_reason: str | None = None


@dataclass
class Plan:
    insert: list[Occ] = field(default_factory=list)
    # neue Zeit (Einzeltermin: auch Datum), Identität bleibt
    retime: list[tuple[UUID, Occ]] = field(default_factory=list)
    delete: list[UUID] = field(default_factory=list)  # ohne Abhängigkeiten
    cancel: list[UUID] = field(default_factory=list)  # mit Abhängigkeiten: abgesagt, „Serie geändert“
    revive: list[UUID] = field(default_factory=list)  # wegen Serienänderung abgesagt, Datum gibt es wieder

    @property
    def empty(self) -> bool:
        return not (self.insert or self.retime or self.delete or self.cancel or self.revive)

    def summary(self) -> dict:
        """Für den Dialog vor dem Speichern (F-EVT-05 AK4)."""
        return {"neu": len(self.insert), "verschoben": len(self.retime),
                "entfallen": len(self.delete) + len(self.cancel), "abgesagt_wegen_zusagen": len(self.cancel),
                "wieder_aktiv": len(self.revive)}


def reconcile(rule: Rule, existing: list[Existing], today: date, horizon_days: int = HORIZON_DAYS) -> Plan:
    """Soll/Ist-Abgleich ab `today`. Idempotent: Nach Anwenden des Plans ergibt ein zweiter Aufruf einen leeren Plan."""
    window_to = today + timedelta(days=horizon_days)
    plan = Plan()
    if rule.rrule is None:
        # Einzeltermin: Identität hängt nicht am Datum, Verschieben behält Zusagen und Chat
        occs = rule.expand(rule.local_start.date(), rule.local_start.date())
        if not existing:
            plan.insert.extend(occs)
        elif occs:
            e, occ = existing[0], occs[0]
            if (e.original_local_date, e.start_at, e.end_at) != (occ.original_local_date, occ.start_at, occ.end_at):
                plan.retime.append((e.id, occ))
        return plan
    wanted = {o.original_local_date: o for o in rule.expand(today, window_to)}
    have: dict[date, Existing] = {}
    for e in existing:
        if e.original_local_date < today or e.original_local_date > window_to:
            continue  # Vergangenheit und jenseits des Horizonts bleiben unverändert
        have[e.original_local_date] = e
    for d, occ in sorted(wanted.items()):
        e = have.get(d)
        if e is None:
            plan.insert.append(occ)
            continue
        if e.cancelled and e.cancel_reason == SERIES_CHANGED:
            plan.revive.append(e.id)
        if not e.start_overridden and (e.start_at, e.end_at) != (occ.start_at, occ.end_at):
            plan.retime.append((e.id, occ))
    for d, e in sorted(have.items()):
        if d in wanted:
            continue
        if not e.has_dependencies:
            plan.delete.append(e.id)
        elif not e.cancelled:
            plan.cancel.append(e.id)
    return plan


def apply(plan: Plan, existing: list[Existing], new_id) -> list[Existing]:
    """Wendet einen Plan auf eine Ist-Liste an (für Tests und als Referenz für die SQL-Umsetzung)."""
    by_id = {e.id: e for e in existing}
    for i in plan.delete:
        del by_id[i]
    for i in plan.cancel:
        by_id[i] = replace(by_id[i], cancelled=True, cancel_reason=SERIES_CHANGED)
    for i in plan.revive:
        by_id[i] = replace(by_id[i], cancelled=False, cancel_reason=None)
    for i, occ in plan.retime:
        by_id[
            i
        ] = replace(by_id[i], original_local_date=occ.original_local_date, start_at=occ.start_at, end_at=occ.end_at)
    for occ in plan.insert:
        i = new_id()
        by_id[i] = Existing(i, occ.original_local_date, occ.start_at, occ.end_at)
    return sorted(by_id.values(), key=lambda e: e.original_local_date)


def split_rules(old: Rule, at: date, new: Rule) -> tuple[Rule, Rule]:
    """„Dieser und alle folgenden“ (F-EVT-05 AK3): Die alte Serie endet am Tag vor `at`, die neue beginnt
    frühestens an `at`. Bestehende Termine ab `at` wechseln zur neuen Serie (Zuordnung über das Datum)."""
    old_end = at - timedelta(days=1)
    shortened = replace(old, until_local=min(old.until_local, old_end) if old.until_local else old_end)
    start = datetime.combine(at, new.local_start.time())
    return shortened, replace(new, local_start=start)
