"""Begriffe des Vereins: Artikel und Fälle, Platzhalter, Manifest und Texte des Servers (ohne Datenbank)."""

import pytest

from clubforge.config import Club
from clubforge.integrations import SCOPE_LABEL
from clubforge.notify_rules import RULES
from clubforge.terms import Group, cap, fmt
from clubforge.webhooks import CATALOG


def test_standard_ist_gruppe():
    assert Group() == Group("Gruppe", "Gruppen", "f")


def test_rudel_ist_saechlich():
    g = Group("Rudel", "Rudel", "n")
    assert g.the == {"nom": "das Rudel", "gen": "des Rudels", "dat": "dem Rudel", "acc": "das Rudel"}
    assert g.this["gen"] == "dieses Rudels" and g.none["dat"] == "keinem Rudel" and g.a["nom"] == "ein Rudel"
    assert (g.in_, g.into, g.compound) == ("im Rudel", "ins Rudel", "Rudel")


def test_gruppe_ist_weiblich():
    g = Group("Gruppe", "Gruppen", "f")
    assert g.the == {"nom": "die Gruppe", "gen": "der Gruppe", "dat": "der Gruppe", "acc": "die Gruppe"}
    assert g.this["dat"] == "dieser Gruppe" and g.a["acc"] == "eine Gruppe"
    assert (g.in_, g.into, g.compound) == ("in der Gruppe", "in die Gruppe", "Gruppen")


def test_maennlich_genitiv_mit_es():
    g = Group("Kreis", "Kreise", "m")
    assert g.the["gen"] == "des Kreises" and g.this["acc"] == "diesen Kreis" and g.into == "in den Kreis"


def test_fmt_setzt_platzhalter_ein():
    g = Group("Gruppe", "Gruppen", "f")
    assert fmt("Neuer Termin {in}", g) == "Neuer Termin in der Gruppe"
    assert fmt("Beitrittsanfrage (an {compound}-Admins)", g) == "Beitrittsanfrage (an Gruppen-Admins)"
    assert fmt("{^this.nom} ist archiviert", g) == "Diese Gruppe ist archiviert"
    assert fmt("{x} {the.zzz}", g) == "{x} {the.zzz}"
    assert cap("das Rudel") == "Das Rudel"


def test_regeltexte_mit_standard_und_eigenem_begriff():
    labels = {r.key: fmt(r.label, Group()) for r in RULES}
    assert labels["event_created"] == "Neuer Termin in der Gruppe"
    assert labels["rudel_join_request"] == "Beitrittsanfrage (an Gruppen-Admins)"
    assert labels["rudel_join_decided"] == "Beitritt bestätigt, abgelehnt oder in die Gruppe geholt"
    team = {r.key: fmt(r.label, Group("Team", "Teams", "n")) for r in RULES}
    assert team["rudel_join_decided"] == "Beitritt bestätigt, abgelehnt oder ins Team geholt"
    assert all("Rudel" not in v for v in labels.values())


def test_regeltexte_mit_allen_begriffen():
    """Auch Termin und Mitglied folgen den Begriffen des Vereins (`{event.new}`, `{member.one}` …), ohne Angabe gilt der
    Standard; Spiegel von fmtTerms in packages/core."""
    g = Group()
    assert (g.to, g.new, Group("Termin", "Termine", "m").new, Group("Thema", "Themen", "n").new) == (
        "zur Gruppe", "Neue Gruppe", "Neuer Termin", "Neues Thema")
    std = {r.key: fmt(r.label, g) for r in RULES}
    assert std["occurrence_cancelled"] == "Termin abgesagt"
    assert std["commitment_removed"] == "Zusage entfernt (Mitglied ausgetreten)"
    assert std["deletion_request"] == "Löschanfrage eines Mitglieds (Vereins-Admins)"
    terms = {"event": Group("Event", "Events", "n"), "member": Group("Person", "Personen", "f")}
    own = {r.key: fmt(r.label, g, terms) for r in RULES}
    assert own["event_created"] == "Neues Event in der Gruppe"
    assert own["reminder"] == "Erinnerung vor dem Event"
    assert own["track_changed"] == "Strecke an einem Event hinzugefügt oder geändert"
    assert own["deletion_request"] == "Löschanfrage einer Person (Vereins-Admins)"
    assert fmt("{^event.the.nom} {event.the.dat.x} {topic.zzz}", g, terms) == "Das Event {event.the.dat.x} {topic.zzz}"
    assert all("{" not in fmt(r.label, g) and "{" not in fmt(r.group, g) for r in RULES)


def test_texte_der_integrationen_folgen_dem_begriff():
    assert fmt(CATALOG["RudelMemberJoined"].label, Group()) == "Mitglied einer Gruppe beigetreten"
    assert fmt(CATALOG["RudelMemberLeft"].label, Group("Team", "Teams", "n")) == "Mitglied hat ein Team verlassen"
    assert "nicht private Teams" in fmt(SCOPE_LABEL["events:read"], Group("Team", "Teams", "n"))


def test_club_group_aus_der_umgebung(monkeypatch: pytest.MonkeyPatch):
    for k in ("CLUB_GROUP_ONE", "CLUB_GROUP_OTHER", "CLUB_GROUP_GENDER", "CLUB_GROUP_COMPOUND"):
        monkeypatch.delenv(k, raising=False)
    assert Club().env_group == Group()  # ohne Angabe neutral
    monkeypatch.setenv("CLUB_GROUP_ONE", "Team")  # ohne Mehrzahl und Geschlecht: gleichlautend, sächlich
    assert (Club().env_group.other, Club().env_group.the["nom"]) == ("Team", "das Team")
    monkeypatch.setenv("CLUB_GROUP_ONE", "Riege")
    monkeypatch.setenv("CLUB_GROUP_OTHER", "Riegen")
    monkeypatch.setenv("CLUB_GROUP_GENDER", "f")
    assert Club().group.the["nom"] == "die Riege"
    monkeypatch.setenv("CLUB_GROUP_GENDER", "x")  # ungültig: sächlich
    assert Club().group.gender == "n"
