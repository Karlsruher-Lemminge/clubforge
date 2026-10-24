"""Seed-Thema `triathlon` (CF_SEED_THEME=triathlon): ein fiktiver Triathlon- und Ausdauersportverein mit zwei Jahren
Vorlauf, damit eine Testinstanz „gelebt“ aussieht.

`build()` ersetzt `seed.build()`: Mitglieder, Gruppen, Trainings als Serien je Saison (Hallenbad, Bahn, Wald,
Kraftraum, Loipe nur im Winter), Wettkämpfe als Einzeltermine, Zusagen, Unterhaltungen über zwei Jahre, Neuigkeiten,
Umfragen und Mitfahrten. Danach laufen die Fixtures aus seed.py mit denselben Schlüsseln (`schwimmen`, `rad`, `lauf`,
`kasse`, `wettkampf`, Termine `schwimmtraining`, `koppeltraining` …), damit Testpersonen und ihre Fälle bleiben.

Zeitfenster wie im Worker (`worker.refresh_windows`): Termine −30 Tage … +12 Monate, Nachrichten 90 Tage. `aud_*`
setzen die Trigger. Alles ist reproduzierbar (fester Seed, IDs über `stable`), nur der Bezugstag ist heute.
Was ein Verein anders haben will (Name, Begriffe, Gruppennamen, Orte, Wettkämpfe, Texte), kommt aus einer Datei
außerhalb des Repos (`CF_SEED_DATA`, seed_data.py) und wird mit `configure()` eingespielt.
"""

import json
import random
import sys
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from dateutil.rrule import rrulestr

from . import seed_triathlon_texts as T
from .chats import dm_id, event_chat_id, news_chat_id, ride_chat_id
from .ids import stable
from .recurrence import expand

SEED = 42
N_MEMBERS = 190
DAYS_BACK = 730
DAYS_AHEAD = 90
COMP_AHEAD = 200  # Wettkämpfe der nächsten Saison stehen schon im Kalender
BERLIN = ZoneInfo("Europe/Berlin")


@dataclass(frozen=True)
class Group:
    name: str
    visibility: str
    icon: str
    color: str
    description: str
    kind: str = "normal"


GROUPS: dict[str, Group] = {
    "alle": Group("Alle Mitglieder", "open", "allgemein", "#095291",
                  "Alle Mitglieder des Vereins: Infos für alle und Termine für den ganzen Verein.", "all_members"),
    "schwimmen": Group("Schwimmen", "open", "schwimmen", "#2a7fc1",
                       "Training im Hallenbad, im Sommer auch im Freibad. Alle Tempos sind willkommen."),
    "rad": Group("Radfahren", "open", "rad", "#e0662b",
                 "Feierabendrunden und Sonntagsausfahrten im Sommer, Rolle und Gravel im Winter."),
    "lauf": Group("Laufen", "open", "laufen", "#3a9a5b", "Bahntraining, Waldläufe und die lange Runde am Wochenende."),
    "kasse": Group("Kasse und Finanzen", "private", "vorstand", "#021934", "Kasse, Belege und Kassenprüfung."),
    "wettkampf": Group("Ligateam Triathlon", "request", "allgemein", "#095291",
                       "Mannschaft für Landesliga und 2. Triathlon-Bundesliga. Aufnahme auf Anfrage beim Trainerteam."),
    "triathlon": Group("Triathlon", "open", "allgemein", "#1b6d8f",
                       "Koppel- und Wechseltraining, Saisonplanung und alles rund um den Dreikampf."),
    "freiwasser": Group("Freiwasser", "open", "schwimmen", "#0f8b8d",
                        "Freiwasserschwimmen am Baggersee von Juni bis August. Nie allein ins Wasser!"),
    "langlauf": Group("Skilanglauf", "open", "langlauf", "#76cae5",
                      "Rollski und Skigymnastik im Herbst, Loipe im Winter, wenn der Schnee mitspielt."),
    "athletik": Group("Athletiktraining", "open", "kraft", "#8a5cc2",
                      "Kraft, Stabilität und Beweglichkeit im Kraftraum – für alle Disziplinen."),
    "vorstand": Group("Vorstand", "private", "vorstand", "#021934", "Vorstand des Vereins."),
    "trainer": Group("Trainer:innen", "private", "vorstand", "#c23b5c",
                     "Absprachen im Trainerteam: Vertretungen, Lizenzen, Material."),
    "orga": Group("Wettkampforganisation", "request", "vorstand", "#a0522d",
                  "Planung des Volkstriathlons am Baggersee: Genehmigungen, Helfer, Material."),
    "presse": Group("Öffentlichkeitsarbeit", "private", "vorstand", "#2a7fc1",
                    "Berichte, Fotos, Webseite und Social Media."),
}
SPORT_GROUPS = ("schwimmen", "rad", "lauf", "triathlon", "freiwasser", "langlauf", "athletik", "wettkampf")


@dataclass(frozen=True)
class Place:
    name: str
    address: str | None
    lat: float | None
    lon: float | None


# Koordinaten erfunden, im Kartenausschnitt der lokalen Entwicklung (docs/betrieb/karten.md)
PLACES: dict[str, Place] = {
    "hallenbad": Place("Hallenbad Nord", "Beispielweg 1, 76000 Musterstadt", 49.0212, 8.3921),
    "sportpark": Place("Sportpark Süd", "Am Sportpark 5, 76000 Musterstadt", 48.9958, 8.4012),
    "freibad": Place("Freibad am Stadtpark", "Parkallee 12, 76000 Musterstadt", 49.0125, 8.4150),
    "stadion": Place("Stadion, 400-m-Bahn", "Stadionweg 3, 76000 Musterstadt", 49.0050, 8.4300),
    "stadtwald": Place("Parkplatz Stadtwald", "Waldstraße, 76000 Musterstadt", 49.0350, 8.4500),
    "vereinsheim": Place("Vereinsheim", "Vereinsweg 7, 76000 Musterstadt", 49.0001, 8.4105),
    "kraftraum": Place("Kraftraum im Vereinsheim", "Vereinsweg 7, 76000 Musterstadt", 49.0001, 8.4105),
    "marktplatz": Place("Marktplatz, am Brunnen", "Marktplatz, 76000 Musterstadt", 49.0093, 8.4040),
    "baggersee": Place("Baggersee Nord, Einstieg am Steg", "Seeweg, 76001 Beispielhausen", 49.0610, 8.3620),
    "loipe": Place("Loipenparkplatz am Höhenzug", "Höhenstraße, 76500 Bergdorf", 48.9600, 8.4700),
    "turnhalle": Place("Sporthalle am Schulzentrum", "Schulstraße 20, 76000 Musterstadt", 49.0180, 8.3700),
}

# Monate von–bis je Saison (Winter über den Jahreswechsel)
SEASONS = {"sommer": (4, 9), "winter": (10, 3), "freiwasser": (6, 8), "hochsommer": (7, 8), "loipe": (12, 2),
           "herbst": (9, 11), "orga": (1, 6), "wechsel": (5, 8)}


@dataclass(frozen=True)
class Slot:
    """Wöchentliches oder monatliches Training. `rule`: Wochentag (`WE`, `WE/2` = alle zwei Wochen) oder n-ter
    Wochentag im Monat (`2TU`, `1MO/2` = jeden zweiten Monat), wie das Formular der App sie schreibt."""

    key: str
    groups: tuple[str, ...]
    title: str
    rule: str
    start: str
    minutes: int
    place: str
    season: str = "all"
    kind: str = ""  # Art für die Gesprächsbausteine, sonst die erste Gruppe
    desc: str = ""
    capacity: int | None = None
    target: float = 8  # erwartete Zusagen
    chat: float = 0.3  # Wahrscheinlichkeit eines Gesprächs vor dem Termin


SLOTS = [
    Slot("schwimmtraining", ("schwimmen",), "Schwimmtraining", "WE", "19:30", 90, "hallenbad",
         desc="Ausdauer und Technik auf Bahn 3 und 4. Pull-Buoy und Paddles mitbringen.", capacity=16, target=12,
         chat=0.4),
    Slot("swim-technik", ("schwimmen",), "Techniktraining Kraulen", "MO", "20:00", 75, "hallenbad",
         desc="Wasserlage, Atmung und Armzug. Ideal auch für Einsteigerinnen und Einsteiger.", target=9),
    Slot("swim-frueh", ("schwimmen",), "Frühschwimmen", "FR", "06:30", 60, "hallenbad", "winter",
         desc="Vor der Arbeit ins Wasser, danach Kaffee beim Bäcker.", target=5, chat=0.2),
    Slot("swim-freibad", ("schwimmen",), "Schwimmtraining im Freibad", "TU", "18:30", 75, "freibad", "sommer",
         desc="Auf der 50-m-Bahn im Freibad.", target=9),
    Slot("fw-samstag", ("freiwasser",), "Freiwasserschwimmen", "SA", "08:00", 90, "baggersee", "freiwasser",
         desc="Nur mit Schwimmboje, Neoprenanzug empfohlen.", target=9, chat=0.5),
    Slot("fw-abend", ("freiwasser",), "Freiwasser nach Feierabend", "TH", "19:00", 60, "baggersee", "hochsommer",
         desc="Lockere Runde zur Boje und zurück.", target=6),
    Slot("rad-feierabend", ("rad",), "Feierabendrunde", "TU", "17:45", 120, "vereinsheim", "sommer",
         desc="Rund 50 km, Schnitt 27 bis 30. Helm ist Pflicht, Licht für den Rückweg.", target=9, chat=0.4),
    Slot("rad-sonntag", ("rad",), "Sonntagsausfahrt", "SU", "09:00", 210, "marktplatz", "sommer",
         desc="80 bis 100 km mit Kaffeestopp. Niemand wird abgehängt.", target=10, chat=0.45),
    Slot("rad-rolle", ("rad",), "Rollentraining", "TH", "19:00", 75, "vereinsheim", "winter", kind="rolle",
         desc="Eigene Rolle mitbringen oder vorher eine Vereinsrolle reservieren.", target=7),
    Slot("rad-gravel", ("rad",), "MTB- und Gravelrunde", "SU", "10:00", 150, "stadtwald", "winter",
         desc="Waldwege, Matsch und gute Laune. Bei Glätte fällt die Runde aus.", target=6),
    Slot("lauf-bahn", ("lauf",), "Bahntraining", "TU", "18:30", 75, "stadion", "sommer",
         desc="Intervalle und Lauf-ABC auf der 400-m-Bahn.", target=12, chat=0.4),
    Slot("lauf-flutlicht", ("lauf",), "Intervalle unter Flutlicht", "TU", "18:30", 75, "stadion", "winter",
         kind="lauf-winter", desc="Auf der Bahn mit Flutlicht. Warm anziehen!", target=10, chat=0.4),
    Slot("lauf-wald", ("lauf",), "Waldlauf", "TH", "18:30", 75, "stadtwald", "sommer",
         desc="Ruhiger Dauerlauf im Stadtwald, zwei Tempogruppen.", target=10),
    Slot("lauf-lang", ("lauf",), "Lange Runde", "SU", "09:30", 105, "stadtwald", "winter", kind="lauf-winter",
         desc="18 bis 25 km im Grundlagentempo.", target=7),
    Slot("koppeltraining", ("rad", "lauf", "triathlon"), "Koppeltraining Rad + Lauf", "SA", "09:00", 150, "sportpark",
         kind="triathlon", desc="Rad und direkt danach ein kurzer Lauf. Im Winter mit Crossrad oder MTB.", target=8),
    Slot("tri-wechsel", ("triathlon",), "Wechseltraining", "TH", "18:00", 90, "sportpark", "wechsel",
         desc="Wechsel Schwimmen–Rad und Rad–Lauf üben, mit kleiner Wechselzone.", target=8),
    Slot("tri-stammtisch", ("triathlon",), "Triathlon-Stammtisch", "1FR", "19:30", 120, "vereinsheim",
         desc="Saisonplanung, Erfahrungen und ein Getränk.", target=10, chat=0.25),
    Slot("liga-training", ("wettkampf",), "Ligatraining", "WE", "18:00", 90, "stadion", "sommer", kind="wettkampf",
         desc="Koppel und Tempo im Renntempo.", target=9),
    Slot("ll-rollski", ("langlauf",), "Rollski und Skigymnastik", "TH", "18:30", 75, "sportpark", "herbst",
         desc="Vorbereitung auf den Winter. Vereinsrollski können ausgeliehen werden.", target=7),
    Slot("ll-loipe", ("langlauf",), "Loipentraining", "SA", "09:00", 180, "loipe", "loipe", kind="loipe",
         desc="Klassisch und Skating, je nach Schneelage. Fahrgemeinschaften ab Marktplatz.", target=9, chat=0.55),
    Slot("ath-montag", ("athletik",), "Athletik und Stabi", "MO", "19:00", 60, "kraftraum",
         desc="Kraft und Stabilität für Ausdauersport. Matte oder Handtuch mitbringen.", target=9),
    Slot("ath-kraft", ("athletik",), "Krafttraining", "TH", "20:00", 60, "kraftraum", "winter",
         desc="Langhantel und Kettlebells, Technik vor Gewicht.", target=6),
    Slot("vorstandssitzung", ("vorstand",), "Vorstandssitzung", "2TU", "19:30", 120, "vereinsheim",
         desc="Tagesordnung im Ordner.", target=5, chat=0.3),
    Slot("trainerteam", ("trainer",), "Treffen Trainerteam", "1MO/2", "19:30", 90, "vereinsheim",
         desc="Trainingsplanung, Vertretungen, Material.", target=9),
    Slot("orgatreffen", ("orga",), "Orgatreffen Volkstriathlon", "3TH", "19:30", 90, "vereinsheim", "orga",
         desc="Stand der Planung und offene Aufgaben.", target=8, chat=0.4),
]
OUTDOOR = {"rad", "lauf", "lauf-winter", "triathlon", "freiwasser", "loipe", "wettkampf", "langlauf"}


@dataclass(frozen=True)
class Comp:
    """Wettkampf oder Vereinstermin als Einzeltermin; `groups` leer heißt für den ganzen Verein."""

    key: str
    title: str
    day: date
    start: time
    minutes: int
    location: str | None
    place: str | None
    groups: tuple[str, ...]
    description: str | None
    league: str | None = None
    rides: bool = True
    target: float = 8
    club_event: bool = False


def nth_weekday(y: int, m: int, weekday: int, n: int) -> date:
    """n-ter Wochentag (Montag = 0) im Monat, n = -1 der letzte."""
    if n > 0:
        first = date(y, m, 1)
        return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))
    last = (date(y + (m == 12), m % 12 + 1, 1)) - timedelta(days=1)
    return last - timedelta(days=(last.weekday() - weekday) % 7)


SA, SU, FR = 5, 6, 4
# Allgemeine Wettkämpfe je Jahr: Schlüssel, Titel, (Monat, Wochentag, n) oder (Monat, Tag), Uhrzeit, Dauer, Ort,
# Vereinsort, Gruppen, Beschreibung, Liga, Mitfahrten, erwartete Zusagen
COMP_SPECS = [
    ("duathlon", "Duathlon im Frühjahr", (3, SU, 2), "10:00", 180, "Sportgelände im Nachbarort", None,
     ("lauf", "triathlon"), "Laufen – Rad – Laufen über 5, 20 und 2,5 km. Gute Formprobe vor der Saison.", None, True,
     8),
    ("halbmarathon", "Halbmarathon am Fluss", (4, SU, -1), "09:30", 180, "Uferpromenade in der Kreisstadt", None,
     ("lauf",), "Flach und schnell, auch als 10-km-Lauf.", None, True, 10),
    ("liga-1", "Landesliga Triathlon – 1. Ligawettkampf", (5, SU, 2), "10:00", 300, "Stausee im Nachbarkreis", None,
     ("wettkampf",), "Sprintdistanz mit Teamwertung. Aufstellung im Kanal des Ligateams.", "Landesliga", True, 9),
    ("bl-1", "2. Triathlon-Bundesliga – 1. Rennen", (5, SA, 4), "11:00", 360, "Strandbad in der Großstadt", None,
     ("wettkampf",), "Sprintdistanz mit Windschatten.", "2. Triathlon-Bundesliga", True, 7),
    ("rtf", "Radtourenfahrt durchs Hügelland", (6, SU, 1), "08:00", 360, "Stadthalle im Nachbarort", None, ("rad",),
     "Strecken über 75, 115 und 155 km mit Verpflegung.", None, True, 10),
    ("volkstriathlon", "Volkstriathlon am Baggersee", (6, SU, 3), "09:00", 480, None, "baggersee", (),
     "Unser eigener Wettkampf! Starten, helfen oder anfeuern – alle sind gefragt.", None, False, 30),
    ("liga-2", "Landesliga Triathlon – 2. Ligawettkampf", (6, SA, 4), "10:00", 300, "Freibad in der Kreisstadt", None,
     ("wettkampf",), "Teamsprint: Das ganze Team kommt gemeinsam ins Ziel.", "Landesliga", True, 9),
    ("bl-2", "2. Triathlon-Bundesliga – 2. Rennen", (7, SA, 1), "11:00", 360, "Hafenbecken in der Großstadt", None,
     ("wettkampf",), "Sprintdistanz mit Windschatten.", "2. Triathlon-Bundesliga", True, 7),
    ("citytriathlon", "Citytriathlon", (7, SU, 2), "08:30", 360, "Innenstadt der Großstadt", None, ("triathlon",),
     "Sprint und olympische Distanz, Schwimmen im Hafenbecken.", None, True, 10),
    ("liga-3", "Landesliga Triathlon – 3. Ligawettkampf", (7, SU, -1), "10:00", 300, "Badesee im Mittelgebirge", None,
     ("wettkampf",), "Sprintdistanz mit Teamwertung.", "Landesliga", True, 9),
    ("seeueberquerung", "Seeüberquerung über 2,5 km", (8, SU, 1), "10:00", 180, "Strandbad am großen See", None,
     ("freiwasser", "schwimmen"), "Freiwasserschwimmen über 1 und 2,5 km.", None, True, 8),
    ("bl-3", "2. Triathlon-Bundesliga – 3. Rennen", (8, SA, 3), "11:00", 360, "See im Mittelgebirge", None,
     ("wettkampf",), "Sprintdistanz mit Windschatten, Saisonfinale.", "2. Triathlon-Bundesliga", True, 7),
    ("mitteldistanz", "Mitteldistanz am See", (8, SU, -1), "07:30", 540, "Seebad in der Nachbarregion", None,
     ("triathlon",), "1,9 km Schwimmen, 90 km Rad, 21 km Laufen.", None, True, 6),
    ("liga-4", "Landesliga Triathlon – 4. Ligawettkampf (Finale)", (9, SU, 1), "10:00", 300, "Stausee im Nachbarkreis",
     None, ("wettkampf",), "Finale mit Staffelwettbewerb.", "Landesliga", True, 9),
    ("stadtlauf", "Stadtlauf", (9, SU, 3), "10:00", 180, None, "marktplatz", ("lauf",),
     "5 und 10 km durch die Altstadt, mit Vereinswertung.", None, False, 18),
    ("herbstmarathon", "Herbstmarathon", (10, SU, 2), "09:00", 360, "Messegelände in der Großstadt", None,
     ("lauf",), "Marathon, Halbmarathon und Staffel.", None, True, 8),
    ("kurzbahn", "Kurzbahn-Schwimmwettkampf", (11, SA, 2), "09:00", 480, "Hallenbad der Kreisstadt", None,
     ("schwimmen",), "Einzelstrecken und Staffeln, offen für alle Altersklassen.", None, True, 8),
    ("cross-1", "Crosslauf-Serie – 1. Lauf", (11, SU, -1), "10:30", 180, "Waldsportplatz im Nachbarort", None,
     ("lauf", "langlauf"), "Kurz- und Langstrecke über Wiesen und Waldwege.", None, True, 8),
    ("silvesterlauf", "Silvesterlauf", (12, 31), "14:00", 150, "Stadtpark", None, (),
     "Der Jahresabschluss für alle: 5 oder 10 km, Verkleidung erwünscht.", None, False, 22),
    ("cross-2", "Crosslauf-Serie – 2. Lauf", (1, SU, 2), "10:30", 180, "Sportgelände am Waldrand", None,
     ("lauf", "langlauf"), "Kurz- und Langstrecke, meist mit viel Matsch.", None, True, 7),
    ("volksskilauf", "Volksskilauf im Mittelgebirge", (1, SA, -1), "10:00", 300, "Langlaufzentrum im Mittelgebirge",
     None, ("langlauf",), "Klassisch über 15 und 30 km.", None, True, 8),
    ("skimarathon", "Skimarathon, klassisch 30 km", (2, SU, 2), "09:00", 360, "Skigebiet in der Nachbarregion", None,
     ("langlauf",), "Volkslauf mit Zeitnahme, auch über 15 km.", None, True, 7),
    ("hallentriathlon", "Hallentriathlon im Schwimmbad", (2, SA, 3), "10:00", 360, "Hallenbad der Kreisstadt", None,
     ("triathlon", "schwimmen"), "200 m Schwimmen, Rad auf der Rolle, Lauf in der Halle.", None, True, 9),
    ("cross-3", "Crosslauf-Serie – 3. Lauf", (2, SU, -1), "10:30", 180, "Waldsportplatz im Nachbarort", None,
     ("lauf", "langlauf"), "Finale der Serie mit Siegerehrung.", None, True, 7),
]
CLUB_SPECS = [
    ("mitgliederversammlung", "Mitgliederversammlung", (3, FR, 3), "19:00", 150, "vereinsheim",
     "Berichte, Kassenbericht, Wahlen. Die Einladung kommt per Neuigkeit.", 30),
    ("arbeitseinsatz", "Frühjahrsputz am Vereinsheim", (4, SA, 1), "10:00", 240, "vereinsheim",
     "Rasen, Geräte, Fenster. Danach grillen wir.", 14),
    ("sommerfest", "Sommerfest", (7, SA, 3), "15:00", 360, "vereinsheim",
     "Grill, Kuchenbuffet und Staffelspiele für Groß und Klein.", 45),
    ("vereinsmeisterschaft", "Vereinsmeisterschaft Swim & Run", (9, SA, 2), "10:00", 240, "freibad",
     "400 m Schwimmen und 5 km Laufen, Wertung in allen Altersklassen.", 25),
    ("saisonabschluss", "Saisonabschlussfeier", (10, SA, 4), "18:00", 300, "vereinsheim",
     "Rückblick, Ehrungen und Buffet.", 35),
    ("weihnachtsfeier", "Weihnachtsfeier", (12, FR, 2), "19:00", 240, "vereinsheim",
     "Gemütlicher Jahresabschluss mit Wichteln.", 50),
    ("neujahrslauf", "Neujahrslauf", (1, 1), "11:00", 90, "stadtwald", "Locker 10 km, danach Sekt am Parkplatz.", 18),
]
PRIVATE_TITLES = ["Geburtstagslauf mit Frühstück", "Grillabend nach dem Training", "Spieleabend",
                  "Laufrunde mit Brunch", "Saunaabend", "Radtour zum Weinfest", "Kinoabend", "Schwimmen und Pizza"]

# Texte der Fixtures aus seed.py (Schlüssel wie seed.TEXT) für dieses Thema
FIXTURE_TEXT = {
    "dept_triathlon": "Triathlon", "dept_rad": "Radsport", "dept_langlauf": "Skilanglauf",
    "auto_rudel": "Triathlon Abteilung", "auto_rudel_desc": "Alle Mitglieder der Abteilung Triathlon.",
    "archiv_rudel": "Laufgruppe Mittwoch (bis 2024)", "archiv_desc": "Ist in der Gruppe Laufen aufgegangen.",
    "preview_rudel": "Lauftreff für Einsteiger", "preview_event": "Schnupperlauf für Einsteiger",
    "preview_place": "Parkplatz Stadtwald, an der Infotafel",
    "preview_desc": "Offen für alle, die mit dem Laufen anfangen wollen. Die Termine sind auch ohne Mitgliedschaft "
                    "in der Gruppe zu sehen.",
    "preview_event_desc": "Locker in der Gruppe, das Tempo richtet sich nach den Langsamsten.",
    "preview_cancel": "Gewitterwarnung", "place_1": "Hallenbad Nord", "place_2": "Sportpark Süd",
    "topic_lager": "Trainingslager im Frühjahr", "topic_ankuendigung": "Ankündigungen des Trainerteams",
    "msg_ankuendigung": "Die Hallenzeiten für den Winter stehen fest.",
    "topic_altlast": "Saison im Freibad (abgeschlossen)", "topic_chronik": "Chronik der Saison",
    "topic_rad": "Radausfahrt Sonntag", "msg_training": "Heute Bahn 3 und 4, bitte Pull-Buoys mitbringen.",
    "about_mia": "Triathletin, am liebsten früh im Wasser.", "about_ada": "Vorstand und Kasse.",
    "dm_fahrt": "Fahrgemeinschaft zum Schwimmen",
    "ride_point_1": "Parkplatz Hallenbad Nord", "ride_point_2": "Bahnhof Musterstadt", "ride_point_3": "Vereinsheim",
    "creator_event": "Überraschungsfeier für den Trainer",
    "msg_lager_4": "@Mia Wir denken an die Jugendherberge am See.",
    "chronik_new": "Die Winterzeiten gelten ab November, Freitag früh ist wieder dabei.",
    "topic_ttl": "Kurzfristige Absagen", "ttl_topic_old": "Ich schaffe es heute nicht, sorry!",
    "ttl_topic_new": "Komme heute zehn Minuten später.",
    "ttl_dm_old": "Hast du heute Abend Zeit für einen Lauf?", "ttl_dm_new": "Klar, 18 Uhr am Stadtwald.",
    "route_name": "Waldrunde", "rules_contact": "vorstand@example.org",
    "vereinsabend": "Vereinsabend", "wettkampfbesprechung": "Saisonbesprechung Ligateam",
}
INSTAGRAM_PREFIX = "ausdauer."
CHRONIK_OLD = ["Erster Tag im Freibad, 18 Grad Luft und trotzdem 20 Leute im Wasser!",
               "Die neue Rundenzähluhr an der Bahn funktioniert endlich.", "Danke an alle für den tollen Saisonstart.",
               "Ab nächster Woche schwimmen wir dienstags auf der 50-m-Bahn.",
               "Rekordbeteiligung heute: 22 Leute im Wasser!", "Die Bahnbelegung für den Sommer steht."]
POLL_LODGING = ["Jugendherberge am See", "Pension im Ort", "Ferienwohnungen"]
NEWS_TEXTS = {
    "versammlung": ("Neue Beitragsordnung ab Januar",
                    "Liebe Mitglieder,\n\nab Januar gilt die **neue Beitragsordnung**, die die Mitgliederversammlung "
                    "beschlossen hat.\n\n## Was sich ändert\n- Familienbeitrag statt Einzelbeiträgen für Kinder\n"
                    "- Ermäßigung für Schüler, Studierende und Azubis\n- Die Hallenumlage entfällt\n\n"
                    "Fragen gern an den Vorstand."),
    "kasse": ("Kassenprüfung", "Die Belege liegen ab Freitag im Ordner im Vereinsheim."),
}
# Was die Datei unter `texts` überschreiben darf: Texte der Fixtures und Seiten des Vereins
TEXT_KEYS = (*FIXTURE_TEXT, "info_verein", "rules")
TEXT: dict[str, str] = {**FIXTURE_TEXT, "info_verein": T.INFO_PAGES[0]["body"], "rules": T.RULES}

# Persona-Mitgliedschaften: die des Standard-Seeds, dazu viele weitere Gruppen, damit eine Vorführung mit jeder
# Testperson volle Kanäle und Kalender zeigt. Eva und Ole nicht in „wettkampf“: Ihre Beitrittsanfragen (offen bzw.
# abgelehnt) aus den Fixtures von seed.py setzen das voraus.
PERSONA_GROUPS = {"ada": ["kasse", "wettkampf", "vorstand", "orga", "presse", "schwimmen", "rad", "lauf", "triathlon"],
                  "tom": ["schwimmen", "lauf", "wettkampf", "rad", "triathlon", "freiwasser", "athletik", "trainer"],
                  "mia": ["schwimmen", "rad", "lauf", "triathlon", "freiwasser", "athletik", "langlauf"],
                  "pia": ["kasse", "schwimmen", "rad", "lauf", "triathlon", "langlauf", "athletik"],
                  "ole": ["schwimmen", "rad", "lauf", "triathlon", "freiwasser", "langlauf"],
                  "eva": ["schwimmen", "lauf", "triathlon", "athletik", "langlauf"]}
PERSONA_ACTIVITY = {"ada": 0.3, "tom": 0.75, "mia": 0.5, "pia": 0.15, "ole": 0.35, "eva": 0.1}
# Profile der übrigen Mitglieder: Gewicht, feste Gruppen, weitere Gruppen mit Wahrscheinlichkeit
PROFILES = [
    (40, ["schwimmen", "rad", "lauf", "triathlon"], {"athletik": 0.4, "freiwasser": 0.35, "langlauf": 0.15}),
    (22, ["lauf"], {"athletik": 0.35, "langlauf": 0.25, "rad": 0.1, "triathlon": 0.05}),
    (10, ["schwimmen"], {"freiwasser": 0.5, "athletik": 0.2, "triathlon": 0.2}),
    (10, ["rad"], {"lauf": 0.25, "athletik": 0.15, "langlauf": 0.2}),
    (8, ["langlauf", "lauf"], {"athletik": 0.4, "rad": 0.2}),
    (10, ["athletik"], {"lauf": 0.5, "schwimmen": 0.2}),
]
PALETTE = ["#095291", "#021934", "#76cae5", "#2a7fc1", "#3a9a5b", "#e0662b", "#8a5cc2", "#c23b5c"]
EMOJIS = ["👍", "👍", "💪", "❤️", "😂", "🎉", "🙌"]

_overlay_comps: list[Comp] = []
_replace_comps = False
BRAND: dict | None = None
TERMS: dict | None = None


def configure(data) -> None:
    """Überlagerung aus `seed_data.SeedData` einspielen (vor `build()` und vor den Fixtures)."""
    global _replace_comps, BRAND, TERMS
    if data is None:
        return
    for key, g in data.groups.items():
        GROUPS[key] = replace(GROUPS[key], **{k: v for k, v in g.model_dump().items() if v is not None})
    for key, p in data.places.items():
        values = {k: v for k, v in p.model_dump().items() if v is not None}
        base = PLACES.get(key) or Place(p.name, None, None, None)
        PLACES[key] = replace(base, **values)
    TEXT.update(data.texts)
    for k in ("place_1", "place_2"):
        if k not in data.texts:
            TEXT[k] = PLACES["hallenbad" if k == "place_1" else "sportpark"].name
    if data.club:
        BRAND = data.club.model_dump(exclude_none=True)
    if data.terms:
        TERMS = data.terms.model_dump(exclude_none=True)
    _replace_comps = data.replace_competitions
    for c in data.competitions:
        target = 8 if c.league else (20 if not c.groups else 8)
        _overlay_comps.append(Comp(c.slug(), c.title, c.date, c.time, c.duration_min, c.location, c.place,
                                   tuple(c.groups), c.description, c.league, c.rides, target))


# ---------------------------------------------------------------- Zeit und Kalender

def season_ok(tag, d: date) -> bool:
    """Saison eines Bausteins: None immer, Zahl = Monat, Text = Schlüssel aus SEASONS."""
    if tag is None or tag == "all":
        return True
    if isinstance(tag, int):
        return d.month == tag
    lo, hi = SEASONS[tag]
    return lo <= d.month <= hi if lo <= hi else (d.month >= lo or d.month <= hi)


def periods(season: str, d0: date, d1: date) -> list[tuple[date, date | None]]:
    """Abschnitte einer Saison, die [d0, d1] berühren; Ende einschließlich (`until_local` der Serie)."""
    if season == "all":
        return [(d0, None)]
    lo, hi = SEASONS[season]
    out = []
    for y in range(d0.year - 1, d1.year + 2):
        start = date(y, lo, 1)
        end_y = y if hi >= lo else y + 1
        end = date(end_y + (hi == 12), hi % 12 + 1, 1) - timedelta(days=1)
        if end >= d0 and start <= d1:
            out.append((start, end))
    return out


def rrule_of(rule: str) -> str:
    base, _, interval = rule.partition("/")
    iv = f";INTERVAL={interval}" if interval else ""
    if base[0].isdigit():
        return f"FREQ=MONTHLY{iv};BYDAY={base}"
    return f"FREQ=WEEKLY{iv};BYDAY={base}"


def comp_dates(spec_when: tuple, y: int) -> date:
    if len(spec_when) == 2:
        return date(y, *spec_when)
    m, wd, n = spec_when
    return nth_weekday(y, m, wd, n)


def competitions(d0: date, d1: date) -> list[Comp]:
    out: list[Comp] = []
    if not _replace_comps:
        for y in range(d0.year, d1.year + 1):
            for key, title, when, hhmm, minutes, loc, place, groups, desc, league, rides, target in COMP_SPECS:
                d = comp_dates(when, y)
                if d0 <= d <= d1:
                    out.append(Comp(f"{key}-{y}", title, d, time.fromisoformat(hhmm), minutes, loc, place, groups,
                                    desc, league, rides, target))
    out += [c for c in _overlay_comps]
    return sorted(out, key=lambda c: (c.day, c.start))


def club_events(d0: date, d1: date) -> list[Comp]:
    out = []
    for y in range(d0.year, d1.year + 1):
        for key, title, when, hhmm, minutes, place, desc, target in CLUB_SPECS:
            d = comp_dates(when, y)
            if d0 <= d <= d1:
                out.append(Comp(f"{key}-{y}", title, d, time.fromisoformat(hhmm), minutes, None, place, (), desc,
                                rides=False, target=target, club_event=True))
    return out


# ---------------------------------------------------------------- Aufbau

@dataclass
class Member:
    id: UUID
    first: str
    last: str
    email: str
    status: str
    admin: bool
    color: str
    activity: float
    groups: set[str] = field(default_factory=set)


def _connect():
    import psycopg

    from .config import settings
    return psycopg.connect(host=settings.db_host, dbname=settings.db_name, user=settings.db_user,
                           password=settings.db_password)


def _copy(conn, table: str, cols: list[str], rows: list[tuple]) -> None:
    with conn.cursor().copy(f"COPY {table} ({', '.join(cols)}) FROM STDIN") as cp:
        for r in rows:
            cp.write_row(r)


class _Fill(dict):
    def __missing__(self, key: str) -> str:
        return "{" + key + "}"


def build(personas: dict[str, tuple[str, str, str]]) -> None:
    from faker import Faker

    rnd = random.Random(SEED)
    fake = Faker("de_DE")
    Faker.seed(SEED)
    now = datetime.now(UTC)
    today = now.date()
    d0, d1 = today - timedelta(days=DAYS_BACK), today + timedelta(days=DAYS_AHEAD)

    # ------------------------------------------------ Mitglieder
    members: list[Member] = []
    pid: dict[str, UUID] = {}
    for key, (email, first, last) in personas.items():
        m = Member(stable("member", email), first, last, email, "active", key == "ada", rnd.choice(PALETTE),
                   PERSONA_ACTIVITY.get(key, 0.3), set(PERSONA_GROUPS.get(key, [])))
        pid[key] = m.id
        members.append(m)
    used = {m.email for m in members}
    while len(members) < N_MEMBERS:
        first, last = fake.first_name(), fake.last_name()
        email = f"{first}.{last}.{len(members)}@example.org".lower().replace(" ", "")
        if email in used:
            continue
        used.add(email)
        status = "inactive" if rnd.random() < 0.03 else "active"
        weights = [p[0] for p in PROFILES]
        _, fixed, extra = rnd.choices(PROFILES, weights)[0]
        groups = set(fixed) | {g for g, p in extra.items() if rnd.random() < p}
        members.append(Member(stable("member", email), first, last, email, status, False, rnd.choice(PALETTE),
                              min(0.95, rnd.betavariate(2, 3.2)), groups))
    by_id = {m.id: m for m in members}
    personas_ids = set(pid.values())
    others = [m for m in members if m.id not in personas_ids and m.status == "active"]

    # Ligateam: die Aktivsten unter den Triathlet:innen; Verwaltungsgruppen aus erfahrenen Mitgliedern
    tri = sorted([m for m in others if "triathlon" in m.groups], key=lambda m: -m.activity)
    for m in tri[:22]:
        m.groups.add("wettkampf")
    pool = sorted(others, key=lambda m: m.id)
    admins: dict[str, list[UUID]] = {}
    for g in SPORT_GROUPS:
        cands = sorted([m for m in pool if g in m.groups], key=lambda m: -m.activity)[:8]
        admins[g] = [m.id for m in rnd.sample(cands, min(2, len(cands)))]
    admins["schwimmen"] = [pid["tom"], *admins["schwimmen"][:1]]
    trainers = list(dict.fromkeys(a for g in SPORT_GROUPS for a in admins[g]))
    board = rnd.sample([m for m in pool if m.id not in trainers], 6)
    for m in board:
        m.groups.add("vorstand")
    for t in trainers:
        if t not in personas_ids:
            by_id[t].groups.add("trainer")
    rest = [m for m in pool if m not in board and m.id not in trainers]
    for m in board[:2]:
        m.groups.add("kasse")
    for m in rnd.sample(rest, 9) + board[2:4]:
        m.groups.add("orga")
    for m in rnd.sample(rest, 4) + board[4:5]:
        m.groups.add("presse")
    admins["vorstand"] = [board[0].id]
    admins["kasse"] = [pid["ada"], board[1].id]
    admins["orga"] = [board[2].id]
    admins["presse"] = [board[4].id]
    admins["trainer"] = [t for t in trainers if t not in personas_ids][:1]
    admins["alle"] = [pid["ada"], board[0].id]
    for m in members:
        m.groups.add("alle")

    membership: dict[str, dict[UUID, str]] = {g: {} for g in GROUPS}
    for m in members:
        for g in m.groups:
            membership[g][m.id] = "member"
    for g, ids in admins.items():
        if g == "alle":
            continue
        for a in ids:
            membership[g][a] = "admin"
    active = {m.id for m in members if m.status == "active"}

    def people(groups) -> list[UUID]:
        if not groups:
            return sorted(active)
        return sorted({m for g in groups for m in membership[g] if m in active})

    # ------------------------------------------------ Termine
    events, event_rudel, invitees, responsibles, occurrences = [], [], [], [], []
    occ_meta: dict[UUID, dict] = {}  # Termin → Gruppen, Art, Titel, Ort, Zeit, Ziel

    def add_event(key: str, title: str, desc: str | None, location: str | None, place: str | None,
                  local_start: datetime, minutes: int, rrule: str | None, until: date | None, vis: str,
                  groups: tuple[str, ...], responsible: list[UUID], creator: UUID, *, capacity: int | None = None,
                  pvis: str = "all", deadline: int = 0, invite: list[UUID] | None = None, meta: dict | None = None,
                  window_to: date | None = None) -> UUID:
        eid = stable("event", key)
        created = min(now - timedelta(days=1), datetime.combine(local_start.date(), time(12), UTC)
                      - timedelta(days=rnd.randint(7, 40)))
        loc = location or (PLACES[place].name if place else None)
        events.append((eid, title, desc, loc, local_start, minutes, rrule, vis, pvis, capacity, True, True,
                       deadline, True, creator, until, stable("place", place) if place else None, created))
        if vis == "rudel":
            for g in groups:
                event_rudel.append((stable("event_rudel", eid, stable("rudel", g)), eid, stable("rudel", g)))
        for m in responsible:
            responsibles.append((stable("event_responsible", eid, m), eid, m))
        for m in invite or []:
            invitees.append((stable("event_invitee", eid, m), eid, m))
        meta = dict(meta or {})
        if vis == "private":
            meta.setdefault("audience_ids", [*responsible, *(invite or [])])
            meta.setdefault("target", 3)
        for o in expand(local_start, minutes, rrule, "Europe/Berlin", d0, window_to or d1, until):
            oid = stable("occurrence", eid, o.original_local_date)
            in_window = now - timedelta(days=30) <= o.start_at < now + timedelta(days=365)
            occurrences.append([oid, eid, o.original_local_date, o.start_at, o.end_at, in_window, None, None])
            occ_meta[oid] = {**meta, "event": eid, "title": title, "start": o.start_at, "end": o.end_at,
                             "groups": groups, "place": place}
        return eid

    for s in SLOTS:
        rrule = rrule_of(s.rule)
        resp = [a for g in s.groups for a in admins.get(g, [])][:2]
        hh, mm = map(int, s.start.split(":"))
        for start, end in periods(s.season, d0, d1):
            # erster Termin der Serie ab Saisonbeginn (bzw. Beginn des Vorlaufs)
            first = rrulestr(rrule, dtstart=datetime.combine(max(start, d0), time(hh, mm))).after(
                datetime.combine(max(start, d0), time(0)), inc=True)
            if first is None or (end and first.date() > end):
                continue
            key = s.key if s.season == "all" else f"tri-{s.key}-{start.isoformat()}"
            add_event(key, s.title, s.desc, None, s.place, first, s.minutes, rrule, end, "rudel", s.groups, resp,
                      resp[0], capacity=s.capacity, deadline=120 if s.capacity else 0,
                      meta={"slot": s, "kind": s.kind or s.groups[0]})

    tom, mia, pia, ada = pid["tom"], pid["mia"], pid["pia"], pid["ada"]

    def single(key, title, desc, place, days, hh, minutes, vis, groups, resp, creator, **kw):
        return add_event(key, title, desc, None, place, datetime.combine(today + timedelta(days=days), time(hh)),
                         minutes, None, None, vis, groups, resp, creator, **kw)

    single("vereinsabend", TEXT["vereinsabend"], "Gemütlicher Abend mit Rückblick auf die Saison und Ehrungen.",
           "vereinsheim", 21, 19, 180, "club", (), [ada], ada, meta={"target": 25})
    single("ueberraschung", "Geburtstagsüberraschung", "Psst – nicht weitersagen!", None, 12, 18, 120, "private", (),
           [ada], ada, pvis="responsible", invite=[pia, mia])
    single("kassenpruefung", "Kassenprüfung", "Belege und Kontoauszüge des Jahres.", "vereinsheim", 30, 18, 60,
           "rudel", ("kasse",), [ada], ada, meta={"target": 3})
    single("wettkampfbesprechung", TEXT["wettkampfbesprechung"], "Rückblick auf die Ligasaison und Planung.", None,
           5, 20, 60, "rudel", ("wettkampf",), [tom], tom, pvis="responsible", meta={"target": 12})
    single("geloescht", "Abgesagtes Grillen", None, "vereinsheim", 3, 18, 60, "club", (), [ada], ada,
           meta={"deleted": True})

    comps = competitions(d0, today + timedelta(days=COMP_AHEAD))
    for c in comps + club_events(d0, today + timedelta(days=120)):
        vis = "club" if not c.groups else "rudel"
        resp = [ada] if c.club_event else ([a for g in c.groups for a in admins.get(g, [])][:1] or [ada])
        desc = c.description or ""
        if c.league:
            desc = f"{desc}\n\nLiga: {c.league}".strip()
        add_event(("wettkampf-" if not c.club_event else "verein-") + c.key, c.title, desc or None, c.location,
                  c.place, datetime.combine(c.day, c.start), c.minutes, None, None, vis, c.groups, resp, resp[0],
                  meta={"comp": c, "target": c.target}, window_to=c.day)

    priv_hosts = rnd.sample([m for m in others if len(m.groups) > 2], 8)
    for i, host in enumerate(priv_hosts):
        friends = people(sorted(host.groups - {"alle"}))
        inv = [x for x in rnd.sample(friends, min(len(friends), rnd.randint(4, 10))) if x not in (host.id, mia)]
        add_event(f"privat-{i}", PRIVATE_TITLES[i % len(PRIVATE_TITLES)], None, None, None,
                  datetime.combine(today + timedelta(days=rnd.randint(-40, 90)), time(rnd.choice([10, 17, 19]))),
                  150, None, None, "private", (), [host.id], host.id, invite=inv,
                  pvis=rnd.choice(["all", "responsible"]), meta={"audience_ids": [host.id, *inv]})

    # Absagen in der Vergangenheit (und die Weihnachtspause): Wetter, Schnee, Revision, Krankheit
    weather = {"sommer": ["Gewitterwarnung – heute fällt das Training aus.", "Unwetterwarnung, wir bleiben drinnen."],
               "winter": ["Sturmwarnung, bitte bleibt zu Hause.", "Glatteis, heute leider kein Training."]}
    for o in occurrences:
        meta = occ_meta[o[0]]
        s = meta.get("slot")
        if s is None:
            continue
        d, start = o[2], meta["start"]
        reason = None
        if (d.month == 12 and d.day >= 23) or (d.month == 1 and d.day == 1):
            if s.key not in ("schwimmtraining", "koppeltraining") or start < now:
                reason = "Weihnachtspause – schöne Feiertage!"
        elif start < now:
            if s.place == "hallenbad" and d.month == 8 and d.day >= 18:
                reason = "Das Hallenbad ist wegen der jährlichen Revision geschlossen."
            elif meta["kind"] == "loipe" and rnd.random() < 0.35:
                reason = "Zu wenig Schnee – wir laufen stattdessen ab Parkplatz Stadtwald."
            elif meta["kind"] in OUTDOOR and rnd.random() < 0.04:
                reason = rnd.choice(weather["sommer" if season_ok("sommer", d) else "winter"])
            elif rnd.random() < 0.012:
                reason = "Krankheitsbedingt fällt das Training aus, bitte trainiert individuell."
        if reason:
            o[6] = start - timedelta(hours=rnd.randint(3, 30))
            o[7] = reason
            meta["cancelled"] = reason

    # ------------------------------------------------ Zusagen
    commitments = []
    going: dict[UUID, list[UUID]] = {}
    for o in occurrences:
        oid, meta = o[0], occ_meta[o[0]]
        if meta.get("cancelled") or meta.get("deleted"):
            continue
        days_ahead = (meta["start"] - now).total_seconds() / 86400
        if days_ahead > 28 and not meta.get("comp"):
            continue
        aud = meta.get("audience_ids") or people(meta["groups"])
        aud = [m for m in aud if m in active]
        if not aud:
            continue
        target = meta.get("target") or meta["slot"].target
        weight = sum(by_id[m].activity for m in aud)
        factor = 1.0 if days_ahead <= 0 else max(0.25, 1 - days_ahead / 28)
        cap = meta["slot"].capacity if meta.get("slot") else None
        n_going = wl = 0
        for m in aud:
            p = min(0.95, target * by_id[m].activity / weight) * factor
            r = rnd.random()
            if r < p:
                status = rnd.choices(["going", "maybe", "declined"], [86, 6 if days_ahead > 0 else 2, 8])[0]
            elif r < p + 0.03 * by_id[m].activity:
                status = "declined"
            else:
                continue
            pos = None
            if status == "going" and cap is not None and n_going >= cap:
                status, wl = "waitlist", wl + 1
                pos = wl
            elif status == "going":
                n_going += 1
                going.setdefault(oid, []).append(m)
            at = min(now, meta["start"] - timedelta(hours=rnd.randint(1, 120)))
            comment = rnd.choice(T.COMMIT_COMMENTS) if status == "going" and rnd.random() < 0.03 else None
            commitments.append((stable("commitment", oid, m), oid, m, status, pos, m, comment, at, at))
    # Altlast außerhalb des Fensters mit eigener Zusage (F-EVT-07 AK3) und privater Termin ohne Einladung
    have = {c[0] for c in commitments}
    old = next((o for o in occurrences if o[1] == stable("event", "schwimmtraining") and not o[5]
                and not o[6]), None)
    priv = next((o for o in occurrences if o[1] == stable("event", "privat-3")), None)
    for o in (old, priv):
        if o and stable("commitment", o[0], mia) not in have:
            at = min(now, occ_meta[o[0]]["start"] - timedelta(hours=5))
            commitments.append((stable("commitment", o[0], mia), o[0], mia, "going", None, mia, None, at, at))

    # ------------------------------------------------ Unterhaltungen
    conversations = []  # id, kind, rudel_id, occurrence_id, subject, created_by, participant_ids, created_at
    channel = {g: stable("channel", stable("rudel", g)) for g in GROUPS}
    for g in GROUPS:
        conversations.append([channel[g], "channel", stable("rudel", g), None, None, None, "[]",
                              datetime.combine(d0, time(8), UTC) - timedelta(days=200)])
    messages, reactions = [], []
    counter = [0]
    conv_members: dict[UUID, list[UUID]] = {channel[g]: [m for m in membership[g] if m in active] or [ada]
                                            for g in GROUPS}
    recent: dict[str, list[int]] = {}

    def first_name(m: UUID) -> str:
        return by_id[m].first

    def pick(group: str, exclude: set[UUID] | None = None) -> UUID:
        cands = [m for m in membership[group] if m in active and m not in (exclude or set()) and m != pid["eva"]]
        if not cands:
            return admins.get(group, [ada])[0]
        return rnd.choices(cands, [by_id[m].activity + 0.05 for m in cands])[0]

    def say(conv: UUID, author: UUID, body: str, at: datetime, reply: UUID | None = None,
            mentions: list[UUID] | None = None) -> UUID | None:
        local = at.astimezone(BERLIN)
        if local.hour < 6 or local.hour >= 23:
            # wer nachts antworten würde, schreibt am nächsten Morgen
            day = local.date() + timedelta(days=1 if local.hour >= 23 else 0)
            at = datetime.combine(day, time(6, 30), BERLIN).astimezone(UTC) + timedelta(minutes=rnd.randint(0, 150))
        if at >= now - timedelta(minutes=2):
            return None
        counter[0] += 1
        mid = stable("message", "tri", counter[0])
        messages.append((mid, conv, author, body, at, at >= now - timedelta(days=90), reply,
                         json.dumps([str(x) for x in mentions or []])))
        if rnd.random() < 0.16:
            for who in {rnd.choice(conv_members.get(conv, [author])) for _ in range(rnd.randint(1, 4))}:
                if who != author:
                    emoji = rnd.choice(EMOJIS)
                    reactions.append((stable("reaction", mid, who, emoji), mid, who, emoji))
        return mid

    def ctx_for(group: str, author: UUID, **extra) -> _Fill:
        others_ = [m for m in membership[group] if m in active and m != author] or [author]
        plans = T.PLANS.get(extra.get("kind", group)) or T.PLANS.get(group) or T.PLANS["lauf"]
        return _Fill({"name": first_name(rnd.choice(others_)), "n": rnd.randint(7, 19), "km": rnd.randint(55, 112),
                      "temp": rnd.randint(17, 23), "plan": rnd.choice(plans), **extra})

    def snippet(conv: UUID, group: str, at: datetime, opener: str, replies: list[str], author: UUID | None = None,
                max_replies: int = 3, reply_author: UUID | None = None, **ctx) -> None:
        author = author or pick(group)
        fill = ctx_for(group, author, **ctx)
        first = say(conv, author, opener.format_map(fill), at)
        if first is None:
            return
        k = rnd.choice([0, 1, 1, 2, 2, 3])
        t = at
        seen = {author}
        for text in rnd.sample(replies, min(k, len(replies), max_replies)):
            t += timedelta(minutes=rnd.randint(3, 150))
            who = reply_author or pick(group, seen)
            seen.add(who)
            body, mentions = text.format_map(ctx_for(group, who, **ctx)), None
            if rnd.random() < 0.06 and "{" not in body:
                body, mentions = f"@{first_name(author)} {body}", [author]
            say(conv, who, body, t, reply=first if rnd.random() < 0.2 else None, mentions=mentions)

    def choose(group: str, pool: list, d: date) -> tuple | None:
        allowed = [i for i, x in enumerate(pool) if season_ok(x[0], d)]
        fresh = [i for i in allowed if i not in recent.get(group, [])] or allowed
        if not fresh:
            return None
        i = rnd.choice(fresh)
        recent.setdefault(group, []).append(i)
        recent[group] = recent[group][-max(2, len(allowed) // 2):]
        return pool[i]

    # Gespräche vor und nach Trainings, Absagen
    for o in occurrences:
        meta = occ_meta[o[0]]
        s = meta.get("slot")
        if s is None:
            continue
        g, start = s.groups[0], meta["start"]
        conv, kind = channel[g], meta["kind"]
        local = start.astimezone(BERLIN)
        ctx = {"titel": s.title, "zeit": local.strftime("%H:%M"), "ort": PLACES[s.place].name, "kind": kind,
               "ende": (meta["end"].astimezone(BERLIN)).strftime("%H")}
        if meta.get("cancelled"):
            if rnd.random() < 0.8:
                snippet(conv, g, o[6], f"{s.title} fällt heute aus: {meta['cancelled']}", T.CANCEL_REPLIES,
                        author=(admins.get(g) or [ada])[0], max_replies=2, **ctx)
            continue
        trainer = (admins.get(g) or [ada])[0]
        if rnd.random() < s.chat:
            pool = T.BEFORE + T.BEFORE_BY_GROUP.get(kind, []) + T.BEFORE_BY_GROUP.get(g, [])
            opener, replies = rnd.choice(pool)
            at = start - timedelta(hours=rnd.randint(1, 10), minutes=rnd.randint(0, 59))
            if opener == "Was steht heute an?":
                # die Antwort kommt von der Trainerin oder dem Trainer
                snippet(conv, g, at, opener, replies, max_replies=1, reply_author=trainer, **ctx)
            else:
                # Hinweise zu Ort, Bahn und Material schreibt die verantwortliche Person
                notice = opener.startswith(("Treffpunkt", "Bahn", "Rollen", "Loipe", "Denkt", "Matten", "Heute",
                                            "Wechselzone", "Kurzer Hinweis", "Die Bahn", "Rollski"))
                snippet(conv, g, at, opener, replies, author=trainer if notice else None, **ctx)
        if rnd.random() < 0.15:
            pool = T.AFTER + T.AFTER_BY_GROUP.get(kind, []) + T.AFTER_BY_GROUP.get(g, [])
            opener, replies = rnd.choice(pool)
            n_here = len(going.get(o[0], []))
            if "{n}" in opener and n_here < 6:
                continue
            snippet(conv, g, meta["end"] + timedelta(minutes=rnd.randint(20, 240)), opener, replies,
                    **{**ctx, "n": n_here})

    # Wettkämpfe in den Kanälen; Termin-Chats mit denen, die zugesagt haben
    for o in occurrences:
        meta = occ_meta[o[0]]
        c: Comp | None = meta.get("comp")
        if c is None or c.club_event:
            continue
        start = meta["start"]
        local = start.astimezone(BERLIN)
        names = [first_name(m) for m in going.get(o[0], [])]
        ctx = {"wettkampf": c.title, "datum": local.strftime("%d.%m."), "zeit": local.strftime("%H:%M"),
               "titel": c.title}
        for g in (c.groups or ("alle",)):
            conv = channel[g]
            if c.league and len(names) >= 4:
                opener, replies = rnd.choice(T.LEAGUE_BEFORE)
                lineup = ", ".join(names[:5])
                snippet(conv, g, start - timedelta(days=rnd.randint(3, 6), hours=rnd.randint(0, 8)), opener, replies,
                        author=(admins.get(g) or [ada])[0], namen=lineup, **ctx)
            elif rnd.random() < 0.85:
                opener, replies = rnd.choice(T.COMP_BEFORE)
                snippet(conv, g, start - timedelta(days=rnd.randint(4, 12), hours=rnd.randint(0, 10)), opener,
                        replies, **ctx)
            if start + timedelta(hours=8) < now and rnd.random() < 0.85:
                pool = T.LEAGUE_AFTER if c.league else T.COMP_AFTER
                opener, replies = rnd.choice(pool)
                snippet(conv, g, start + timedelta(hours=rnd.randint(7, 30)), opener, replies,
                        platz=rnd.randint(2, 8), n=max(len(names), 3), **ctx)
        if len(going.get(o[0], [])) >= 3 and rnd.random() < 0.5:
            cid = event_chat_id(o[0])
            folks = going[o[0]]
            lines = rnd.sample(T.COMP_CHAT, rnd.randint(2, 4))
            conversations.append([cid, "event", None, o[0], None, folks[0], "[]", start - timedelta(days=3)])
            conv_members[cid] = folks
            t = start - timedelta(days=2, hours=rnd.randint(0, 20))
            for line in lines:
                t += timedelta(hours=rnd.randint(1, 14))
                say(cid, rnd.choice(folks), line, min(t, start - timedelta(minutes=30)))

    # Allgemeine Gespräche und Ankündigungen über den ganzen Zeitraum
    rate = {"schwimmen": 1.5, "rad": 1.2, "lauf": 1.5, "triathlon": 1.0, "wettkampf": 0.7, "freiwasser": 1.4,
            "langlauf": 0.9, "athletik": 0.5, "alle": 0.7}
    notice_rate = {"alle": 0.3, "vorstand": 0.5, "trainer": 0.4, "kasse": 0.15, "orga": 0.6, "presse": 0.3}
    weeks = DAYS_BACK // 7 + 1
    for w in range(weeks):
        monday = d0 + timedelta(days=7 * w)
        for g, pools, rates in (*((g, T.CHATTER, rate) for g in rate), *((g, T.NOTICES, notice_rate)
                                                                         for g in notice_rate)):
            lam = rates[g]
            n = sum(1 for _ in range(4) if rnd.random() < lam / 4)
            for _ in range(n):
                d = monday + timedelta(days=rnd.randrange(7))
                item = choose(f"{g}-{id(pools)}", pools[g], d)
                if item is None:
                    continue
                _, opener, replies = item
                at = datetime.combine(d, time(rnd.randint(7, 21), rnd.randint(0, 59)), BERLIN).astimezone(UTC)
                author = (rnd.choice(admins.get(g) or [ada]) if pools is T.NOTICES else None)
                snippet(channel[g], g, at, opener, replies, author=author)

    # Themen (jährlich mit {jahr}, sonst einmal)
    for g, subject, (mon, day), lines in T.TOPICS:
        years = range(d0.year, today.year + 1) if "{jahr}" in subject else [None]
        for y in years:
            start_d = None
            if y is None:
                for yy in range(d0.year, today.year + 1):
                    cand = date(yy, mon, day)
                    if d0 <= cand < today:
                        start_d = cand
                        break
            else:
                cand = date(y, mon, day)
                start_d = cand if d0 <= cand < today else None
            if start_d is None:
                continue
            jahr = (y + 1 if mon >= 10 else y) if y else ""
            tid = stable("topic", "tri", g, subject, y or 0)
            cast = [(admins.get(g) or [ada])[0]]
            while len(cast) < 6:
                cand_m = pick(g, set(cast))
                if cand_m in cast:
                    break
                cast.append(cand_m)
            at = datetime.combine(start_d, time(rnd.randint(8, 20)), BERLIN).astimezone(UTC)
            conversations.append([tid, "topic", stable("rudel", g), None, subject.format(jahr=jahr), cast[0], "[]", at])
            conv_members[tid] = conv_members[channel[g]]
            for who, text in lines:
                say(tid, cast[who % len(cast)], text, at)
                at += timedelta(minutes=rnd.randint(20, 60 * 50))

    # Direktnachrichten zwischen Mitgliedern (ohne Testpersonen)
    pairs: set[tuple[UUID, UUID]] = set()
    while len(pairs) < 32:
        a = rnd.choice(others)
        shared = sorted(a.groups - {"alle"})
        if not shared:
            continue
        b = by_id[pick(rnd.choice(shared), {a.id, *personas_ids})]
        if b.id in personas_ids or b.id == a.id or b.status != "active":
            continue
        pair = tuple(sorted((a.id, b.id)))
        if pair in pairs:
            continue
        pairs.add(pair)
        cid = dm_id(a.id, b.id)
        lines = rnd.choice(T.DMS)
        at = now - timedelta(days=rnd.randint(1, DAYS_BACK), hours=rnd.randint(0, 12))
        conversations.append([cid, "dm", None, None, None, a.id, json.dumps(sorted(str(x) for x in pair)), at])
        conv_members[cid] = [a.id, b.id]
        for i, line in enumerate(lines):
            say(cid, (a.id, b.id)[i % 2], line, at)
            at += timedelta(minutes=rnd.randint(4, 240))

    last_at: dict[UUID, datetime] = {}
    for msg in messages:
        last_at[msg[1]] = max(last_at.get(msg[1], msg[4]), msg[4])
    reactions = list({r[0]: r for r in reactions}.values())

    # ------------------------------------------------ Schreiben
    with _connect() as conn:
        if conn.execute("SELECT count(*) FROM member").fetchone()[0]:
            sys.exit("Datenbank ist nicht leer – Testverein existiert bereits")
        where = "rudel_id IN (SELECT id FROM rudel WHERE kind = 'all_members')"
        conn.execute(f"DELETE FROM rudel_membership WHERE {where}")
        conn.execute(f"DELETE FROM message WHERE conversation_id IN (SELECT id FROM conversation WHERE {where})")
        conn.execute(f"DELETE FROM conversation WHERE {where}")
        conn.execute(f"DELETE FROM rudel_capability_grant WHERE {where}")
        conn.execute("DELETE FROM rudel WHERE kind = 'all_members'")
        _copy(conn, "member", ["id", "display_name", "first_name", "last_name", "email", "status", "is_club_admin",
                               "avatar_color"],
              [(m.id, m.first, m.first, m.last, m.email, m.status, m.admin, m.color) for m in members])
        _copy(conn, "member_email", ["id", "member_id", "email_normalized", "source", "priority"],
              [(stable("member_email", m.id, m.email), m.id, m.email, "manual", 1) for m in members])
        _copy(conn, "rudel", ["id", "name", "slug", "description", "color", "icon", "visibility", "kind"],
              [(stable("rudel", k), g.name, k, g.description, g.color, g.icon, g.visibility, g.kind)
               for k, g in GROUPS.items()])
        _copy(conn, "rudel_membership", ["id", "rudel_id", "member_id", "role"],
              [(stable("rudel_membership", stable("rudel", g), m), stable("rudel", g), m, role)
               for g, ms in membership.items() for m, role in ms.items()])
        _copy(conn, "place", ["id", "name", "address", "lat", "lon", "created_by"],
              [(stable("place", k), p.name, p.address, p.lat, p.lon, ada) for k, p in PLACES.items()])
        _copy(conn, "event", ["id", "title", "description", "location", "local_start", "duration_min", "rrule",
                              "visibility", "participants_visibility", "capacity", "waitlist", "allow_maybe",
                              "rsvp_deadline_min", "allow_decline_after_deadline", "created_by", "until_local",
                              "place_id", "created_at"], events)
        conn.execute("UPDATE event SET deleted_at = now() WHERE id = %s", (stable("event", "geloescht"),))
        _copy(conn, "event_rudel", ["id", "event_id", "rudel_id"], event_rudel)
        _copy(conn, "event_invitee", ["id", "event_id", "member_id"], invitees)
        _copy(conn, "event_responsible", ["id", "event_id", "member_id"], responsibles)
        _copy(conn, "occurrence", ["id", "event_id", "original_local_date", "start_at", "end_at", "in_window",
                                   "cancelled_at", "cancel_reason"], [tuple(o) for o in occurrences])
        _copy(conn, "commitment", ["id", "occurrence_id", "member_id", "status", "waitlist_pos", "set_by", "comment",
                                   "created_at", "updated_at"], commitments)
        conn.execute("""INSERT INTO occurrence_stats (id, going, maybe, declined, waitlist)
                        SELECT o.id, count(*) FILTER (WHERE c.status = 'going'),
                               count(*) FILTER (WHERE c.status = 'maybe'),
                               count(*) FILTER (WHERE c.status = 'declined'),
                               count(*) FILTER (WHERE c.status = 'waitlist')
                        FROM occurrence o LEFT JOIN commitment c ON c.occurrence_id = o.id GROUP BY o.id""")
        _copy(conn, "conversation", ["id", "kind", "rudel_id", "occurrence_id", "subject", "created_by",
                                     "participant_ids", "created_at", "last_message_at"],
              [(*c, last_at.get(c[0])) for c in conversations])
        _copy(conn, "message", ["id", "conversation_id", "author_id", "body", "created_at", "in_window", "reply_to_id",
                                "mention_ids"], messages)
        _copy(conn, "message_reaction", ["id", "message_id", "member_id", "emoji"], reactions)
        # Vereinsrollen: Vorstand und Trainerteam
        for g, role in (("vorstand", "Vorstand"), ("trainer", "Trainer:in")):
            for m in membership[g]:
                conn.execute("""INSERT INTO member_role (id, member_id, club_role_id)
                                SELECT %s, %s, id FROM club_role WHERE name = %s ON CONFLICT DO NOTHING""",
                             (stable("member_role", m, role), m, role))
        for key, value in (("brand", BRAND), ("terms", TERMS)):
            if value:
                conn.execute("""INSERT INTO club_setting (id, key, value, updated_by) VALUES (%s, %s, %s, %s)
                                ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()""",
                             (stable("club_setting", key), key, json.dumps(value, ensure_ascii=False), ada))
        n_rides = _rides(conn, rnd, occurrences, occ_meta, going, now, by_id)
        n_news = _news(conn, rnd, now, d0, membership, admins, active, by_id)
        n_polls = _polls(conn, rnd, now, d0, membership, admins, active, channel)
        # Lesestand: Termin-, Fahrt- und Kommentar-Chats gelten für alle als gelesen (die Trigger legen nur Kanäle
        # und Themen an); in drei Kanälen haben Mia und Tom ein paar ungelesene Nachrichten
        conn.execute("""INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_at)
                        SELECT md5('conversation_participant/' || c.id || '/' || r)::uuid, c.id, r, now()
                        FROM conversation c, cf_conversation_readers(c.id) r
                        WHERE c.kind IN ('event', 'ride', 'news', 'dm')
                        ON CONFLICT (conversation_id, member_id) DO NOTHING""")
        for who, groups in ((mia, ("schwimmen", "triathlon", "freiwasser")), (tom, ("lauf", "wettkampf"))):
            for g in groups:
                conn.execute("""UPDATE conversation_participant SET last_read_at = coalesce((
                                  SELECT created_at - interval '1 second' FROM message WHERE conversation_id = %s
                                  ORDER BY created_at DESC OFFSET 2 LIMIT 1), now())
                                WHERE conversation_id = %s AND member_id = %s""", (channel[g], channel[g], who))
        conn.execute("SELECT cf_default_grants(id) FROM rudel")
        conn.commit()
    spans = [o[3] for o in occurrences]
    print(f"Triathlon-Verein: {len(members)} Mitglieder, {len(GROUPS)} Gruppen, {len(events)} Events, "
          f"{len(occurrences)} Termine ({min(spans):%Y-%m-%d} bis {max(spans):%Y-%m-%d}), {len(comps)} Wettkämpfe, "
          f"{len(commitments)} Zusagen, {len(messages)} Nachrichten, {len(reactions)} Reaktionen, {n_rides} Fahrten, "
          f"{n_news} Neuigkeiten, {n_polls} Umfragen")


def _rides(conn, rnd: random.Random, occurrences, occ_meta, going, now: datetime, by_id) -> int:
    """Mitfahrten zu auswärtigen Wettkämpfen, ein Teil mit Fahrt-Chat."""
    points = [("vereinsheim", "Parkplatz am Vereinsheim"), ("marktplatz", "Marktplatz, am Brunnen"),
              (None, "Bahnhof Musterstadt")]
    n = 0
    for o in occurrences:
        meta = occ_meta[o[0]]
        c = meta.get("comp")
        folks = list(going.get(o[0], []))
        if c is None or not c.rides or len(folks) < 2:
            continue
        rnd.shuffle(folks)
        start, end = meta["start"], meta["end"]
        for i in range(min(3, len(folks) // 3 or 1)):
            if not folks:
                break
            driver = folks.pop()
            seats = rnd.randint(2, 4)
            riders, folks = folks[:rnd.randint(0, seats)], folks[seats:]
            rid = stable("ride", "tri", o[0], i)
            place, label = rnd.choice(points)
            conn.execute("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, place_id, seats,
                                              note, return_at, created_at)
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                         (rid, o[0], driver, start - timedelta(minutes=rnd.choice([75, 90, 120])), label,
                          stable("place", place) if place else None, seats,
                          rnd.choice([None, None, "Radträger für drei Räder", "Platz für Neo und Laufschuhe"]),
                          end + timedelta(minutes=45) if rnd.random() < 0.6 else None,
                          min(now, start - timedelta(days=rnd.randint(2, 9)))))
            for m in riders:
                conn.execute("INSERT INTO ride_passenger (id, ride_id, member_id, joined_at) VALUES (%s, %s, %s, %s)",
                             (stable("ride_passenger", rid, m), rid, m, min(now, start - timedelta(days=1))))
            n += 1
            if riders and rnd.random() < 0.35:
                cid = ride_chat_id(rid)
                conn.execute("INSERT INTO conversation (id, kind, ride_id, created_by) VALUES (%s, 'ride', %s, %s)",
                             (cid, rid, driver))
                t = start - timedelta(days=1, hours=rnd.randint(1, 12))
                zeit = (start - timedelta(minutes=90)).astimezone(BERLIN).strftime("%H:%M")
                last = None
                for j, line in enumerate(rnd.sample(T.RIDE_CHAT[1:], rnd.randint(1, 3))):
                    if j == 0:
                        line = T.RIDE_CHAT[0]
                    t += timedelta(minutes=rnd.randint(5, 180))
                    if t >= now:
                        break
                    who = driver if j == 0 else rnd.choice(riders)
                    conn.execute("""INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
                                    VALUES (%s, %s, %s, %s, %s, %s)""",
                                 (stable("message", "tri-ride", rid, j), cid, who, line.format(zeit=zeit), t,
                                  t >= now - timedelta(days=90)))
                    last = t
                if last:
                    conn.execute("UPDATE conversation SET last_message_at = %s WHERE id = %s", (last, cid))
    return n


def _news(conn, rnd: random.Random, now: datetime, d0: date, membership, admins, active, by_id) -> int:
    """Neuigkeiten über zwei Jahre, mit Reaktionen und Kommentaren."""
    n = 0
    for key, mon, day, group, title, body, comments in T.NEWS:
        for y in range(d0.year, now.year + 1):
            d = date(y, mon, day)
            published = datetime.combine(d, time(rnd.randint(8, 19), rnd.randint(0, 59)), BERLIN).astimezone(UTC)
            if not (d0 <= d and published < now - timedelta(hours=3)):
                continue
            nid = stable("news", "tri", key, y)
            author = (admins.get(group) or admins["vorstand"])[0] if group else admins["vorstand"][0]
            readers = [m for m in (membership[group] if group else membership["alle"]) if m in active]
            conn.execute("""INSERT INTO news_post (id, title, body, audience, comments_enabled, published,
                                                   published_at, author_id, created_at)
                            VALUES (%s, %s, %s, %s, true, true, %s, %s, %s)""",
                         (nid, title.format(jahr=y), body, "rudel" if group else "club", published, author,
                          published - timedelta(hours=2)))
            if group:
                conn.execute("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (%s, %s, %s)",
                             (stable("news_post_rudel", nid, stable("rudel", group)), nid, stable("rudel", group)))
            for who in rnd.sample(readers, min(len(readers), rnd.randint(3, 14))):
                emoji = rnd.choice(EMOJIS)
                conn.execute("""INSERT INTO news_reaction (id, news_post_id, member_id, emoji) VALUES (%s, %s, %s, %s)
                                ON CONFLICT DO NOTHING""", (stable("news_reaction", nid, who, emoji), nid, who, emoji))
            if comments:
                cid = news_chat_id(nid)
                t = published
                people_ = rnd.sample(readers, min(len(readers), len(comments)))
                conn.execute("""INSERT INTO conversation (id, kind, news_post_id, created_by)
                                VALUES (%s, 'news', %s, %s)""", (cid, nid, people_[0]))
                for i, (who, text) in enumerate(zip(people_, comments, strict=False)):
                    t += timedelta(minutes=rnd.randint(20, 900))
                    if t >= now:
                        break
                    conn.execute("""INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
                                    VALUES (%s, %s, %s, %s, %s, %s)""",
                                 (stable("news-comment", cid, i), cid, who, text, t, t >= now - timedelta(days=90)))
                    conn.execute("UPDATE conversation SET last_message_at = %s WHERE id = %s", (t, cid))
            n += 1
    return n


def _polls(conn, rnd: random.Random, now: datetime, d0: date, membership, admins, active, channel) -> int:
    """Umfragen in Kanälen; abgelaufene sind beendet."""
    n = 0
    for key, group, mon, day, question, options, multi in T.POLLS:
        for y in range(d0.year, now.year + 1):
            d = date(y, mon, day)
            at = datetime.combine(d, time(rnd.randint(9, 20), rnd.randint(0, 59)), BERLIN).astimezone(UTC)
            if not (d0 <= d and at < now - timedelta(hours=2)):
                continue
            mid = stable("poll-message", "tri", key, y)
            conv = channel[group]
            author = (admins.get(group) or admins["vorstand"])[0]
            deadline = at + timedelta(days=7)
            conn.execute("""INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
                            VALUES (%s, %s, %s, %s, %s, %s)""",
                         (mid, conv, author, question, at, at >= now - timedelta(days=90)))
            conn.execute("UPDATE conversation SET last_message_at = greatest(last_message_at, %s) WHERE id = %s",
                         (at, conv))
            conn.execute("""INSERT INTO poll (id, created_by, kind, question, multi, results_visibility, deadline,
                                              closed_at, created_at)
                            VALUES (%s, %s, 'choice', %s, %s, 'immediate', %s, %s, %s)""",
                         (mid, author, question, multi, deadline, deadline if deadline < now else None, at))
            oids = []
            for i, label in enumerate(options):
                oid = stable("poll-option", "tri", key, y, i)
                oids.append(oid)
                conn.execute("""INSERT INTO poll_option (id, poll_id, label, sort, added_by)
                                VALUES (%s, %s, %s, %s, %s)""", (oid, mid, label, i, author))
            readers = [m for m in membership[group] if m in active]
            weights = [rnd.random() + 0.2 for _ in options]
            for who in rnd.sample(readers, min(len(readers), max(3, int(len(readers) * rnd.uniform(0.25, 0.5))))):
                picks = {rnd.choices(range(len(options)), weights)[0]}
                if multi and rnd.random() < 0.5:
                    picks.add(rnd.randrange(len(options)))
                for i in picks:
                    conn.execute("""INSERT INTO poll_vote (id, poll_id, option_id, member_id, answer)
                                    VALUES (%s, %s, %s, %s, 'yes')""",
                                 (stable("poll_vote", mid, who, oids[i]), mid, oids[i], who))
            conn.execute("SELECT cf_poll_recount(%s)", (mid,))
            n += 1
    return n



def attachment_plan(conn) -> list[tuple]:
    """Anhänge des Themas (nur mit S3): Ausschreibung am Volkstriathlon, Strecke an der Sonntagsausfahrt, Fotos an
    Rückblicken. Rückgabe: Schlüssel, Besitzerart, Besitzer, hochgeladen von, Dateiname, (Art, Argumente)."""
    plan = []
    for eid, by, title in conn.execute("""SELECT id, created_by, title FROM event WHERE deleted_at IS NULL
                                          AND title = %s ORDER BY local_start""",
                                       (next(s[1] for s in COMP_SPECS if s[0] == "volkstriathlon"),)).fetchall():
        plan.append((f"tri-ausschreibung-{eid}", "event", eid, by, "Ausschreibung.pdf",
                     ("pdf", f"Ausschreibung {title}")))
    for eid, by in conn.execute("""SELECT id, created_by FROM event WHERE deleted_at IS NULL AND title = %s
                                   ORDER BY local_start""", ("Sonntagsausfahrt",)).fetchall():
        plan.append((f"tri-flussrunde-{eid}", "event", eid, by, "Flussrunde.gpx", ("gpx", "Flussrunde", 49.01, 8.36)))
    for i, (nid, by) in enumerate(conn.execute("""SELECT id, author_id FROM news_post WHERE title LIKE 'Rückblick%%'
                                                  AND published ORDER BY published_at""").fetchall()):
        plan.append((f"tri-rueckblick-{nid}", "news_post", nid, by, "Foto.jpg", ("image", 20 + i, 1600, 1066)))
    return plan
