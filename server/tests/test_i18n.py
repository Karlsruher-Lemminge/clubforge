"""Sprache: Accept-Language, Katalog, englische Artikel ohne deutsche Fälle."""

from clubforge.i18n import pick, t
from clubforge.terms import DEFAULT_TERMS_EN, Group, fmt


def test_pick_nimmt_die_erste_bekannte_sprache():
    assert pick("en-US,de;q=0.8") == "en"
    assert pick("de-DE") == "de"
    assert pick("fr-FR,en;q=0.9") == "en"
    assert pick("*") == "de"
    assert pick(None) == "de"
    assert pick("") == "de"


def test_t_faellt_auf_den_alten_satz_zurueck():
    assert t("de", "errors.offline") == "Dafür brauchst du eine Verbindung."
    assert t("en", "common.open") == "Open in the app"
    assert t("en", "common.days", count=1) == "1 day"
    assert t("de", "common.days", count=3) == "3 Tage"
    assert t("en", "errors.fehlt", fallback="Alter Satz {name}", name="Ada") == "Alter Satz Ada"
    assert t("en", "errors.fehlt") == "errors.fehlt"
    assert t(None, "errors.generic") == "Das hat nicht geklappt. Bitte versuche es noch einmal."


def test_englische_artikel_ohne_faelle():
    g = Group("event", "events", "m", "", "en")
    assert g.the == {"nom": "the event", "gen": "the event", "dat": "the event", "acc": "the event"}
    assert g.a["nom"] == "an event"
    assert (g.in_, g.into, g.to, g.new, g.compound) == (
        "in the event", "into the event", "to the event", "New event", "event")
    gruppe = Group("Gruppe", "Gruppen", "f")
    assert gruppe.the["nom"] == "die Gruppe"
    assert gruppe.locale == "de"
    assert fmt("{event.new} {in}", g) == "New event in the event"
    assert Group(*DEFAULT_TERMS_EN["event"], "", "en").a["nom"] == "an event"
