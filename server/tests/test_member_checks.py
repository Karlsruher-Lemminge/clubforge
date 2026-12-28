"""Startberechtigung (F-MEM-05 AK6, Migration 0110): Plugins fragen nach festen Bedingungen zu Alter und Geschlecht und
erfahren ja, nein oder unbekannt. Jahrgang und Geschlecht selbst liest die API nie."""

import json
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from clubforge import lifecycle
from clubforge.member_source import birthday, easyverein_record, ev_query, parse_csv, traits
from clubforge.plugins import changes
from clubforge.plugins.manifest import ManifestError, parse_manifest

from .test_plugin_bridge import (  # noqa: F401
    agree,
    api,
    code,
    web,  # noqa: F401
)
from .test_plugin_linked import doc, plan  # noqa: F401
from .test_plugins_registry import ADA, MIA, OLE, PIA, TOM, _clean, insert, slug  # noqa: F401

SCOPE = "members:checks"
CHECKS = [{"id": "frauen", "label": {"de": "Frauenliga"}, "gender": "w"},
          {"id": "masters", "label": {"de": "Mastersliga"}, "min_age": 40}]
YEAR = datetime.now(UTC).year


@pytest.fixture
def born(owner):
    """Mia wird im nächsten Jahr 40, Ole ist 50, Pia hat nur ein Geschlecht „divers“, Tom keine Angaben"""
    rows = {MIA: (YEAR - 39, "w"), OLE: (YEAR - 50, "m"), PIA: (None, "d")}
    with owner.begin() as c:
        old = c.execute(text("SELECT * FROM member_trait")).mappings().all()
        c.execute(text("DELETE FROM member_trait"))
        for m, (y, g) in rows.items():
            c.execute(text("INSERT INTO member_trait VALUES (:m, :y, :g)"), {"m": m, "y": y, "g": g})
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM member_trait"))
        for r in old:
            c.execute(text("INSERT INTO member_trait VALUES (:member_id, :birth_year, :gender)"), dict(r))


def subject(owner, pid, member) -> str:
    with owner.begin() as c:
        c.execute(text("INSERT INTO plugin_subject (plugin_id, member_id) VALUES (:p, :m) ON CONFLICT DO NOTHING"),
                  {"p": pid, "m": member})
        return str(c.execute(text("SELECT subject FROM plugin_subject WHERE plugin_id = :p AND member_id = :m"),
                             {"p": pid, "m": member}).scalar())


def test_ja_nein_unbekannt_nur_mit_zustimmung(owner, api, slug, born):  # noqa: F811
    pid, _ = insert(owner, doc(slug, private_group=False, collections={}, checks=CHECKS, scopes=[SCOPE]), [SCOPE])
    who = {m: subject(owner, pid, m) for m in (MIA, OLE, PIA, TOM)}

    def ask(year: int = YEAR, member=MIA, people=None) -> list:
        r = api("POST", "/members/check", member, json={"people": people or list(who.values()), "year": year})
        assert r.status_code == 200, r.text
        return [(p["fits"], p["fails"]) for p in r.json()["people"]]

    nothing = ([], [])
    assert ask() == [nothing] * 4
    agree(api, "identity")
    assert ask() == [nothing] * 4  # die Kennung allein genügt nicht, auch nicht für die eigene Person
    for m in (MIA, OLE, PIA, TOM):
        agree(api, "identity", SCOPE, member=m)
    assert ask() == [(["frauen"], ["masters"]), (["masters"], ["frauen"]), nothing, nothing]
    assert ask(YEAR + 1)[0] == (["frauen", "masters"], [])  # zählt das Jahr des Wettkampfs, nicht der Geburtstag
    for y in (YEAR - 1, YEAR + 2):  # sonst ließe sich der Jahrgang abzählen
        r = api("POST", "/members/check", json={"people": [who[MIA]], "year": y})
        assert code(r) == (422, "invalid_query")
    assert api("DELETE", f"/consent?kind=identity&scope={SCOPE}", OLE).status_code in (200, 204)
    assert ask()[1] == nothing
    fremd = "0192f0c1-0000-7000-8000-000000000002"
    assert ask(people=[fremd]) == [nothing]


def test_ohne_recht_und_in_der_privaten_gruppe(owner, api, plan, born):  # noqa: F811
    path, body = "/members/check", {"people": [subject(owner, plan.pid, OLE)], "year": YEAR}
    agree(api, "identity")
    assert code(api("POST", path, json=body)) == (403, "missing_scope")
    with owner.begin() as c:
        c.execute(text("""UPDATE plugin SET scopes = ARRAY['members:checks'], scopes_ever = ARRAY['members:checks']
                          WHERE id = :p"""), {"p": plan.pid})
        c.execute(text("""UPDATE plugin_version SET manifest = manifest || CAST(:m AS jsonb) WHERE plugin_id = :p"""),
                  {"p": plan.pid, "m": json.dumps({"checks": CHECKS, "scopes": [SCOPE]})})
    for m in (MIA, OLE):
        agree(api, "identity", SCOPE, member=m)
    assert api("POST", path, json=body).json()["people"][0]["fits"] == ["masters"]
    with owner.begin() as c:  # wer die Gruppe verlässt, ist für das Plugin wieder unbekannt
        c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :g AND member_id = :m"),
                  {"g": plan.group, "m": OLE})
    assert api("POST", path, json=body).json()["people"] == [{"person": body["people"][0], "fits": [], "fails": []}]


def test_die_api_liest_die_angaben_nie(api_engine):
    with api_engine.connect() as c, pytest.raises(ProgrammingError, match="permission denied"):
        c.execute(text("SELECT * FROM member_trait"))


def test_manifest_nennt_jede_bedingung(slug):  # noqa: F811
    def parse(**kw):
        return parse_manifest(json.dumps(doc(slug, **{"checks": CHECKS, "scopes": [SCOPE], **kw})).encode())

    ok = parse()
    assert [c.id for c in ok.checks] == ["frauen", "masters"]
    for kw in ({"scopes": []}, {"checks": []}, {"checks": [CHECKS[0], CHECKS[0]]},
               {"checks": [{"id": "a", "label": {"de": "A"}}]},
               {"checks": [{"id": "a", "label": {"de": "A"}, "min_age": 50, "max_age": 40}]},
               {"checks": [{**CHECKS[1], "id": f"c{i}"} for i in range(6)]}):
        with pytest.raises(ManifestError):
            parse(**kw)
    older = parse(checks=[CHECKS[0], {**CHECKS[1], "min_age": 45}])
    assert changes.widened(older, ok) == ["checks/masters"]
    assert set(changes.widened(parse(checks=[], scopes=[]), ok)) == {
        "scopes/members:checks", "checks/frauen", "checks/masters"}


def test_quelle_liest_nur_auf_wunsch_und_nur_das_jahr():
    assert "dateOfBirth" not in ev_query() and "integrationLsbGender" not in ev_query(True, True)
    q = ev_query(traits=True)
    assert "privateEmail,dateOfBirth}" in q and q.startswith("{id,integrationLsbGender,integrationDosbGender,joinDate")
    m = {"id": 1, "contactDetails": {"firstName": "Erika", "familyName": "Beispiel", "dateOfBirth": "1984-05-17"},
         "integrationLsbGender": "", "integrationDosbGender": "w"}
    rec = easyverein_record(m, date(2026, 12, 1))
    assert rec.traits == (1984, "w") and "1984" not in repr(rec)
    assert [traits(*x) for x in (("17.05.1984", "Weiblich"), ("1984", ""), ("", "divers"), ("unklar", "?"),
                                 (None, None), ("0001-01-01", None))] == [
        (1984, "w"), (1984, None), (None, "d"), None, None, None]
    assert rec.birthday == {"day": 17, "month": 5, "year": 1984, "day_month_only": True}
    assert "dateOfBirth" in ev_query(birthday=True) and "Gender" not in ev_query(birthday=True)
    assert [birthday(x) for x in ("1984", "31.02.1984", "0001-01-01", "3000-01-01", None)] == [None] * 5
    csv = parse_csv("externe_id;vorname;nachname;email;Geburtsdatum;Geschlecht\n"
                    "1;Erika;Beispiel;e@example.org;17.05.1984;w\n")
    assert csv.records[0].traits == (1984, "w")


def test_export_und_loeschen(owner, born):
    assert "member_trait" in lifecycle.OWN_ROWS
    with owner.connect() as c:
        got = lifecycle.build_export(c, MIA)["profil.json"]["jahrgang_geschlecht"]
    assert got == [{"jahrgang": YEAR - 39, "geschlecht": "w"}]
