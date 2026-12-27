"""Rechte – erste Prüfschicht (SPEC.md § 4, SPEC-v2 § 4.4).

Zwei Teile:
- kleine Prüfungen für Commands gegen die Datenbank (db_*),
- ein reines Python-Referenzmodell (`Visibility`), das für einen geladenen Datenbestand berechnet, was ein
  Mitglied sehen darf und was auf sein Gerät synchronisiert werden soll. Die Contract-Tests vergleichen
  es mit RLS, den PowerSync-Sync-Streams und der Suche (SPEC-v2 § 5.3).
"""

import hashlib
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import cached_property
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import Connection, text


def db_visible_rudel(conn: Connection, ids: list[UUID]) -> list[UUID]:
    """Welche davon die handelnde Person kennen darf (RLS auf `rudel` blendet fremde private aus)."""
    known = set(conn.execute(text("SELECT id FROM rudel WHERE id = ANY(:i)"), {"i": ids}).scalars())
    return [i for i in ids if i in known]


def db_is_rudel_member(conn: Connection, m: UUID, rudel_id: UUID | None) -> bool:
    if rudel_id is None:
        return False
    return bool(conn.execute(text("SELECT 1 FROM rudel_membership WHERE member_id = :m AND rudel_id = :r"),
                             {"m": m, "r": rudel_id}).first())


def db_is_rudel_admin(conn: Connection, m: UUID, rudel_id: UUID | None) -> bool:
    if rudel_id is None:
        return False
    return bool(conn.execute(text("SELECT 1 FROM rudel_membership WHERE member_id = :m AND rudel_id = :r "
                                  "AND role = 'admin'"), {"m": m, "r": rudel_id}).first())


def db_is_club_admin(conn: Connection, m: UUID) -> bool:
    return bool(conn.execute(text("SELECT 1 FROM member WHERE id = :m AND is_club_admin AND status = 'active' "
                                  "AND app_deletion_at IS NULL"),
                             {"m": m}).first())


def db_has_capability(conn: Connection, m: UUID, rudel_id: UUID, capability: str) -> bool:
    """Capability-Auswertung (SPEC.md § 4.2, F-RUD-06) – die Regel steht in cf_has_capability (Migration 0005)."""
    return bool(conn.execute(text("SELECT cf_has_capability(:m, :r, :c)"),
                             {"m": m, "r": rudel_id, "c": capability}).scalar_one())


def db_is_blocked_by_any(conn: Connection, actor: UUID, others: list[UUID]) -> bool:
    """Hat eine der Personen `actor` blockiert? Fremde Blockaden sieht die API nur hierüber (F-CHAT-06 AK3)."""
    return bool(conn.execute(text("SELECT cf_blocked_by_any(:a, :o)"), {"a": actor, "o": others}).scalar_one())


def db_is_responsible(conn: Connection, m: UUID, event_id: UUID) -> bool:
    return bool(conn.execute(text("SELECT 1 FROM event_responsible WHERE member_id = :m AND event_id = :e"),
                             {"m": m, "e": event_id}).first())


def db_is_occurrence_responsible(conn: Connection, m: UUID, occurrence_id: UUID) -> bool:
    """Abweichende Verantwortliche nur für diesen Termin (F-EVT-08 AK1)."""
    return bool(conn.execute(text("SELECT 1 FROM occurrence_responsible WHERE member_id = :m AND occurrence_id = :o"),
                             {"m": m, "o": occurrence_id}).first())


# ---------------------------------------------------------------- Referenzmodell

GCAL_TABLES = ["gcal_config", "gcal_target", "gcal_mapping", "gcal_queue"]
TABLES = ["member", "rudel", "rudel_membership", "event", "event_rudel", "event_invitee", "event_responsible",
          "occurrence", "occurrence_stats", "commitment", "conversation", "message", "message_reaction",
          "notification", "department", "club_role", "member_role", "rudel_join_request",
          "rudel_capability_grant", "place", "occurrence_responsible", "conversation_participant", "member_block",
          "member_profile_field", "consent_log", "sync_member_public", "sync_member_rudel_field", "member_department",
          "notification_pref", "member_setting", "rudel_notification_pref", "event_notification_pref",
          "notification_delivery", "poll", "poll_option", "poll_vote", "poll_result", "poll_ballot", "ride",
          "ride_passenger",
          # Neuigkeiten (Migration 0016)
          "news_post", "news_post_rudel", "news_reaction",
          # Wartung, Systemhinweise und Gäste (Migration 0020)
          "maintenance_window", "system_notice", "commitment_guest",
          # Moderation (Migration 0021)
          "report", "member_sanction", "club_rules", "rules_acceptance", "audit_log",
          # Integrationen von außen (Migration 0026)
          "service_account", "service_token", "webhook_subscription", "webhook_delivery", "extension_record",
          # Plugins (Migration 0052): Verwaltung nur Vereins-Admins, nie im Sync
          "plugin", "plugin_version",
          # Datensätze der Plugins (Migration 0054): nur online, nie im Sync
          "plugin_record",
          # welche synchronisierten Datensätze die Person selbst verfasst hat (0054)
          "extension_record_own",
          # Anhänge und Strecken (Migration 0022); `file` nur auf dem Server, nicht im Vergleich
          "attachment", "route",
          # Vereinskonfiguration (Migration 0023)
          "club_setting",
          # Adressen aus der Mitgliederquelle (Migration 0024)
          "member_email",
          # Löschanfragen und Datenexporte (Migration 0027)
          "deletion_request", "export_job",
          # Fehlerberichte (Migration 0060), nie im Sync
          "problem_report",
          # Google-Kalender-Abgleich (Migration 0029): nur Vereins-Admins, nie im Sync
          *GCAL_TABLES,
          # Terminvorschau offener Gruppen (Migration 0032)
          "event_preview",
          # Anwesenheit (Migration 0051); die Zahlen gelöschter Einträge nur auf dem Server
          "attendance", "attendance_total", "attendance_withdrawn",
          # Sperreinträge gelöschter App-Konten (Migration 0050): nur Vereins-Admins, nie im Sync
          "app_account_block"]
# Was der Sync von einem ausgeblendeten Bild oder Video verrät (Migration 0061): nichts über die Datei. Bei Videos dazu,
# was die Kachel zeigt: Fehlten Stand und Dauer, erführe die hochladende Person von der Meldung
HELD_COLUMNS = {"id", "owner_type", "owner_id", "kind", "sort", "created_by", "created_at", "review_state"}
HELD_VIDEO_COLUMNS = {"video_status", "duration_ms", "width", "height"}


def held_columns(kind: str) -> set[str]:
    return HELD_COLUMNS | HELD_VIDEO_COLUMNS if kind == "video" else HELD_COLUMNS


INTEGRATION_ADMIN_TABLES = ["service_account", "service_token", "webhook_subscription", "webhook_delivery", "plugin",
                            "plugin_version"]

# Einstellungen zu Benachrichtigungen: nur die Person selbst. notification_delivery ist lesbar, geht aber nie in den
# Sync (Zustellaufträge sind Sache des Servers).
OWN_ROW_TABLES = ["notification_pref", "member_setting", "rudel_notification_pref", "event_notification_pref"]

CAPABILITIES = ["EVENT_CREATE", "TOPIC_CREATE", "CHANNEL_POST", "POLL_CREATE", "NEWS_POST", "MENTION_ALL"]


def rudel_field_id(rudel_id: UUID, member_id: UUID) -> UUID:
    """ID der Zeile in sync_member_rudel_field (gleiche Formel wie cf_refresh_member_rudel_fields)."""
    return UUID(hashlib.md5(f"sync_member_rudel_field/{rudel_id}/{member_id}".encode()).hexdigest())


def preview_id(occurrence_id: UUID, rudel_id: UUID) -> UUID:
    """ID der Zeile in event_preview (gleiche Formel wie cf_event_preview_source)."""
    return UUID(hashlib.md5(f"event_preview/{occurrence_id}/{rudel_id}".encode()).hexdigest())


PREVIEW_DAYS = 90


@dataclass
class Dataset:
    rows: dict[str, dict[UUID, dict]] = field(default_factory=dict)
    plugin_roles: list[dict] = field(default_factory=list)  # Zuordnungen, ohne eigene ID
    plugin_groups: list[dict] = field(default_factory=list)
    access_grants: list[dict] = field(default_factory=list)

    @classmethod
    def load(cls, conn: Connection) -> "Dataset":
        ds = cls()
        for t in TABLES:
            ds.rows[t] = {r["id"]: dict(r) for r in conn.execute(text(f"SELECT * FROM {t}")).mappings()}
        ds.plugin_roles = [dict(r) for r in conn.execute(text("SELECT * FROM plugin_role")).mappings()]
        ds.plugin_groups = [dict(r) for r in conn.execute(text("SELECT * FROM plugin_group")).mappings()]
        ds.access_grants = [dict(r) for r in conn.execute(text("SELECT * FROM access_grant")).mappings()]
        return ds


class Visibility:
    """Was darf Mitglied m sehen (RLS-Äquivalent) und was soll synchronisiert werden (Sync-Äquivalent)."""

    def __init__(self, ds: Dataset) -> None:
        self.ds = ds
        r = ds.rows
        self.memberships: dict[UUID, set[UUID]] = defaultdict(set)  # member -> rudel
        for x in r["rudel_membership"].values():
            self.memberships[x["member_id"]].add(x["rudel_id"])
        self.event_rudel: dict[UUID, set[UUID]] = defaultdict(set)
        for x in r["event_rudel"].values():
            self.event_rudel[x["event_id"]].add(x["rudel_id"])
        self.invitees: dict[UUID, set[UUID]] = defaultdict(set)
        for x in r["event_invitee"].values():
            self.invitees[x["event_id"]].add(x["member_id"])
        self.responsibles: dict[UUID, set[UUID]] = defaultdict(set)
        for x in r["event_responsible"].values():
            self.responsibles[x["event_id"]].add(x["member_id"])
        self.admin_of: dict[UUID, set[UUID]] = defaultdict(set)  # member -> Rudel, in denen sie Admin sind
        self.role_of: dict[tuple[UUID, UUID], str] = {}  # (member, rudel) -> Rolle
        for x in r["rudel_membership"].values():
            self.role_of[(x["member_id"], x["rudel_id"])] = x["role"]
            if x["role"] == "admin":
                self.admin_of[x["member_id"]].add(x["rudel_id"])
        self.club_roles: dict[UUID, set[UUID]] = defaultdict(set)  # member -> Vereinsrollen
        for x in r["member_role"].values():
            self.club_roles[x["member_id"]].add(x["club_role_id"])
        self.own_commitment: dict[UUID, set[UUID]] = defaultdict(set)  # member -> occurrence
        for x in r["commitment"].values():
            self.own_commitment[x["member_id"]].add(x["occurrence_id"])
        self.occ_responsible: dict[UUID, set[UUID]] = defaultdict(set)  # member -> occurrence (F-EVT-08 AK1)
        for x in r["occurrence_responsible"].values():
            self.occ_responsible[x["member_id"]].add(x["occurrence_id"])
        # Eigene Fahrten und Mitfahrten halten den Termin wie eine Zusage (Migration 0019), auch abgesagte
        self.own_ride: dict[UUID, set[UUID]] = defaultdict(set)  # member -> occurrence
        for x in r["ride"].values():
            self.own_ride[x["driver_id"]].add(x["occurrence_id"])
        for x in r["ride_passenger"].values():
            self.own_ride[x["member_id"]].add(r["ride"][x["ride_id"]]["occurrence_id"])
        self.news_rudel: dict[UUID, set[UUID]] = defaultdict(set)  # Neuigkeit -> Ziel-Rudel
        for x in r["news_post_rudel"].values():
            self.news_rudel[x["news_post_id"]].add(x["rudel_id"])

    # --- Regeln (eine Stelle pro Regel, Verweise auf die Spec)

    def rudel(self, m: UUID, rid: UUID) -> bool:
        return self.ds.rows["rudel"][rid]["visibility"] != "private" or rid in self.memberships[m]  # F-RUD-03

    def membership(self, m: UUID, mid: UUID) -> bool:
        """Mitgliedschaft: eigene, die der eigenen Rudel und die Admins nicht privater Rudel (F-RUD-03); fremde nur von
        Personen, die andere sehen (Migration 0047)."""
        x = self.ds.rows["rudel_membership"][mid]
        if x["member_id"] == m:
            return True
        if not self.is_listed(x["member_id"]):
            return False
        if x["rudel_id"] in self.memberships[m]:
            return True
        return x["role"] == "admin" and self.ds.rows["rudel"][x["rudel_id"]]["visibility"] != "private"

    def join_request(self, m: UUID, qid: UUID) -> bool:
        x = self.ds.rows["rudel_join_request"][qid]
        return x["member_id"] == m or x["rudel_id"] in self.admin_of[m]  # F-RUD-03 AK1

    def has_capability(self, m: UUID, rid: UUID, cap: str) -> bool:
        """F-RUD-06: nur Mitglieder nicht archivierter Rudel; Rudel-Admins und Vereins-Admins implizit alles (AK4)."""
        r = self.ds.rows
        me, rudel = r["member"][m], r["rudel"][rid]
        if cap not in CAPABILITIES or (rid not in self.memberships[m]) or rudel["archived_at"] is not None:
            return False
        if me["status"] != "active":
            return False
        if self.role_of[(m, rid)] == "admin" or me["is_club_admin"]:
            return True
        for g in r["rudel_capability_grant"].values():
            if g["rudel_id"] != rid or g["capability"] != cap:
                continue
            match g["subject_type"]:
                case "all_members":
                    return True
                case "admins" if self.role_of[(m, rid)] == "admin":
                    return True
                case "role" if g["subject_id"] in self.club_roles[m]:
                    return True
                case "member" if g["subject_id"] == m:
                    return True
        return False

    def event_base(self, m: UUID, eid: UUID) -> bool:
        ev = self.ds.rows["event"][eid]
        if ev["deleted_at"] is not None:
            return False
        if m in self.responsibles[eid] or ev["created_by"] == m:  # F-EVT-08 (AK3: Ersteller)
            return True
        match ev["visibility"]:  # F-EVT-07 AK1
            case "club":
                return True
            case "rudel":
                return bool(self.event_rudel[eid] & self.memberships[m])
            case _:
                return m in self.invitees[eid]

    def occurrence(self, m: UUID, oid: UUID) -> bool:
        occ = self.ds.rows["occurrence"][oid]
        if self.ds.rows["event"][occ["event_id"]]["deleted_at"] is not None:
            return False
        return (self.event_base(m, occ["event_id"]) or oid in self.own_commitment[m]  # F-EVT-07 AK3
                or oid in self.occ_responsible[m] or oid in self.own_ride[m])  # F-EVT-08 AK1, Migration 0019

    def event(self, m: UUID, eid: UUID) -> bool:
        if self.event_base(m, eid):
            return True
        if self.ds.rows["event"][eid]["deleted_at"] is not None:
            return False
        return any(self.ds.rows["occurrence"][o]["event_id"] == eid
                   for o in self.own_commitment[m] | self.occ_responsible[m] | self.own_ride[m])

    def participants(self, m: UUID, oid: UUID) -> bool:
        """Teilnehmerliste des Termins: alle oder nur Verantwortliche (F-RSVP-02)."""
        if not self.occurrence(m, oid):
            return False
        eid = self.ds.rows["occurrence"][oid]["event_id"]
        return (self.ds.rows["event"][eid]["participants_visibility"] == "all" or m in self.responsibles[eid]
                or oid in self.occ_responsible[m])

    def commitment(self, m: UUID, cid: UUID) -> bool:
        c = self.ds.rows["commitment"][cid]
        return c["member_id"] == m or self.participants(m, c["occurrence_id"])

    def manages_attendance(self, m: UUID, oid: UUID) -> bool:
        """Anwesenheit abhaken, Einträge anderer sehen (F-RSVP-06): Verantwortliche des Termins, auch abweichende,
        und Vereins-Admins, wenn sie den Termin sehen; ein gelöschtes Event hat keine Verantwortlichen mehr
        (cf_attendance_audience)."""
        eid = self.ds.rows["occurrence"][oid]["event_id"]
        live = self.ds.rows["event"][eid]["deleted_at"] is None
        responsible = live and (m in self.responsibles[eid] or oid in self.occ_responsible[m])
        return responsible or (self.is_club_admin(m) and self.occurrence(m, oid))

    def attendance(self, m: UUID, aid: UUID) -> bool:
        a = self.ds.rows["attendance"][aid]
        return a["member_id"] == m or self.manages_attendance(m, a["occurrence_id"])

    def conversation(self, m: UUID, cid: UUID) -> bool:
        """F-CHAT-01: Kanal und Thema wie das Rudel, Event-Chat wie der Termin, Direktnachricht nur Beteiligte."""
        c = self.ds.rows["conversation"][cid]
        match c["kind"]:
            case "channel" | "topic":
                return c["rudel_id"] in self.memberships[m]
            case "event":
                return self.occurrence(m, c["occurrence_id"])
            case "dm" | "ride":  # Fahrt-Chat: alle, die je dabei waren (F-RIDE-04)
                return str(m) in [str(x) for x in c["participant_ids"]]
            case "news":  # F-NEWS-02 AK2: Zielgruppe der Neuigkeit, nur veröffentlicht
                return self.ds.rows["news_post"][c["news_post_id"]]["published"] and self.news(m, c["news_post_id"])
        return False

    def message(self, m: UUID, mid: UUID) -> bool:
        """Dazu die Beteiligten der Nachricht: im Fahrt-Chat die, die beim Schreiben dabei waren (F-RIDE-04 AK2); bei
        Direktnachrichten ebenso, ohne die, die verlassen haben (neue nur mit `chats.dm_history_for_new`, 0044), sonst
        leer."""
        x = self.ds.rows["message"][mid]
        return self.conversation(m, x["conversation_id"]) and (
            not x["participant_ids"] or str(m) in [str(i) for i in x["participant_ids"]])

    def ride(self, m: UUID, rid: UUID) -> bool:
        """Fahrten sieht, wer den Termin sieht, auch bei eingeschränkter Teilnehmerliste (Migration 0014)."""
        return self.occurrence(m, self.ds.rows["ride"][rid]["occurrence_id"])

    def ride_passenger(self, m: UUID, pid: UUID) -> bool:
        """Mitfahrende wie Zusagen (eigene Zeile immer, sonst wer die Teilnehmerliste sieht), dazu die Person, die
        fährt (Migration 0019)."""
        x = self.ds.rows["ride_passenger"][pid]
        ride = self.ds.rows["ride"][x["ride_id"]]
        if x["member_id"] == m:
            return True
        if ride["driver_id"] == m:
            return self.occurrence(m, ride["occurrence_id"])
        return self.participants(m, ride["occurrence_id"])

    # --- Moderation (F-CHAT-08, Migration 0021)

    def is_club_admin(self, m: UUID) -> bool:
        x = self.ds.rows["member"].get(m)
        return bool(x and x["is_club_admin"] and x["status"] == "active")

    def reviews(self, m: UUID, scope: str, rudel_id: UUID | None, author: UUID | None) -> bool:
        """Meldungen prüfen: Vereins-Admins alle, Rudel-Admins die ihres Rudels, nie die gemeldete Person
        (cf_reviews)."""
        return m != author and (self.is_club_admin(m) or (scope == "rudel" and rudel_id in self.admin_of[m]))

    # --- Umfragen (F-POLL, Migration 0015): eine Umfrage ist eine Nachricht (poll.id = message.id)

    def poll_revealed(self, pid: UUID) -> bool:
        """Ergebnisse für andere freigegeben: nicht „nach Ende“ oder beendet (F-POLL-01 AK2). „Nach eigener Stimme“
        setzt nur die App durch, die Daten liegen schon auf dem Gerät."""
        p = self.ds.rows["poll"][pid]
        return p["results_visibility"] != "after_close" or p["closed_at"] is not None

    def poll_vote(self, m: UUID, vid: UUID) -> bool:
        """Eigene Stimmen immer; fremde nur, wenn nicht anonym, freigegeben und die Nachricht sichtbar."""
        v = self.ds.rows["poll_vote"][vid]
        if v["member_id"] == m:
            return True
        return (not self.ds.rows["poll"][v["poll_id"]]["anonymous"] and self.poll_revealed(v["poll_id"])
                and self.message(m, v["poll_id"]))

    def news(self, m: UUID, nid: UUID) -> bool:
        """F-NEWS-01/02: Entwürfe und geplante nur für die verfassende Person, sonst Verein bzw. die Ziel-Rudel."""
        p = self.ds.rows["news_post"][nid]
        if p["author_id"] == m:
            return True
        if not p["published"]:
            return False
        return p["audience"] == "club" or bool(self.news_rudel[nid] & self.memberships[m])

    # --- Integrationen von außen (SPEC-plattform § 4.4, Migration 0026)

    def extension_record(self, m: UUID, xid: UUID) -> bool:
        """Erweiterungsdaten sieht, wer ihren Besitzer sieht: Verein alle, Rudel dessen Mitglieder, Termin und Serie wie
        diese, Person nur sie selbst. Gelöschte niemand."""
        x = self.ds.rows["extension_record"][xid]
        if x["deleted_at"] is not None:
            return False
        o = x["owner_id"]
        match x["owner_type"]:
            case "club":
                return True
            case "rudel":
                return o in self.memberships[m]
            case "event":
                return o in self.ds.rows["event"] and self.event(m, o)
            case "occurrence":
                return o in self.ds.rows["occurrence"] and self.occurrence(m, o)
            case "member":
                return o == m
        return False

    # --- Sammlungen der Plugins (Migration 0054, cf_plugin_may)

    def may_use(self, m: UUID, target: str, obj: UUID | None = None) -> bool:
        """Freigabe (Migrationen 0055 und 0070, `cf_may_use`): Es genügt eine passende Zeile; ohne Zeile darf es
        niemand. `obj` ist das Plugin, die App oder die Rolle in der App."""
        r = self.ds.rows
        me = r["member"].get(m)
        if not me or me["status"] != "active" or me["app_blocked_at"] or me["app_deletion_at"]:
            return False

        def fits(g: dict) -> bool:
            match g["subject_type"]:
                case "everyone":
                    return True
                case "club_admins":
                    return me["is_club_admin"]
                case "club_role":
                    return g["club_role"] in self.club_roles[m]
                case "rudel":
                    x = r["rudel"][g["rudel_id"]]
                    return x["id"] in self.memberships[m] and x["visibility"] != "private" and x["archived_at"] is None
                case _:
                    return g["member_id"] == m

        return any(fits(g) for g in self.ds.access_grants
                   if g["target"] == target and (g["plugin_id"] or g["app_id"] or g["app_role_id"]) == obj)

    def plugin_roles(self, m: UUID, pid: UUID) -> set[str]:
        """Rollen einer aktiven Person mit Freigabe im Plugin, soweit das aktive Manifest sie nennt, dazu
        `club_admin`."""
        if not self.may_use(m, "plugin", pid):
            return set()
        known = {x["id"] for x in self._manifest(pid).get("roles", [])}
        mine = {x["role"] for x in self.ds.plugin_roles
                if x["plugin_id"] == pid and (x["member_id"] == m or x["club_role"] in self.club_roles[m])}
        return (mine & known) | ({"club_admin"} if self.is_club_admin(m) else set())

    def _manifest(self, pid: UUID) -> dict:
        p = self.ds.rows["plugin"][pid]
        if p["status"] != "enabled" or p["active_version"] is None:
            return {}
        return self.ds.rows["plugin_version"][p["active_version"]]["manifest"]

    def plugin_groups(self, pid: UUID) -> set[UUID] | None:
        """Freigegebene Gruppen, die weder privat noch archiviert sind; None = nicht beschränkt, leer = nirgends."""
        if not self.ds.rows["plugin"][pid]["groups_bound"]:
            return None
        chosen = {g["rudel_id"] for g in self.ds.plugin_groups if g["plugin_id"] == pid}
        return {g for g in chosen if self.ds.rows["rudel"][g]["visibility"] != "private"
                and self.ds.rows["rudel"][g]["archived_at"] is None}

    def plugin_may(self, m: UUID, pid: UUID, collection: str, right: str, owner_type: str, owner_id: UUID | None,
                   author: UUID | None, *, named: bool = True) -> bool:
        """Darf m einen Datensatz lesen (`read`), ändern (`write`), anlegen (`create`) oder löschen (`delete`)? Private
        Gruppen und Termine gibt es für ein Plugin nicht, auch nicht über eine Person, die sie sieht. Die Freigabe
        begrenzt nur Anlegen und Ändern; eine Plugin-Rolle ersetzt die Mitgliedschaft, nie die Freigabe.
        `named=False`: über eine Plugin-Seite ohne Zustimmung, dann zählt Eigenes nur beim Anlegen
        an Verein, Gruppe und Termin."""
        r = self.ds.rows
        me, c = r["member"].get(m), self._manifest(pid).get("collections", {}).get(collection)
        if c is None or c["owner"] != owner_type or not me or me["status"] != "active" or me["app_blocked_at"] \
                or me["app_deletion_at"] or not self.may_use(m, "plugin", pid):
            return False
        create, club = right == "create", self.is_club_admin(m)
        rights, named, known = set(c["read" if right == "read" else "write"]), named or create, named
        by_role = bool(rights & {f"role:{x}" for x in self.plugin_roles(m, pid)})
        allowed = self.plugin_groups(pid) if right in ("write", "create") else None

        def group_ok(g: UUID) -> bool:
            x = r["rudel"].get(g)
            return x is not None and x["visibility"] != "private" and (allowed is None or g in allowed)

        viewer = editor = False
        match owner_type:
            case "club":
                if allowed is not None:
                    return False
                viewer = True
            case "member":
                x = r["member"].get(owner_id)
                if x is None or x["anonymized_at"] or (create and not x["listed"] and owner_id != m):
                    return False
                if allowed is not None and not (by_role and allowed) and not allowed & set(self.memberships[m]):
                    return False
                viewer = owner_id == m and known
            case "rudel":
                x = r["rudel"].get(owner_id)
                if not group_ok(owner_id) or (create and x["archived_at"]):
                    return False
                viewer, editor = owner_id in self.memberships[m], club or owner_id in self.admin_of[m]
            case _:
                single = owner_type == "occurrence"
                if owner_id not in r[owner_type]:
                    return False
                eid = r["occurrence"][owner_id]["event_id"] if single else owner_id
                ev, targets = r["event"][eid], self.event_rudel[eid]
                public = (ev["visibility"] == "club" and allowed != set()) or (ev["visibility"] == "rudel" and any(
                    group_ok(x) for x in targets))
                if ev["deleted_at"] or not public:
                    return False
                viewer = self.occurrence(m, owner_id) if single else self.event(m, owner_id)
                editor = viewer and (club or ev["created_by"] == m or m in self.responsibles[eid]
                                     or bool(targets & self.admin_of[m])
                                     or (single and owner_id in self.occ_responsible[m]))
        if right == "delete" and author == m and named:
            return True
        own = author == m and named and (right == "read" or owner_type != "member" or viewer) and (not create or viewer)
        return ((viewer and "viewers" in rights) or (editor and "editors" in rights) or (own and "author" in rights)
                or by_role)

    # --- Anhänge und Strecken (Migration 0022): wie ihr Besitzer

    def attachment_held(self, aid: UUID) -> bool:
        """Gemeldetes oder noch nicht freigegebenes Bild oder Video (`attachment.review_state`, Migration 0061)."""
        return self.ds.rows["attachment"][aid]["review_state"] != "ok"

    def attachment(self, m: UUID, aid: UUID) -> bool:
        """Zeile und Datei: wer den Besitzer sieht; ausgeblendete Bilder und Videos nur, wer sie hochgeladen hat.
        Prüfende lesen sie über die Prüfansicht (`cf_reported_attachments`, `cf_pending_images`), nicht per RLS."""
        if self.attachment_held(aid) and self.ds.rows["attachment"][aid]["created_by"] != m:
            return False
        return self.attachment_owner(m, aid)

    def attachment_owner(self, m: UUID, aid: UUID) -> bool:
        """F-EVT-10, F-CHAT-03 AK7, F-NEWS-01 AK1, F-MEM-04: sichtbar, wer den Besitzer sieht; Profilbilder alle,
        das Bild einer Gruppe (F-RUD-05 AK5), wer die Gruppe sieht."""
        a = self.ds.rows["attachment"][aid]
        o = a["owner_id"]
        match a["owner_type"]:
            case "event":
                return self.event(m, o)
            case "occurrence":
                return self.occurrence(m, o)
            case "message":
                return self.message(m, o)
            case "news_post":
                return self.news(m, o)
            case "rudel":
                return self.rudel(m, o)
        x = self.ds.rows["member"][o]  # Profilbild: wie das Verzeichnis, nicht nach Austritt oder in der Bedenkzeit
        return o == m or (x["status"] == "active" and x["app_deletion_at"] is None)

    def attachment_synced(self, m: UUID, aid: UUID, occs: set, msgs: set) -> bool:
        """Im Sync wie der Besitzer: Events ohne Fenster, Termine im Fenster oder mit eigener Zusage, Nachrichten im
        Fenster, Neuigkeiten, Profil- und Gruppenbilder immer. Ausgeblendete Bilder und Videos kommen für alle als
        Platzhalter an (HELD_COLUMNS), auch für die hochladende Person."""
        a = self.ds.rows["attachment"][aid]
        match a["owner_type"]:
            case "occurrence":
                return a["owner_id"] in occs
            case "message":
                return a["owner_id"] in msgs
        return self.attachment_owner(m, aid)

    # --- Verzeichnis und Profil (F-MEM)

    def _counts_for_sharing(self, rid: UUID) -> bool:
        """„Meine Rudel“ und das Verzeichnis zählen weder „Alle Mitglieder“ noch archivierte Rudel (Migration 0009)."""
        ru = self.ds.rows["rudel"][rid]
        return ru["kind"] != "all_members" and ru["archived_at"] is None

    def shared_rudel(self, a: UUID, b: UUID) -> set[UUID]:
        return {rid for rid in self.memberships[a] & self.memberships[b] if self._counts_for_sharing(rid)}

    def is_active(self, m: UUID) -> bool:
        return self.ds.rows["member"][m]["status"] == "active"

    def hidden_until_login(self) -> bool:
        """Vereinseinstellung `members.hidden_until_login` (Migration 0047, `cf_hidden_until_login`)."""
        return any(x["key"] == "members" and (x["value"] or {}).get("hidden_until_login") is True
                   for x in self.ds.rows["club_setting"].values())

    def is_listed(self, m: UUID) -> bool:
        """Für andere sichtbar: aktiv, App-Konto nicht gelöscht (Migration 0050) und schon angemeldet oder der Verein
        verbirgt niemanden (`member.listed`)."""
        x = self.ds.rows["member"][m]
        return self.is_active(m) and x["app_deletion_at"] is None and (
            x["first_login_at"] is not None or not self.hidden_until_login())

    @staticmethod
    def project_field(field_name: str, value):
        """Geburtstag mit „nur Tag und Monat“: das Jahr verlässt den Server nicht (F-MEM-03 AK1)."""
        if field_name == "birthday" and value.get("day_month_only"):
            return {k: v for k, v in value.items() if k != "year"}
        return value

    @cached_property
    def address_offered(self) -> bool:
        """Nur ein ausdrücklich angebotenes Feld `address` geht an andere (Migration 0102, `cf_address_offered`)."""
        return any(x["key"] == "profile" and "address" in ((x["value"] or {}).get("fields") or [])
                   for x in self.ds.rows["club_setting"].values())

    def _fields(self, m: UUID, level: str) -> dict:
        return {x["field"]: self.project_field(x["field"], x["value"])
                for x in self.ds.rows["member_profile_field"].values()
                if x["member_id"] == m and x["visibility"] == level
                and (x["field"] != "address" or self.address_offered)}

    def public_projection(self, m: UUID) -> dict | None:
        """Erwarteter Inhalt von sync_member_public (F-MEM-02 AK1); None = keine Zeile (nicht aktiv, F-MEM-01 AK3, oder
        noch nie angemeldet, wenn der Verein das verlangt)."""
        r = self.ds.rows
        if not self.is_listed(m):
            return None
        me = r["member"][m]
        return {
            "display_name": me["display_name"], "first_name": me["first_name"], "last_name": me["last_name"],
            "avatar_color": me["avatar_color"], "joined_year": me["joined_year"],
            "department_ids": sorted(str(x["department_id"]) for x in r["member_department"].values()
                                     if x["member_id"] == m),
            "role_ids": sorted(str(x["club_role_id"]) for x in r["member_role"].values()
                               if x["member_id"] == m and r["club_role"][x["club_role_id"]]["show_in_profile"]),
            "rudel_ids": sorted(str(rid) for rid in self.memberships[m]
                                if self._counts_for_sharing(rid) and r["rudel"][rid]["visibility"] == "open"),
            "fields": self._fields(m, "members"),
        }

    def rudel_field_rows(self) -> dict[UUID, dict]:
        """Erwarteter Inhalt von sync_member_rudel_field: Felder mit „nur meine Rudel“, eine Zeile je Rudel."""
        rows: dict[UUID, dict] = {}
        for m in self.ds.rows["member"]:
            fields = self._fields(m, "my_rudel")
            if not self.is_listed(m) or not fields:
                continue
            for rid in self.memberships[m]:
                if self._counts_for_sharing(rid):
                    rows[rudel_field_id(rid, m)] = {"rudel_id": rid, "member_id": m, "fields": fields}
        return rows

    def visible_profile_fields(self, viewer: UUID, owner: UUID) -> dict:
        """Welche optionalen Felder von `owner` darf `viewer` sehen (F-MEM-02 AK2, F-MEM-03 AK2)? Gegenprobe für die
        Daten, die ein Gerät aus den Projektionen zusammensetzt."""
        if not self.is_listed(owner):
            return {}
        if viewer == owner:
            return {x["field"]: self.project_field(x["field"], x["value"])
                    for x in self.ds.rows["member_profile_field"].values() if x["member_id"] == owner}
        shared = bool(self.shared_rudel(viewer, owner))
        return {**self._fields(owner, "members"), **(self._fields(owner, "my_rudel") if shared else {})}

    # --- Mengen für die Contract-Tests

    @cached_property
    def previews(self) -> set[UUID]:
        """Terminvorschau (Migration 0032): je Einzeltermin eines Termins an Gruppen und je Zielgruppe mit Vorschau
        (nicht privat, nicht archiviert) eine Zeile, wenn er heute (Vereinszeit) oder später und in den nächsten
        90 Tagen beginnt. Für alle Mitglieder gleich; eigene Gruppen blendet die App aus."""
        r, now = self.ds.rows, datetime.now(UTC)
        today = datetime.now(ZoneInfo("Europe/Berlin")).replace(hour=0, minute=0, second=0, microsecond=0)
        out = set()
        for oid, o in r["occurrence"].items():
            ev = r["event"][o["event_id"]]
            if ev["visibility"] != "rudel" or ev["deleted_at"] is not None:
                continue
            if not today <= o["start_at"] < now + timedelta(days=PREVIEW_DAYS):
                continue
            for rid in self.event_rudel[o["event_id"]]:
                g = r["rudel"][rid]
                if g["preview_events"] and g["visibility"] != "private" and g["archived_at"] is None:
                    out.add(preview_id(oid, rid))
        return out

    def visible(self, m: UUID) -> dict[str, set[UUID]]:
        """Erwartung für RLS: alles, was m lesen darf (ohne Zeitfenster)."""
        r = self.ds.rows
        return {
            "event_preview": self.previews,
            "rudel": {i for i in r["rudel"] if self.rudel(m, i)},
            "rudel_membership": {i for i in r["rudel_membership"] if self.membership(m, i)},
            "rudel_join_request": {i for i in r["rudel_join_request"] if self.join_request(m, i)},
            "rudel_capability_grant": {i for i, x in r["rudel_capability_grant"].items()
                                       if x["rudel_id"] in self.memberships[m]},
            "department": set(r["department"]),
            "club_role": set(r["club_role"]),
            "member_role": {i for i, x in r["member_role"].items() if x["member_id"] == m},
            "event": {i for i in r["event"] if self.event(m, i)},
            # Ziele, Eingeladene und Verantwortliche wie ihr Event (Policies aus 0002, Contract-Test seit 0043)
            **{t: {i for i, x in r[t].items() if self.event(m, x["event_id"])}
               for t in ("event_rudel", "event_invitee", "event_responsible")},
            "occurrence": {i for i in r["occurrence"] if self.occurrence(m, i)},
            "occurrence_stats": {i for i in r["occurrence_stats"] if self.occurrence(m, i)},
            "commitment": {i for i in r["commitment"] if self.commitment(m, i)},
            "attendance": {i for i in r["attendance"] if self.attendance(m, i)},
            "attendance_total": {i for i in r["attendance_total"] if self.manages_attendance(m, i)},
            "attendance_withdrawn": {i for i, w in r["attendance_withdrawn"].items()
                                     if self.manages_attendance(m, w["occurrence_id"])},
            "conversation": {i for i in r["conversation"] if self.conversation(m, i)},
            "message": {i for i in r["message"] if self.message(m, i)},
            "message_reaction": {i for i, x in r["message_reaction"].items() if self.message(m, x["message_id"])},
            "notification": {i for i, x in r["notification"].items() if x["member_id"] == m},
            "conversation_participant": {i for i, x in r["conversation_participant"].items() if x["member_id"] == m},
            "member_block": {i for i, x in r["member_block"].items() if x["member_id"] == m},
            "place": set(r["place"]),
            "occurrence_responsible": {i for i, x in r["occurrence_responsible"].items()
                                       if self.occurrence(m, x["occurrence_id"])},
            "ride": {i for i in r["ride"] if self.ride(m, i)},
            "ride_passenger": {i for i in r["ride_passenger"] if self.ride_passenger(m, i)},
            # Wartungsfenster und Systemhinweise lesen alle Mitglieder, Gäste wer die Zusage sieht (Migration 0020)
            "maintenance_window": set(r["maintenance_window"]),
            "system_notice": set(r["system_notice"]),
            "club_setting": set(r["club_setting"]),
            "commitment_guest": {i for i, x in r["commitment_guest"].items()
                                 if self.commitment(m, x["commitment_id"])},
            # Profil: Rohdaten und Nachweis nur für die Person selbst (Vereins-Admins lesen ihn über die REST-API)
            "member_profile_field": {i for i, x in r["member_profile_field"].items() if x["member_id"] == m},
            "consent_log": {i for i, x in r["consent_log"].items() if x["member_id"] == m},
            # Alle Adressen aus der Mitgliederquelle: die Person selbst und Vereins-Admins (Login: cf_match_identity)
            "member_email": {i for i, x in r["member_email"].items()
                             if x["member_id"] == m or self.is_club_admin(m)},
            # Löschanfragen: die Person selbst und Vereins-Admins; Exporte nur die Person selbst (nie im Sync)
            "deletion_request": {i for i, x in r["deletion_request"].items()
                                 if x["member_id"] == m or self.is_club_admin(m)},
            "problem_report": {i for i, x in r["problem_report"].items()
                               if x["member_id"] == m or self.is_club_admin(m)},
            "export_job": {i for i, x in r["export_job"].items() if x["member_id"] == m},
            "sync_member_public": {i for i in r["member"] if self.is_listed(i)},
            "sync_member_rudel_field": {i for i, x in self.rudel_field_rows().items()
                                        if x["rudel_id"] in self.memberships[m]},
            "member_department": set(r["member_department"]),
            **{t: {i for i, x in r[t].items() if x["member_id"] == m}
               for t in [*OWN_ROW_TABLES, "notification_delivery"]},
            "poll": {i for i in r["poll"] if self.message(m, i)},
            "poll_option": {i for i, x in r["poll_option"].items() if self.message(m, x["poll_id"])},
            "poll_vote": {i for i in r["poll_vote"] if self.poll_vote(m, i)},
            "poll_result": {i for i in r["poll_result"] if self.poll_revealed(i) and self.message(m, i)},
            "poll_ballot": {i for i, x in r["poll_ballot"].items() if x["member_id"] == m},
            # Moderation (Migration 0021): Meldungen nur, wer sie prüft (die eigenen kommen über den Stream `me`, nicht
            # per RLS, Migration 0043); Sanktionen dazu die des eigenen Admin-Bereichs; das Audit-Log nur Vereins-Admins
            "report": {i for i, x in r["report"].items()
                       if self.reviews(m, x["scope"], x["rudel_id"], x["target_author_id"])},
            "member_sanction": {i for i, x in r["member_sanction"].items()
                                if x["member_id"] == m or self.is_club_admin(m) or x["rudel_id"] in self.admin_of[m]},
            "club_rules": set(r["club_rules"]),
            "rules_acceptance": {i for i, x in r["rules_acceptance"].items() if x["member_id"] == m},
            "audit_log": set(r["audit_log"]) if self.is_club_admin(m) else set(),
            **{t: set(r[t]) if self.is_club_admin(m) else set() for t in GCAL_TABLES},
            "app_account_block": set(r["app_account_block"]) if self.is_club_admin(m) else set(),
            "news_post": {i for i in r["news_post"] if self.news(m, i)},
            "news_post_rudel": {i for i, x in r["news_post_rudel"].items() if self.news(m, x["news_post_id"])},
            "news_reaction": {i for i, x in r["news_reaction"].items() if self.news(m, x["news_post_id"])},
            # Integrationen: Verwaltung nur Vereins-Admins, Erweiterungsdaten wie ihr Besitzer
            **{t: set(r[t]) if self.is_club_admin(m) else set() for t in INTEGRATION_ADMIN_TABLES},
            "extension_record": {i for i in r["extension_record"] if self.extension_record(m, i)},
            "plugin_record": {i for i, x in r["plugin_record"].items()
                              if self.plugin_may(m, x["plugin_id"], x["collection"], "read", x["owner_type"],
                                                 x["owner_id"], x["author_id"])},
            "extension_record_own": {i for i, x in r["extension_record"].items()
                                     if x["author_id"] == m and x["deleted_at"] is None},
            "attachment": {i for i in r["attachment"] if self.attachment(m, i)},
            "route": {i for i, x in r["route"].items() if self.attachment(m, x["attachment_id"])},
        }

    def synced(self, m: UUID) -> dict[str, set[UUID]]:
        """Erwartung für PowerSync: sichtbar UND im Sync-Fenster (SPEC-v2 § 2.3).

        - Termine: in_window, außer eigene Zusage, Fahrt oder Mitfahrt (dann immer); Fahrten und Mitfahrende wie ihr
          Termin, die eigene Mitfahrt immer;
        - Nachrichten und Glocke: in_window; Kanäle und Themen nur eigener Rudel (keine Vorschau offener Rudel);
          Unterhaltungen selbst ohne Fenster (auch Event-Chats, unabhängig vom Fenster des Termins);
        - Events nur, wenn mindestens ein synchronisierter Termin dazu existiert oder die Event-Zeile selbst
          sichtbar ist (die Event-Zeile wird unabhängig vom Fenster synchronisiert);
        - Verzeichnis: alle aktiven Mitglieder, je nach Verein nur die schon angemeldeten (`member.listed`, `member` und
          `sync_member_public`); Profilfelder anderer nur über die
          Projektionen, die Rohtabelle nur für die Person selbst;
        - App-Sperre (`member.app_blocked_at`, Migration 0021), gelöschtes App-Konto
          (`app_deletion_at`, Migration 0050) oder nicht mehr aktiv: gar nichts.
        """
        r = self.ds.rows
        vis = self.visible(m)

        def occ_synced(o: UUID) -> bool:
            return o in vis["occurrence"] and (r["occurrence"][o]["in_window"] or o in self.own_commitment[m]
                                               or o in self.own_ride[m])

        occs = {o for o in vis["occurrence"] if occ_synced(o)}
        msgs = {i for i in vis["message"] if r["message"][i]["in_window"]}
        out = {
            "member": {i for i in r["member"] if self.is_listed(i)},
            "rudel": vis["rudel"],
            "rudel_membership": vis["rudel_membership"],
            "rudel_join_request": vis["rudel_join_request"],
            "rudel_capability_grant": vis["rudel_capability_grant"],
            "department": vis["department"],
            "club_role": vis["club_role"],
            "member_role": vis["member_role"],
            "event": vis["event"],
            "occurrence": occs,
            "occurrence_stats": {i for i in vis["occurrence_stats"] if i in occs},
            "commitment": {i for i in vis["commitment"]
                           if r["commitment"][i]["member_id"] == m or r["commitment"][i]["occurrence_id"] in occs},
            # Anwesenheit im Fenster des Termins, die eigene immer (Stream me); attendance_total nie
            "attendance": {i for i in vis["attendance"] if r["attendance"][i]["member_id"] == m
                           or r["occurrence"][r["attendance"][i]["occurrence_id"]]["in_window"]},
            "conversation": vis["conversation"],
            "message": msgs,
            "message_reaction": {i for i in vis["message_reaction"] if r["message_reaction"][i]["message_id"] in msgs},
            "notification": {i for i in vis["notification"] if r["notification"][i]["in_window"]},
            "conversation_participant": vis["conversation_participant"],
            "member_block": vis["member_block"],
            "place": vis["place"],
            "ride": {i for i in vis["ride"] if r["ride"][i]["occurrence_id"] in occs},
            "ride_passenger": {i for i in vis["ride_passenger"] if r["ride_passenger"][i]["member_id"] == m
                               or r["ride"][r["ride_passenger"][i]["ride_id"]]["occurrence_id"] in occs},
            "maintenance_window": vis["maintenance_window"],
            "system_notice": vis["system_notice"],
            "club_setting": vis["club_setting"],
            # Gäste wie die Zusage; die eigenen immer (Stream me)
            "commitment_guest": {i for i in vis["commitment_guest"]
                                 if r["commitment_guest"][i]["host_member_id"] == m
                                 or r["commitment_guest"][i]["occurrence_id"] in occs},
            "member_profile_field": vis["member_profile_field"],
            "consent_log": vis["consent_log"],
            "sync_member_public": vis["sync_member_public"],
            "sync_member_rudel_field": vis["sync_member_rudel_field"],
            # Terminvorschau: ein gemeinsamer Bucket für alle (Stream events_open_preview)
            "event_preview": vis["event_preview"],
            **{t: vis[t] for t in OWN_ROW_TABLES},
            # Umfragen im Fenster ihrer Nachricht; eigene Stimmen immer (Stream `me`)
            "poll": {i for i in vis["poll"] if i in msgs},
            "poll_option": {i for i in vis["poll_option"] if r["poll_option"][i]["poll_id"] in msgs},
            "poll_vote": {i for i in vis["poll_vote"]
                          if r["poll_vote"][i]["member_id"] == m or r["poll_vote"][i]["poll_id"] in msgs},
            "poll_result": {i for i in vis["poll_result"] if i in msgs},
            "poll_ballot": vis["poll_ballot"],
            # Moderation: nur die eigenen Meldungen (ohne Entscheidungsdetails) und eigenen nicht aufgehobenen
            # Sanktionen (Stream `me`); Warteschlange und Prüfansicht gehen über REST (SPEC-v2 § 2.3)
            "report": {i for i, x in r["report"].items() if x["reporter_id"] == m},
            "member_sanction": {i for i in vis["member_sanction"] if r["member_sanction"][i]["member_id"] == m
                                and r["member_sanction"][i]["lifted_at"] is None},
            "club_rules": vis["club_rules"],
            "rules_acceptance": vis["rules_acceptance"],
            # Neuigkeiten ohne Fenster; die Ziel-Rudel als Anzeige-Kopie news_post.rudel_ids (ohne private, 0045)
            "news_post": vis["news_post"],
            # Ziel-Verknüpfungen nur mit eigenen Rudeln, bei Neuigkeiten erst veröffentlicht (Stream rudel_mine)
            "event_rudel": {i for i, x in r["event_rudel"].items() if x["rudel_id"] in self.memberships[m]},
            "news_post_rudel": {i for i, x in r["news_post_rudel"].items() if x["rudel_id"] in self.memberships[m]
                                and r["news_post"][x["news_post_id"]]["published"]},
            "news_reaction": vis["news_reaction"],
            # Erweiterungsdaten wie ihr Besitzer: an Einzelterminen nur mit dem Termin (Fenster, eigene Zusage)
            "extension_record": {i for i in vis["extension_record"]
                                 if r["extension_record"][i]["owner_type"] != "occurrence"
                                 or r["extension_record"][i]["owner_id"] in occs},
            "extension_record_own": vis["extension_record_own"],
            "attachment": (atts := {i for i in r["attachment"] if self.attachment_synced(m, i, occs, msgs)}),
            "route": {i for i in vis["route"] if r["route"][i]["attachment_id"] in atts},
        }
        me = r["member"][m]
        if me["app_blocked_at"] is not None or me["app_deletion_at"] is not None or me["status"] != "active":
            # App-Sperre, gelöschtes App-Konto und Austritt: `me_ok` an jeder Abfrage der sync-config
            return {t: set() for t in out}
        return out
