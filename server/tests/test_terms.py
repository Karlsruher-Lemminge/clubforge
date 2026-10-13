"""Begriffe des Vereins: Artikel und Fälle, Platzhalter, Manifest und Texte des Servers (ohne Datenbank)."""

import pytest

from clubforge.config import Club
from clubforge.notify_rules import RULES
from clubforge.terms import Group, cap, fmt


def test_rudel_ist_saechlich():
    g = Group()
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


def test_regeltexte_bleiben_beim_standard_unveraendert():
    labels = {r.key: fmt(r.label, Group()) for r in RULES}
    assert labels["event_created"] == "Neuer Termin im Rudel"
    assert labels["rudel_join_request"] == "Beitrittsanfrage (an Rudel-Admins)"
    assert labels["rudel_join_decided"] == "Beitritt bestätigt, abgelehnt oder ins Rudel geholt"
    gruppe = {r.key: fmt(r.label, Group("Gruppe", "Gruppen", "f")) for r in RULES}
    assert gruppe["rudel_join_decided"] == "Beitritt bestätigt, abgelehnt oder in die Gruppe geholt"


def test_club_group_aus_der_umgebung(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("CLUB_GROUP_ONE", "Gruppe")
    monkeypatch.setenv("CLUB_GROUP_OTHER", "Gruppen")
    monkeypatch.setenv("CLUB_GROUP_GENDER", "f")
    assert Club().group.the["nom"] == "die Gruppe"
    monkeypatch.setenv("CLUB_GROUP_GENDER", "x")  # ungültig: sächlich
    assert Club().group.gender == "n"
