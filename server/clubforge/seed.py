"""Testverein-Generator (Spike S2). Alle Daten sind fiktiv und reproduzierbar (fester Seed).

Aufruf:
  python -m clubforge.seed            # Verein anlegen (nur in leere Datenbank)
  python -m clubforge.seed e2e        # frische Termine und Rudel für die E2E-Tests anlegen
  python -m clubforge.seed rudel      # Abteilungen, Vereinsrollen, Anfragen, Abteilungs-Rudel (idempotent)
"""

import random
import sys
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
from faker import Faker

from .config import settings
from .ids import stable
from .recurrence import expand

SEED = 42
N_MEMBERS = 400
N_RUDEL = 100
N_MESSAGES = 100_000
TODAY = datetime.now(UTC).date()

# Personas: E-Mail-Adressen passen zu deploy/zitadel/bootstrap.py
PERSONAS = {
    "ada": ("ada.admin@example.org", "Ada", "Admin"),
    "tom": ("tom.trainer@example.org", "Tom", "Trainer"),
    "mia": ("mia.mitglied@example.org", "Mia", "Mitglied"),
    "pia": ("pia.privat@example.org", "Pia", "Privat"),
    "ole": ("ole.offline@example.org", "Ole", "Offline"),
    "eva": ("eva.extern@example.org", "Eva", "Extern"),
}

SPORTS = [("Schwimmen", "schwimmen", "#2a7fc1"), ("Radsport", "rad", "#e0662b"), ("Laufen", "laufen", "#3a9a5b"),
          ("Skilanglauf", "langlauf", "#76cae5"), ("Triathlon", "allgemein", "#095291"), ("Kraft", "kraft", "#8a5cc2"),
          ("Mountainbike", "rad", "#a0522d"), ("Freiwasser", "schwimmen", "#1b6d8f")]
GROUPS = ["Frühgruppe", "Feierabend", "Einsteiger", "Fortgeschrittene", "Wettkampf", "Jugend", "Masters",
          "Wochenende", "Technik", "Ausdauer", "Intervalle", "Genuss", "Nord", "Süd", "Ost", "West"]
PALETTE = ["#095291", "#021934", "#76cae5", "#2a7fc1", "#3a9a5b", "#e0662b", "#8a5cc2", "#c23b5c"]
PHRASES = [
    "Wer ist heute beim {t} dabei?", "Ich komme etwas später, fangt schon an.", "Denkt an die Pull-Buoys!",
    "Treffpunkt wie immer am Eingang.", "Heute {n} × 400 m Intervalle, wer macht mit?",
    "Hat jemand eine Mitfahrgelegenheit nach Durlach?", "Super Einheit gestern, danke an alle!",
    "Die Bahn ist heute nur zur Hälfte frei.", "Wetter sieht gut aus, wir fahren die lange Runde.",
    "Kann jemand meine Schicht beim {t} übernehmen?", "Nicht vergessen: Anmeldeschluss ist morgen.",
    "Ich habe noch zwei Startplätze abzugeben.", "Wer hat Lust auf eine lockere Runde am Sonntag?",
    "Die neuen Trainingszeiten stehen im Kalender.", "Bitte tragt euch in die Liste ein.",
]
TOPICS = ["Schwimmtraining", "Koppeltraining", "Techniktraining", "Lauftreff", "Radausfahrt", "Loipentraining",
          "Krafttraining", "Freiwasserschwimmen"]


def connect() -> psycopg.Connection:
    return psycopg.connect(host=settings.db_host, dbname=settings.db_name, user=settings.db_user,
                           password=settings.db_password)


def copy(conn: psycopg.Connection, table: str, cols: list[str], rows: list[tuple]) -> None:
    with conn.cursor().copy(f"COPY {table} ({', '.join(cols)}) FROM STDIN") as cp:
        for r in rows:
            cp.write_row(r)


def at_local(d: date, hh: int, mm: int) -> datetime:
    return datetime.combine(d, time(hh, mm))


def build() -> None:
    rnd = random.Random(SEED)
    fake = Faker("de_DE")
    Faker.seed(SEED)
    now = datetime.now(UTC)

    # ------------------------------------------------ Mitglieder
    members: list[tuple] = []
    persona_id: dict[str, UUID] = {}
    for key, (email, first, last) in PERSONAS.items():
        mid = stable("member", email)
        persona_id[key] = mid
        members.append((mid, first, first, last, email, "active", key == "ada", rnd.choice(PALETTE)))
    used = {m[4] for m in members}
    while len(members) < N_MEMBERS:
        first, last = fake.first_name(), fake.last_name()
        email = f"{first}.{last}.{len(members)}@example.org".lower().replace(" ", "")
        if email in used:
            continue
        used.add(email)
        status = "inactive" if rnd.random() < 0.02 else "active"
        members.append((stable("member", email), first, first, last, email, status, False, rnd.choice(PALETTE)))
    active_ids = [m[0] for m in members if m[5] == "active"]

    # ------------------------------------------------ Rudel
    rudel: list[tuple] = []
    fixed = {
        "alle": ("Alle Mitglieder", "open", "all_members", "allgemein", "#095291"),
        "schwimmen": ("Schwimmen Frühgruppe", "open", "normal", "schwimmen", "#2a7fc1"),
        "rad": ("Radsport Feierabend", "open", "normal", "rad", "#e0662b"),
        "lauf": ("Lauf-Treff", "open", "normal", "laufen", "#3a9a5b"),
        "kasse": ("Orga Kasse", "private", "normal", "allgemein", "#021934"),
        "wettkampf": ("Triathlon Wettkampf", "request", "normal", "allgemein", "#095291"),
    }
    rid: dict[str, UUID] = {}
    for key, (name, vis, kind, icon, color) in fixed.items():
        rid[key] = stable("rudel", key)
        rudel.append((rid[key], name, key, f"{name} – fiktives Rudel im Testverein", color, icon, vis, kind))
    names = {r[1] for r in rudel}
    while len(rudel) < N_RUDEL:
        sport, icon, color = rnd.choice(SPORTS)
        name = f"{sport} {rnd.choice(GROUPS)}"
        if name in names:
            continue
        names.add(name)
        vis = rnd.choices(["open", "request", "private"], [60, 25, 15])[0]
        slug = f"r{len(rudel)}"
        rudel.append((stable("rudel", slug), name, slug, f"{name} – fiktives Rudel im Testverein", color, icon, vis,
                      "normal"))
    normal_rudel = [r[0] for r in rudel if r[7] == "normal"]

    # ------------------------------------------------ Mitgliedschaften
    membership: dict[UUID, dict[UUID, str]] = {r[0]: {} for r in rudel}
    for m in members:
        membership[rid["alle"]][m[0]] = "member"
    persona_rudel = {
        "ada": ["kasse", "wettkampf"], "tom": ["schwimmen", "lauf", "wettkampf"],
        "mia": ["schwimmen", "rad", "lauf"], "pia": ["kasse"], "ole": ["schwimmen", "rad"], "eva": [],
    }
    for key, keys in persona_rudel.items():
        for k in keys:
            membership[rid[k]][persona_id[key]] = "member"
    membership[rid["schwimmen"]][persona_id["tom"]] = "admin"
    membership[rid["kasse"]][persona_id["ada"]] = "admin"
    # Mia insgesamt in 8 Rudeln (Messung der lokalen Datenbank, S13)
    extra_mia = [r for r in normal_rudel if r not in {rid[k] for k in fixed}]
    for r in rnd.sample(extra_mia, 8 - 1 - len(persona_rudel["mia"])):
        membership[r][persona_id["mia"]] = "member"
    for m in members[len(PERSONAS):]:
        for r in rnd.sample(normal_rudel, rnd.randint(1, 8)):
            membership[r].setdefault(m[0], "member")
    for r in normal_rudel:
        if not any(role == "admin" for role in membership[r].values()):
            candidates = list(membership[r]) or [rnd.choice(active_ids)]
            membership[r][rnd.choice(candidates)] = "admin"

    # ------------------------------------------------ Events und Termine
    events, event_rudel, invitees, responsibles, occurrences = [], [], [], [], []
    window_from, window_to = TODAY - timedelta(days=120), TODAY + timedelta(days=365)

    def add_event(key: str, title: str, local_start: datetime, minutes: int, rrule: str | None, vis: str,
                  rudel_ids: list[UUID], responsible: list[UUID], creator: UUID, capacity: int | None = None,
                  pvis: str = "all", deadline: int = 0, invite: list[UUID] | None = None,
                  location: str = "Treffpunkt laut Beschreibung") -> UUID:
        eid = stable("event", key)
        events.append((eid, title, f"{title} – fiktiver Termin im Testverein.", location, local_start, minutes,
                       rrule, vis, pvis, capacity, True, True, deadline, True, creator))
        for r in rudel_ids:
            event_rudel.append((stable("event_rudel", eid, r), eid, r))
        for m in responsible:
            responsibles.append((stable("event_responsible", eid, m), eid, m))
        for m in invite or []:
            invitees.append((stable("event_invitee", eid, m), eid, m))
        for o in expand(local_start, minutes, rrule, "Europe/Berlin", window_from, window_to):
            in_window = TODAY - timedelta(days=30) <= o.original_local_date < TODAY + timedelta(days=365)
            occurrences.append((stable("occurrence", eid, o.original_local_date), eid, o.original_local_date,
                                o.start_at, o.end_at, in_window))
        return eid

    def weekday_start(weekday: int, hh: int, mm: int) -> datetime:
        d = window_from + timedelta(days=(weekday - window_from.weekday()) % 7)
        return at_local(d, hh, mm)

    tom, mia, pia, ada = persona_id["tom"], persona_id["mia"], persona_id["pia"], persona_id["ada"]
    add_event("schwimmtraining", "Schwimmtraining", weekday_start(2, 19, 30), 90, "FREQ=WEEKLY;BYDAY=WE", "rudel",
              [rid["schwimmen"]], [tom], tom, capacity=16, deadline=120, location="Hallenbad (fiktiv), Bahn 3")
    add_event("koppeltraining", "Koppeltraining Rad + Lauf", weekday_start(5, 9, 0), 150, "FREQ=WEEKLY;BYDAY=SA",
              "rudel", [rid["rad"], rid["lauf"]], [tom], tom, location="Parkplatz am Waldrand (fiktiv)")
    add_event("vereinsabend", "Vereinsabend", at_local(TODAY + timedelta(days=21), 19, 0), 180, None, "club", [],
              [ada], ada, location="Vereinsheim (fiktiv)")
    add_event("ueberraschung", "Geburtstagsüberraschung", at_local(TODAY + timedelta(days=12), 18, 0), 120, None,
              "private", [], [ada], ada, pvis="responsible", invite=[pia, mia])
    add_event("kassenpruefung", "Kassenprüfung", at_local(TODAY + timedelta(days=30), 18, 30), 60, None, "rudel",
              [rid["kasse"]], [ada], ada)
    # Termin mit verschärfter Teilnehmerliste: nur Verantwortliche sehen die Zusagen
    add_event("wettkampfbesprechung", "Wettkampfbesprechung", at_local(TODAY + timedelta(days=5), 20, 0), 60, None,
              "rudel", [rid["wettkampf"]], [tom], tom, pvis="responsible")
    for i, r in enumerate(normal_rudel):
        for j in range(rnd.choice([1, 1, 2])):
            title = f"{rnd.choice(TOPICS)} {rudel[[x[0] for x in rudel].index(r)][1].split()[-1]}"
            members_r = list(membership[r])
            resp = [rnd.choice(members_r)] if members_r else []
            vis = "rudel"
            add_event(f"serie-{i}-{j}", title, weekday_start(rnd.randrange(7), rnd.choice([7, 9, 18, 19]),
                      rnd.choice([0, 30])), rnd.choice([60, 90, 120]), f"FREQ=WEEKLY;INTERVAL={rnd.choice([1, 1, 2])}",
                      vis, [r], resp, resp[0] if resp else ada, capacity=rnd.choice([None, None, None, 12, 20]),
                      pvis=rnd.choices(["all", "responsible"], [9, 1])[0])
    for i in range(20):
        d = TODAY + timedelta(days=rnd.randint(-60, 200))
        add_event(f"verein-{i}", f"{rnd.choice(['Vereinslauf', 'Arbeitseinsatz', 'Infoabend', 'Saisonabschluss'])} {i + 1}",
                  at_local(d, rnd.choice([10, 14, 18]), 0), 120, None, "club", [], [ada], ada)
    for i in range(15):
        inv = rnd.sample(active_ids, rnd.randint(3, 12))
        add_event(f"privat-{i}", f"Private Runde {i + 1}", at_local(TODAY + timedelta(days=rnd.randint(-40, 90)), 17, 0),
                  90, None, "private", [], [inv[0]], inv[0], invite=inv[1:], pvis=rnd.choice(["all", "responsible"]))
    # ein gelöschtes Event (darf nirgends auftauchen)
    add_event("geloescht", "Gelöschter Termin", at_local(TODAY + timedelta(days=3), 18, 0), 60, None, "club", [], [ada], ada)

    # ------------------------------------------------ Zusagen
    ev_by_id = {e[0]: e for e in events}
    audience: dict[UUID, list[UUID]] = {}
    for e in events:
        if e[7] == "club":
            audience[e[0]] = active_ids
        elif e[7] == "rudel":
            audience[e[0]] = sorted({m for er in event_rudel if er[1] == e[0] for m in membership[er[2]]})
        else:
            audience[e[0]] = [i[2] for i in invitees if i[1] == e[0]] + [r[2] for r in responsibles if r[1] == e[0]]
    commitments = []
    for o in occurrences:
        oid, eid, d = o[0], o[1], o[2]
        if not (TODAY - timedelta(days=60) <= d <= TODAY + timedelta(days=28)):
            continue
        pool = [m for m in audience[eid] if m in set(active_ids)]
        if not pool:
            continue
        cap = ev_by_id[eid][9]
        going = 0
        wl = 0
        for m in rnd.sample(pool, min(len(pool), rnd.randint(0, max(1, len(pool) // 2)))):
            status = rnd.choices(["going", "maybe", "declined"], [6, 2, 2])[0]
            pos = None
            if status == "going" and cap is not None and going >= cap:
                status, wl = "waitlist", wl + 1
                pos = wl
            elif status == "going":
                going += 1
            commitments.append((stable("commitment", oid, m), oid, m, status, pos, m))
    # Altlast außerhalb des Fensters mit eigener Zusage: bleibt für Mia synchronisiert (F-EVT-07 AK3)
    old = [o for o in occurrences if o[1] == stable("event", "schwimmtraining") and not o[5]]
    if old:
        commitments.append((stable("commitment", old[0][0], mia), old[0][0], mia, "going", None, mia))
    # Mia hat zugesagt, ist aber nicht (mehr) eingeladen: privater Termin bleibt für sie sichtbar
    priv = [o for o in occurrences if o[1] == stable("event", "privat-3")]
    if priv and not any(c[1] == priv[0][0] and c[2] == mia for c in commitments):
        commitments.append((stable("commitment", priv[0][0], mia), priv[0][0], mia, "going", None, mia))

    # ------------------------------------------------ Unterhaltungen und Nachrichten
    conversations = [(stable("channel", r[0]), "channel", r[0]) for r in rudel]
    conv_of = {c[2]: c[0] for c in conversations}
    weights = [0.3 if r[0] == rid["alle"] else 1.0 + len(membership[r[0]]) / 20 for r in rudel]
    messages, reactions = [], []
    last_at: dict[UUID, datetime] = {}
    for n in range(N_MESSAGES):
        r = rnd.choices(rudel, weights)[0][0]
        authors = list(membership[r]) or [ada]
        created = now - timedelta(seconds=rnd.randint(0, 365 * 86400))
        body = rnd.choice(PHRASES).format(t=rnd.choice(TOPICS), n=rnd.randint(4, 10))
        if rnd.random() < 0.3:
            body += " " + fake.sentence(nb_words=rnd.randint(4, 12))
        if rnd.random() < 0.005:
            body += " Kontrollwort"
        mid = stable("message", n)
        conv = conv_of[r]
        messages.append((mid, conv, rnd.choice(authors), body, created, created >= now - timedelta(days=90)))
        last_at[conv] = max(last_at.get(conv, created), created)
        if rnd.random() < 0.1:
            reactor = rnd.choice(authors)
            emoji = rnd.choice(["👍", "❤️", "😂", "💪"])
            reactions.append((stable("reaction", mid, reactor, emoji), mid, reactor, emoji))
    reactions = list({x[0]: x for x in reactions}.values())

    # ------------------------------------------------ Schreiben
    with connect() as conn:
        if conn.execute("SELECT count(*) FROM member").fetchone()[0]:
            sys.exit("Datenbank ist nicht leer – Testverein existiert bereits")
        copy(conn, "member", ["id", "display_name", "first_name", "last_name", "email", "status", "is_club_admin",
                              "avatar_color"], members)
        copy(conn, "rudel", ["id", "name", "slug", "description", "color", "icon", "visibility", "kind"], rudel)
        copy(conn, "rudel_membership", ["id", "rudel_id", "member_id", "role"],
             [(stable("rudel_membership", r, m), r, m, role) for r, ms in membership.items() for m, role in ms.items()])
        copy(conn, "event", ["id", "title", "description", "location", "local_start", "duration_min", "rrule",
                             "visibility", "participants_visibility", "capacity", "waitlist", "allow_maybe",
                             "rsvp_deadline_min", "allow_decline_after_deadline", "created_by"], events)
        conn.execute("UPDATE event SET deleted_at = now() WHERE id = %s", (stable("event", "geloescht"),))
        copy(conn, "event_rudel", ["id", "event_id", "rudel_id"], event_rudel)
        copy(conn, "event_invitee", ["id", "event_id", "member_id"], invitees)
        copy(conn, "event_responsible", ["id", "event_id", "member_id"], responsibles)
        copy(conn, "occurrence", ["id", "event_id", "original_local_date", "start_at", "end_at", "in_window"], occurrences)
        copy(conn, "commitment", ["id", "occurrence_id", "member_id", "status", "waitlist_pos", "set_by"], commitments)
        conn.execute("""INSERT INTO occurrence_stats (id, going, maybe, declined, waitlist)
                        SELECT o.id, count(*) FILTER (WHERE c.status = 'going'), count(*) FILTER (WHERE c.status = 'maybe'),
                               count(*) FILTER (WHERE c.status = 'declined'), count(*) FILTER (WHERE c.status = 'waitlist')
                        FROM occurrence o LEFT JOIN commitment c ON c.occurrence_id = o.id GROUP BY o.id""")
        copy(conn, "conversation", ["id", "kind", "rudel_id", "last_message_at"],
             [(c[0], c[1], c[2], last_at.get(c[0])) for c in conversations])
        copy(conn, "message", ["id", "conversation_id", "author_id", "body", "created_at", "in_window"], messages)
        copy(conn, "message_reaction", ["id", "message_id", "member_id", "emoji"], reactions)
        # zwei alte Benachrichtigungen außerhalb des Fensters (dürfen nicht synchronisiert werden)
        for i in range(2):
            conn.execute("""INSERT INTO notification (id, member_id, type, title, body, created_at, in_window)
                            VALUES (%s, %s, 'Info', 'Alte Benachrichtigung', 'außerhalb des Fensters',
                                    now() - interval '120 days', false)""", (stable("notification-old", i), mia))
        conn.execute("SELECT cf_default_grants(id) FROM rudel")
        conn.commit()
    print(f"Testverein: {len(members)} Mitglieder, {len(rudel)} Rudel, {len(events)} Events, "
          f"{len(occurrences)} Termine, {len(commitments)} Zusagen, {len(messages)} Nachrichten, "
          f"{len(reactions)} Reaktionen")


def rudel_fixture() -> None:
    """Ergänzt Rudel-Daten (F-RUD): Abteilungen, Vereinsrollen, Beitrittsanfragen, ein Abteilungs-Rudel und ein
    archiviertes Rudel. Idempotent, läuft auch auf einem bestehenden Testverein (Migration 0005 legt die Rollen an)."""
    depts = {"triathlon": ("Triathlon", 1), "rad": ("Radsport", 2), "langlauf": ("Skilanglauf", 3)}
    icon_dept = {"schwimmen": "triathlon", "laufen": "triathlon", "allgemein": "triathlon", "rad": "rad",
                 "langlauf": "langlauf"}
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    with connect() as conn:
        for key, (name, sort) in depts.items():
            conn.execute("INSERT INTO department (id, name, sort) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                         (stable("department", key), name, sort))
        for icon, key in icon_dept.items():
            conn.execute("UPDATE rudel SET department_id = %s WHERE department_id IS NULL AND icon = %s AND kind = 'normal'",
                         (stable("department", key), icon))
        for who, role in (("ada", "Vorstand"), ("tom", "Trainer:in")):
            conn.execute("""INSERT INTO member_role (id, member_id, club_role_id)
                            SELECT %s, %s, id FROM club_role WHERE name = %s ON CONFLICT DO NOTHING""",
                         (stable("member_role", who, role), p[who], role))
        wettkampf = stable("rudel", "wettkampf")
        conn.execute("UPDATE rudel_membership SET role = 'admin' WHERE rudel_id = %s AND member_id = %s",
                     (wettkampf, p["tom"]))
        # Eva hat angefragt (offen), Ole wurde abgelehnt
        for who, status in (("eva", "pending"), ("ole", "rejected")):
            conn.execute("""INSERT INTO rudel_join_request (id, rudel_id, member_id, status, decided_by, decided_at)
                            VALUES (%s, %s, %s, %s, %s, CASE WHEN %s = 'pending' THEN NULL ELSE now() END)
                            ON CONFLICT DO NOTHING""",
                         (stable("rudel_join_request", wettkampf, p[who]), wettkampf, p[who], status,
                          None if status == "pending" else p["tom"], status))
        # Abteilungs-Rudel: Mitgliedschaft kommt später aus easyVerein, hier schon als „auto“ markiert
        auto = stable("rudel", "tri-allgemein")
        conn.execute("""INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind, department_id)
                        VALUES (%s, 'Triathlon allgemein', 'tri-allgemein', 'Abteilungs-Rudel Triathlon (fiktiv)',
                                '#095291', 'allgemein', 'open', 'department_auto', %s) ON CONFLICT DO NOTHING""",
                     (auto, stable("department", "triathlon")))
        for who in ("tom", "mia"):
            conn.execute("""INSERT INTO rudel_membership (id, rudel_id, member_id, role, source)
                            VALUES (%s, %s, %s, %s, 'auto') ON CONFLICT DO NOTHING""",
                         (stable("rudel_membership", auto, p[who]), auto, p[who], "admin" if who == "tom" else "member"))
        conn.execute("INSERT INTO conversation (id, kind, rudel_id) VALUES (%s, 'channel', %s) ON CONFLICT DO NOTHING",
                     (stable("channel", auto), auto))
        # Archiviertes Rudel: lesbar, aber kein Schreiben und kein Beitritt (F-RUD-05 AK3)
        old = stable("rudel", "archiv")
        conn.execute("""INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind, archived_at)
                        VALUES (%s, 'Wintertraining 2019 (archiviert)', 'archiv', 'Nicht mehr aktiv (fiktiv)',
                                '#8a5cc2', 'kraft', 'open', 'normal', now()) ON CONFLICT DO NOTHING""", (old,))
        conn.execute("""INSERT INTO rudel_membership (id, rudel_id, member_id, role)
                        VALUES (%s, %s, %s, 'admin') ON CONFLICT DO NOTHING""",
                     (stable("rudel_membership", old, p["tom"]), old, p["tom"]))
        conn.execute("INSERT INTO conversation (id, kind, rudel_id) VALUES (%s, 'channel', %s) ON CONFLICT DO NOTHING",
                     (stable("channel", old), old))
        conn.execute("SELECT cf_default_grants(id) FROM rudel")
        conn.commit()
    print("Rudel-Daten ergänzt")


def events_fixture() -> None:
    """Ergänzt Daten für Termine und Serien (F-EVT-08/09): Vereinsorte und eine abweichende Verantwortliche für
    einen einzelnen Termin (Eva, nicht im Rudel). Idempotent."""
    eva = stable("member", PERSONAS["eva"][0])
    places = [("hallenbad", "Hallenbad Nord", "Beispielweg 1, 76000 Musterstadt"),
              ("sportpark", "Sportpark Süd", "Am Sportpark 5, 76000 Musterstadt")]
    with connect() as conn:
        for key, name, address in places:
            conn.execute("INSERT INTO place (id, name, address) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                         (stable("place", key), name, address))
        if not conn.execute("SELECT 1 FROM occurrence_responsible WHERE member_id = %s", (eva,)).fetchone():
            oid = conn.execute("""SELECT o.id FROM occurrence o JOIN event_rudel er ON er.event_id = o.event_id
                                  WHERE er.rudel_id = %s AND o.start_at > now() + interval '7 days'
                                    AND o.cancelled_at IS NULL
                                  ORDER BY o.start_at LIMIT 1""", (stable("rudel", "schwimmen"),)).fetchone()[0]
            conn.execute("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (%s, %s, %s)",
                         (stable("occurrence_responsible", oid, eva), oid, eva))
        # Privates Event, das Mia angelegt hat, ohne sich einzuladen: sichtbar nur über den Ersteller (F-EVT-08 AK3)
        mia, pia = stable("member", PERSONAS["mia"][0]), stable("member", PERSONAS["pia"][0])
        eid = stable("event", "ersteller-privat")
        start = datetime.combine(date.today() + timedelta(days=10), datetime.min.time()).replace(hour=18)
        if not conn.execute("SELECT 1 FROM event WHERE id = %s", (eid,)).fetchone():
            conn.execute("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                            VALUES (%s, 'Geburtstagsüberraschung (fiktiv)', %s, 120, 'private', %s)""",
                         (eid, start, mia))
            conn.execute("INSERT INTO event_invitee (id, event_id, member_id) VALUES (%s, %s, %s)",
                         (stable("event_invitee", eid, pia), eid, pia))
            oid = stable("occurrence", eid, start.date().isoformat())
            utc = start.replace(tzinfo=ZoneInfo("Europe/Berlin")).astimezone(UTC)
            conn.execute("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
                            VALUES (%s, %s, %s, %s, %s, true)""", (oid, eid, start.date(), utc, utc + timedelta(hours=2)))
            conn.execute("INSERT INTO occurrence_stats (id) VALUES (%s)", (oid,))
        conn.commit()
    print("Termin-Daten ergänzt")


def e2e_fixture() -> None:
    """Frische Termine für einen E2E-Lauf: Limit 1 mit Warteliste, Limit 1 ohne Warteliste (Ablehnung), unbegrenzt (Latenz)."""
    run = datetime.now(UTC).strftime("%Y%m%d%H%M%S")
    tom = stable("member", PERSONAS["tom"][0])
    schwimmen = stable("rudel", "schwimmen")
    start = datetime.now(UTC) + timedelta(days=7)
    with connect() as conn:
        # Rudel früherer Läufe stilllegen: Sonst wächst mit jedem Lauf die Zahl der Buckets von Tom und Ada
        conn.execute("""DELETE FROM rudel_membership WHERE rudel_id IN (
                          SELECT id FROM rudel WHERE name LIKE 'E2E %' AND kind = 'normal')""")
        conn.execute("UPDATE rudel SET archived_at = now() WHERE name LIKE 'E2E %' AND archived_at IS NULL")
        for key, title, cap, wl in [("limit", "E2E Kapazität", 1, True), ("ablehnung", "E2E Ablehnung", 1, False),
                                    ("latenz", "E2E Latenz", None, True)]:
            eid = stable("e2e", run, key)
            conn.execute("""INSERT INTO event (id, title, local_start, duration_min, visibility, capacity, waitlist, created_by)
                            VALUES (%s, %s, %s, 60, 'rudel', %s, %s, %s)""",
                         (eid, f"{title} {run}", start.replace(tzinfo=None), cap, wl, tom))
            conn.execute("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (%s, %s, %s)",
                         (stable("e2e-er", eid), eid, schwimmen))
            conn.execute("INSERT INTO event_responsible (id, event_id, member_id) VALUES (%s, %s, %s)",
                         (stable("e2e-resp", eid), eid, tom))
            oid = stable("e2e-occ", eid)
            conn.execute("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                            VALUES (%s, %s, %s, %s, %s)""", (oid, eid, start.date(), start, start + timedelta(hours=1)))
            conn.execute("INSERT INTO occurrence_stats (id) VALUES (%s)", (oid,))
            print(f"{key}={oid}")
        # Rudel für F-RUD: Tom ist Admin; Beitritt sofort bzw. auf Anfrage
        for key, name, vis in (("offen", "E2E Offen", "open"), ("anfrage", "E2E Anfrage", "request")):
            rid = stable("e2e-rudel", run, key)
            conn.execute("""INSERT INTO rudel (id, name, slug, description, color, icon, visibility)
                            VALUES (%s, %s, %s, 'Rudel für die E2E-Tests (fiktiv)', '#3a9a5b', 'laufen', %s)""",
                         (rid, f"{name} {run}", f"e2e-{key}-{run}", vis))
            conn.execute("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (%s, %s, %s, 'admin')",
                         (stable("e2e-rm", rid), rid, tom))
            conn.execute("INSERT INTO conversation (id, kind, rudel_id) VALUES (%s, 'channel', %s)",
                         (stable("channel", rid), rid))
            conn.execute("SELECT cf_default_grants(%s)", (rid,))
            print(f"rudel-{key}={rid}")
        conn.commit()


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["e2e"]:
            e2e_fixture()
        case ["rudel"]:
            rudel_fixture()
        case ["events"]:
            events_fixture()
        case _:
            build()
            rudel_fixture()
            events_fixture()
