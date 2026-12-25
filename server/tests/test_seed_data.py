"""Seed-Thema triathlon ohne Datenbank: Überlagerungsdatei (seed_data.py) und Kalenderhilfen (seed_triathlon.py)."""

import json
from datetime import date, time
from pathlib import Path

import pytest

from clubforge import seed_triathlon as tri
from clubforge.seed_data import SeedDataError, from_env, load, parse

# Im Container liegt docs/ neben tests/, im Repo eine Ebene höher
EXAMPLE = next((p for d in Path(__file__).resolve().parents[1:3]
                if (p := d / "docs" / "beispiele" / "seed-data.example.json").exists()), None)
MINIMAL = {
    "club": {"name": "Tri-Team Probestadt e. V.", "short_name": "TTP"},
    "terms": {"group": {"one": "Trainingsgruppe", "other": "Trainingsgruppen", "gender": "f"}},
    "groups": {"wettkampf": {"name": "Bundesligateam", "color": "#112233"}},
    "places": {"hallenbad": {"name": "Stadtbad"}, "waldsee": {"name": "Waldsee", "lat": 49.0, "lon": 8.4}},
    "competitions": [{"title": "Probestädter Stadtlauf", "date": "2026-09-20", "time": "10:30",
                      "place": "waldsee", "groups": ["lauf"], "league": None}],
    "texts": {"info_verein": "Ein Verein zum Ausprobieren."},
}


@pytest.fixture
def restore():
    """configure() ändert Modulzustand; danach wieder auf den Stand des Themas."""
    saved = (dict(tri.GROUPS), dict(tri.PLACES), dict(tri.TEXT), list(tri._overlay_comps), tri._replace_comps,
             tri.BRAND, tri.TERMS)
    yield
    tri.GROUPS.clear(), tri.GROUPS.update(saved[0])
    tri.PLACES.clear(), tri.PLACES.update(saved[1])
    tri.TEXT.clear(), tri.TEXT.update(saved[2])
    tri._overlay_comps[:] = saved[3]
    tri._replace_comps, tri.BRAND, tri.TERMS = saved[4:]


def test_minimal_file_is_valid():
    d = parse(json.dumps(MINIMAL))
    assert d.club.name == "Tri-Team Probestadt e. V."
    assert d.terms.group.gender == "f"
    c = d.competitions[0]
    assert (c.date, c.time, c.duration_min, c.rides) == (date(2026, 9, 20), time(10, 30), 240, True)
    assert c.slug() == "probestadter-stadtlauf-2026-09-20"


def test_example_in_docs_is_valid():
    assert EXAMPLE, "docs/ fehlt: im Container als /app/docs eingebunden (deploy/compose.yaml)"
    d = load(EXAMPLE)
    assert d.competitions and d.club


@pytest.mark.parametrize(("change", "needle"), [
    ({"groups": {"tennis": {"name": "Tennis"}}}, "unbekannte Gruppen ['tennis']"),
    ({"competitions": [{"title": "X", "date": "2026-05-01", "groups": ["tennis"]}]}, "unbekannte Gruppen ['tennis']"),
    ({"competitions": [{"title": "X", "date": "2026-05-01", "place": "mond"}]}, "unbekannter Ort 'mond'"),
    ({"competitions": [{"title": "X", "date": "2026-05-01"}, {"title": "X", "date": "2026-05-01"}]}, "doppelt"),
    ({"competitions": [{"title": "X", "date": "2026-13-01"}]}, "competitions.0.date"),
    ({"texts": {"gibtsnicht": "x"}}, "unbekannte Textbausteine ['gibtsnicht']"),
    ({"texts": {"topic_ttl": "x" * 4001}}, "Textbausteine ['topic_ttl'] länger als 4000 Zeichen"),
    ({"places": {"neu": {"address": "Irgendwo 1"}}}, "neuer Ort 'neu' braucht einen Namen"),
    ({"places": {"hallenbad": {"lat": 49.0}}}, "lat und lon nur zusammen"),
    ({"terms": {"group": {"one": "Team", "other": "Teams", "gender": "x"}}}, "terms.group.gender"),
    ({"mitglieder": [{"name": "Max"}]}, "mitglieder: Extra inputs are not permitted"),
    ({"groups": {"lauf": {"color": "rot"}}}, "groups.lauf.color"),
])
def test_wrong_file_names_field(change, needle):
    with pytest.raises(SeedDataError) as e:
        parse(json.dumps({**MINIMAL, **change}), "verein.json")
    assert str(e.value).startswith("verein.json: passt nicht zum Format")
    assert needle in str(e.value)


def test_broken_json_and_missing_file(tmp_path):
    with pytest.raises(SeedDataError, match=r"kein gültiges JSON \(Zeile 2"):
        parse('{"club":\n  }', "verein.json")
    with pytest.raises(SeedDataError, match="nicht lesbar"):
        load(tmp_path / "fehlt.json")


def test_from_env(tmp_path, monkeypatch):
    monkeypatch.delenv("CF_SEED_DATA", raising=False)
    assert from_env() is None
    f = tmp_path / "verein.json"
    f.write_text(json.dumps(MINIMAL), encoding="utf-8")
    monkeypatch.setenv("CF_SEED_DATA", str(f))
    assert from_env().club.short_name == "TTP"


def test_configure_overlays_theme(restore):
    tri.configure(parse(json.dumps({**MINIMAL, "texts": {"topic_ttl": "Absagen"}})))
    assert tri.GROUPS["wettkampf"].name == "Bundesligateam" and tri.GROUPS["wettkampf"].color == "#112233"
    assert tri.GROUPS["wettkampf"].visibility == "request"  # nicht angegeben, bleibt
    assert tri.PLACES["hallenbad"].name == "Stadtbad" and tri.PLACES["hallenbad"].address.startswith("Beispielweg")
    assert tri.PLACES["waldsee"].lat == 49.0
    assert tri.TEXT["topic_ttl"] == "Absagen" and tri.TEXT["place_1"] == "Stadtbad"
    assert tri.BRAND == {"name": "Tri-Team Probestadt e. V.", "short_name": "TTP"}
    assert tri.TERMS["group"]["one"] == "Trainingsgruppe"
    comps = tri.competitions(date(2026, 1, 1), date(2026, 12, 31))
    mine = [c for c in comps if c.title == "Probestädter Stadtlauf"]
    assert len(mine) == 1 and mine[0].groups == ("lauf",) and mine[0].place == "waldsee"
    assert any(c.league == "Landesliga" for c in comps)  # allgemeine Wettkämpfe bleiben


def test_replace_competitions(restore):
    tri.configure(parse(json.dumps({**MINIMAL, "replace_competitions": True})))
    comps = tri.competitions(date(2025, 1, 1), date(2026, 12, 31))
    assert [c.title for c in comps] == ["Probestädter Stadtlauf"]


def test_default_competitions_over_two_years():
    comps = tri.competitions(date(2024, 10, 24), date(2026, 10, 24))
    titles = [c.title for c in comps]
    assert sum("Landesliga Triathlon" in t for t in titles) == 8
    assert sum("2. Triathlon-Bundesliga" in t for t in titles) == 6
    assert {"Volkstriathlon am Baggersee", "Stadtlauf", "Silvesterlauf"} <= set(titles)
    assert all(set(c.groups) <= set(tri.GROUPS) and (c.place is None or c.place in tri.PLACES) for c in comps)
    assert len({c.key for c in comps}) == len(comps)


def test_calendar_helpers():
    assert tri.nth_weekday(2026, 3, 4, 3) == date(2026, 3, 20)  # dritter Freitag
    assert tri.nth_weekday(2026, 2, 6, -1) == date(2026, 2, 22)  # letzter Sonntag
    assert tri.rrule_of("WE") == "FREQ=WEEKLY;BYDAY=WE"
    assert tri.rrule_of("1MO/2") == "FREQ=MONTHLY;INTERVAL=2;BYDAY=1MO"
    # Winter über den Jahreswechsel, Ende einschließlich
    assert tri.periods("winter", date(2024, 10, 24), date(2025, 1, 22)) == [(date(2024, 10, 1), date(2025, 3, 31))]
    assert tri.periods("loipe", date(2025, 1, 1), date(2025, 12, 31)) == [
        (date(2024, 12, 1), date(2025, 2, 28)), (date(2025, 12, 1), date(2026, 2, 28))]
    assert tri.season_ok("loipe", date(2026, 1, 5)) and not tri.season_ok("loipe", date(2026, 3, 1))
    assert tri.season_ok(12, date(2025, 12, 24)) and tri.season_ok(None, date(2025, 6, 1))


def test_slots_and_texts_are_consistent():
    for s in tri.SLOTS:
        assert set(s.groups) <= set(tri.GROUPS) and s.place in tri.PLACES, s.key
        assert s.season == "all" or s.season in tri.SEASONS, s.key
    assert set(tri.FIXTURE_TEXT) <= set(tri.TEXT_KEYS)
    for pool in (tri.T.CHATTER, tri.T.NOTICES):
        for g, items in pool.items():
            assert g in tri.GROUPS
            assert all(tag is None or isinstance(tag, int) or tag in tri.SEASONS for tag, _, _ in items)
