"""Plugins benachrichtigen Personen und Rollen (Migration 0066): Dienst, Seite, Grenzen, Stummschalten; dazu die
Verantwortlichen eines Termins."""

import json
import time
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import integrations, notify_recipients
from clubforge.delivery import _precheck
from clubforge.ids import uuid7
from clubforge.notify import deliver, notifications
from clubforge.notify_recipients import Ctx, integration_notice, plugin_message
from clubforge.notify_rules import BY_KEY
from clubforge.plugins import notices
from clubforge.plugins.bridge import make_cursor
from clubforge.plugins.manifest import parse_manifest

from .test_integrations import one, set_modules
from .test_plugin_bridge import agree, api, code, web  # noqa: F401
from .test_plugin_preview import module
from .test_plugins_registry import (  # noqa: F401
    ADA,
    MIA,
    OLE,
    TOM,
    _clean,
    ctx,
    example,
    insert,
    restrict,
    slug,
)

SCOPES = ["identity:name", "notify:member", "notify:roles", "notify:send", "events:read", "members:read"]
NOTICES = [
    {"id": "eingereicht", "to": "role:kasse", "title": {"de": "Neuer Beleg", "en": "New receipt"}, "page": "pruefen"},
    {"id": "erinnerung", "to": "self", "title": {"de": "Beleg fehlt noch"}, "body": {"de": "Bitte nachreichen."}},
    {"id": "projekt", "to": "role:projekt", "title": {"de": "Projekt wartet"}},
]


def execute(owner, sql: str, **p) -> None:
    with owner.begin() as c:
        c.execute(text(sql), p)


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    doc = example("auslagen", slug, notices=NOTICES, scopes=SCOPES, optional_scopes=[])
    pid, aid = insert(owner, doc, SCOPES, roles=(("kasse", None, MIA), ("kasse", None, OLE)))
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    yield SimpleNamespace(id=pid, account=aid, token=raw)
    for table in ("notification_delivery", "plugin_mute", "plugin_notice", "plugin_notice_to"):
        execute(owner, f"DELETE FROM {table} WHERE plugin_id = :p", p=pid)


@pytest.fixture
def service(client, plugin):
    def call(method: str, path: str, **kw):
        return client.request(method, f"/api/v1/integration{path}", headers={"Authorization": f"Bearer {plugin.token}"},
                              **kw)

    return call


@pytest.fixture
def person(owner, api, plugin):  # noqa: F811
    """Kennung einer Person, die zugestimmt hat"""
    def make(member) -> str:
        agree(api, "identity", member=member)
        with owner.begin() as c:
            return str(c.execute(text("SELECT cf_plugin_subject(:p, :m, false)"),
                                 {"p": plugin.id, "m": member}).scalar())

    return make


def events(owner, plugin) -> list:
    with owner.connect() as c:
        return c.execute(text("""SELECT id, aggregate_id, actor_id, payload FROM domain_event
                                 WHERE type = 'PluginNotice' AND aggregate_id = :p ORDER BY seq"""),
                         {"p": plugin.id}).all()


def notes(owner, ev) -> dict[UUID, notify_recipients.Notice]:
    """Was der Consumer daraus macht, ohne Spur"""
    with owner.connect() as c, c.begin() as tx:
        out = {n.member_id: n for n in plugin_message(Ctx(c, ev, datetime.now(UTC)))}
        tx.rollback()
        return out


def event(plugin, member=None, **payload) -> SimpleNamespace:
    return SimpleNamespace(id=uuid7(), aggregate_id=plugin.id, actor_id=member,
                           payload={"name": {"de": "Auslagen"}, "title": "Probe", **payload})


# ---------------------------------------------------------------- Manifest


@pytest.mark.parametrize("change, path", [
    ({"notices": [{**NOTICES[0], "to": "role:club_admin"}]}, "/notices/0/to"),
    ({"notices": [{**NOTICES[0], "to": "role:fehlt"}]}, "/notices/0/to"),
    ({"notices": [{**NOTICES[0], "page": "fehlt"}]}, "/notices/0/page"),
    ({"notices": [NOTICES[0]], "scopes": ["notify:member"]}, "/notices/0/to"),
    ({"notices": [], "service": None, "webhooks": []}, "/scopes/"),
    ({"notices": [NOTICES[1], NOTICES[1]]}, "/notices"),
])
def test_manifest_prueft_vorlagen(slug, change, path):  # noqa: F811
    doc = example("auslagen", slug, notices=NOTICES, scopes=SCOPES, optional_scopes=[])
    assert len(parse_manifest(json.dumps(doc).encode()).notices) == 3
    doc = {k: v for k, v in {**doc, **change}.items() if v is not None}
    with pytest.raises(Exception) as e:
        parse_manifest(json.dumps(doc).encode())
    assert path in json.dumps(e.value.body() if hasattr(e.value, "body") else str(e.value))


def test_vorlage_genuegt_ohne_dienst(slug):  # noqa: F811
    doc = example("auslagen", slug, notices=NOTICES, scopes=["notify:member", "notify:roles"], optional_scopes=[],
                  webhooks=[])
    del doc["service"], doc["settings"]
    assert parse_manifest(json.dumps(doc).encode()).service is None


# ---------------------------------------------------------------- Dienst


def test_dienst_an_eine_person_bis_zur_glocke(owner, plugin, service, person):
    title = f"Beleg {uuid7()} erstattet"
    r = service("POST", "/notify", json={"title": title, "url": "/kalender",
                                         "to": {"persons": [person(MIA)]}})
    assert r.status_code == 202, r.text
    for _ in range(40):
        with owner.connect() as c:
            rows = c.execute(text("""SELECT member_id, title, target_url FROM notification
                                     WHERE type = 'plugin_message' AND title LIKE '%' || :t"""), {"t": title}).all()
        if rows:
            break
        time.sleep(0.5)
    assert [(r.member_id, r.title, r.target_url) for r in rows] == [(MIA, f"Auslagen: {title}", "/kalender")]
    execute(owner, "DELETE FROM notification WHERE type = 'plugin_message' AND title LIKE '%' || :t", t=title)
    assert one(owner, "SELECT count(*) AS n FROM plugin_notice_to WHERE plugin_id = :p AND member_id = :m",
               p=plugin.id, m=MIA).n == 1
    log = one(owner, "SELECT after FROM audit_log WHERE action = 'integration.notify_to' AND target_id = :a",
              a=plugin.account).after
    assert log["to"] == "1 Personen" and str(MIA) not in json.dumps(log)


def test_dienst_nur_an_personen_mit_zustimmung(owner, api, plugin, service, person):  # noqa: F811
    mia, ole = person(MIA), person(OLE)

    def send(*persons, title="Probe"):
        return service("POST", "/notify", json={"title": title, "to": {"persons": list(persons)}})

    assert code(send(mia, str(uuid7()))) == (422, "unknown_person")
    assert api("DELETE", "/consent", OLE).status_code < 300
    # widerrufen klingt wie nie gesehen, und niemand bekommt etwas
    assert code(send(mia, ole)) == (422, "unknown_person")
    restrict(owner, plugin.id, OLE)
    assert code(send(mia)) == (422, "unknown_person")  # keine Freigabe mehr
    assert events(owner, plugin) == []


def test_dienst_an_eine_rolle(owner, plugin, service):
    r = service("POST", "/notify", json={"title": "Bitte prüfen", "to": {"role": "kasse"}})
    assert r.status_code == 202 and set(r.json()) == {"id"}  # weder wer noch wie viele
    ev = events(owner, plugin)[0]
    assert set(notes(owner, ev)) == {MIA, OLE}
    again = service("POST", "/notify", json={"title": "Bitte prüfen", "to": {"role": "kasse"}})
    assert again.status_code == 200 and again.json() == {"id": r.json()["id"], "duplicate": True}
    assert len(events(owner, plugin)) == 1
    assert code(service("POST", "/notify", json={"title": "x", "to": {"role": "projekt"}})) == (422, "empty_role")
    for role in ("fehlt", "club_admin"):
        assert code(service("POST", "/notify", json={"title": "x", "to": {"role": role}})) == (422, "invalid_role")


@pytest.mark.parametrize("body", [
    {}, {"to": {}}, {"to": {"role": "kasse", "persons": [str(uuid7())]}}, {"to": {"role": "kasse"}, "audience": "club"},
    {"to": {"persons": []}}, {"to": {"persons": [str(uuid7())] * (notices.MAX_PERSONS + 1)}},
    {"to": {"role": "kasse"}, "url": "/.//example.org"}, {"to": {"role": "kasse"}, "url": "/api/v1/me"},
    {"to": {"role": "kasse"}, "url": "/Plugins/x"}, {"to": {"role": "kasse"}, "url": "//example.org"},
])
def test_dienst_ungueltige_anfragen(service, body):
    assert service("POST", "/notify", json={"title": "x", **body}).status_code == 422


def test_dienst_braucht_das_passende_recht(owner, plugin, service):
    execute(owner, "UPDATE service_account SET scopes = ARRAY['notify:member'] WHERE id = :a", a=plugin.account)
    assert code(service("POST", "/notify", json={"title": "x", "to": {"role": "kasse"}})) == (403, "missing_scope")
    assert code(service("POST", "/notify", json={"title": "x", "audience": "club"})) == (403, "missing_scope")
    # nur `notify:member` genügt für Personen: Es scheitert erst an der Kennung
    assert code(service("POST", "/notify", json={"title": "x", "to": {"persons": [str(uuid7())]}})) == (
        422, "unknown_person")


def test_dienst_grenzen(owner, plugin, service, person):
    for i in range(notices.ROLE_PER_HOUR):
        assert service("POST", "/notify", json={"title": f"Rolle {i}", "to": {"role": "kasse"}}).status_code == 202
    r = service("POST", "/notify", json={"title": "Rolle x", "to": {"role": "kasse"}})
    assert code(r) == (429, "notify_limit") and 0 < int(r.headers["retry-after"]) <= 3601
    mia = person(MIA)
    execute(owner, """INSERT INTO plugin_notice (id, plugin_id, target, digest, recipients)
                      VALUES (:i, :p, 'person', 'x', :n)""", i=uuid7(), p=plugin.id, n=notices.PERSONS_PER_HOUR - 1)
    assert service("POST", "/notify", json={"title": "P1", "to": {"persons": [mia]}}).status_code == 202
    assert code(service("POST", "/notify", json={"title": "P2", "to": {"persons": [mia]}})) == (429, "notify_limit")


# ---------------------------------------------------------------- Seite


def test_seite_an_eine_rolle(owner, api, plugin, slug):  # noqa: F811
    """Ohne Zustimmung: Die Seite nennt niemanden und erfährt nichts. Wer sie benutzt, bekommt selbst nichts."""
    r = api("POST", "/notify", json={"notice": "eingereicht", "target": "b-17"})
    assert r.status_code == 200 and r.json() == {}
    ev = events(owner, plugin)[0]
    got = notes(owner, ev)
    assert set(got) == {OLE}
    assert (got[OLE].title, got[OLE].url) == ("Auslagen: Neuer Beleg", f"/erweiterung/{slug}/pruefen?ziel=b-17")
    assert api("POST", "/notify", json={"notice": "eingereicht", "target": "b-17"}).status_code == 200
    assert len(events(owner, plugin)) == 1  # Wiederholung
    assert api("POST", "/notify", json={"notice": "eingereicht", "target": "b-18"}).status_code == 200
    assert len(events(owner, plugin)) == 2


def test_seite_an_sich_selbst(owner, api, plugin):  # noqa: F811
    assert api("POST", "/notify", json={"notice": "erinnerung"}).status_code == 200
    got = notes(owner, events(owner, plugin)[0])
    assert set(got) == {MIA} and got[MIA].body == "Bitte nachreichen."


def test_verteiler_laesst_die_person_selbst_zu(owner, plugin):
    """Der ganze Weg: Sonst streicht der Verteiler, wer ein Ereignis auslöst. An eine Rolle bleibt es dabei."""
    def bell(**payload) -> set:
        ev = event(plugin, MIA, **payload)
        ev.type, ev.aggregate_type = "PluginNotice", "plugin"
        with owner.connect() as c, c.begin() as tx:
            notifications(c, ev)
            out = c.execute(text("""SELECT member_id FROM notification WHERE type = 'plugin_message'
                                      AND target_url = :u"""), {"u": payload["url"]}).scalars().all()
            tx.rollback()
        return set(out)

    assert bell(to="self", members=[str(MIA)], url=f"/x/{uuid7()}") == {MIA}
    assert bell(role="kasse", url=f"/x/{uuid7()}") == {OLE}


def test_seite_nur_vorlagen(api, plugin):  # noqa: F811
    assert code(api("POST", "/notify", json={"notice": "fehlt"})) == (404, "notice_not_found")
    assert code(api("POST", "/notify", json={"notice": "erinnerung", "target": "x"})) == (422, "invalid_target")
    assert code(api("POST", "/notify", json={"notice": "projekt"})) == (422, "empty_role")
    for extra in ({"title": "Eigener Text"}, {"target": "a b"}, {"to": "role:kasse"}):
        assert api("POST", "/notify", json={"notice": "eingereicht", **extra}).status_code == 422


def test_seite_ohne_erteiltes_recht(owner, api, plugin):  # noqa: F811
    execute(owner, "UPDATE plugin SET scopes = ARRAY['notify:member'] WHERE id = :p", p=plugin.id)
    assert code(api("POST", "/notify", json={"notice": "eingereicht"})) == (403, "missing_scope")


def test_seite_grenzen_je_person(api, plugin):  # noqa: F811
    for i in range(notices.PAGE_PER_HOUR):
        assert api("POST", "/notify", json={"notice": "eingereicht", "target": f"b{i}"}).status_code == 200
    r = api("POST", "/notify", json={"notice": "erinnerung"})
    assert code(r) == (429, "notify_limit") and int(r.headers["retry-after"]) > 0
    assert api("POST", "/notify", OLE, json={"notice": "erinnerung"}).status_code == 200  # zählt je Person


def test_seite_mit_schreibsperre(owner, api, plugin):  # noqa: F811
    sid = uuid7()
    execute(owner, """INSERT INTO member_sanction (id, member_id, kind, until, reason, created_by)
                      VALUES (:i, :m, 'mute', now() + interval '1 hour', 'Probe', :a)""", i=sid, m=MIA, a=ADA)
    try:
        r = api("POST", "/notify", json={"notice": "eingereicht"})
        assert code(r) == (403, "forbidden") and "sperr" not in r.text.lower()
        assert api("POST", "/notify", json={"notice": "erinnerung"}).status_code == 200
    finally:
        execute(owner, "DELETE FROM member_sanction WHERE id = :i", i=sid)


def test_nachbau_wie_die_api(api, plugin, slug, tmp_path):  # noqa: F811
    """`plugin.py serve` antwortet auf `notify.send` wie der Server: dieselben Codes in derselben Reihenfolge"""
    tool, nachbau = module("plugin"), module("plugin_serve")
    doc = example("auslagen", slug, notices=NOTICES, scopes=SCOPES, optional_scopes=[])
    (tmp_path / tool.FILENAME).write_text(json.dumps(doc), encoding="utf-8")
    nachbau.PEOPLE = {k: {"name": k, "admin": k == "ada", "groups": set(), "leads": set()}
                      for k in ("mia", "ole", "ada")}
    club = nachbau.Club(tmp_path, tool)
    club.roles = {"mia": {"kasse"}, "ole": {"kasse"}, "ada": set()}
    table = {(p["status"], p["problem"]): p["code"] for p in club.bridge["problems"]}
    calls = [{"notice": "fehlt"}, {"notice": "erinnerung", "target": "x"}, {"notice": "projekt"},
             *[{"notice": "eingereicht", "target": f"b{i}"} for i in (1, 1, 2, 3)],
             *[{"notice": n} for n in ("erinnerung", "eingereicht", "erinnerung")],
             {"notice": "eingereicht", "target": "b9"}, {"notice": "eingereicht", "target": "b1"}]
    seen = set()
    for who, member in (("mia", MIA), ("ada", ADA)):
        for p in calls:
            r = api("POST", "/notify", member, json=p)
            there = "ok" if r.status_code == 200 else table[code(r)]
            try:
                club.call(who, "notify.send", p, "http://127.0.0.1:1")
                here = "ok"
            except nachbau.Fail as e:
                here = e.code
                if here == "rejected":
                    assert e.details["problem"] == r.json()["code"]
            assert here == there, (who, p, r.text)
            seen.add(here)
    assert seen == {"ok", "not_found", "rejected", "rate_limited"}


# ---------------------------------------------------------------- Empfänger


def test_stummgeschaltet_gilt_fuer_alles_vom_plugin(client, web, owner, api, plugin, slug):  # noqa: F811
    assert api("PUT", "/mute", json={"muted": True}).json() == {"muted": True}
    assert api("PUT", "/mute", json={"muted": True}).status_code == 200
    mine = next(p for p in client.get("/api/v1/me/plugins", headers=web(MIA)).json() if p["slug"] == slug)
    assert mine["muted"] and mine["notifies"]
    assert set(notes(owner, event(plugin, role="kasse"))) == {OLE}
    club = SimpleNamespace(aggregate_id=plugin.account, payload={"audience": "club", "rudel_ids": [], "name": "x",
                                                                 "title": "Probe"})
    with owner.connect() as c:
        got = {n.member_id for n in integration_notice(Ctx(c, club, datetime.now(UTC)))}
    assert MIA not in got and OLE in got
    assert api("PUT", "/mute", json={"muted": False}).status_code == 200
    assert set(notes(owner, event(plugin, role="kasse"))) == {MIA, OLE}


def test_stummschalten_sieht_nur_die_person(ctx, api, plugin):  # noqa: F811
    api("PUT", "/mute", json={"muted": True})
    count = "SELECT count(*) FROM plugin_mute"
    assert ctx({"app.member_id": str(MIA)}).execute(text(count)).scalar() == 1
    assert ctx({"app.member_id": str(ADA)}).execute(text(count)).scalar() == 0
    assert ctx({"app.integration_id": str(plugin.account)}).execute(text(count)).scalar() == 0


def test_empfaenger_filter(owner, api, plugin):  # noqa: F811
    assert set(notes(owner, event(plugin, to="person", members=[str(MIA)]))) == set()  # ohne Zustimmung
    agree(api, "identity")
    assert set(notes(owner, event(plugin, to="person", members=[str(MIA)]))) == {MIA}
    block = uuid7()
    execute(owner, "DELETE FROM member_block WHERE member_id = :o AND blocked_member_id = :m", o=OLE, m=MIA)
    execute(owner, "INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :o, :m)",
            i=block, o=OLE, m=MIA)
    try:
        assert set(notes(owner, event(plugin, ADA, role="kasse"))) == {MIA, OLE}
        assert set(notes(owner, event(plugin, MIA, role="kasse"))) == set()  # Ole hat Mia blockiert, Mia löst aus
    finally:
        execute(owner, "DELETE FROM member_block WHERE id = :i", i=block)
    restrict(owner, plugin.id, OLE)
    assert set(notes(owner, event(plugin, role="kasse"))) == {OLE}
    execute(owner, "UPDATE plugin SET status = 'disabled' WHERE id = :p", p=plugin.id)
    assert notes(owner, event(plugin, role="kasse")) == {}


def test_grenze_je_person_am_tag(owner, plugin):
    for _ in range(notify_recipients.PLUGIN_PER_PERSON):
        execute(owner, "INSERT INTO plugin_notice_to (event_id, member_id, plugin_id) VALUES (:e, :m, :p)",
                e=uuid7(), m=MIA, p=plugin.id)
    assert set(notes(owner, event(plugin, role="kasse"))) == {OLE}
    assert set(notes(owner, event(plugin, ADA, role="kasse"))) == {MIA, OLE}  # die Seite zählt für sich


def test_eine_person_nimmt_der_rolle_nicht_alle_meldungen(owner, plugin):
    for _ in range(notify_recipients.PLUGIN_PER_SENDER):
        n = uuid7()
        execute(owner, """INSERT INTO plugin_notice (id, plugin_id, member_id, target, digest, recipients)
                          VALUES (:n, :p, :a, 'role:kasse', :d, 1)""", n=n, p=plugin.id, a=ADA, d=str(n))
        execute(owner, """INSERT INTO plugin_notice_to (event_id, member_id, plugin_id, notice_id)
                          VALUES (:e, :m, :p, :n)""", e=uuid7(), m=MIA, p=plugin.id, n=n)
    assert set(notes(owner, event(plugin, ADA, role="kasse"))) == {OLE}
    assert set(notes(owner, event(plugin, TOM, role="kasse"))) == {MIA, OLE}
    assert set(notes(owner, event(plugin, role="kasse"))) == {MIA, OLE}


def test_versand_prueft_erneut(owner, api, plugin):  # noqa: F811
    """Ruhezeit und Wiederholung verzögern: Zustimmung, Rolle und Stummschalten gelten im Moment des Versands."""
    agree(api, "identity")
    now = datetime.now(UTC)
    with owner.connect() as c, c.begin() as tx:
        found = [*plugin_message(Ctx(c, event(plugin, to="person", members=[str(MIA)]), now)),
                 *(n for n in plugin_message(Ctx(c, event(plugin, role="kasse"), now)) if n.member_id == OLE)]
        c.execute(text("""INSERT INTO notification_pref (id, member_id, event_type, push)
                          SELECT gen_random_uuid(), m, 'plugin_message', true FROM unnest(CAST(:m AS uuid[])) m
                          ON CONFLICT (member_id, event_type) DO UPDATE SET push = true"""), {"m": [MIA, OLE]})
        deliver(c, uuid7(), BY_KEY["plugin_message"], found, now, None)

        def reasons() -> dict:
            rows = c.execute(text("SELECT * FROM notification_delivery WHERE plugin_id = :p AND channel = 'push'"),
                             {"p": plugin.id}).all()
            return {d.member_id: _precheck(c, d, now) for d in rows}

        assert reasons() == {MIA: None, OLE: None}
        c.execute(text("DELETE FROM plugin_consent WHERE plugin_id = :p"), {"p": plugin.id})
        assert reasons() == {MIA: "plugin_access", OLE: None}
        c.execute(text("DELETE FROM plugin_role WHERE plugin_id = :p AND member_id = :m"), {"p": plugin.id, "m": OLE})
        assert reasons() == {MIA: "plugin_access", OLE: "plugin_access"}
        c.execute(text("INSERT INTO plugin_mute (plugin_id, member_id) VALUES (:p, :m)"), {"p": plugin.id, "m": OLE})
        assert reasons()[OLE] == "plugin_muted"
        tx.rollback()


def test_protokoll_nur_vom_eigenen_plugin(owner, ctx, plugin):  # noqa: F811
    execute(owner, """INSERT INTO plugin_notice (id, plugin_id, target, digest, recipients)
                      VALUES (:i, :p, 'person', 'x', 1)""", i=uuid7(), p=plugin.id)
    count = "SELECT count(*) FROM cf_plugin_notices(:p)"
    assert ctx({"app.integration_id": str(plugin.account)}).execute(text(count), {"p": plugin.id}).scalar() == 1
    assert ctx({"app.integration_id": str(uuid7())}).execute(text(count), {"p": plugin.id}).scalar() == 0
    assert ctx({"app.member_id": str(MIA)}).execute(text(count), {"p": plugin.id}).scalar() == 0  # ohne Plugin-Seite
    c = ctx({"app.member_id": str(ADA)})
    with pytest.raises(Exception, match="permission denied"):
        c.execute(text("SELECT * FROM plugin_notice"))


# ---------------------------------------------------------------- Verantwortliche


@pytest.fixture
def termin(owner):
    """Ein öffentlicher Einzeltermin; Mia verantwortet ihn, Ole seine Reihe"""
    row = one(owner, """SELECT o.id, o.event_id, o.start_at FROM occurrence o JOIN event e ON e.id = o.event_id
                        WHERE o.aud_club AND o.start_at > now() ORDER BY o.start_at LIMIT 1""")
    with owner.begin() as c:
        old = (c.execute(text("SELECT id, member_id FROM event_responsible WHERE event_id = :e"),
                         {"e": row.event_id}).all(),
               c.execute(text("SELECT id, member_id FROM occurrence_responsible WHERE occurrence_id = :o"),
                         {"o": row.id}).all())
    put(owner, row, [(uuid7(), OLE)], [(uuid7(), MIA)])
    yield row
    put(owner, row, *old)


def put(owner, row, series, single) -> None:
    with owner.begin() as c:
        c.execute(text("DELETE FROM event_responsible WHERE event_id = :e"), {"e": row.event_id})
        c.execute(text("DELETE FROM occurrence_responsible WHERE occurrence_id = :o"), {"o": row.id})
        for i, m in series:
            c.execute(text("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": i, "e": row.event_id, "m": m})
        for i, m in single:
            c.execute(text("INSERT INTO occurrence_responsible (id, occurrence_id, member_id) VALUES (:i, :o, :m)"),
                      {"i": i, "o": row.id, "m": m})


def found(r, row) -> dict:
    assert r.status_code == 200, r.text
    return next(o for o in r.json()["occurrences"] if o["id"] == str(row.id))


def span(row) -> dict:
    return {"from": row.start_at.isoformat(), "to": row.start_at.replace(year=row.start_at.year + 1).isoformat()}


def test_dienst_liest_verantwortliche(owner, plugin, service, person, termin):
    mia = person(MIA)
    who = {x["id"]: x["person"] for x in found(service("GET", "/events", params=span(termin)), termin)["responsibles"]}
    assert who == {str(MIA): mia, str(OLE): None}  # die Kennung nur mit Zustimmung
    execute(owner, "UPDATE service_account SET scopes = array_remove(scopes, 'members:read') WHERE id = :a",
            a=plugin.account)
    assert found(service("GET", "/events", params=span(termin)), termin)["responsibles"] is None


def test_seite_liest_verantwortliche_auf_wunsch(api, plugin, person, termin):  # noqa: F811
    q = span(termin)
    assert "responsibles" not in found(api("GET", "/events", OLE, params=q), termin)
    assert code(api("GET", "/events", OLE, params={**q, "responsibles": True})) == (403, "consent_required")
    mia = person(MIA)
    person(ADA)
    got = found(api("GET", "/events", ADA, params={**q, "responsibles": True}), termin)["responsibles"]
    assert sorted(x["person"] or "" for x in got) == ["", mia]
    assert all(set(x) == {"person", "display_name"} for x in got)


# ---------------------------------------------------------------- Zu- und Absagen


@pytest.fixture
def zusagen(owner, api, plugin, person, termin):  # noqa: F811
    """Mia und Ole haben zum Termin geantwortet; Mia ist in der freigegebenen Gruppe und hat allem zugestimmt"""
    group = one(owner, """SELECT rm.rudel_id FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
                          WHERE rm.member_id = :m AND r.visibility <> 'private' AND r.archived_at IS NULL
                            AND r.kind <> 'all_members' LIMIT 1""", m=MIA).rudel_id
    scopes = [*SCOPES, "commitments:read"]
    with owner.begin() as c:
        c.execute(text("INSERT INTO plugin_group VALUES (:p, :g)"), {"p": plugin.id, "g": group})
        c.execute(text("""UPDATE plugin_version SET manifest = jsonb_set(manifest, '{scopes}', CAST(:s AS jsonb))
                          WHERE plugin_id = :p"""), {"p": plugin.id, "s": json.dumps(scopes)})
        c.execute(text("UPDATE plugin SET scopes = :s, scopes_ever = :s WHERE id = :p"), {"p": plugin.id, "s": scopes})
        c.execute(text("UPDATE service_account SET scopes = :s WHERE id = :a"), {"a": plugin.account, "s": scopes})
        old = c.execute(text("SELECT * FROM commitment WHERE occurrence_id = :o AND member_id = ANY (:m)"),
                        {"o": termin.id, "m": [MIA, OLE]}).mappings().all()
        c.execute(text("DELETE FROM commitment WHERE occurrence_id = :o AND member_id = ANY (:m)"),
                  {"o": termin.id, "m": [MIA, OLE]})
        for m in (MIA, OLE):
            c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, comment, set_by)
                              VALUES (:i, :o, :m, 'declined', 'Vertraulich', :m)"""),
                      {"i": uuid7(), "o": termin.id, "m": m})
    mia, ole = person(MIA), person(OLE)
    agree(api, "commitments:read")
    yield SimpleNamespace(mia=mia, ole=ole, group=group)
    with owner.begin() as c:
        c.execute(text("DELETE FROM commitment WHERE occurrence_id = :o AND member_id = ANY (:m)"),
                  {"o": termin.id, "m": [MIA, OLE]})
        for r in old:
            cols = ("id", "occurrence_id", "member_id", "status", "waitlist_pos", "comment", "set_by", "created_at",
                    "updated_at")
            c.execute(text(f"INSERT INTO commitment ({', '.join(cols)}) VALUES ({', '.join(':' + k for k in cols)})"),
                      {k: r[k] for k in cols})


def who(service, termin, **q) -> tuple[list, bool]:
    r = service("GET", "/commitments", params={"from": termin.start_at.isoformat(), **q})
    assert r.status_code == 200, r.text
    assert "Vertraulich" not in r.text and str(MIA) not in r.text
    d = r.json()
    return ([(x["person"], x["status"]) for x in d["commitments"] if x["occurrence_id"] == str(termin.id)],
            str(termin.id) in d["restricted"])


def test_dienst_liest_zusagen_nur_mit_zustimmung(owner, api, plugin, service, zusagen, termin):  # noqa: F811
    seen = ([(zusagen.mia, "declined")], False)
    assert who(service, termin) == seen == who(service, termin, occurrence_id=str(termin.id))
    assert who(service, termin, occurrence_id=str(uuid7())) == ([], False)
    mine = one(owner, "SELECT id, :s AS start_at FROM commitment WHERE occurrence_id = :o AND member_id = :m",
               o=termin.id, m=MIA, s=termin.start_at)
    assert who(service, termin, cursor=make_cursor(mine.start_at, mine.id)) == ([], False), "nach der letzten Zeile"
    log = "SELECT count(*) AS n FROM audit_log WHERE action = 'integration.commitments_read' AND target_id = :a"
    assert one(owner, log, a=plugin.account).n == 1  # höchstens einmal je Stunde
    agree(api, "commitments:read", member=OLE)
    both = {x[0] for x in who(service, termin)[0]}
    in_group = one(owner, "SELECT count(*) AS n FROM rudel_membership WHERE rudel_id = :g AND member_id = :m",
                   g=zusagen.group, m=OLE).n
    assert both == ({zusagen.mia, zusagen.ole} if in_group else {zusagen.mia})
    assert api("DELETE", "/consent", params={"scope": "commitments:read"}).status_code < 300
    assert zusagen.mia not in {x[0] for x in who(service, termin)[0]}


@pytest.mark.parametrize("sql", [
    "DELETE FROM plugin_group WHERE plugin_id = :p",
    "UPDATE plugin_consent SET background = false WHERE plugin_id = :p AND scope = 'commitments:read'",
    "UPDATE plugin_consent SET expires_at = now() - interval '1 day' WHERE plugin_id = :p AND background",
    "DELETE FROM access_grant WHERE plugin_id = :p",
])
def test_zusagen_enden_mit_jeder_voraussetzung(owner, plugin, service, zusagen, termin, sql):
    assert who(service, termin)[0]
    execute(owner, sql, p=plugin.id)
    assert who(service, termin) == ([], False)


def test_anwesenheit_braucht_eigene_zustimmung(owner, api, plugin, service, zusagen, termin):  # noqa: F811
    scopes = [*SCOPES, "commitments:read", "attendance:read"]
    before = one(owner, "SELECT coalesce((SELECT value FROM club_setting WHERE key = 'modules'), '{}') AS v").v
    rows = [{"i": uuid7(), "o": termin.id, "m": m, "p": m == MIA} for m in (MIA, OLE)]
    with owner.begin() as c:
        c.execute(text("""UPDATE plugin_version SET manifest = jsonb_set(manifest, '{scopes}', CAST(:s AS jsonb))
                          WHERE plugin_id = :p"""), {"p": plugin.id, "s": json.dumps(scopes)})
        c.execute(text("UPDATE plugin SET scopes = :s, scopes_ever = :s WHERE id = :p"), {"p": plugin.id, "s": scopes})
        c.execute(text("UPDATE service_account SET scopes = :s WHERE id = :a"), {"a": plugin.account, "s": scopes})
        c.execute(text("""INSERT INTO attendance (id, occurrence_id, member_id, present, set_by, marked_at)
                          VALUES (:i, :o, :m, :p, :m, now())"""), rows)

    def read() -> list:
        r = service("GET", "/attendance", params={"from": termin.start_at.isoformat(), "occurrence_id": str(termin.id)})
        assert r.status_code == 200, r.text
        assert str(MIA) not in r.text
        return [(x["person"], x["present"]) for x in r.json()["attendance"]]

    try:
        set_modules(owner, {**before, "attendance": False})
        assert code(service("GET", "/attendance")) == (403, "module_disabled")
        set_modules(owner, {**before, "attendance": True})
        assert read() == [], "die Zustimmung zu den Zusagen reicht nicht"
        agree(api, "attendance:read")
        assert read() == [(zusagen.mia, True)]
        execute(owner, "UPDATE event SET participants_visibility = 'responsible' WHERE id = :e", e=termin.event_id)
        assert read() == []
        execute(owner, "UPDATE event SET participants_visibility = 'all' WHERE id = :e", e=termin.event_id)
        assert read()
        assert api("DELETE", "/consent", params={"scope": "attendance:read"}).status_code < 300
        assert read() == [] and who(service, termin)[0], "die andere Zustimmung bleibt"
    finally:
        set_modules(owner, before)
        execute(owner, "DELETE FROM attendance WHERE occurrence_id = :o", o=termin.id)


def test_eingeschraenkte_teilnehmerliste_nur_als_termin(owner, service, zusagen, termin):
    before = one(owner, "SELECT participants_visibility AS v FROM event WHERE id = :e", e=termin.event_id).v
    execute(owner, "UPDATE event SET participants_visibility = 'responsible' WHERE id = :e", e=termin.event_id)
    try:
        assert who(service, termin) == ([], True)
    finally:
        execute(owner, "UPDATE event SET participants_visibility = :v WHERE id = :e", e=termin.event_id, v=before)
    assert who(service, termin)[0]


def test_private_gruppe_nur_als_termin_oder_gar_nicht(owner, service, zusagen, termin):
    """Auch an eine private Gruppe: Die Antwort verriete, wer dort ist. Nur an sie: Es gibt ihn nicht."""
    before = one(owner, "SELECT visibility AS v FROM event WHERE id = :e", e=termin.event_id).v
    links = {"e": termin.event_id}
    with owner.begin() as c:
        old = c.execute(text("SELECT id, rudel_id FROM event_rudel WHERE event_id = :e"), links).all()
        c.execute(text("""INSERT INTO event_rudel (id, event_id, rudel_id)
                          SELECT gen_random_uuid(), :e, id FROM rudel WHERE visibility = 'private' LIMIT 1"""), links)
    try:
        assert who(service, termin) == ([], True)
        execute(owner, "UPDATE event SET visibility = 'rudel' WHERE id = :e", **links)
        execute(owner, """DELETE FROM event_rudel er USING rudel r
                          WHERE r.id = er.rudel_id AND r.visibility <> 'private' AND er.event_id = :e""", **links)
        assert who(service, termin) == ([], False)
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET visibility = :v WHERE id = :e"), {**links, "v": before})
            c.execute(text("DELETE FROM event_rudel WHERE event_id = :e"), links)
            for r in old:
                c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                          {**links, "i": r.id, "r": r.rudel_id})
    assert who(service, termin)[0]


def test_zusagen_brauchen_recht_und_zeitraum(owner, plugin, service, zusagen, termin):
    start = termin.start_at.isoformat()
    far = termin.start_at.replace(year=termin.start_at.year + 1).isoformat()
    assert code(service("GET", "/commitments", params={"from": start, "to": far})) == (422, "invalid_query")
    assert code(service("GET", "/commitments", params={"cursor": "x"})) == (422, "invalid_query")
    execute(owner, "UPDATE service_account SET scopes = array_remove(scopes, 'commitments:read') WHERE id = :a",
            a=plugin.account)
    assert code(service("GET", "/commitments")) == (403, "missing_scope")


# ---------------------------------------------------------------- Termine des ganzen Vereins (`events:read:club`)


def test_seite_liest_termine_fremder_gruppen(owner, api, slug):  # noqa: F811
    club = ["events:read", "events:read:club"]
    pid, _ = insert(owner, example("auslagen", slug, scopes=club, optional_scopes=[], webhooks=[]), club)
    params = {"from": "2020-01-01T00:00:00Z", "to": "2021-01-01T00:00:00Z"}
    made = {v: (uuid7(), uuid7(), uuid7()) for v in ("open", "private")}  # Gruppe, Termin, Einzeltermin

    def seen(member, **q) -> set[str]:
        r = api("GET", "/events", member, params={**params, **q})
        assert r.status_code == 200, r.text
        return {o["id"] for o in r.json()["occurrences"]}

    try:
        with owner.begin() as c:
            for v, (g, e, o) in made.items():
                p = {"g": g, "e": e, "o": o, "v": v, "s": f"probe-{g}", "m": ADA}
                c.execute(text("INSERT INTO rudel (id, slug, name, visibility) VALUES (:g, :s, :s, :v)"), p)
                c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                                  VALUES (:e, 'Probe', '2020-05-01 10:00', 60, 'rudel', :m)"""), p)
                c.execute(text("""INSERT INTO event_rudel (id, event_id, rudel_id)
                                  VALUES (gen_random_uuid(), :e, :g)"""), p)
                c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                                  VALUES (:o, :e, '2020-05-01', '2020-05-01T08:00Z', '2020-05-01T09:00Z')"""), p)
        offen, privat = str(made["open"][2]), str(made["private"][2])
        # Für alle freigegeben: Sonst sähe jedes Mitglied fremde Gruppen
        assert code(api("GET", "/events", OLE, params={**params, "club": True})) == (403, "open_to_everyone")
        with owner.begin() as c:
            c.execute(text("""UPDATE access_grant SET subject_type = 'rudel', rudel_id = r.id FROM rudel r
                              WHERE plugin_id = :p AND r.kind = 'all_members'"""), {"p": pid})
        assert code(api("GET", "/events", OLE, params={**params, "club": True})) == (403, "open_to_everyone")
        restrict(owner, pid, OLE)
        assert offen not in seen(OLE)  # nur auf Wunsch der Seite
        got = seen(OLE, club=True)
        assert offen in got and privat not in got
        # Wer das Plugin nicht nutzen darf, kommt gar nicht so weit
        assert api("GET", "/events", MIA, params={**params, "club": True}).status_code in (403, 404)
        execute(owner, "UPDATE plugin SET scopes = array_remove(scopes, 'events:read:club') WHERE id = :p", p=pid)
        assert code(api("GET", "/events", OLE, params={**params, "club": True})) == (403, "missing_scope")
    finally:
        with owner.begin() as c:
            for g, e, _ in made.values():
                for table in ("occurrence", "event_rudel"):
                    c.execute(text(f"DELETE FROM {table} WHERE event_id = :e"), {"e": e})
                c.execute(text("DELETE FROM event WHERE id = :e"), {"e": e})
                c.execute(text("DELETE FROM rudel WHERE id = :g"), {"g": g})
