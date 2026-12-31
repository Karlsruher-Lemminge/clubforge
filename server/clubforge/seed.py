"""Testverein-Generator (Spike S2). Alle Daten sind fiktiv und reproduzierbar (fester Seed).

Aufruf:
  python -m clubforge.seed            # Verein anlegen (nur in leere Datenbank)
  python -m clubforge.seed e2e        # frische Termine und Rudel für die E2E-Tests anlegen
  python -m clubforge.seed rudel      # Abteilungen, Vereinsrollen, Anfragen, Abteilungs-Rudel (idempotent)
  python -m clubforge.seed events     # Orte, abweichende Verantwortliche, Ersteller-Termin (idempotent)
  python -m clubforge.seed chats      # Themen, Event-Chats, Direktnachrichten, Blockade, Lesestand (idempotent)
  python -m clubforge.seed profiles   # Eintrittsjahre, Abteilungen, Profilfelder mit Freigaben (idempotent)
  python -m clubforge.seed notifications  # Einstellungen zu Benachrichtigungen, Ruhezeiten, Stufen (idempotent)
  python -m clubforge.seed onboarding # Onboarding für alle erledigt, Mail-Zusammenfassung (idempotent)
  python -m clubforge.seed rides      # Mitfahrten und Fahrt-Chats (idempotent)
  python -m clubforge.seed polls      # Umfragen und Terminfindung in allen Unterhaltungsarten (idempotent)
  python -m clubforge.seed moderation # Verhaltensregeln (von allen bestätigt), Meldungen, Sanktionen (idempotent)
  python -m clubforge.seed news       # Neuigkeiten mit Entwurf, geplanter, Reaktionen und Kommentaren (idempotent)
  python -m clubforge.seed attendance  # Anwesenheit an vergangenen Terminen (idempotent, Modul bleibt aus)
  python -m clubforge.seed integrations  # Dienstkonto und Erweiterungsdaten an jeder Art von Besitzer (idempotent)
  python -m clubforge.seed attachments  # Bilder, PDFs, Strecke und Profilbilder; Dateien nur mit S3 (idempotent)

Themenvariante: `CF_SEED_THEME=radsport` erzeugt statt des Standard-Datensatzes einen kleinen, rein fiktiven
Radsport-Verein („Radtreff Beispiel“, 80 Mitglieder). Schlüssel (Slugs, IDs) bleiben gleich, nur Anzeigetexte und
Größen ändern sich. Ohne Wert bleibt der Standard-Datensatz unverändert. `rcb` gilt als alter Name von `radsport`.

`CF_SEED_THEME=triathlon` erzeugt einen Triathlon- und Ausdauersportverein mit zwei Jahren Vorlauf (seed_triathlon.py),
gleiche Schlüssel und Testpersonen. Optional überlagert `CF_SEED_DATA=/pfad/datei.json` Name, Begriffe, Gruppen, Orte,
Wettkämpfe und Texte (seed_data.py, docs/betrieb/testdaten.md).
"""

import io
import json
import os
import random
import sys
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from uuid import UUID
from zoneinfo import ZoneInfo

import psycopg
from faker import Faker
from psycopg.types.json import Jsonb

from .chats import dm_id, event_chat_id, news_chat_id, ride_chat_id
from .config import settings
from .ids import seed_group_dm_id, stable
from .moderation import ESCALATE_AFTER
from .recurrence import expand

SEED = 42
N_MEMBERS = 400
N_RUDEL = 100
N_MESSAGES = int(os.environ.get("CF_SEED_MESSAGES", 100_000))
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
    "Hat jemand eine Mitfahrgelegenheit nach Neudorf?", "Super Einheit gestern, danke an alle!",
    "Die Bahn ist heute nur zur Hälfte frei.", "Wetter sieht gut aus, wir fahren die lange Runde.",
    "Kann jemand meine Schicht beim {t} übernehmen?", "Nicht vergessen: Anmeldeschluss ist morgen.",
    "Ich habe noch zwei Startplätze abzugeben.", "Wer hat Lust auf eine lockere Runde am Sonntag?",
    "Die neuen Trainingszeiten stehen im Kalender.", "Bitte tragt euch in die Liste ein.",
]
TOPICS = ["Schwimmtraining", "Koppeltraining", "Techniktraining", "Lauftreff", "Radausfahrt", "Loipentraining",
          "Krafttraining", "Freiwasserschwimmen"]
# Anzeigenamen der festen Rudel und Termine (Schlüssel bleiben, weil die Fixtures und E2E-Tests sie benutzen)
FIXED_RUDEL = {
    "alle": "Alle Mitglieder", "schwimmen": "Schwimmen Frühgruppe", "rad": "Radsport Feierabend",
    "lauf": "Lauf-Treff", "kasse": "Orga Kasse", "wettkampf": "Triathlon Wettkampf",
}
EVENT_NAMES = {"schwimmtraining": ("Schwimmtraining", "Hallenbad (fiktiv), Bahn 3"),
               "koppeltraining": ("Koppeltraining Rad + Lauf", "Parkplatz am Waldrand (fiktiv)"),
               "vereinsabend": ("Vereinsabend", "Vereinsheim (fiktiv)"),
               "wettkampfbesprechung": ("Wettkampfbesprechung", None),
               "club": ["Vereinslauf", "Arbeitseinsatz", "Infoabend", "Saisonabschluss"]}
# Texte der Fixtures (rudel, events, chats, profiles)
TEXT = {
    "dept_triathlon": "Triathlon", "dept_rad": "Radsport", "dept_langlauf": "Skilanglauf",
    "auto_rudel": "Triathlon allgemein", "auto_rudel_desc": "Abteilungsgruppe Triathlon (fiktiv)",
    "archiv_rudel": "Wintertraining 2019 (archiviert)",
    "preview_rudel": "Freiwasser (Vorschau)", "preview_event": "Freiwasserschwimmen am See",
    "preview_place": "Baggersee Nord (fiktiv), Einstieg am Steg",
    "place_1": "Hallenbad Nord", "place_2": "Sportpark Süd",
    "topic_lager": "Trainingslager 2027", "topic_ankuendigung": "Ankündigungen der Trainer",
    "msg_ankuendigung": "Die Hallenzeiten für den Winter stehen fest.",
    "topic_altlast": "Saison 2025 (abgeschlossen)", "topic_chronik": "Chronik der Saison",
    "topic_rad": "Radausfahrt Sonntag",
    "msg_training": "Heute Bahn 3 und 4, bitte Pull-Buoys mitbringen.",
    "about_mia": "Triathletin seit 2019, gern früh im Wasser. (fiktiv)",
    "dm_fahrt": "Fahrgemeinschaft Neudorf",
    "ride_point_1": "Parkplatz Hallenbad Nord", "ride_point_2": "Bahnhof Musterstadt", "ride_point_3": "Vereinsheim",
    "archiv_desc": "Nicht mehr aktiv (fiktiv)", "creator_event": "Überraschungsfeier (fiktiv)",
    "preview_desc": "Offene Gruppe mit Terminvorschau (fiktiv)",
    "preview_event_desc": "Neoprenpflicht, Boje mitbringen (fiktiv)", "preview_cancel": "Gewitterwarnung (fiktiv)",
    "msg_lager_4": "@Mia Wir denken an die Jugendherberge am See (fiktiv).", "chronik_new": "Aktueller Beitrag",
    "topic_ttl": "Kurzlebig (7 Tage)", "ttl_topic_old": "Abgelaufener Beitrag, den der Löschjob entfernt.",
    "ttl_topic_new": "Gültiger Beitrag, in sieben Tagen weg.", "ttl_dm_old": "Diese Nachricht ist schon abgelaufen.",
    "ttl_dm_new": "Diese Nachricht verschwindet erst in einem Tag.",
    "about_ada": "Vorstand und Kassenwartin im Testverein. (fiktiv)", "route_name": "Waldrunde (fiktiv)",
    "rules_contact": "vorstand@example.org (fiktiv)",
}
CHRONIK_OLD = [f"Alter Beitrag {i + 1}" for i in range(6)]
POLL_LODGING = ["Jugendherberge am See (fiktiv)", "Pension im Ort (fiktiv)", "Zeltplatz"]
ABOUT_SAMPLES = ["Läuft gern am Morgen. (fiktiv)", "Neu im Verein. (fiktiv)", "Radfahren, Schwimmen, Kaffee. (fiktiv)"]
NEWS_TEXTS: dict[str, tuple[str, str]] = {}
INSTAGRAM_PREFIX = "fiktiv.sport"

# Themenvariante über CF_SEED_THEME: radsport = kleiner Radsport-Verein „Radtreff Beispiel“ (rein fiktiv)
THEME = {"rcb": "radsport"}.get(os.environ.get("CF_SEED_THEME", ""), os.environ.get("CF_SEED_THEME", ""))
if THEME not in ("", "radsport", "triathlon"):
    sys.exit(f"Unbekanntes CF_SEED_THEME: {THEME!r} (erlaubt: radsport, triathlon)")
if os.environ.get("CF_SEED_DATA", "").strip() and THEME != "triathlon":
    sys.exit("CF_SEED_DATA gilt nur zusammen mit CF_SEED_THEME=triathlon")
if THEME == "radsport":
    N_MEMBERS, N_RUDEL, N_MESSAGES = 80, 14, 2000
    SPORTS = [("Rennrad", "rad", "#2ea3f2"), ("Gravel", "rad", "#a0522d"), ("MTB", "rad", "#3a9a5b"),
              ("Stadt", "allgemein", "#4696e3"), ("Werkstatt", "kraft", "#8a5cc2")]
    GROUPS = ["Frühstart", "Feierabend", "Sonntag", "Hügel", "Langstrecke", "Genuss", "Tempo", "Fluss", "Waldrunde"]
    PHRASES = [
        "Wer ist heute bei der {t} dabei?", "Ich komme etwas später, fahrt schon los.", "Denkt an Licht und Helm!",
        "Treffpunkt wie immer am Brunnen.", "Heute {n} Hügelsprints, wer macht mit?",
        "Hat jemand einen Ersatzschlauch dabei?", "Super Ausfahrt gestern, danke an alle!",
        "Wetter sieht gut aus, wir fahren die lange Runde.", "Kann jemand die Führung übernehmen?",
        "Ich suche noch Mitfahrer zur Tour am Sonntag.", "Die neue Strecke steht im Kalender.",
        "Wer hat Lust auf eine lockere Runde?", "Bitte tragt euch in die Liste ein.",
    ]
    TOPICS = ["Feierabendrunde", "Langstreckentour", "Gravelrunde", "Einsteigerausfahrt", "Technikkurs",
              "Schrauberabend", "Sonntagstour", "Waldrunde"]
    FIXED_RUDEL = {
        "alle": "Alle Mitglieder", "schwimmen": "Feierabendrunde", "rad": "Langstrecke", "lauf": "Gravel",
        "kasse": "Orga", "wettkampf": "Rennrad-Einsteiger",
    }
    EVENT_NAMES = {"schwimmtraining": ("Feierabendrunde", "Treffpunkt Brunnen (fiktiv)"),
                   "koppeltraining": ("Gravel-Tour Waldrunde", "Parkplatz am Waldrand (fiktiv)"),
                   "vereinsabend": ("Vereinsabend", "Vereinsheim (fiktiv)"),
                   "wettkampfbesprechung": ("Einsteiger-Infoabend", None),
                   "club": ["Saisonauftakt", "Schrauberabend", "Infoabend", "Saisonabschluss"]}
    TEXT.update({
        "dept_triathlon": "Rennrad", "dept_rad": "Gravel & MTB", "dept_langlauf": "Werkstatt",
        "auto_rudel": "Rennrad allgemein", "auto_rudel_desc": "Abteilungsgruppe Rennrad (fiktiv)",
        "archiv_rudel": "Rollentraining 2019 (archiviert)",
        "preview_rudel": "Bergziegen (Vorschau)", "preview_event": "Hügelrunde mit Kaffeestopp",
        "preview_place": "Wanderparkplatz am Kamm (fiktiv)",
        "place_1": "Treffpunkt Brunnen", "place_2": "Waldparkplatz",
        "topic_lager": "Trainingslager 2027", "topic_ankuendigung": "Ankündigungen der Tourenleitung",
        "msg_ankuendigung": "Die Startzeiten für den Winter stehen fest.",
        "topic_altlast": "Saison 2025 (abgeschlossen)", "topic_chronik": "Chronik der Saison",
        "topic_rad": "Sonntagstour",
        "msg_training": "Heute Treffpunkt Brunnen, bitte Ersatzschlauch mitbringen.",
        "about_mia": "Radfahrerin seit 2019, gern früh unterwegs. (fiktiv)",
        "dm_fahrt": "Fahrgemeinschaft zur Waldrunde",
        "ride_point_1": "Treffpunkt Brunnen", "ride_point_2": "Bahnhof Musterstadt", "ride_point_3": "Waldparkplatz",
    })
if THEME == "triathlon":
    from . import seed_triathlon as tri
    from .seed_data import SeedDataError, from_env

    try:
        tri.configure(from_env())
    except SeedDataError as e:
        sys.exit(str(e))
    FIXED_RUDEL = {k: tri.GROUPS[k].name for k in FIXED_RUDEL}
    EVENT_NAMES = {"schwimmtraining": ("Schwimmtraining", tri.PLACES["hallenbad"].name),
                   "koppeltraining": ("Koppeltraining Rad + Lauf", tri.PLACES["sportpark"].name),
                   "vereinsabend": (tri.TEXT["vereinsabend"], tri.PLACES["vereinsheim"].name),
                   "wettkampfbesprechung": (tri.TEXT["wettkampfbesprechung"], None),
                   "club": ["Vereinsabend", "Arbeitseinsatz", "Infoabend", "Saisonabschluss"]}
    TEXT.update({k: v for k, v in tri.TEXT.items() if k in TEXT})
    TEXT["topic_lager"] = f"{tri.TEXT['topic_lager']} {TODAY.year + 1}"
    CHRONIK_OLD, POLL_LODGING, ABOUT_SAMPLES = tri.CHRONIK_OLD, tri.POLL_LODGING, tri.T.ABOUT
    INSTAGRAM_PREFIX = tri.INSTAGRAM_PREFIX
    NEWS_TEXTS = {**tri.NEWS_TEXTS, "geplant": (f"Saisonplanung {TODAY.year + 1}",
                                                "Die Saisonplanung steht. Hier die wichtigsten Termine …")}

# Lasttest (server/tests/lasttest.py): Vereinsgröße über CF_SEED_MEMBERS, Gruppen und Nachrichten wachsen im
# Verhältnis des Standard-Datensatzes mit (400 : 100 : 100.000), damit nur die Größe sich ändert, nicht die Dichte.
if THEME == "" and os.environ.get("CF_SEED_MEMBERS", "").strip():
    _scale = int(os.environ["CF_SEED_MEMBERS"]) / N_MEMBERS
    N_MEMBERS = int(os.environ["CF_SEED_MEMBERS"])
    N_RUDEL = max(20, round(N_RUDEL * _scale))
    if not os.environ.get("CF_SEED_MESSAGES", "").strip():
        N_MESSAGES = round(N_MESSAGES * _scale)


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
        "alle": (FIXED_RUDEL["alle"], "open", "all_members", "allgemein", "#095291"),
        "schwimmen": (FIXED_RUDEL["schwimmen"], "open", "normal", "schwimmen", "#2a7fc1"),
        "rad": (FIXED_RUDEL["rad"], "open", "normal", "rad", "#e0662b"),
        "lauf": (FIXED_RUDEL["lauf"], "open", "normal", "laufen", "#3a9a5b"),
        "kasse": (FIXED_RUDEL["kasse"], "private", "normal", "allgemein", "#021934"),
        "wettkampf": (FIXED_RUDEL["wettkampf"], "request", "normal", "allgemein", "#095291"),
    }
    rid: dict[str, UUID] = {}
    for key, (name, vis, kind, icon, color) in fixed.items():
        rid[key] = stable("rudel", key)
        rudel.append((rid[key], name, key, f"{name} – fiktive Gruppe im Testverein", color, icon, vis, kind))
    names = {r[1] for r in rudel}
    while len(rudel) < N_RUDEL:
        sport, icon, color = rnd.choice(SPORTS)
        name = f"{sport} {rnd.choice(GROUPS)}"
        if name in names:
            continue
        names.add(name)
        vis = rnd.choices(["open", "request", "private"], [60, 25, 15])[0]
        slug = f"r{len(rudel)}"
        rudel.append((stable("rudel", slug), name, slug, f"{name} – fiktive Gruppe im Testverein", color, icon, vis,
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
    add_event("schwimmtraining", EVENT_NAMES["schwimmtraining"][0], weekday_start(2, 19, 30), 90,
              "FREQ=WEEKLY;BYDAY=WE", "rudel", [rid["schwimmen"]], [tom], tom, capacity=16, deadline=120,
              location=EVENT_NAMES["schwimmtraining"][1])
    add_event("koppeltraining", EVENT_NAMES["koppeltraining"][0], weekday_start(5, 9, 0), 150, "FREQ=WEEKLY;BYDAY=SA",
              "rudel", [rid["rad"], rid["lauf"]], [tom], tom, location=EVENT_NAMES["koppeltraining"][1])
    add_event("vereinsabend", EVENT_NAMES["vereinsabend"][0], at_local(TODAY + timedelta(days=21), 19, 0), 180, None,
              "club", [], [ada], ada, location=EVENT_NAMES["vereinsabend"][1])
    add_event("ueberraschung", "Geburtstagsüberraschung", at_local(TODAY + timedelta(days=12), 18, 0), 120, None,
              "private", [], [ada], ada, pvis="responsible", invite=[pia, mia])
    add_event("kassenpruefung", "Kassenprüfung", at_local(TODAY + timedelta(days=30), 18, 30), 60, None, "rudel",
              [rid["kasse"]], [ada], ada)
    # Termin mit verschärfter Teilnehmerliste: nur Verantwortliche sehen die Zusagen
    add_event("wettkampfbesprechung", EVENT_NAMES["wettkampfbesprechung"][0],
              at_local(TODAY + timedelta(days=5), 20, 0), 60, None, "rudel", [rid["wettkampf"]], [tom], tom,
              pvis="responsible")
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
        kind = rnd.choice(EVENT_NAMES["club"])
        add_event(f"verein-{i}", f"{kind} {i + 1}",
                  at_local(d, rnd.choice([10, 14, 18]), 0), 120, None, "club", [], [ada], ada)
    for i in range(15):
        inv = rnd.sample(active_ids, rnd.randint(3, 12))
        add_event(f"privat-{i}", f"Private Runde {i + 1}",
                  at_local(TODAY + timedelta(days=rnd.randint(-40, 90)), 17, 0), 90, None, "private", [],
                  [inv[0]], inv[0], invite=inv[1:], pvis=rnd.choice(["all", "responsible"]))
    # ein gelöschtes Event (darf nirgends auftauchen)
    add_event(
        "geloescht", "Gelöschter Termin", at_local(TODAY + timedelta(days=3), 18, 0), 60, None, "club", [], [ada], ada
    )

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
        # Die Migration 0013 legt das Rudel „Alle Mitglieder“ an; der Seed bringt sein eigenes mit (gleiche ID)
        where = "rudel_id IN (SELECT id FROM rudel WHERE kind = 'all_members')"
        conn.execute(f"DELETE FROM rudel_membership WHERE {where}")
        conn.execute(f"DELETE FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE {where})")
        conn.execute(f"DELETE FROM conversation WHERE {where}")
        conn.execute(f"DELETE FROM rudel_capability_grant WHERE {where}")
        conn.execute("DELETE FROM rudel WHERE kind = 'all_members'")
        copy(conn, "member", ["id", "display_name", "first_name", "last_name", "email", "status", "is_club_admin",
                              "avatar_color"], members)
        copy(conn, "member_email", ["id", "member_id", "email_normalized", "source", "priority"],
             [(stable("member_email", m[0], m[4]), m[0], m[4], "manual", 1) for m in members])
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
        copy(
            conn, "occurrence", ["id", "event_id", "original_local_date", "start_at", "end_at", "in_window"],
            occurrences
        )
        copy(conn, "commitment", ["id", "occurrence_id", "member_id", "status", "waitlist_pos", "set_by"], commitments)
        conn.execute("""INSERT INTO occurrence_stats (id, going, maybe, declined, waitlist)
                        SELECT o.id, count(
                            *
                        ) FILTER (WHERE c.status = 'going'), count(*) FILTER (WHERE c.status = 'maybe'),
                               count(
                                   *
                               ) FILTER (WHERE c.status = 'declined'), count(*) FILTER (WHERE c.status = 'waitlist')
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
    print(f"Testverein: {len(members)} Mitglieder, {len(rudel)} Gruppen, {len(events)} Events, "
          f"{len(occurrences)} Termine, {len(commitments)} Zusagen, {len(messages)} Nachrichten, "
          f"{len(reactions)} Reaktionen")


def rudel_fixture() -> None:
    """Ergänzt Rudel-Daten (F-RUD): Abteilungen, Vereinsrollen, Beitrittsanfragen, ein Abteilungs-Rudel und ein
    archiviertes Rudel. Idempotent, läuft auch auf einem bestehenden Testverein (Migration 0005 legt die Rollen an)."""
    depts = {"triathlon": (TEXT["dept_triathlon"], 1), "rad": (TEXT["dept_rad"], 2),
             "langlauf": (TEXT["dept_langlauf"], 3)}
    icon_dept = {"schwimmen": "triathlon", "laufen": "triathlon", "allgemein": "triathlon", "rad": "rad",
                 "langlauf": "langlauf"}
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    with connect() as conn:
        for key, (name, sort) in depts.items():
            conn.execute("INSERT INTO department (id, name, sort) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                         (stable("department", key), name, sort))
        for icon, key in icon_dept.items():
            conn.execute("UPDATE rudel SET department_id = %s WHERE department_id IS NULL AND icon = %s AND kind = 'normal'",  # noqa: E501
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
                        VALUES (%s, %s, 'tri-allgemein', %s,
                                '#095291', 'allgemein', 'open', 'department_auto', %s) ON CONFLICT DO NOTHING""",
                     (auto, TEXT["auto_rudel"], TEXT["auto_rudel_desc"], stable("department", "triathlon")))
        for who in ("tom", "mia"):
            conn.execute("""INSERT INTO rudel_membership (id, rudel_id, member_id, role, source)
                            VALUES (%s, %s, %s, %s, 'auto') ON CONFLICT DO NOTHING""",
                         (stable("rudel_membership", auto, p[who]), auto, p[who],
                          "admin" if who == "tom" else "member"))
        conn.execute("INSERT INTO conversation (id, kind, rudel_id) VALUES (%s, 'channel', %s) ON CONFLICT DO NOTHING",
                     (stable("channel", auto), auto))
        # Archiviertes Rudel: lesbar, aber kein Schreiben und kein Beitritt (F-RUD-05 AK3)
        old = stable("rudel", "archiv")
        conn.execute("""INSERT INTO rudel (id, name, slug, description, color, icon, visibility, kind, archived_at)
                        VALUES (%s, %s, 'archiv', %s,
                                '#8a5cc2', 'kraft', 'open', 'normal', now()) ON CONFLICT DO NOTHING""",
                     (old, TEXT["archiv_rudel"], TEXT["archiv_desc"]))
        conn.execute("""INSERT INTO rudel_membership (id, rudel_id, member_id, role)
                        VALUES (%s, %s, %s, 'admin') ON CONFLICT DO NOTHING""",
                     (stable("rudel_membership", old, p["tom"]), old, p["tom"]))
        conn.execute("INSERT INTO conversation (id, kind, rudel_id) VALUES (%s, 'channel', %s) ON CONFLICT DO NOTHING",
                     (stable("channel", old), old))
        conn.execute("SELECT cf_default_grants(id) FROM rudel")
        conn.commit()
    print("Gruppen-Daten ergänzt")


def events_fixture() -> None:
    """Ergänzt Daten für Termine und Serien (F-EVT-08/09): Vereinsorte und eine abweichende Verantwortliche für
    einen einzelnen Termin (Eva, nicht im Rudel). Idempotent."""
    eva = stable("member", PERSONAS["eva"][0])
    # Koordinaten erfunden, aber im Kartenausschnitt der lokalen Entwicklung (deploy/maps.sh, docs/betrieb/karten.md)
    places = [("hallenbad", TEXT["place_1"], "Beispielweg 1, 76000 Musterstadt", 49.0212, 8.3921),
              ("sportpark", TEXT["place_2"], "Am Sportpark 5, 76000 Musterstadt", 48.9958, 8.4012)]
    with connect() as conn:
        for key, name, address, lat, lon in places:
            conn.execute("INSERT INTO place (id, name, address) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                         (stable("place", key), name, address))
            conn.execute("UPDATE place SET lat = %s, lon = %s WHERE id = %s AND lat IS NULL",
                         (lat, lon, stable("place", key)))
        # Ort mit Karte am Termin (F-EVT-09): das Koppeltraining (hat auch die Strecke) startet am Sportpark
        conn.execute("UPDATE event SET place_id = %s WHERE id = %s AND place_id IS NULL",
                     (stable("place", "sportpark"), stable("event", "koppeltraining")))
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
                            VALUES (%s, %s, %s, 120, 'private', %s)""",
                         (eid, TEXT["creator_event"], start, mia))
            conn.execute("INSERT INTO event_invitee (id, event_id, member_id) VALUES (%s, %s, %s)",
                         (stable("event_invitee", eid, pia), eid, pia))
            oid = stable("occurrence", eid, start.date().isoformat())
            utc = start.replace(tzinfo=ZoneInfo("Europe/Berlin")).astimezone(UTC)
            conn.execute("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
                            VALUES (%s, %s, %s, %s, %s, true)""",
                         (oid, eid, start.date(), utc, utc + timedelta(hours=2)))
            conn.execute("INSERT INTO occurrence_stats (id) VALUES (%s)", (oid,))
        # früherer Titel kollidierte mit dem Termin „Geburtstagsüberraschung“ des Testvereins (E2E zählt nach Titel)
        conn.execute("UPDATE event SET title = %s WHERE id = %s AND title <> %s",
                     (TEXT["creator_event"], eid, TEXT["creator_event"]))
        conn.commit()
    print("Termin-Daten ergänzt")


def preview_fixture() -> None:
    """Terminvorschau (Migration 0032): eine offene Gruppe mit eingeschalteter Vorschau und Terminen in den nächsten
    Wochen, einer davon abgesagt. Tom ist Admin, Ole Mitglied; Ada, Mia, Pia und Eva nicht. Ort und Beschreibung sind
    gesetzt, damit Tests zeigen, dass sie nicht in der Vorschau landen. Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    rid = stable("rudel", "vorschau")
    with connect() as conn:
        conn.execute("""INSERT INTO rudel (id, name, slug, description, color, icon, visibility, preview_events)
                        VALUES (%s, %s, 'vorschau', %s, '#0f8b8d',
                                'schwimmen', 'open', true) ON CONFLICT DO NOTHING""",
                     (rid, TEXT["preview_rudel"], TEXT["preview_desc"]))
        for who, role in (("tom", "admin"), ("ole", "member")):
            conn.execute("""INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (%s, %s, %s, %s)
                            ON CONFLICT DO NOTHING""", (stable("rudel_membership", rid, p[who]), rid, p[who], role))
        conn.execute("INSERT INTO conversation (id, kind, rudel_id) VALUES (%s, 'channel', %s) ON CONFLICT DO NOTHING",
                     (stable("channel", rid), rid))
        conn.execute("SELECT cf_default_grants(%s)", (rid,))
        for week in range(1, 6):
            day = date.today() + timedelta(days=(5 - date.today().weekday()) % 7 + 7 * (week - 1))  # Samstage
            eid = stable("event", "vorschau", day.isoformat())
            if conn.execute("SELECT 1 FROM event WHERE id = %s", (eid,)).fetchone():
                continue
            start = datetime.combine(day, datetime.min.time()).replace(hour=8)
            conn.execute("""INSERT INTO event (id, title, description, location, local_start, duration_min, visibility,
                                               created_by)
                            VALUES (%s, %s, %s, %s, %s, 90, 'rudel', %s)""",
                         (eid, TEXT["preview_event"], TEXT["preview_event_desc"], TEXT["preview_place"], start,
                          p["tom"]))
            conn.execute("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (%s, %s, %s)",
                         (stable("event_rudel", eid, rid), eid, rid))
            oid = stable("occurrence", eid, day.isoformat())
            utc = start.replace(tzinfo=ZoneInfo("Europe/Berlin")).astimezone(UTC)
            conn.execute("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window,
                                                    cancelled_at, cancel_reason)
                            VALUES (%s, %s, %s, %s, %s, true, %s, %s)""",
                         (oid, eid, day, utc, utc + timedelta(minutes=90), datetime.now(UTC) if week == 2 else None,
                          TEXT["preview_cancel"] if week == 2 else None))
            conn.execute("INSERT INTO occurrence_stats (id) VALUES (%s)", (oid,))
        conn.commit()
    print("Terminvorschau ergänzt")


def chats_fixture() -> None:
    """Ergänzt Unterhaltungen (F-CHAT): Themen (auch im privaten Rudel, „nur Admins schreiben“, gesperrt), Event-Chats
    (Rudel-, Vereins-, privater Termin und Zugang über die eigene Zusage), 1:1- und Gruppen-Direktnachrichten ohne und
    mit Mia, eine Blockade, Erwähnungen und Lesestand. Jede Regel soll im Contract-Test unterscheidbar sein. Idempotent:
    Unterhaltungen, die es schon gibt, bleiben unangetastet."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    ada, tom, mia, pia, ole, eva = (p[k] for k in ("ada", "tom", "mia", "pia", "ole", "eva"))
    now = datetime.now(UTC)
    rudel = {k: stable("rudel", k) for k in ("schwimmen", "rad", "lauf", "kasse", "wettkampf")}

    with connect() as conn:
        def create(cid: UUID, kind: str, creator: UUID, *, rudel_id: UUID | None = None,
                   occurrence_id: UUID | None = None, subject: str | None = None, people: list[UUID] | None = None,
                   admins_only: bool = False, locked: bool = False) -> bool:
            done = conn.execute(
                """INSERT INTO conversation (id, kind, rudel_id, occurrence_id, subject, admins_only_post, locked,
                                             created_by, participant_ids)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                (cid, kind, rudel_id, occurrence_id, subject, admins_only, locked, creator,
                 Jsonb(sorted(str(x) for x in people or [])))).rowcount
            return bool(done)

        def say(cid: UUID, key: str, author: UUID, body: str, minutes_ago: int, mentions: list[UUID] | None = None,
                reply: str | None = None) -> UUID:
            mid = stable("chat-message", cid, key)
            conn.execute(
                """INSERT INTO message (id, conversation_id, author_id, body, mention_ids, reply_to_id, created_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                (mid, cid, author, body, Jsonb([str(m) for m in mentions or []]),
                 stable("chat-message", cid, reply) if reply else None, now - timedelta(minutes=minutes_ago)))
            conn.execute("""UPDATE conversation SET last_message_at = (SELECT max(created_at) FROM message
                                                                         WHERE conversation_id = %s) WHERE id = %s""",
                         (cid, cid))
            return mid

        def read_until(cid: UUID, who: UUID, mid: UUID) -> None:
            conn.execute(
                """INSERT INTO conversation_participant
                       (id, conversation_id, member_id, last_read_message_id, last_read_at)
                   SELECT %s, %s, %s, id, created_at FROM message WHERE id = %s
                   ON CONFLICT (conversation_id, member_id) DO UPDATE SET
                     last_read_message_id = excluded.last_read_message_id, last_read_at = excluded.last_read_at""",
                (stable("conversation_participant", cid, who), cid, who, mid))

        # ---------------------------------------------- Themen
        t = stable("topic", "trainingslager")
        if create(t, "topic", tom, rudel_id=rudel["schwimmen"], subject=TEXT["topic_lager"]):
            first = say(t, "1", tom, "Wir planen das Trainingslager im Frühjahr. Wer hat Interesse?", 300)
            say(t, "2", ole, "Ich wäre dabei, wenn es nicht in den Ferien liegt.", 280, reply="1")
            say(t, "3", mia, "Dabei! Gibt es schon einen Ort?", 240)
            say(t, "4", tom, TEXT["msg_lager_4"], 90, mentions=[mia])
            read_until(t, mia, first)  # Mia: drei ungelesen, eine davon mit Erwähnung
        t = stable("topic", "ankuendigungen")
        if create(t, "topic", tom, rudel_id=rudel["schwimmen"], subject=TEXT["topic_ankuendigung"],
                  admins_only=True):
            say(t, "1", tom, TEXT["msg_ankuendigung"], 600)
        t = stable("topic", "altlast")
        if create(t, "topic", tom, rudel_id=rudel["schwimmen"], subject=TEXT["topic_altlast"], locked=True):
            say(t, "1", tom, "Danke für die Saison! Das Thema ist geschlossen.", 5000)
        # Verlauf außerhalb des Sync-Fensters (90 Tage): die App holt ihn über REST nach (F-CHAT-03 AK12)
        t = stable("topic", "chronik")
        if create(t, "topic", tom, rudel_id=rudel["schwimmen"], subject=TEXT["topic_chronik"]):
            for i in range(6):
                say(t, f"alt{i}", tom if i % 2 else mia, CHRONIK_OLD[i], (100 + 10 * i) * 24 * 60)
            neu = say(t, "neu", tom, TEXT["chronik_new"], 30)
            conn.execute("UPDATE message SET in_window = false WHERE conversation_id = %s AND created_at < now() - interval '90 days'", (t,))  # noqa: E501
            read_until(t, mia, neu)
        t = stable("topic", "kassenpruefung")
        if create(t, "topic", ada, rudel_id=rudel["kasse"], subject="Kassenprüfung 2026"):
            say(t, "1", ada, "Bitte die Belege bis Monatsende hochladen.", 200)
            say(t, "2", pia, "Mache ich bis Freitag.", 150)
        t = stable("topic", "radausfahrt")
        if create(t, "topic", mia, rudel_id=rudel["rad"], subject=TEXT["topic_rad"]):
            say(t, "1", mia, "Treffpunkt 9 Uhr am Vereinsheim, lockeres Tempo.", 400)

        # ---------------------------------------------- Event-Chats
        def occ(event_key: str, whose: UUID | None = None) -> UUID | None:
            eid = stable("event", event_key)
            if whose:
                row = conn.execute("""SELECT o.id FROM occurrence o JOIN commitment c ON c.occurrence_id = o.id
                                      WHERE o.event_id = %s AND c.member_id = %s ORDER BY o.start_at LIMIT 1""",
                                   (eid, whose)).fetchone()
            else:
                row = conn.execute("""SELECT id FROM occurrence WHERE event_id = %s AND start_at > now()
                                      ORDER BY start_at LIMIT 1""", (eid,)).fetchone()
            return row[0] if row else None

        for key, creator, lines, whose in (
            (
                "ueberraschung", ada,
                [(ada, "Psst: Treffpunkt ist die Terrasse, nicht der Saal."), (pia, "Ich bringe den Kuchen mit.")], None
            ),
            (
                "schwimmtraining", tom,
                [(tom, TEXT["msg_training"]), (mia, "Komme fünf Minuten später.")], None
            ),
            ("vereinsabend", ada, [(ada, "Es gibt Suppe und Brot, bitte Anmeldung nicht vergessen.")], None),
            ("kassenpruefung", ada, [(ada, "Unterlagen liegen im Vereinsheim bereit.")], None),
            # Mia ist nicht eingeladen, hat aber zugesagt: Zugang über die eigene Zusage (F-EVT-07 AK3)
            ("privat-3", None, [(None, "Wir treffen uns am Nordeingang.")], mia),
        ):
            o = occ(key, whose)
            if o is None:
                continue
            c = event_chat_id(o)
            starter = creator or conn.execute(
                "SELECT created_by FROM event WHERE id = %s", (stable("event", key),)
            ).fetchone()[0]
            if create(c, "event", starter, occurrence_id=o):
                for i, (who, body) in enumerate(lines):
                    say(c, str(i), who or starter, body, 120 - 10 * i)

        # ---------------------------------------------- Direktnachrichten
        d = dm_id(mia, ole)
        if create(d, "dm", ole, people=[mia, ole]):
            say(d, "1", mia, "Hast du Samstag Zeit für eine Radrunde?", 180)
            say(d, "2", ole, "Ja, gern! Um 10 Uhr?", 170)
            say(d, "3", ole, "Ich bringe Ersatzschläuche mit.", 60)
            read_until(d, mia, stable("chat-message", d, "2"))  # Mia: eine ungelesen
        d = dm_id(tom, ada)
        if create(d, "dm", tom, people=[tom, ada]):
            say(d, "1", tom, "Kannst du die Hallenmiete bis Freitag anweisen?", 500)
            say(d, "2", ada, "Wird erledigt.", 480)
        g = seed_group_dm_id("fahrgemeinschaft")
        if create(g, "dm", mia, subject=TEXT["dm_fahrt"], people=[mia, ole, tom]):
            say(g, "1", mia, "Ich kann drei Personen mitnehmen.", 700)
            say(g, "2", tom, "Ich fahre selbst, danke.", 650)
            say(g, "3", ole, "Ich komme mit dir, Mia.", 640)
            read_until(g, mia, stable("chat-message", g, "3"))
        g = seed_group_dm_id("vorstand-intern")
        if create(g, "dm", ada, subject="Vorstand intern", people=[ada, pia, tom]):
            say(g, "1", ada, "Tagesordnung für die Sitzung steht im Ordner.", 900)

        # ---------------------------------------------- Selbstlöschende Nachrichten (F-CHAT-09)
        def with_ttl(cid: UUID, days: int, keys_expired: tuple[str, ...], keys_valid: tuple[str, ...]) -> None:
            conn.execute("UPDATE conversation SET message_ttl = make_interval(days => %s) WHERE id = %s", (days, cid))
            conn.execute(
                """INSERT INTO message (id, conversation_id, author_id, body, system_type, created_at)
                   SELECT %s, %s, created_by, %s, 'ttl_changed', %s FROM conversation WHERE id = %s
                   ON CONFLICT (id) DO NOTHING""",
                (stable("chat-message", cid, "ttl"), cid, str(days), now - timedelta(days=days + 1), cid))
            for key in keys_expired:  # läuft vor dem Löschjob des Workers ab (spätestens 1 h)
                conn.execute("UPDATE message SET expires_at = now() - interval '1 hour' WHERE id = %s",
                             (stable("chat-message", cid, key),))
            for key in keys_valid:
                conn.execute("UPDATE message SET expires_at = now() + make_interval(days => %s) WHERE id = %s",
                             (days, stable("chat-message", cid, key)))

        d = dm_id(pia, ole)
        if create(d, "dm", pia, people=[pia, ole]):
            say(d, "alt", pia, TEXT["ttl_dm_old"], 60 * 24 * 2)
            say(d, "neu", ole, TEXT["ttl_dm_new"], 30)
            with_ttl(d, 1, ("alt",), ("neu",))
        t = stable("topic", "kurzlebig")
        if create(t, "topic", tom, rudel_id=rudel["schwimmen"], subject=TEXT["topic_ttl"]):
            say(t, "alt", tom, TEXT["ttl_topic_old"], 60 * 24 * 9)
            say(t, "neu", mia, TEXT["ttl_topic_new"], 60)
            with_ttl(t, 7, ("alt",), ("neu",))

        # ---------------------------------------------- Blockade: Ole blockiert Eva (F-CHAT-06 AK3)
        conn.execute("""INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (%s, %s, %s)
                        ON CONFLICT DO NOTHING""", (stable("member_block", ole, eva), ole, eva))
        conn.commit()
    print("Unterhaltungen ergänzt")


def profiles_fixture() -> None:
    """Ergänzt Verzeichnis und Profile (F-MEM): Eintrittsjahre, Abteilungen und Profilfelder mit allen Freigabestufen.
    Jede Regel soll unterscheidbar sein: `members` (Tom sieht es), `my_rudel` mit Betrachter im gemeinsamen Rudel (Tom
    bei Mia, Ada bei Pia) und ohne (Pia bei Mia; Eva ist nur im Rudel „Alle Mitglieder“, das nicht zählt), `nobody`,
    Geburtstag mit und ohne Jahr, ein ausgetretenes Mitglied mit Feldern. Die Felder der Personas werden bei jedem Lauf
    auf diesen Stand zurückgesetzt (die E2E-Tests ändern sie), alle anderen bleiben unangetastet. Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    members_vis, rudel_vis, nobody = "members", "my_rudel", "nobody"
    persona_fields: dict[str, list[tuple[str, object, str]]] = {
        "mia": [
            ("about", TEXT["about_mia"], members_vis),
            ("disciplines", ["schwimmen", "rad", "laufen"], members_vis),
            ("city", "Musterstadt Nord", nobody),
            ("phone", "+49 170 5550101", nobody),
            ("strava", "https://www.strava.com/athletes/1001", nobody),
        ],
        "tom": [
            ("disciplines", ["schwimmen", "triathlon"], members_vis),
            ("birthday", {"day": 14, "month": 3, "year": 1985, "day_month_only": True}, members_vis),
            ("phone", "+49 170 5550102", rudel_vis),
            ("contact_email", "tom.trainer@example.org", nobody),
        ],
        "ada": [
            ("contact_email", "vorstand@example.org", members_vis),
            ("birthday", {"day": 1, "month": 7, "year": 1980, "day_month_only": False}, members_vis),
            ("about", TEXT["about_ada"], rudel_vis),
        ],
        "pia": [
            ("strava", "https://www.strava.com/athletes/1004", rudel_vis),
            ("city", "Musterstadt Süd", members_vis),
            ("instagram", "pia.privat", nobody),
        ],
        "ole": [
            ("phone", "+49 170 5550105", rudel_vis),
            ("city", "Musterstadt Ost", members_vis),
            ("instagram", "ole.offline", rudel_vis),
        ],
        "eva": [
            ("instagram", "eva.extern", rudel_vis),
            ("phone", "+49 170 5550106", members_vis),
            # der Testverein bietet die Adresse nicht an: Der Contract-Test prüft, dass sie bei niemandem ankommt
            ("address", {"street": "Musterweg 6", "zip": "12345", "city": "Musterstadt"}, members_vis),
        ],
    }
    sample_values = {
        "phone": lambda r: f"+49 151 555{r.randint(1000, 9999)}",
        "contact_email": lambda r: f"kontakt{r.randint(100, 999)}@example.org",
        "birthday": lambda r: {"day": r.randint(1, 28), "month": r.randint(1, 12), "year": r.randint(1960, 2005),
                               "day_month_only": r.random() < 0.5},
        "city": lambda r: r.choice(["Musterstadt Nord", "Musterstadt Süd", "Beispielhausen", "Probedorf"]),
        "strava": lambda r: f"https://www.strava.com/athletes/{r.randint(2000, 99999)}",
        "instagram": lambda r: f"{INSTAGRAM_PREFIX}{r.randint(10, 99)}",
        "about": lambda r: r.choice(ABOUT_SAMPLES),
        "disciplines": lambda r: r.sample(["schwimmen", "rad", "laufen", "triathlon", "langlauf", "kraft"],
                                          r.randint(1, 3)),
    }
    rnd = random.Random(SEED + 9)
    with connect() as conn:
        def put(mid: UUID, field: str, value: object, visibility: str, overwrite: bool) -> None:
            tail = ("DO UPDATE SET value = excluded.value, visibility = excluded.visibility, updated_at = now() "
                    "WHERE (member_profile_field.value, member_profile_field.visibility) "
                    "IS DISTINCT FROM (excluded.value, excluded.visibility)") if overwrite else "DO NOTHING"
            conn.execute(f"""INSERT INTO member_profile_field (id, member_id, field, value, visibility)
                             VALUES (%s, %s, %s, %s, %s) ON CONFLICT (id) {tail}""",
                         (stable("profile_field", mid, field), mid, field, Jsonb(value), visibility))

        # Eintrittsjahr und Abteilungen (kommen später aus easyVerein): deterministisch aus der ID bzw. dem Seed
        conn.execute("""UPDATE member SET joined_year = 2008 + (('x' || substr(md5(id::text), 1, 6))::bit(24)::int % 18)
                        WHERE joined_year IS NULL""")
        for who, year in (("ada", 2009), ("tom", 2012), ("mia", 2019), ("pia", 2021), ("ole", 2022), ("eva", 2025)):
            conn.execute("UPDATE member SET joined_year = %s WHERE id = %s", (year, p[who]))
        depts = [r[0] for r in conn.execute("SELECT id FROM department ORDER BY sort, name")]
        if depts:
            without = [r[0] for r in conn.execute("""SELECT id FROM member m WHERE NOT EXISTS (
                                                      SELECT 1 FROM member_department WHERE member_id = m.id)
                                                     ORDER BY id""")]
            drnd = random.Random(SEED + 8)
            for mid in without:
                for d in drnd.sample(depts, 1 if drnd.random() < 0.8 else min(2, len(depts))):
                    conn.execute("""INSERT INTO member_department (id, member_id, department_id) VALUES (%s, %s, %s)
                                    ON CONFLICT DO NOTHING""", (stable("member_department", mid, d), mid, d))

        for who, fields in persona_fields.items():
            for field, value, vis in fields:
                put(p[who], field, value, vis, overwrite=True)

        # Ausgetretene Mitglieder mit Feldern: dürfen weder im Verzeichnis noch in einem Rudel-Bucket erscheinen
        for mid, in conn.execute("SELECT id FROM member WHERE status <> 'active' ORDER BY id LIMIT 2").fetchall():
            put(mid, "phone", "+49 151 5559999", members_vis, overwrite=False)
            put(mid, "strava", "https://www.strava.com/athletes/9999", rudel_vis, overwrite=False)

        others = [r[0] for r in conn.execute("""SELECT id FROM member WHERE status = 'active' AND NOT (id = ANY(%s))
                                                ORDER BY id""", (list(p.values()),))]
        for mid in rnd.sample(others, min(80, len(others))):
            for field in rnd.sample(list(sample_values), rnd.randint(1, 4)):
                put(mid, field, sample_values[field](rnd), rnd.choice([nobody, members_vis, rudel_vis]),
                    overwrite=False)
        conn.commit()
    print("Profildaten ergänzt")


def rides_fixture() -> None:
    """Ergänzt Mitfahrten (F-RIDE): Fahrten zu Vereins-, Rudel- und privaten Terminen, auch bei eingeschränkter
    Teilnehmerliste, eine abgesagte Fahrt, eine Fahrt außerhalb des Fensters (Zugang über die eigene Zusage) und einen
    Fahrt-Chat, aus dem Ole nach den ersten Nachrichten ausgestiegen ist (F-RIDE-04 AK2). Dazu zufällige Fahrten,
    damit die Stichprobe des Contract-Tests viele Fälle sieht. Idempotent: Fahrten, die es schon gibt, bleiben
    unangetastet."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    ada, tom, mia, pia, ole = (p[k] for k in ("ada", "tom", "mia", "pia", "ole"))
    rnd = random.Random(SEED + 13)
    now = datetime.now(UTC)
    points = [TEXT["ride_point_1"], TEXT["ride_point_2"], TEXT["ride_point_3"]]

    with connect() as conn:
        def audience(o: UUID) -> list[UUID]:
            """Wer den Termin sieht (wie cf_visible_event_base_ids) und zugesagt hat bzw. ihn sehen darf."""
            return [r[0] for r in conn.execute(
                """SELECT m.id FROM member m, occurrence o JOIN event e ON e.id = o.event_id
                   WHERE o.id = %s AND m.status = 'active' AND (
                     e.visibility = 'club'
                     OR (e.visibility = 'rudel' AND EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm
                                                             ON rm.rudel_id = er.rudel_id
                                                            WHERE er.event_id = e.id AND rm.member_id = m.id))
                     OR EXISTS (SELECT 1 FROM event_invitee i WHERE i.event_id = e.id AND i.member_id = m.id)
                     OR EXISTS (SELECT 1 FROM event_responsible r WHERE r.event_id = e.id AND r.member_id = m.id)
                     OR EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = o.id AND c.member_id = m.id))
                   ORDER BY m.id""", (o,)).fetchall()]

        def busy(o: UUID) -> set[UUID]:
            return {r[0] for r in conn.execute(
                """SELECT driver_id FROM ride WHERE occurrence_id = %s AND status = 'active'
                   UNION SELECT p.member_id FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
                   WHERE r.occurrence_id = %s AND r.status = 'active'""", (o, o)).fetchall()}

        def offer(key: str, o: UUID | None, driver: UUID, seats: int, passengers: list[UUID], *,
                  note: str | None = None, status: str = "active", reason: str | None = None) -> UUID | None:
            if o is None:
                return None
            rid = stable("ride", key)
            start = conn.execute("SELECT start_at FROM occurrence WHERE id = %s", (o,)).fetchone()[0]
            if conn.execute("SELECT 1 FROM ride WHERE id = %s", (rid,)).fetchone():
                return rid
            if status == "active" and driver in busy(o):
                return None
            conn.execute(
                """INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats, note, return_at,
                                     status, cancel_reason, cancelled_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, CASE WHEN %s <> 'active' THEN now() END)""",
                (rid, o, driver, start - timedelta(hours=1), rnd.choice(points), seats, note,
                 start + timedelta(hours=3) if rnd.random() < 0.5 else None, status, reason, status))
            blocked = {r[0] for r in conn.execute(  # wie ride.join: keine Mitfahrt bei Blockade (F-CHAT-06)
                """SELECT member_id FROM member_block WHERE blocked_member_id = %s
                   UNION SELECT blocked_member_id FROM member_block WHERE member_id = %s""",
                (driver, driver)).fetchall()}
            for m in [x for x in passengers if x != driver and x not in busy(o) and x not in blocked][:seats]:
                conn.execute("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (%s, %s, %s)",
                             (stable("ride_passenger", rid, m), rid, m))
            return rid

        def next_occ(event_key: str, whose: UUID | None = None, past: bool = False) -> UUID | None:
            eid = stable("event", event_key)
            if whose:
                row = conn.execute("""SELECT o.id FROM occurrence o JOIN commitment c ON c.occurrence_id = o.id
                                      WHERE o.event_id = %s AND c.member_id = %s AND (o.start_at < now()) = %s
                                      ORDER BY o.start_at LIMIT 1""", (eid, whose, past)).fetchone()
            else:
                row = conn.execute("""SELECT id FROM occurrence WHERE event_id = %s AND start_at > now()
                                        AND cancelled_at IS NULL ORDER BY start_at LIMIT 1""", (eid,)).fetchone()
            return row[0] if row else None

        # Vereinsabend: Tom nimmt Mia und Ole mit; Pia hat ihre Fahrt abgesagt
        abend = next_occ("vereinsabend")
        r_abend = offer("vereinsabend-tom", abend, tom, 3, [mia, ole], note="Platz für einen Kuchen im Kofferraum")
        offer("vereinsabend-pia", abend, pia, 2, [], status="cancelled", reason="Auto in der Werkstatt")
        # Rudel-Termine: Schwimmtraining (Mia fährt), Koppeltraining, Wettkampfbesprechung mit eingeschränkter
        # Teilnehmerliste (Fahrten sieht trotzdem das ganze Rudel)
        o = next_occ("schwimmtraining")
        if o:
            offer("schwimmen-mia", o, mia, 2, [ole])
            # Treffpunkt mit Karte (F-RIDE, SPEC.md § 8.8): Vereinsort mit Koordinaten aus events_fixture
            conn.execute("UPDATE ride SET place_id = %s WHERE id = %s AND place_id IS NULL",
                         (stable("place", "hallenbad"), stable("ride", "schwimmen-mia")))
        o = next_occ("koppeltraining")
        pool = [m for m in audience(o) if m not in (mia, tom)] if o else []
        if pool:
            offer("koppel-1", o, pool[0], 4, [mia, *rnd.sample(pool[1:], min(2, len(pool) - 1))])
        o = next_occ("wettkampfbesprechung")
        if o:
            offer("wettkampf-ada", o, ada, 3, [tom])
        # Privater Termin, Zugang über die eigene Zusage: Mia fährt mit
        o = next_occ("privat-3", mia)
        if o:
            others = [m for m in audience(o) if m != mia]
            if others:
                offer("privat-3", o, others[0], 2, [mia])
        # Zugang nur über die Fahrt: Eva und Pia sind nicht im Rudel (etwa ausgetreten), Eva fährt zum übernächsten
        # Schwimmtraining und nimmt Pia mit; der Termin bleibt für beide sichtbar wie mit einer Zusage (Migration 0019)
        row = conn.execute("""SELECT id FROM occurrence WHERE event_id = %s AND start_at > now()
                                AND cancelled_at IS NULL ORDER BY start_at OFFSET 1 LIMIT 1""",
                           (stable("event", "schwimmtraining"),)).fetchone()
        offer("schwimmen-ehemals", row[0] if row else None, p["eva"], 3, [pia])
        # Außerhalb des Fensters, eigene Zusage: bleibt für Mia synchronisiert (F-EVT-07 AK3)
        offer("altlast-mia", next_occ("schwimmtraining", mia, past=True), mia, 1, [])
        # zufällige Fahrten zu kommenden Terminen im Fenster
        occs = [r[0] for r in conn.execute(
            """SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
               WHERE e.deleted_at IS NULL AND o.in_window AND o.cancelled_at IS NULL
                 AND o.start_at BETWEEN now() AND now() + interval '28 days' AND e.title NOT LIKE 'E2E %%'
               ORDER BY o.id""").fetchall()]
        for i, o in enumerate(rnd.sample(occs, min(40, len(occs)))):
            pool = audience(o)
            if len(pool) < 2:
                continue
            driver, *rest = rnd.sample(pool, min(len(pool), 5))
            offer(f"zufall-{i}", o, driver, rnd.randint(1, 4), rest[:rnd.randint(0, len(rest))])

        # Fahrt-Chat zum Vereinsabend: Ole steigt nach zwei Nachrichten aus und sieht die dritte nicht (F-RIDE-04 AK2)
        if r_abend:
            c = ride_chat_id(r_abend)
            created = conn.execute("""INSERT INTO conversation (id, kind, ride_id, created_by)
                                      VALUES (%s, 'ride', %s, %s) ON CONFLICT (id) DO NOTHING""",
                                   (c, r_abend, tom)).rowcount
            if created:
                for key, who, body, ago in (("1", tom, "Ich hole euch um 18 Uhr ab.", 300),
                                            ("2", ole, "Danke, ich warte an der Ecke.", 280)):
                    conn.execute("""INSERT INTO message (id, conversation_id, author_id, body, created_at)
                                    VALUES (%s, %s, %s, %s, %s)""",
                                 (stable("chat-message", c, key), c, who, body, now - timedelta(minutes=ago)))
                conn.execute("DELETE FROM ride_passenger WHERE ride_id = %s AND member_id = %s", (r_abend, ole))
                conn.execute("""INSERT INTO message (id, conversation_id, author_id, body, created_at)
                                VALUES (%s, %s, %s, %s, %s)""",
                             (stable("chat-message", c, "3"), c, mia, "Dann fahren wir zu zweit.",
                              now - timedelta(minutes=200)))
                conn.execute("UPDATE conversation SET last_message_at = %s WHERE id = %s",
                             (now - timedelta(minutes=200), c))
        conn.commit()
    print("Mitfahrten ergänzt")


def notifications_fixture() -> None:
    """Ergänzt Einstellungen zu Benachrichtigungen (F-NOT-02/04), damit Contract-Test und Regeln unterscheidbar sind:
    Abweichungen von der Matrix, Ruhezeit an/aus/anders, Stufen „Alles“, „Nur Erwähnungen“ und „Stumm“ je Unterhaltung,
    „neue Themen abonnieren“, Serie verfolgen, Erinnerungsvorlauf, Mindestteilnehmer. Die Zeilen der Personas werden
    bei jedem Lauf auf diesen Stand zurückgesetzt (die E2E-Tests ändern sie), alle anderen bleiben unangetastet.
    Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    rnd = random.Random(SEED + 11)
    with connect() as conn:
        persona_ids = list(p.values())
        for t in ("notification_pref", "member_setting", "rudel_notification_pref", "event_notification_pref"):
            conn.execute(f"DELETE FROM {t} WHERE member_id = ANY(%s)", (persona_ids,))
        conn.execute("UPDATE conversation_participant SET notify_level = NULL WHERE member_id = ANY(%s)",
                     (persona_ids,))

        def pref(m: UUID, event_type: str, push=None, mail=None, bell=None) -> None:
            conn.execute("""INSERT INTO notification_pref (id, member_id, event_type, push, mail, bell)
                            VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (member_id, event_type) DO NOTHING""",
                         (stable("notification_pref", m, event_type), m, event_type, push, mail, bell))

        def quiet(m: UUID, enabled: bool, start: str, end: str) -> None:
            conn.execute("""INSERT INTO member_setting (id, member_id, quiet_enabled, quiet_from, quiet_to)
                            VALUES (%s, %s, %s, %s, %s) ON CONFLICT (member_id) DO NOTHING""",
                         (stable("member_setting", m), m, enabled, start, end))

        def level(m: UUID, conv: UUID, lvl: str | None) -> None:
            conn.execute("""UPDATE conversation_participant SET notify_level = %s
                            WHERE conversation_id = %s AND member_id = %s""", (lvl, conv, m))

        def convs(m: UUID, kind: str, n: int) -> list[UUID]:
            return [r[0] for r in conn.execute("""SELECT c.id FROM conversation c JOIN rudel_membership rm
                                                    ON rm.rudel_id = c.rudel_id
                                                  WHERE rm.member_id = %s AND c.kind = %s ORDER BY c.id LIMIT %s""",
                                               (m, kind, n)).fetchall()]

        # Personas: jede Regel ist an mindestens einer Person unterscheidbar
        quiet(p["mia"], False, "22:00", "07:00")  # Ruhezeit abgeschaltet
        quiet(p["tom"], True, "21:00", "06:00")  # eigene Zeiten
        quiet(p["eva"], True, "23:30", "05:30")
        pref(p["mia"], "chat_message", push=False)
        pref(p["mia"], "reaction", bell=False)
        pref(p["tom"], "occurrence_changed", mail=False)
        pref(p["pia"], "occurrence_cancelled", mail=False, push=True)
        pref(p["pia"], "mention", mail=False)
        pref(p["ole"], "direct_message", bell=True)
        pref(p["ada"], "event_created", bell=False)
        for who, kinds in (("pia", ("muted", "mentions", "all")), ("mia", ("mentions", "all", "muted")),
                           ("ole", ("all", "muted", "mentions"))):
            for conv, lvl in zip(convs(p[who], "channel", 3), kinds, strict=False):
                level(p[who], conv, lvl)
        # Rudel: „neue Themen abonnieren“; Events: Serie verfolgen, Erinnerungsvorlauf
        for who, n in (("ole", 2), ("tom", 1)):
            for (rid,) in conn.execute("""SELECT rudel_id FROM rudel_membership WHERE member_id = %s
                                          ORDER BY rudel_id LIMIT %s""", (p[who], n)).fetchall():
                conn.execute("""INSERT INTO rudel_notification_pref (id, member_id, rudel_id, subscribe_new_topics)
                                VALUES (%s, %s, %s, true) ON CONFLICT (member_id, rudel_id) DO NOTHING""",
                             (stable("rudel_notification_pref", p[who], rid), p[who], rid))
        series = [r[0] for r in conn.execute("""SELECT id FROM event WHERE rrule IS NOT NULL AND deleted_at IS NULL
                                                ORDER BY id LIMIT 6""").fetchall()]
        for i, (who, notify, remind) in enumerate((("mia", True, None), ("ole", True, 30), ("ada", False, 0),
                                                   ("pia", False, 240), ("tom", True, 0))):
            if i < len(series):
                conn.execute("""INSERT INTO event_notification_pref
                                    (id, member_id, event_id, notify_new_occurrences, reminder_min)
                                VALUES (%s, %s, %s, %s, %s) ON CONFLICT (member_id, event_id) DO NOTHING""",
                             (stable("event_notification_pref", p[who], series[i]), p[who], series[i], notify, remind))
        # Mindestteilnehmer an einigen Terminen (nur wo noch keiner steht)
        conn.execute("""UPDATE event SET min_participants = 4 WHERE id IN (
                          SELECT id FROM event WHERE deleted_at IS NULL AND min_participants IS NULL
                            AND title NOT LIKE 'E2E %%' ORDER BY id LIMIT 12)""")
        # Zufallsmitglieder: Abweichungen und Stufen, damit Stichproben viele Fälle sehen
        keys = ["event_created", "occurrence_changed", "occurrence_cancelled", "mention", "chat_message", "reaction",
                "direct_message", "rudel_join_request"]
        others = [r[0] for r in conn.execute("""SELECT id FROM member WHERE status = 'active' AND NOT (id = ANY(%s))
                                                ORDER BY id LIMIT 400""", (persona_ids,)).fetchall()]
        for m in rnd.sample(others, 60):
            for k in rnd.sample(keys, rnd.randint(1, 3)):
                pref(m, k, *(rnd.choice([None, True, False]) for _ in range(3)))
            if rnd.random() < 0.5:
                starts, ends = ["21:00", "22:00", "23:00"], ["06:00", "07:00", "08:00"]
                quiet(m, rnd.random() < 0.7, rnd.choice(starts), rnd.choice(ends))
            for conv in convs(m, "channel", 2):
                level(m, conv, rnd.choice([None, "all", "mentions", "muted"]))
        conn.commit()
    print("notifications ok")
    onboarding_fixture()


def onboarding_fixture() -> None:
    """Onboarding (F-AUTH-04) gilt im Testverein für alle als erledigt, sonst landen alle Tests auf /welcome (E2E 31
    setzt es für eine Person zurück). Mail-Zusammenfassung: Eva täglich, Pia aus, alle anderen der Standard
    (wöchentlich). Läuft am Ende von `notifications_fixture`, das die Einstellungen der Personas zurücksetzt.
    Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    digest = {p["eva"]: "daily", p["pia"]: "off"}
    with connect() as conn:
        for (m,) in conn.execute("SELECT id FROM member").fetchall():
            conn.execute("""INSERT INTO member_setting (id, member_id, onboarded_at, digest)
                            VALUES (%s, %s, now(), %s)
                            ON CONFLICT (member_id) DO UPDATE SET onboarded_at = coalesce(member_setting.onboarded_at,
                              now()), digest = excluded.digest""",
                         (stable("member_setting", m), m, digest.get(m, "weekly")))
        # Alle im Testverein waren schon einmal angemeldet (Migration 0047), sonst verbirgt `members.hidden_until_login`
        # den ganzen Verein; Tests mit nie angemeldeten Personen setzen das selbst zurück
        conn.execute("UPDATE member SET first_login_at = now() WHERE first_login_at IS NULL")
        # Testpersonen sollen nicht nach dem zweiten Schritt gefragt werden (die App fragt erst in der letzten Woche)
        conn.execute("""INSERT INTO second_factor_grace (member_id, due_at)
                        SELECT id, now() + interval '10 years' FROM member WHERE is_club_admin
                        ON CONFLICT (member_id) DO NOTHING""")
        conn.commit()
    print("onboarding ok")


def polls_fixture() -> None:
    """Ergänzt Umfragen (F-POLL): jede Regel der Sichtbarkeit soll im Contract-Test unterscheidbar sein – sofort und
    nicht anonym (Stimmen an alle), anonym (Stimmen nur an die Person selbst), „nach Ende“ offen (noch nichts an
    andere) und beendet, in Kanal, Thema, Gruppen-Direktnachricht und Event-Chat, dazu eine Terminfindung mit
    Ja/Wenn nötig/Nein und eine geheime Wahl. Abstimmen dürfen nur Personen, die die Unterhaltung lesen.
    Idempotent: vorhandene Umfragen bleiben unangetastet."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    ada, tom, mia, pia, ole = (p[k] for k in ("ada", "tom", "mia", "pia", "ole"))
    now = datetime.now(UTC)
    with connect() as conn:
        def channel(rudel_key: str) -> UUID | None:
            row = conn.execute("SELECT id FROM conversation WHERE rudel_id = %s AND kind = 'channel'",
                               (stable("rudel", rudel_key),)).fetchone()
            return row[0] if row else None

        def event_chat(event_key: str) -> UUID | None:
            row = conn.execute("""SELECT c.id FROM conversation c JOIN occurrence o ON o.id = c.occurrence_id
                                  WHERE c.kind = 'event' AND o.event_id = %s ORDER BY o.start_at LIMIT 1""",
                               (stable("event", event_key),)).fetchone()
            return row[0] if row else None

        def poll(key: str, conv: UUID | None, author: UUID, question: str, options: list, votes: dict,
                 minutes_ago: int, **opts) -> None:
            if conv is None:
                return
            mid = stable("poll-message", key)
            if conn.execute("SELECT 1 FROM poll WHERE id = %s", (mid,)).fetchone():
                return
            at = now - timedelta(minutes=minutes_ago)
            conn.execute("""INSERT INTO message (id, conversation_id, author_id, body, created_at)
                            VALUES (%s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                         (mid, conv, author, question, at))
            conn.execute("""UPDATE conversation SET last_message_at = greatest(last_message_at, %s) WHERE id = %s""",
                         (at, conv))
            conn.execute(
                """INSERT INTO poll (id, created_by, kind, question, multi, allow_add_options, anonymous,
                                     results_visibility, deadline, closed_at, remind_before_deadline, created_at,
                                     secret)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (mid, author, opts.get("kind", "choice"), question, opts.get("multi", False),
                 opts.get("allow_add", False), opts.get("anonymous", False), opts.get("visibility", "immediate"),
                 opts.get("deadline"), opts.get("closed_at"), opts.get("remind", False), at, opts.get("secret", False)))
            readers = {r[0] for r in conn.execute("SELECT cf_conversation_readers(%s)", (conv,))}
            for i, o in enumerate(options):
                label, starts, ends, all_day = (o, None, None, False) if isinstance(o, str) else o
                oid = stable("poll-option", key, i)
                conn.execute("""INSERT INTO poll_option (id, poll_id, label, starts_at, ends_at, all_day, sort,
                                                         added_by)
                                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                             (oid, mid, label, starts, ends, all_day, i, author))
                for who, answers in votes.items():
                    picked = answers if isinstance(answers, tuple) else (answers,)
                    answer = answers[i] if isinstance(answers, str) else ("y" if i in picked else None)
                    if who not in readers or answer is None:
                        continue
                    if opts.get("secret"):
                        conn.execute("INSERT INTO poll_ballot (id, poll_id, member_id) VALUES (%s, %s, %s)",
                                     (stable("poll_ballot", mid, who), mid, who))
                        conn.execute("""INSERT INTO poll_tally (option_id, poll_id, votes) VALUES (%s, %s, 1)
                                        ON CONFLICT (option_id) DO UPDATE SET votes = poll_tally.votes + 1""",
                                     (oid, mid))
                        continue
                    conn.execute("""INSERT INTO poll_vote (id, poll_id, option_id, member_id, answer)
                                    VALUES (%s, %s, %s, %s, %s)""",
                                 (stable("poll_vote", mid, who, oid), mid, oid, who,
                                  {"y": "yes", "m": "maybe", "n": "no"}[answer]))
            conn.execute("SELECT cf_poll_recount(%s)", (mid,))

        # Stimmen: Zahl = Index der gewählten Option, Tupel = mehrere, Text = Antwort je Option (Terminfindung)
        poll("techniktag", channel("schwimmen"), tom, "Welcher Tag passt für das Techniktraining?",
             ["Dienstag", "Mittwoch", "Donnerstag"], {mia: 1, ole: 1, tom: 2}, 400)
        poll("zufriedenheit", channel("schwimmen"), tom, "Wie zufrieden seid ihr mit den Trainingszeiten?",
             ["Sehr zufrieden", "Geht so", "Gar nicht"], {mia: 0, ole: 1}, 380, anonymous=True)
        poll("unterkunft", stable("topic", "trainingslager"), tom, "Welche Unterkunft bevorzugt ihr?",
             POLL_LODGING, {mia: (0, 2), ole: 0}, 200,
             multi=True, allow_add=True, visibility="after_close", deadline=now + timedelta(days=5), remind=True)
        poll("kassentermin", stable("topic", "kassenpruefung"), ada, "Passt der 15. für die Kassenprüfung?",
             ["Ja", "Nein"], {ada: 0, pia: 0}, 3000, visibility="after_close",
             deadline=now - timedelta(days=1), closed_at=now - timedelta(days=1))
        poll("geheim", channel("kasse"), ada, "Neuer Kassenwart: Vorschlag annehmen?", ["Ja", "Nein", "Enthaltung"],
             {ada: 0, pia: 2}, 900, anonymous=True, visibility="after_close")
        poll("wahl", stable("topic", "trainingslager"), tom, "Wer spricht für das Trainingslager?",
             ["Vorschlag A", "Vorschlag B"], {mia: 0, ole: 0, tom: 1}, 2900, anonymous=True, visibility="after_close",
             closed_at=now - timedelta(days=1), secret=True)
        poll("abfahrt", seed_group_dm_id("fahrgemeinschaft"), mia, "Wann fahren wir los?", ["7:30 Uhr", "8:00 Uhr"],
             {mia: 0, ole: 0, tom: 1}, 600)
        poll("pullbuoys", event_chat("schwimmtraining"), tom, "Wer bringt Pullbuoys mit?", ["Ich", "Ich nicht"],
             {mia: 0}, 100)
        day = TODAY + timedelta(days=30)
        berlin = ZoneInfo("Europe/Berlin")

        def local(d: date, hh: int, mm: int = 0) -> datetime:
            return datetime.combine(d, time(hh, mm), tzinfo=berlin)

        poll("abschlussfahrt", stable("topic", "radausfahrt"), mia, "Termin für die Saisonabschlussfahrt",
             [("", local(day, 0), None, True), ("", local(day + timedelta(days=1), 10), None, False),
              ("", local(day + timedelta(days=7), 9), local(day + timedelta(days=7), 13), False)],
             {mia: "yyn", tom: "myn", ole: "nym"}, 150, kind="scheduling")
        conn.commit()
    print("Umfragen ergänzt")


def news_fixture() -> None:
    """Neuigkeiten (F-NEWS): an den Verein (angeheftet und „Wichtig“, ältere), an ein Rudel, an ein privates Rudel, an
    zwei Rudel ohne Kommentare, ein Entwurf (nur Tom sieht ihn) und eine geplante (nur Ada). Dazu Reaktionen und
    Kommentare. Jede Regel soll im Contract-Test unterscheidbar sein. Benachrichtigungen entstehen dabei nicht (kein
    Ereignis). Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    ada, tom, mia, pia, ole = (p[k] for k in ("ada", "tom", "mia", "pia", "ole"))
    rudel = {k: stable("rudel", k) for k in ("schwimmen", "lauf", "kasse", "wettkampf")}
    now = datetime.now(UTC)
    texts = {
        "versammlung": ("Mitgliederversammlung am 20. November (fiktiv)",
                        "Liebe Mitglieder,\n\nwir laden herzlich zur **Mitgliederversammlung** ein.\n\n"
                        "## Tagesordnung\n- Bericht des Vorstands\n- Kassenbericht\n- Wahlen\n\n"
                        "Ort: Vereinsheim (fiktiv). Mehr unter [example.org](https://example.org)."),
        "hallenzeiten": ("Neue Hallenzeiten im Winter", "Ab November gelten die *Winterzeiten*. Details im Kalender."),
        "sommerfest": ("Rückblick Sommerfest", "Danke an alle Helferinnen und Helfer!"),
        "bahnen": ("Bahnbelegung ab Montag", "Wir bekommen **Bahn 3 und 4**. Bitte pünktlich sein."),
        "kasse": ("Kassenprüfung", "Die Belege liegen ab Freitag im Ordner (fiktiv)."),
        "wettkampf": ("Meldeschluss für die Wettkämpfe", "Bitte bis Sonntag melden. Fragen gern direkt an mich."),
        "entwurf": ("Trainingslager im Frühjahr", "Entwurf – noch nicht abgestimmt."),
        "geplant": ("Saisonplanung 2027", "Die Saisonplanung steht. Hier die wichtigsten Termine …"),
    }
    if THEME == "radsport":
        texts.update({
            "hallenzeiten": ("Neue Startzeiten im Winter", "Ab November starten wir *eine Stunde später*."),
            "bahnen": ("Neue Feierabendrunde ab Montag", "Ab Montag fahren wir die **Waldrunde**. Licht dabei!"),
            "entwurf": ("Tourenwoche im Frühjahr", "Entwurf – noch nicht abgestimmt."),
        })
    texts.update(NEWS_TEXTS)
    # Schlüssel, Autor:in, Zielgruppe, Ziel-Rudel, veröffentlicht vor Tagen (None = Entwurf), geplant in Tagen, Optionen
    posts = [
        ("versammlung", ada, "club", [], 3, None, {"important": True, "pinned_days": 30}),
        ("hallenzeiten", ada, "club", [], 12, None, {}),
        ("sommerfest", ada, "club", [], 70, None, {}),
        ("bahnen", tom, "rudel", ["schwimmen"], 1, None, {}),
        ("kasse", ada, "rudel", ["kasse"], 6, None, {}),
        ("wettkampf", tom, "rudel", ["wettkampf", "lauf"], 5, None, {"comments": False}),
        ("entwurf", tom, "rudel", ["schwimmen"], None, None, {}),
        ("geplant", ada, "club", [], None, 14, {}),
    ]
    with connect() as conn:
        for key, author, audience, targets, days_ago, in_days, opt in posts:
            nid = stable("news", key)
            title, body = texts[key]
            published = None if days_ago is None else now - timedelta(days=days_ago, hours=2)
            pinned = now + timedelta(days=opt["pinned_days"]) if "pinned_days" in opt else None
            publish_at = now + timedelta(days=in_days) if in_days else None
            conn.execute("""INSERT INTO news_post (id, title, body, audience, pinned_until, important, comments_enabled,
                                                   publish_at, published, published_at, author_id, created_at)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                         (nid, title, body, audience, pinned, opt.get("important", False), opt.get("comments", True),
                          publish_at, published is not None, published, author, published or now))
            for r in targets:
                conn.execute("""INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (%s, %s, %s)
                                ON CONFLICT DO NOTHING""", (stable("news_post_rudel", nid, rudel[r]), nid, rudel[r]))
        for key, who, emoji in (("versammlung", mia, "👍"), ("versammlung", tom, "👍"), ("versammlung", ole, "❤️"),
                                ("bahnen", mia, "🎉"), ("kasse", pia, "👍"), ("wettkampf", mia, "👍")):
            nid = stable("news", key)
            conn.execute("""INSERT INTO news_reaction (id, news_post_id, member_id, emoji) VALUES (%s, %s, %s, %s)
                            ON CONFLICT DO NOTHING""", (stable("news_reaction", nid, who, emoji), nid, who, emoji))
        for key, comments in (("versammlung", [(mia, "Ich komme, danke für die Einladung!", 600),
                                                (tom, "Bin auch dabei.", 300)]),
                              ("bahnen", [(mia, "Super, dann bis Montag!", 120)])):
            nid = stable("news", key)
            cid = news_chat_id(nid)
            conn.execute("""INSERT INTO conversation (id, kind, news_post_id, created_by) VALUES (%s, 'news', %s, %s)
                            ON CONFLICT (id) DO NOTHING""", (cid, nid, comments[0][0]))
            for i, (who, body, minutes_ago) in enumerate(comments):
                conn.execute("""INSERT INTO message (id, conversation_id, author_id, body, created_at)
                                VALUES (%s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                             (stable("news-comment", cid, i), cid, who, body, now - timedelta(minutes=minutes_ago)))
            conn.execute("""UPDATE conversation SET last_message_at = (SELECT max(created_at) FROM message
                                                                         WHERE conversation_id = %s) WHERE id = %s""",
                         (cid, cid))
        conn.commit()
    print("Neuigkeiten ergänzt")


def _seed_image(seed: int, w: int, h: int, colors: list[str], fmt: str = "JPEG") -> bytes:
    """Abstraktes Testbild (Kreise auf Fläche), reproduzierbar."""
    from PIL import Image, ImageDraw

    rnd = random.Random(seed)
    im = Image.new("RGB", (w, h), colors[0])
    d = ImageDraw.Draw(im)
    for _ in range(14):
        x, y, r = rnd.randrange(w), rnd.randrange(h), rnd.randrange(h // 12, h // 3)
        d.ellipse((x - r, y - r, x + r, y + r), fill=rnd.choice(colors[1:]))
    out = io.BytesIO()
    im.save(out, fmt, **({"quality": 85} if fmt == "JPEG" else {}))
    return out.getvalue()


def _seed_pdf(title: str) -> bytes:
    """Einseitiges PDF mit einer Zeile Text."""
    stream = f"BT /F1 20 Tf 72 760 Td ({title}) Tj ET".encode("latin-1")
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R "
            b"/Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n%s\nendstream" % (len(stream), stream),
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"]
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (i, o)
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return bytes(out)


def _seed_gpx(name: str, route: str) -> bytes:
    """Runde auf echten Wegen (seed_routes.json, © OpenStreetMap-Mitwirkende, im Kartenausschnitt der Entwicklung):
    `wald` hügelig, `fluss` flach."""
    points = json.loads((Path(__file__).parent / "seed_routes.json").read_text("utf-8"))[route]
    pts = [f'<trkpt lat="{lat}" lon="{lon}"><ele>{ele}</ele></trkpt>' for lat, lon, ele in points]
    return (f'<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="seed" '
            f'xmlns="http://www.topografix.com/GPX/1/1"><trk><name>{name}</name><trkseg>{"".join(pts)}'
            f"</trkseg></trk></gpx>").encode()


def attachments_fixture() -> None:
    """Anhänge (F-EVT-10/11, F-CHAT-03 AK7, F-NEWS-01 AK1, F-MEM-04): Bilder in einem Thema und einer
    Direktnachricht, ein PDF in einer Gruppe ohne Mia, Bild und PDF an Neuigkeiten (auch am Entwurf, den nur Tom
    sieht), eine Strecke am Koppeltraining, PDF am Vereinsabend, Bild am privaten Termin, Profilbilder von Tom und
    Ada, eigene Bilder an einer offenen und einer privaten Gruppe (nur Standard-Datensatz). Jede
    Regel soll im Contract-Test unterscheidbar sein. Die Metadaten entstehen immer, die Dateien nur, wenn S3
    eingerichtet und erreichbar ist (sonst zeigt die App „Datei nicht verfügbar“). Idempotent."""
    import httpx

    from . import files
    from .storage import Client, StorageError

    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    ada, tom, mia, ole = (p[k] for k in ("ada", "tom", "mia", "ole"))
    store = None
    if settings.s3.enabled:
        try:
            store = Client(timeout=15)
            store.ensure_bucket()
        except (StorageError, httpx.HTTPError) as e:
            print(f"S3 nicht erreichbar, nur Metadaten: {e}")
            store = None
    blue, warm = ["#095291", "#76cae5", "#2a7fc1", "#ffffff"], ["#e0662b", "#f2c14e", "#3a9a5b", "#fdf6e3"]

    with connect() as conn:
        def exists(table: str, i: UUID | None) -> bool:
            return i is not None and conn.execute(f"SELECT 1 FROM {table} WHERE id = %s", (i,)).fetchone() is not None

        def next_occurrence(event_key: str) -> UUID | None:
            row = conn.execute("""SELECT id FROM occurrence WHERE event_id = %s AND start_at > now()
                                  AND cancelled_at IS NULL ORDER BY start_at LIMIT 1""",
                               (stable("event", event_key),)).fetchone()
            return row[0] if row else None

        def attach(key: str, owner_type: str, table: str, owner_id: UUID | None, by: UUID, name: str, data: bytes,
                   sort: int = 0) -> None:
            if not exists(table, owner_id):
                return
            purpose = "avatar" if owner_type in files.AVATAR_OWNERS else "attachment"
            fid, aid = stable("seed-file", key), stable("seed-attachment", key)
            info = files.process(data, name, purpose)
            if store is not None:
                variants = info["variants"]
                if not store.exists(files.object_key(fid, next(iter(variants)))):
                    for v, (b, mime) in variants.items():
                        store.put(files.object_key(fid, v), b, mime)
            size = len(info["variants"]["512" if purpose == "avatar" else "full"][0])
            route = info["route"]
            # PDF: Vorschau rendert der Worker (nur mit S3, sonst gibt es die Datei nicht)
            conn.execute("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, width, height,
                                              key_base, variants, route, preview_status)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                         (fid, by, info["kind"], purpose, info["mime"], size, info["name"], info["width"],
                          info["height"], files.object_key(fid, "").rstrip("/"), Jsonb(sorted(info["variants"])),
                          Jsonb(route) if route else None, info.get("preview_status") if store else None))
            done = conn.execute(
                """INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name, width, height,
                                           has_preview, sort, created_by)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                (aid, fid, owner_type, owner_id, info["kind"], info["mime"], size, info["name"], info["width"],
                 info["height"], "preview" in info["variants"] or purpose == "avatar", sort, by)).rowcount
            if done and route:
                cols = list(files.ROUTE_COLS)
                conn.execute(
                    f"""INSERT INTO route (id, attachment_id, owner_type, owner_id, name, status, bbox, line, profile,
                                           {", ".join(cols)})
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, {", ".join(["%s"] * len(cols))})""",
                    (stable("route", aid), aid, owner_type, owner_id, route["name"], route["status"],
                     Jsonb(route.get("bbox")), Jsonb(route.get("line")), Jsonb(route.get("profile")),
                     *[route.get(c) for c in cols]))

        lager, gruppe = stable("topic", "trainingslager"), seed_group_dm_id("vorstand-intern")
        attach("lager-foto", "message", "message", stable("chat-message", lager, "4"), tom, "Jugendherberge.jpg",
               _seed_image(1, 1600, 1066, blue))
        attach("dm-foto", "message", "message", stable("chat-message", dm_id(mia, ole), "3"), ole,
               "Ersatzschlauch.jpg", _seed_image(2, 1200, 1200, warm))
        attach("vorstand-pdf", "message", "message", stable("chat-message", gruppe, "1"), ada, "Tagesordnung.pdf",
               _seed_pdf("Tagesordnung Vorstandssitzung (fiktiv)"))
        attach("versammlung-bild", "news_post", "news_post", stable("news", "versammlung"), ada, "Vereinsheim.jpg",
               _seed_image(3, 1800, 1200, blue))
        attach("versammlung-pdf", "news_post", "news_post", stable("news", "versammlung"), ada, "Einladung.pdf",
               _seed_pdf("Einladung zur Mitgliederversammlung (fiktiv)"), sort=1)
        attach("entwurf-bild", "news_post", "news_post", stable("news", "entwurf"), tom, "Trainingslager.jpg",
               _seed_image(4, 1400, 900, warm))
        attach("koppel-strecke", "event", "event", stable("event", "koppeltraining"), tom, "Waldrunde.gpx",
               _seed_gpx(TEXT["route_name"], "wald"))
        attach("vereinsabend-pdf", "event", "event", stable("event", "vereinsabend"), ada, "Speiseplan.pdf",
               _seed_pdf("Speiseplan Vereinsabend (fiktiv)"))
        attach("ueberraschung-plan", "occurrence", "occurrence", next_occurrence("ueberraschung"), ada,
               "Lageplan.png", _seed_image(5, 900, 600, warm, "PNG"))
        attach("avatar-tom", "member", "member", tom, tom, "tom.jpg", _seed_image(6, 800, 600, blue))
        attach("avatar-ada", "member", "member", ada, ada, "ada.jpg", _seed_image(7, 600, 800, warm))
        if THEME != "triathlon":  # Vorführinstanzen behalten die Symbole
            attach("gruppe-wettkampf", "rudel", "rudel", stable("rudel", "wettkampf"), tom, "Startblock.jpg",
                   _seed_image(10, 700, 700, blue))
            attach("gruppe-kasse", "rudel", "rudel", stable("rudel", "kasse"), ada, "Kassenbuch.jpg",
                   _seed_image(11, 700, 700, warm))
        # Prüfzustand (Migration 0061): ein gemeldetes Bild im Thema (Ole meldet Toms Bild, Vereins-Admins prüfen) und
        # eines, das am Vereinsabend auf Freigabe wartet. Hochladende, Prüfende und Mitglieder sehen Verschiedenes
        held, waits = stable("seed-attachment", "lager-gemeldet"), stable("seed-attachment", "abend-wartet")
        if not exists("attachment", held):
            attach("lager-gemeldet", "message", "message", stable("chat-message", lager, "4"), tom, "Gruppenbild.jpg",
                   _seed_image(8, 1200, 800, blue), sort=1)
            conn.execute("""INSERT INTO report (id, target_type, target_id, target_author_id, conversation_id,
                                                reporter_id, reason, scope, snapshot)
                            SELECT %s, 'attachment', a.id, a.created_by, a.conversation_id, %s, 'personal_data', 'club',
                                   jsonb_build_object('name', a.name, 'kind', a.kind, 'author_id', a.created_by,
                                                      'author_name', m.display_name, 'conversation_kind', 'topic')
                            FROM attachment a JOIN member m ON m.id = a.created_by WHERE a.id = %s
                            ON CONFLICT DO NOTHING""", (stable("report", "attachment", held, ole), ole, held))
        if not exists("attachment", waits):
            attach("abend-wartet", "event", "event", stable("event", "vereinsabend"), mia, "Buehne.jpg",
                   _seed_image(9, 1200, 800, warm), sort=1)
            conn.execute("UPDATE attachment SET review_state = 'pending' WHERE id = %s", (waits,))
        # Thema triathlon: weitere Anhänge nur mit S3, ohne Datei sähe die Testinstanz kaputt aus
        for key, owner_type, owner_id, by, name, (kind, *args) in (tri.attachment_plan(conn)
                                                                    if THEME == "triathlon" and store else []):
            data = {"pdf": _seed_pdf, "gpx": _seed_gpx,
                    "image": lambda seed, w, h: _seed_image(seed, w, h, warm if seed % 2 else blue)}[kind](*args)
            attach(key, owner_type, owner_type, owner_id, by, name, data)
        conn.commit()
    print("Anhänge ergänzt" + ("" if store else " (nur Metadaten, ohne S3)"))


RULES_TEXT = """Wir gehen freundlich und respektvoll miteinander um – im Training wie in der App.

1. Keine Beleidigungen, keine Belästigung, keine Drohungen.
2. Kein Hass und keine Diskriminierung, egal gegen wen.
3. Persönliche Daten anderer (Fotos, Telefonnummern, Adressen) nur mit deren Einverständnis teilen.
4. Keine Werbung und kein Spam.
5. Was dich stört, kannst du melden: lange drücken bzw. „⋯“ und „Melden“. Die gemeldete Person erfährt nicht, wer
   gemeldet hat.

Verstöße können zu einer Verwarnung, einer Schreibsperre oder zur Sperre des App-Zugangs führen.
(Beispieltext, fiktiv)"""
if THEME == "triathlon":
    RULES_TEXT = tri.TEXT["rules"]


def moderation_fixture() -> None:
    """Ergänzt Melden und Moderation (F-CHAT-08): Verhaltensregeln (Version 1, von allen bestätigt, sonst könnte
    niemand schreiben), dazu Meldungen in jedem Zustand – offen im Rudel, eskaliert aus einer Direktnachricht, verworfen
    zu einem Profil, entschieden mit entfernter Nachricht, Verwarnung und Schreibsperre – und eine Nachricht, die nach
    drei Meldungen „Wird geprüft“ ist. Der Contract-Test sieht so die Rechte jeder Rolle und den geleerten Inhalt.
    Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    ada, tom, mia, pia, ole = (p[k] for k in ("ada", "tom", "mia", "pia", "ole"))
    now = datetime.now(UTC)
    with connect() as conn:
        rules = stable("club_rules")
        # Standardtext der Migration 0061 (ohne updated_by): Der Testverein hat eigene Regeln
        conn.execute("DELETE FROM club_rules WHERE updated_by IS NULL")
        if not conn.execute("SELECT 1 FROM club_rules").fetchone():
            conn.execute("""INSERT INTO club_rules (id, version, body, contact, updated_by)
                            VALUES (%s, 1, %s, %s, %s)""", (rules, RULES_TEXT, TEXT["rules_contact"], ada))
        version = conn.execute("SELECT version FROM club_rules").fetchone()[0]
        for (mid,) in conn.execute("SELECT id FROM member").fetchall():
            conn.execute("""INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (%s, %s, %s)
                            ON CONFLICT (member_id, rules_version) DO NOTHING""",
                         (stable("rules_acceptance", mid, version), mid, version))
        if conn.execute("SELECT 1 FROM report").fetchone():
            conn.commit()
            print("Moderation: Regeln bestätigt, Meldungen vorhanden")
            return
        schwimmen = stable("rudel", "schwimmen")
        channel = conn.execute("SELECT id FROM conversation WHERE rudel_id = %s AND kind = 'channel'",
                               (schwimmen,)).fetchone()[0]
        personas = list(p.values())
        msgs = conn.execute("""SELECT id, author_id, body, created_at FROM message
                               WHERE conversation_id = %s AND system_type IS NULL AND deleted_at IS NULL
                                 AND NOT author_id = ANY(%s)
                                 AND author_id NOT IN (SELECT member_id FROM rudel_membership
                                                       WHERE rudel_id = %s AND role = 'admin')
                               ORDER BY created_at DESC LIMIT 3""", (channel, personas, schwimmen)).fetchall()
        dm = conn.execute("""SELECT id, author_id, body, created_at FROM message WHERE conversation_id = %s
                             AND author_id = %s AND system_type IS NULL ORDER BY created_at LIMIT 1""",
                          (dm_id(mia, ole), mia)).fetchone()
        member = conn.execute("""SELECT id, display_name FROM member WHERE NOT id = ANY(%s) AND status = 'active'
                                 ORDER BY id LIMIT 1""", (personas,)).fetchone()

        def report(key: str, target_type: str, target, reporter, reason: str, scope: str, conv=None,
                   status: str = "open", outcome: str | None = None, decided_by=None, hours_ago: float = 2,
                   comment: str | None = None, snapshot: dict | None = None) -> UUID:
            target_id, author = target[0], target[1]
            rid = stable("report", target_type, target_id, reporter)
            created = now - timedelta(hours=hours_ago)
            conn.execute(
                """INSERT INTO report (id, target_type, target_id, target_author_id, conversation_id, reporter_id,
                                       reason, comment, scope, rudel_id, status, outcome, snapshot, escalated_at,
                                       decided_by, decided_at, created_at, updated_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (rid, target_type, target_id, author, conv, reporter, reason, comment, scope,
                 schwimmen if scope == "rudel" else None, status, outcome, json.dumps(snapshot or {}, default=str),
                 created + ESCALATE_AFTER if status == "escalated" else None, decided_by,
                 now - timedelta(hours=1) if decided_by else None, created, now))
            return rid

        def snap(m, kind: str) -> dict:
            name = conn.execute("SELECT display_name FROM member WHERE id = %s", (m[1],)).fetchone()[0]
            return {"body": m[2], "author_id": m[1], "author_name": name, "created_at": m[3].isoformat(),
                    "conversation_kind": kind}

        if len(msgs) == 3:
            # offen im Rudel (Tom prüft), mit Kommentar
            report("offen", "message", msgs[0], mia, "spam", "rudel", channel, comment="Schon die dritte Werbung.",
                   snapshot=snap(msgs[0], "channel"))
            # entschieden: Nachricht entfernt, Verwarnung und Schreibsperre im Rudel
            removed = report("entfernt", "message", msgs[1], ole, "insult", "rudel", channel, status="actioned",
                             outcome="removed", decided_by=tom, hours_ago=20, snapshot=snap(msgs[1], "channel"))
            conn.execute("""UPDATE message SET deleted_at = now(), deleted_by = %s, deleted_body = body, body = '',
                              mention_ids = '[]', moderation_state = 'removed' WHERE id = %s""", (tom, msgs[1][0]))
            for kind, until in (("warning", None), ("mute", now + timedelta(days=7))):
                conn.execute("""INSERT INTO member_sanction (id, member_id, kind, rudel_id, until, reason, report_id,
                                                             created_by)
                                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                             (stable("sanction", removed, kind), msgs[1][1], kind, schwimmen, until,
                              "Beleidigung im Kanal (fiktiv)", removed, tom))
            conn.execute("""INSERT INTO audit_log (id, actor_id, action, target_type, target_id, rudel_id, before,
                                                   after)
                            VALUES (%s, %s, 'report.decide', 'message', %s, %s, '{"status": "open"}',
                                    '{"status": "actioned", "outcome": "removed"}')""",
                         (stable("audit", removed), tom, msgs[1][0], schwimmen))
            # drei Meldungen: bis zur Entscheidung für alle zugeklappt (AK8)
            for i, who in enumerate((mia, ole, member[0] if member else pia)):
                report(f"pruefung-{i}", "message", msgs[2], who, "hate", "rudel", channel, hours_ago=5 - i,
                       snapshot=snap(msgs[2], "channel"))
            conn.execute("UPDATE message SET moderation_state = 'under_review' WHERE id = %s", (msgs[2][0],))
        if dm:
            # aus einer Direktnachricht: Vereins-Admins, nach 24 h eskaliert
            report("eskaliert", "message", dm, ole, "personal_data", "club", dm_id(mia, ole), status="escalated",
                   hours_ago=60, snapshot=snap(dm, "dm"))
        if member:
            report("profil", "member_profile", (member[0], member[0]), pia, "other", "club", status="dismissed",
                   outcome="no_violation", decided_by=ada, hours_ago=30,
                   snapshot={"author_name": member[1], "about": None})
        conn.commit()
    print("Moderation ergänzt")


def integrations_fixture() -> None:
    """Integrationen von außen (SPEC-plattform § 4.4): Modul an, ein Dienstkonto „Hallenbelegung (fiktiv)“ ohne Token
    (Tokens legt der Admin-Bereich an und zeigt sie nur einmal) und Erweiterungsdaten an jeder Art von Besitzer: Verein,
    offenes und privates Rudel, Rudel-Termin, privater Termin, Einzeltermin im Fenster und Mias Zusage außerhalb,
    Personen, dazu ein gelöschter Baustein. Der Contract-Test sieht so jede Regel. Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    account = stable("service_account", "halle")
    with connect() as conn:
        # Modul einschalten (standardmäßig aus), andere Schalter bleiben
        conn.execute("""INSERT INTO club_setting (id, key, value) VALUES (%s, 'modules', '{"integrations": true}')
                        ON CONFLICT (key) DO UPDATE SET value = club_setting.value || EXCLUDED.value,
                                                        updated_at = now()""",
                     (stable("club_setting", "modules"),))
        conn.execute("""INSERT INTO service_account (id, name, scopes, created_by) VALUES (%s, %s, %s, %s)
                        ON CONFLICT (id) DO NOTHING""",
                     (account, "Hallenbelegung (fiktiv)", ["events:read", "ext:write:halle"], p["ada"]))
        conn.execute("""INSERT INTO service_namespace (namespace, account_id) VALUES ('halle', %s)
                        ON CONFLICT (namespace) DO UPDATE SET account_id = EXCLUDED.account_id""", (account,))
        schwimmen, kasse = stable("rudel", "schwimmen"), stable("rudel", "kasse")

        def one(sql: str, *args):
            row = conn.execute(sql, args).fetchone()
            return row[0] if row else None

        rudel_event = one("""SELECT e.id FROM event e JOIN event_rudel er ON er.event_id = e.id
                             WHERE er.rudel_id = %s AND e.deleted_at IS NULL ORDER BY e.id LIMIT 1""", schwimmen)
        private_event = one("""SELECT id FROM event WHERE visibility = 'private' AND deleted_at IS NULL
                               ORDER BY id LIMIT 1""")
        club_occ = one("""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                          WHERE e.visibility = 'club' AND e.deleted_at IS NULL AND o.in_window AND o.start_at > now()
                          ORDER BY o.start_at, o.id LIMIT 1""")
        mia_old = one("""SELECT o.id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
                         WHERE c.member_id = %s AND NOT o.in_window ORDER BY o.start_at, o.id LIMIT 1""", p["mia"])
        card = {"v": 1, "title": "Hallenbelegung heute (fiktiv)", "text": "Halle 1 **frei** ab 18 Uhr.",
                "metrics": [{"label": "Freie Bahnen", "value": "3"}],
                "items": [{"label": "Halle 2", "value": "Volleyball"}],
                "link": {"label": "Hallenplan", "url": "https://example.org/hallenplan"},
                "button": {"label": "Ich nutze Halle 1", "action": "reserve"}}
        section = {"v": 1, "title": "Hallenbelegung (fiktiv)", "metrics": [{"label": "Belegt", "value": "2 von 4"}]}
        rows = [
            ("ui.card", "verein", "club", None, card, False),
            ("ui.menu", "hallenplan", "club", None, {"v": 1, "title": "Hallenplan (fiktiv)",
                                                     "url": "https://example.org/hallenplan"}, False),
            ("ui.card", "alt", "club", None, {**card, "title": "Alte Karte (gelöscht)"}, True),
            ("ui.card", "schwimmen", "rudel", schwimmen, {**card, "title": "Bahnbelegung Schwimmen (fiktiv)"}, False),
            ("kasse.stand", "kasse", "rudel", kasse, {"saldo": "123,45 € (fiktiv)"}, False),
            ("ui.section", "rudel-termin", "event", rudel_event, section, False),
            ("ui.section", "privat", "event", private_event, section, False),
            ("ui.section", "verein-termin", "occurrence", club_occ, section, False),
            ("ui.section", "mia-alt", "occurrence", mia_old, section, False),
            ("ui.card", "mia", "member", p["mia"], {"v": 1, "title": "Dein Hallenschlüssel liegt bereit (fiktiv)"},
             False),
            ("schluessel", "pia", "member", p["pia"], {"fach": 12}, False),
        ]
        for type_, key, owner_type, owner, data, deleted in rows:
            if owner_type != "club" and owner is None:
                continue  # passendes Objekt fehlt in diesem Datensatz
            conn.execute("""INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, owner_id,
                                                          data, deleted_at)
                            VALUES (%s, %s, 'halle', %s, %s, %s, %s, %s, CASE WHEN %s THEN now() END)
                            ON CONFLICT (id) DO NOTHING""",
                         (stable("extension_record", "halle", type_, key), account, type_, key, owner_type, owner,
                          Jsonb(data), deleted))
        conn.commit()
    print("Integrationen ergänzt")


def e2e_fixture() -> None:
    """Frische Termine für einen E2E-Lauf: Limit 1 mit/ohne Warteliste (Ablehnung), unbegrenzt (Latenz, Mitfahrt).
    Setzt außerdem die Profilfelder der Personas zurück (15-verzeichnis ändert sie)."""
    profiles_fixture()
    run = datetime.now(UTC).strftime("%Y%m%d%H%M%S")
    tom = stable("member", PERSONAS["tom"][0])
    schwimmen = stable("rudel", "schwimmen")
    start = datetime.now(UTC) + timedelta(days=7)
    with connect() as conn:
        # Termine früherer Läufe (E2E-Fixtures und Pytest-Reste) entfernen: Die Terminliste der App zeigt höchstens
        # 300 Termine, bei Mia lag der neue Serientermin sonst dahinter (11-termine)
        conn.execute("UPDATE event SET deleted_at = now() WHERE deleted_at IS NULL AND (title LIKE 'E2E %' OR title LIKE 'Pytest-%')")  # noqa: E501
        # Rudel früherer Läufe stilllegen: Sonst wächst mit jedem Lauf die Zahl der Buckets von Tom und Ada
        conn.execute("""DELETE FROM rudel_membership WHERE rudel_id IN (
                          SELECT id FROM rudel WHERE name LIKE 'E2E %' AND kind = 'normal')""")
        conn.execute("UPDATE rudel SET archived_at = now() WHERE name LIKE 'E2E %' AND archived_at IS NULL")
        # Themen und Gruppen früherer Läufe entfernen, damit die Chat-Listen der Personen nicht mitwachsen
        old = "SELECT id FROM conversation WHERE kind IN ('topic', 'dm') AND subject LIKE 'E2E %'"
        for sql in (f"DELETE FROM message_reaction WHERE conversation_id IN ({old})",
                    f"DELETE FROM message WHERE conversation_id IN ({old})",
                    f"DELETE FROM conversation WHERE id IN ({old})"):
            conn.execute(sql)
        # Umfragen früherer Läufe entfernen (Optionen, Stimmen und Zahlen gehen per Kaskade mit)
        conn.execute("DELETE FROM message WHERE id IN (SELECT id FROM poll WHERE question LIKE 'E2E %')")
        # Neuigkeiten früherer Läufe (E2E und Pytest) entfernen; die Kommentare löscht der Trigger mit
        conn.execute("DELETE FROM news_post WHERE title LIKE 'E2E %' OR title LIKE 'Pytest-%'")
        # Meldungen früherer Läufe entfernen (sonst greift das Tageslimit von 10 je Person) und die Verhaltensregeln für
        # alle bestätigen, falls ein Test eine neue Version angelegt hat
        conn.execute("DELETE FROM report WHERE snapshot->>'body' LIKE 'E2E %'")
        version = conn.execute("SELECT version FROM club_rules").fetchone()
        for (mid,) in conn.execute("SELECT id FROM member").fetchall() if version else []:
            conn.execute("""INSERT INTO rules_acceptance (id, member_id, rules_version) VALUES (%s, %s, %s)
                            ON CONFLICT (member_id, rules_version) DO NOTHING""",
                         (stable("rules_acceptance", mid, version[0]), mid, version[0]))
        # Blockaden aus Tests entfernen (nur die des Seeds bleibt: Ole blockiert Eva)
        conn.execute("DELETE FROM member_block WHERE NOT (member_id = %s AND blocked_member_id = %s)",
                     (stable("member", PERSONAS["ole"][0]), stable("member", PERSONAS["eva"][0])))
        for key, title, cap, wl in [("limit", "E2E Kapazität", 1, True), ("ablehnung", "E2E Ablehnung", 1, False),
                                    ("latenz", "E2E Latenz", None, True), ("mitfahrt", "E2E Mitfahrt", None, True),
                                    ("gaeste", "E2E Gäste", 3, True),
                                    ("anwesenheit", "E2E Anwesenheit", None, True)]:
            eid = stable("e2e", run, key)
            conn.execute("""INSERT INTO event
                                (id, title, local_start, duration_min, visibility, capacity, waitlist, created_by)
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
        # Gäste (F-RSVP-04): ein Termin mit „Gäste erlaubt“, höchstens zwei pro Zusage
        conn.execute("UPDATE event SET allow_guests = true, max_guests = 2 WHERE id = %s",
                     (stable("e2e", run, "gaeste"),))
        # Anwesenheit (F-RSVP-06): vor zwei Stunden, damit das Zeitfenster offen ist; Mia und Pia hatten zugesagt
        occ = stable("e2e-occ", stable("e2e", run, "anwesenheit"))
        past = datetime.now(UTC) - timedelta(hours=2)
        conn.execute("UPDATE event SET local_start = %s, allow_guests = true, max_guests = 2 WHERE id = %s",
                     (past.replace(tzinfo=None), stable("e2e", run, "anwesenheit")))
        conn.execute("UPDATE occurrence SET original_local_date = %s, start_at = %s, end_at = %s WHERE id = %s",
                     (past.date(), past, past + timedelta(hours=1), occ))
        for who in ("mia", "pia"):
            mid = stable("member", PERSONAS[who][0])
            conn.execute("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                            VALUES (%s, %s, %s, 'going', %s)""", (stable("commitment", occ, mid), occ, mid, mid))
        # Wartungsfenster und Hinweise früherer Läufe absagen (sonst stünde ein Banner in allen Tests), ihre Glocken weg
        conn.execute("""UPDATE maintenance_window SET cancelled_at = now(), updated_at = now()
                        WHERE cancelled_at IS NULL AND message LIKE 'E2E %%'""")
        conn.execute("""UPDATE system_notice SET cancelled_at = now(), updated_at = now()
                        WHERE cancelled_at IS NULL AND message LIKE 'E2E %%'""")
        conn.execute("DELETE FROM notification WHERE type = 'maintenance_announced' AND body LIKE '%%E2E %%'")
        # Admin-Bereich: Begriffe und Module zurück auf den Startwert (E2E 26 ändert sie)
        conn.execute("DELETE FROM club_setting WHERE key IN ('terms', 'modules')")
        # Integrationen sind standardmäßig aus; E2E 29 braucht sie an
        conn.execute("""INSERT INTO club_setting (id, key, value)
                        VALUES (%s, 'modules', '{"integrations": true}')""",
                     (stable("club_setting", "modules"),))
        # Admin-Bereich: fiktive Person ohne Anmeldung zum Sperren und Entsperren (E2E 26), ungesperrt
        sina = stable("member", "e2e-sperrprobe")
        conn.execute("""INSERT INTO member (id, display_name, first_name, last_name, email, status)
                        VALUES (%s, 'Sina Sperrprobe', 'Sina', 'Sperrprobe', 'sina.sperrprobe@example.org', 'active')
                        ON CONFLICT (id) DO UPDATE SET app_blocked_at = NULL, app_blocked_reason = NULL,
                                                       is_club_admin = false, updated_at = now()""", (sina,))
        conn.execute("""UPDATE member_sanction SET lifted_at = now(), updated_at = now()
                        WHERE member_id = %s AND lifted_at IS NULL""", (sina,))
        # Rudel für F-RUD: Tom ist Admin; Beitritt sofort bzw. auf Anfrage
        for key, name, vis in (("offen", "E2E Offen", "open"), ("anfrage", "E2E Anfrage", "request")):
            rid = stable("e2e-rudel", run, key)
            conn.execute("""INSERT INTO rudel (id, name, slug, description, color, icon, visibility)
                            VALUES (%s, %s, %s, 'Gruppe für die E2E-Tests (fiktiv)', '#3a9a5b', 'laufen', %s)""",
                         (rid, f"{name} {run}", f"e2e-{key}-{run}", vis))
            conn.execute("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (%s, %s, %s, 'admin')",
                         (stable("e2e-rm", rid), rid, tom))
            conn.execute("INSERT INTO conversation (id, kind, rudel_id) VALUES (%s, 'channel', %s)",
                         (stable("channel", rid), rid))
            conn.execute("SELECT cf_default_grants(%s)", (rid,))
            print(f"rudel-{key}={rid}")
        conn.commit()



def maintenance_fixture() -> None:
    """Ergänzt Wartungsfenster, Systemhinweise (F-ADM-10) und Gäste (F-RSVP-04). Kein Fenster in den nächsten 48 h und
    kein gültiger Hinweis: Sonst trügen alle Geräte und E2E-Tests ein Banner. Gäste bei ausgewählten Terminen, auch bei
    eingeschränkter Teilnehmerliste, damit der Contract-Test die Fälle sieht. Idempotent."""
    ada = stable("member", PERSONAS["ada"][0])
    now = datetime.now(UTC)
    rnd = random.Random(SEED + 17)
    names = ["Robin", "Kim", "Sascha", "Jo", "Nika", "Lou", "Mika", "Toni"]
    with connect() as conn:
        for key, start, hours, msg, cancelled in (
                ("vergangen", now - timedelta(days=10), 1, "Update auf eine neue Version", False),
                ("abgesagt", now + timedelta(days=5), 2, "Umzug auf einen neuen Server", True),
                ("geplant", now + timedelta(days=30), 1, None, False)):
            conn.execute("""INSERT INTO maintenance_window (id, starts_at, ends_at, message, created_by, cancelled_at)
                            VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                         (stable("maintenance", key), start, start + timedelta(hours=hours), msg, ada,
                          now if cancelled else None))
        for key, msg, level, expires, cancelled in (
                ("abgelaufen", "Die Halle ist am Wochenende gesperrt (fiktiv).", "warning", now - timedelta(days=2),
                 False),
                ("entfernt", "Neue App-Version verfügbar.", "info", None, True)):
            conn.execute("""INSERT INTO system_notice (id, message, level, expires_at, created_by, cancelled_at)
                            VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                         (stable("notice", key), msg, level, expires, ada, now if cancelled else None))
        # Gäste: feste Termine (Vereinsabend, Schwimmtraining, Wettkampfbesprechung mit eingeschränkter Liste) und
        # zufällige Vereins- und Rudel-Termine
        fixed = [stable("event", k) for k in ("vereinsabend", "schwimmtraining", "wettkampfbesprechung")]
        others = [r[0] for r in conn.execute(
            """SELECT id FROM event WHERE deleted_at IS NULL AND visibility <> 'private' AND title NOT LIKE 'E2E %%'
               AND id <> ALL(%s) ORDER BY id""", (fixed,)).fetchall()]
        events = fixed + rnd.sample(others, min(10, len(others)))
        conn.execute("UPDATE event SET allow_guests = true, max_guests = 2 WHERE id = ANY(%s)", (events,))
        rows = conn.execute(
            """SELECT c.id, c.occurrence_id, c.member_id, o.event_id FROM commitment c
               JOIN occurrence o ON o.id = c.occurrence_id
               WHERE o.event_id = ANY(%s) AND c.status = 'going' AND o.in_window AND o.start_at > now()
                 AND NOT EXISTS (SELECT 1 FROM commitment_guest g WHERE g.commitment_id = c.id)
               ORDER BY c.id""", (events,)).fetchall()
        occs = set()
        # je fester Termin zwei Zusagen mit Gästen, dazu zufällige
        pinned = [r for k in fixed for r in [x for x in rows if x[3] == k][:2]]
        rest = [r for r in rows if r not in pinned]
        for cid, occ, host, _ in pinned + rnd.sample(rest, min(34, len(rest))):
            for i in range(rnd.randint(1, 2)):
                conn.execute("""INSERT INTO commitment_guest (id, occurrence_id, commitment_id, host_member_id, pos,
                                                              name, note)
                                VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                             (stable("commitment_guest", occ, host, str(i)), occ, cid, host, i, rnd.choice(names),
                              "Probetraining" if rnd.random() < 0.3 else None))
            occs.add(occ)
        # Belegung inkl. Gäste; Überbuchung durch den Seed bleibt als „überbucht“ sichtbar (F-RSVP-03 AK5)
        for occ in occs:
            # direkt statt cf_occurrence_counts: die zählt nur für sichtbare Termine, der Seed hat keine Person
            conn.execute("""UPDATE occurrence_stats s SET updated_at = now(), guests = (
                              SELECT count(*) FROM commitment_guest g JOIN commitment x ON x.id = g.commitment_id
                              WHERE x.occurrence_id = s.id AND x.status = 'going')
                            WHERE s.id = %s""", (occ,))
        conn.commit()
    print(f"Wartung, Hinweise und Gäste ergänzt ({len(occs)} Termine mit Gästen)")


# Vereinsinhalt gehört in die Konfiguration, nicht in den Produktcode (SPEC-plattform § 4.2): Sportarten, Info-Seiten,
# Menü-Links und Synonyme der Suche des Testvereins
SEED_DISCIPLINES = [("schwimmen", "Schwimmen"), ("rad", "Radsport"), ("laufen", "Laufen"), ("triathlon", "Triathlon"),
                    ("langlauf", "Skilanglauf"), ("mountainbike", "Mountainbike"), ("freiwasser", "Freiwasser"),
                    ("kraft", "Kraft"), ("wandern", "Wandern")]


def admin_fixture() -> None:
    """Vereinskonfiguration des Testvereins (Admin-Bereich). Begriffe, Marke und Module bleiben beim Startwert.
    Setzt die Werte bei jedem Lauf neu."""
    ada = stable("member", PERSONAS["ada"][0])
    values = {
        "profile": {"disciplines": [{"id": i, "label": label} for i, label in SEED_DISCIPLINES]},
        "info_pages": {"pages": [
            {"id": "verein", "title": "Über den Verein", "hint": "Wer wir sind und was wir anbieten",
             "body": "Wir sind ein **fiktiver** Testverein. Training gibt es fast jeden Tag, Gäste sind willkommen.\n\n"
                     "- Training: siehe Termine\n- Fragen: an den Vorstand"},
            {"id": "hallenordnung", "title": "Hallenordnung",
             "body": "Bitte nur mit sauberen Hallenschuhen. Das Licht macht aus, wer zuletzt geht."}]},
        "menu_links": {"links": [{"title": "Satzung (Beispiel)", "url": "https://example.org/satzung",
                                  "hint": "Was für alle Mitglieder gilt", "icon": "book"}]},
        "search": {"synonyms": [["rad", "fahrrad", "radsport"], ["schwimmen", "schwimmtraining", "bahnen"]]},
    }
    if THEME == "triathlon":
        pages = [dict(p) for p in tri.T.INFO_PAGES]
        pages[0]["body"] = tri.TEXT["info_verein"]
        values.update({"info_pages": {"pages": pages}, "search": {"synonyms": tri.T.SYNONYMS}})
    with connect() as conn:
        for key, value in values.items():
            conn.execute("""INSERT INTO club_setting (id, key, value, updated_by) VALUES (%s, %s, %s, %s)
                            ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()""",
                         (stable("club_setting", key), key, json.dumps(value, ensure_ascii=False), ada))
        conn.commit()
    print("Vereinskonfiguration ergänzt")


def members_fixture() -> None:
    """Mitgliederquelle (SPEC.md § 8.2, F-ADM-03/04): externe IDs wie aus easyVerein, weitere Adressen, ein Probelauf
    mit Bericht und offene Konflikte (geteilte Familienadresse, Mitglied ohne Adresse, abgelehnte Anmeldung). Die
    Quelle bleibt `none`: Ein echter Abgleich gegen den Testverein würde fast alle deaktivieren. Idempotent."""
    rnd = random.Random(SEED + 23)
    with connect() as conn:
        rows = conn.execute("SELECT id, email FROM member WHERE status = 'active' ORDER BY id").fetchall()
        for i, (mid, _) in enumerate(rows):
            conn.execute("UPDATE member SET external_id = %s WHERE id = %s AND external_id IS NULL",
                         (f"EV-{10000 + i}", mid))
        for mid, email in rnd.sample(rows, min(40, len(rows))):
            extra = email.replace("@example.org", "@example.net")
            conn.execute("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                            VALUES (%s, %s, %s, 'private', 2) ON CONFLICT (member_id, email_normalized) DO NOTHING""",
                         (stable("member_email", mid, extra), mid, extra))
        conn.execute("""UPDATE member_source SET config = %s WHERE id = 1 AND config = '{}'::jsonb""",
                     (Jsonb({"departments": {"Triathlon": str(stable("department", "triathlon")),
                                                  "Radsport": str(stable("department", "rad"))}}),))
        (a, ae), (b, _) = rows[5], rows[6]
        family = "familie.beispiel@example.org"
        for mid in (a, b):
            conn.execute("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                            VALUES (%s, %s, %s, 'company', 3) ON CONFLICT (member_id, email_normalized) DO NOTHING""",
                         (stable("member_email", mid, family), mid, family))
        now = datetime.now(UTC)
        conflicts = [
            ("duplicate_email", family, [a, b], family, "Adresse gehört mehreren aktiven Mitgliedern (fiktiv)", None),
            ("login_rejected", "seed-unbekannt", [], "neu.im.verein@example.net", "not_member", "seed-unbekannt"),
        ]
        for kind, key, mids, email, detail, sub in conflicts:
            conn.execute("""INSERT INTO sync_conflict (id, kind, key, member_ids, email, zitadel_sub, detail)
                            VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (kind, key) DO NOTHING""",
                         (stable("sync_conflict", kind, key), kind, key, mids, email, sub, detail))
        stats = {"records": len(rows), "new": 2, "updated": 3, "deactivated": 1, "reactivated": 0,
                 "unchanged": len(rows) - 4, "conflicts": 1, "skipped_inactive": 0, "active_before": len(rows),
                 "deactivate_limit": len(rows) // 20, "would_abort": False}
        report = {"changes": [
            {"op": "new", "member_id": str(stable("member_ext", "EV-20001")), "name": "Nele Neu",
             "external_id": "EV-20001", "fields": {"emails": [[], ["nele.neu@example.org"]]}},
            {"op": "update", "member_id": str(a), "name": "Beispiel", "external_id": "EV-10005",
             "fields": {"emails": [[ae], [ae, family]]}}], "conflicts": [], "unmapped_groups": ["Vorstand"],
            "errors": [], "warnings": []}
        conn.execute("""INSERT INTO sync_run (id, source, dry_run, trigger, status, stats, report, created_at,
                                              started_at, finished_at)
                        VALUES (%s, 'csv', true, 'manual', 'ok', %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                     (stable("sync_run", "seed"), Jsonb(stats), Jsonb(report), now - timedelta(days=1),
                      now - timedelta(days=1), now - timedelta(days=1)))
        conn.commit()
    print("Mitgliederquelle ergänzt (externe IDs, Adressen, Probelauf, Konflikte)")


def privacy_fixture() -> None:
    """Datenschutz (SPEC.md § 10.4, SPEC-v2 § 3.7): eine offene Löschanfrage mit Art.-17-Wunsch und eine erledigte,
    beide von Mitgliedern ohne Testperson, damit die Admin-Seite Löschanfragen etwas zeigt. Anonymisiert wird nichts:
    Ausgetretene im Seed haben kein Austrittsdatum. Dazu zwei Fehlerberichte. Idempotent."""
    with connect() as conn:
        # erzeugte Mitglieder haben eine Nummer in der Adresse (vorname.nachname.12@…), Testpersonen nicht
        rows = conn.execute("""SELECT id FROM member WHERE status = 'active' AND NOT is_club_admin
                               AND email ~ '\\.[0-9]+@' ORDER BY id LIMIT 2""").fetchall()
        now = datetime.now(UTC)
        for (mid,), (status, erase, note) in zip(rows, (("open", True, "Ich verlasse den Verein zum Monatsende."),
                                                        ("done", False, None)), strict=False):
            conn.execute("""INSERT INTO deletion_request (id, member_id, erase_messages, note, status, created_at,
                                                          done_at, admin_note)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                         (stable("deletion_request", mid), mid, erase, note, status, now - timedelta(days=3),
                          now - timedelta(days=1) if status == "done" else None,
                          "Austritt in der Mitgliederverwaltung eingetragen" if status == "done" else None))
        # Fehlerberichte (Diagnose § 3.3) für Verwaltung › Fehlerberichte und den Contract-Test
        for (mid,), (status, note) in zip(rows, (("open", "Nach dem Zusagen bleibt der Punkt oben orange."),
                                                 ("done", None)), strict=False):
            conn.execute("""INSERT INTO problem_report (id, member_id, note, data, status, created_at, done_at)
                            VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (id) DO NOTHING""",
                         (stable("problem_report", mid), mid, note, Jsonb(
                             {"app": {"version": "0.7.0", "build": None, "platform": "ios", "os": "iOS 27",
                                      "locale": "de"},
                              "sync": {"connected": True, "first_sync_done": True, "pending": 1,
                                       "oldest_pending": "commitment.set", "oldest_pending_min": 42, "failed": []},
                              "log": ["2026-12-20T18:04:11.120Z command.retry command=commitment.set status=500"]}),
                          status, now - timedelta(days=2), now - timedelta(days=1) if status == "done" else None))
        conn.commit()
    print("Löschanfragen und Fehlerberichte ergänzt")


def attendance_fixture() -> None:
    """Anwesenheit (F-RSVP-06) für den Contract-Test; das Modul bleibt aus. Vergangene Termine: ein Gruppentermin mit
    Eva als abweichender Verantwortlicher und einer Person ohne Zusage, einer mit eingeschränkter Teilnehmerliste,
    einer, den Ada als Vereins-Admin sieht, ohne verantwortlich zu sein, Mias Eintrag außerhalb des Sync-Fensters und
    eine Zahl ohne Einträge (nach der Frist). Idempotent."""
    p = {k: stable("member", v[0]) for k, v in PERSONAS.items()}
    with connect() as conn:
        def past(where: str, *args):
            row = conn.execute(f"""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                                   WHERE e.deleted_at IS NULL AND o.cancelled_at IS NULL AND o.end_at < now()
                                     AND {where}
                                   ORDER BY o.start_at DESC, o.id LIMIT 1""", args).fetchone()
            return row[0] if row else None

        def mark(occ, member, present: bool) -> None:
            conn.execute("""INSERT INTO attendance (id, occurrence_id, member_id, present, set_by, marked_at)
                            SELECT %s, id, %s, %s, %s, start_at FROM occurrence WHERE id = %s
                            ON CONFLICT (id) DO NOTHING""",
                         (stable("attendance", occ, member), member, present, p["tom"], occ))

        group = past("""o.in_window AND EXISTS (SELECT 1 FROM event_rudel er WHERE er.event_id = e.id
                                                AND er.rudel_id = %s)""", stable("rudel", "schwimmen"))
        restricted = past("o.in_window AND e.participants_visibility = 'responsible'")
        # Die Vereinstermine des Testvereins verantwortet Ada selbst
        ada_sees = past("""o.in_window AND (o.aud_club OR o.aud_always ? %s OR EXISTS (
                             SELECT 1 FROM rudel_membership rm
                             WHERE rm.member_id = %s AND o.aud_rudel ? rm.rudel_id::text))
                           AND NOT EXISTS (SELECT 1 FROM event_responsible er
                                           WHERE er.event_id = e.id AND er.member_id = %s)""",
                        str(p["ada"]), p["ada"], p["ada"])
        mia_old = past("""NOT o.in_window AND EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = o.id
                                                      AND c.member_id = %s)""", p["mia"])
        if group:
            conn.execute("""INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (%s, %s, %s)
                            ON CONFLICT DO NOTHING""",
                         (stable("occurrence_responsible", group, p["eva"]), group, p["eva"]))
        for occ in filter(None, (group, restricted, ada_sees)):
            people = [r[0] for r in conn.execute("""SELECT member_id FROM commitment WHERE occurrence_id = %s
                                                    AND status = 'going' ORDER BY member_id LIMIT 4""", (occ,))]
            extra = conn.execute("""SELECT id FROM member m WHERE status = 'active' AND NOT EXISTS (
                                      SELECT 1 FROM commitment c WHERE c.occurrence_id = %s AND c.member_id = m.id)
                                    ORDER BY id LIMIT 1""", (occ,)).fetchone()
            for i, member in enumerate([*people, *(extra or ())]):
                mark(occ, member, i != 1)
        if mia_old:
            mark(mia_old, p["mia"], True)
            conn.execute("INSERT INTO attendance_total (id, present, absent) VALUES (%s, 11, 2) ON CONFLICT DO NOTHING",
                         (mia_old,))
        conn.commit()
    print("Anwesenheit ergänzt")


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["e2e"]:
            e2e_fixture()
        case ["rudel"]:
            rudel_fixture()
        case ["events"]:
            events_fixture()
        case ["preview"]:
            preview_fixture()
        case ["chats"]:
            chats_fixture()
        case ["profiles"]:
            profiles_fixture()
        case ["notifications"]:
            notifications_fixture()
        case ["onboarding"]:
            onboarding_fixture()
        case ["rides"]:
            rides_fixture()
        case ["maintenance"]:
            maintenance_fixture()
        case ["admin"]:
            admin_fixture()
        case ["polls"]:
            polls_fixture()
        case ["news"]:
            news_fixture()
        case ["moderation"]:
            moderation_fixture()
        case ["integrations"]:
            integrations_fixture()
        case ["attachments"]:
            attachments_fixture()
        case ["members"]:
            members_fixture()
        case ["privacy"]:
            privacy_fixture()
        case ["attendance"]:
            attendance_fixture()
        case _:
            tri.build(PERSONAS) if THEME == "triathlon" else build()
            rudel_fixture()
            events_fixture()
            preview_fixture()
            chats_fixture()
            rides_fixture()
            profiles_fixture()
            notifications_fixture()
            admin_fixture()
            maintenance_fixture()
            polls_fixture()
            news_fixture()
            moderation_fixture()
            if THEME != "triathlon":  # Modul Integrationen bleibt dort aus, wie in einem echten Verein
                integrations_fixture()
            attachments_fixture()
            members_fixture()
            privacy_fixture()
            attendance_fixture()
