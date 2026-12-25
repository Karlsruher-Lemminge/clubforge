"""Was eine Plugin-Seite ohne Zustimmung über „meine“ Datensätze erfährt (nichts), dazu Grenzen, gleichzeitige Zugriffe
und Karten an nicht freigegebenen Gruppen (Schnittstellen § 4)."""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import db, integrations, lifecycle
from clubforge.authz import Dataset, Visibility
from clubforge.errors import Problem
from clubforge.ids import uuid7
from clubforge.plugins import records, registry
from clubforge.plugins.session import PluginUser

from .conftest import token_for
from .test_integrations import api, deliveries, enqueue, go, one, receiver, stored_event  # noqa: F401
from .test_plugin_records import CLUB, FORM, ME, call, command, ok, person, plugin, problem, revoke  # noqa: F401
from .test_plugin_records_db import OWNERS, as_member, coll, consent, every, manifest, some_owners  # noqa: F401
from .test_plugin_web import as_api, execute, handoff  # noqa: F401
from .test_plugins_registry import ADA, MIA, OLE, PIA, SCHWIMMEN, TOM, _clean, ctx, insert, slug  # noqa: F401
from .test_privacy import make_member

APP = {"ids": "member"}


def token(owner, aid: UUID) -> str:
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    return raw


@pytest.fixture
def pages(owner, slug):  # noqa: F811
    """Alle Wege, auf denen eine Person Eigenes erkennen könnte"""
    doc = manifest(slug, {
        "nur": coll("club", ["author", "role:kasse"], ["author", "role:kasse"]),
        "offen": coll("club", ["viewers"], ["author"]),
        "geraet": coll("club", ["viewers"], ["author"], True),
        "gruppe": coll("rudel", ["author", "editors"], ["author"]),
        "person": coll("member", ["viewers", "role:kasse"], ["plugin", "author", "role:kasse"]),
        "still": coll("club", ["role:kasse"], ["author"]),
    }, blocks=[{**FORM, "id": f"f-{c}", "collection": c} for c in ("nur", "person")])
    pid, aid = insert(owner, doc, [], roles=(("kasse", None, TOM),))
    return pid, aid


OWNER = {"gruppe": {"type": "rudel", "id": str(SCHWIMMEN)}, "person": ME}
MISSING = (403, "consent_required")


def add(client, slug, name: str, who=MIA, **kw) -> dict:  # noqa: F811
    return ok(call(client, who, "POST", slug, name, json={"owner": OWNER.get(name, CLUB), "data": {}}, **kw), 201)


# ---------------------------------------------------------------- Seite ohne Zustimmung


@pytest.mark.parametrize("via", ["bruecke", "browser"])
def test_seite_ohne_zustimmung_erkennt_nichts_eigenes(client, owner, slug, pages, via):  # noqa: F811
    """Eigene und fremde Datensätze antworten Byte für Byte gleich, auch nach Widerruf."""
    mine = {n: add(client, slug, n, params=APP)["id"] for n in ("nur", "offen", "geraet", "gruppe", "person", "still")}
    other = {n: add(client, slug, n, OLE, params=APP)["id"] for n in ("nur", "offen", "geraet", "person", "still")}
    member = one(owner, """SELECT member_id FROM rudel_membership JOIN member m ON m.id = member_id
                           WHERE rudel_id = :r AND m.status = 'active' AND member_id <> :m
                           ORDER BY 1 LIMIT 1""", r=SCHWIMMEN, m=MIA)[0]
    other["gruppe"] = add(client, slug, "gruppe", member, params=APP)["id"]
    page = MIA if via == "bruecke" else handoff(slug)

    def answers(name: str, id_: str) -> list[tuple[int, str]]:
        path = f"{name}/{id_}"
        got = [call(client, page, "GET", slug, path),
               call(client, page, "PUT", slug, path, json={"data": {"text": "z"}}),
               call(client, page, "PUT", slug, path, json={"data": {}, "version": 99}),
               call(client, page, "PUT", slug, path, json={"owner": ME, "data": {}}),
               call(client, page, "DELETE", slug, path, params={"version": 99}),
               call(client, page, "DELETE", slug, path)]
        return [(r.status_code, r.text.replace(id_, "<id>")) for r in got]

    def strip(a: list[tuple[int, str]]) -> list:
        """Zeitpunkte unterscheiden sich zwischen zwei Datensätzen immer"""
        out = []
        for code, body in a:
            doc = json.loads(body)
            out.append((code, {k: v for k, v in doc.items() if k not in ("created_at", "updated_at")}))
        return out

    def closed() -> None:
        for n in mine:
            a = strip(answers(n, mine[n]))
            assert a == strip(answers(n, other[n])), n
            assert {c for c, _ in a[1:]} <= {403, 404}, (n, a)
        for n in ("nur", "person"):  # nur über die Person selbst lesbar
            assert problem(call(client, page, "GET", slug, n)) == MISSING
            for i in (mine[n], other[n], str(uuid7())):
                assert problem(call(client, page, "GET", slug, f"{n}/{i}")) == MISSING
        for n in ("offen", "geraet"):  # für alle lesbar, ohne „meins“
            rows = ok(call(client, page, "GET", slug, n))["records"]
            assert {(r["id"], r["mine"], r["author"]) for r in rows} == {(mine[n], None, None), (other[n], None, None)}
            assert ok(call(client, page, "GET", slug, f"{n}/{mine[n]}"))["mine"] is None
        assert ok(call(client, page, "GET", slug, "gruppe")) == {"records": [], "next_cursor": None}
        for n in mine:
            assert problem(call(client, page, "GET", slug, n, params={"mine": True})) == MISSING, n
        r = call(client, page, "GET", slug, "person", params={"owner_type": "member"})
        assert problem(r) == MISSING and r.json()["missing"] == ["identity"]

    closed()
    consent(owner, pages[0], MIA)
    for n in ("nur", "offen", "geraet", "gruppe", "person"):
        assert ok(call(client, page, "GET", slug, f"{n}/{mine[n]}"))["mine"] is True, n
        assert mine[n] in [r["id"] for r in ok(call(client, page, "GET", slug, n, params={"mine": True}))["records"]], n
    assert ok(call(client, page, "GET", slug, f"offen/{other['offen']}"))["mine"] is False
    revoke(owner, pages[0], MIA)
    closed()
    # auch nach `forget_me`
    with db.tx(MIA) as c:
        records.forget_me(c, pages[0])
    closed()
    # die Bausteine der App brauchen keine Zustimmung
    for n in ("nur", "offen", "geraet", "gruppe", "person"):
        assert ok(call(client, MIA, "GET", slug, f"{n}/{mine[n]}", params=APP))["mine"] is True, n
        assert [r["id"] for r in ok(call(client, MIA, "GET", slug, n, params={**APP, "mine": True}))["records"]] == \
            [mine[n]]
    for n, i in mine.items():
        assert ok(call(client, MIA, "DELETE", slug, f"{n}/{i}", params=APP)) == {}, n


def test_seite_ohne_zustimmung_mit_rolle(client, slug, pages):  # noqa: F811
    """Die Kasse liest alles über ihre Rolle, erfährt aber nicht, welche Zeilen ihre sind oder an ihr hängen."""
    for n in ("nur", "person"):
        how = {"params": APP} if n == "person" else {}  # „an mir“ legt nur ein Baustein der App an
        own, foreign = add(client, slug, n, TOM, **how), add(client, slug, n, **how)
        assert own["mine"] is (True if how else None)  # auch die Antwort auf das Anlegen
        rows = ok(call(client, TOM, "GET", slug, n))["records"]
        assert {(r["id"], r["mine"], r["author"]) for r in rows} == {(i["id"], None, None) for i in (own, foreign)}
        # „ich selbst“ als Besitzer beim Ändern verriete, an wem er hängt
        if n == "person":
            got = [call(client, TOM, "PUT", slug, f"{n}/{r['id']}", json={"owner": ME, "data": {}}) for r in rows]
            assert {problem(g) for g in got} == {MISSING}
        for r in rows:  # über die Rolle schreibt sie weiter
            r = ok(call(client, TOM, "PUT", slug, f"{n}/{r['id']}", json={"data": {"text": "ok"}}))
            assert r["mine"] is None and ok(call(client, TOM, "DELETE", slug, f"{n}/{r['id']}")) == {}


def test_dienst_wiederholt_put_ohne_leserecht(client, owner, slug):  # noqa: F811
    """Ging die Antwort verloren, gilt dieselbe Anfrage noch einmal, auch wenn der Dienst nur schreiben darf."""
    pid, aid = insert(owner, manifest(slug, {"meldung": coll("club", ["role:kasse"], ["plugin"])}), [],
                      roles=(("kasse", None, TOM),))
    raw, rid = token(owner, aid), uuid7()

    def put(words: str):
        return api(client, raw, "PUT", f"/plugin/records/meldung/{rid}", json={"owner": CLUB, "data": {"text": words}})

    first, again = put("x"), put("x")
    assert (first.status_code, again.status_code) == (200, 200), again.text
    assert again.json()["id"] == str(rid)
    assert problem(put("y")) == (409, "record_id_taken")
    assert one(owner, "SELECT count(*) FROM plugin_record WHERE plugin_id = :p", p=pid)[0] == 1


def test_dienst_kann_die_person_nicht_ueber_ihre_seite_finden(client, owner, slug, pages):  # noqa: F811
    """Was der Dienst an eine Person hängt, deren Kennung er aus einem Formular hat, sieht ihre Seite nicht."""
    pid, aid = pages
    consent(owner, pid, MIA)
    rid = uuid7()
    ok(api(client, token(owner, aid), "PUT", f"/plugin/records/person/{rid}",
           json={"owner": {"type": "member", "id": person(owner, pid, MIA)}, "data": {"text": "K"}}))
    assert ok(call(client, MIA, "GET", slug, f"person/{rid}"))["data"] == {"text": "K"}
    revoke(owner, pid, MIA)
    for who in (MIA, OLE):
        assert problem(call(client, who, "GET", slug, f"person/{rid}")) == MISSING
        assert problem(call(client, who, "GET", slug, "person")) == MISSING
    assert ok(call(client, MIA, "GET", slug, "person", params=APP))["records"][0]["id"] == str(rid)


@pytest.mark.parametrize("name", ["nur", "offen", "geraet"])
def test_wiederholtes_anlegen_verraet_nichts(client, owner, slug, pages, name):  # noqa: F811
    body = {"id": str(uuid7()), "owner": CLUB, "data": {"text": "x"}}
    ok(call(client, MIA, "POST", slug, name, json=body), 201)
    got = [call(client, who, "POST", slug, name, json={**body, "data": d})
           for who in (MIA, handoff(slug), OLE) for d in (body["data"], {"text": "anders"})]
    assert {(r.status_code, r.text) for r in got} == {(409, got[0].text)}
    assert problem(got[0]) == (409, "record_id_taken")
    consent(owner, pages[0], MIA)
    assert ok(call(client, MIA, "POST", slug, name, json=body), 200)["mine"] is True


@pytest.mark.parametrize("name", ["nur", "offen", "geraet"])
def test_key_ist_ohne_zustimmung_keine_markierung(client, owner, slug, pages, name):  # noqa: F811
    """Ohne Zustimmung zählt nur die `id`, die der Host je Öffnen vergibt: Sonst fragte die Seite mit einem Schlüssel
    ab, ob dieselbe Person schon da war."""
    def add(who, **kw):
        return call(client, who, "POST", slug, name,
                    json={"id": str(uuid7()), "key": "warst-du-schon-da", "owner": CLUB, "data": {}, **kw})

    consent(owner, pages[0], MIA)
    known = ok(add(MIA), 201)
    revoke(owner, pages[0], MIA)
    got = [add(who) for who in (MIA, MIA, OLE, handoff(slug))]
    assert {r.status_code for r in got} == {201}
    assert len({known["id"], *(r.json()["id"] for r in got)}) == 5
    assert {UUID(r.json()["id"]).version for r in got} == {7}
    # beim selben Öffnen: angelegt ist er, mehr sagt der Server nicht
    rid = got[0].json()["id"]
    again = [add(MIA, id=rid), add(MIA, id=rid, data={"text": "y"}), add(OLE, id=rid)]
    assert {(r.status_code, r.text) for r in again} == {(409, again[0].text)}
    assert problem(again[0]) == (409, "record_id_taken")
    # stimmt die Person inzwischen zu, findet die Wiederholung den Datensatz über die `id`
    consent(owner, pages[0], MIA)
    assert ok(add(MIA, id=rid), 200)["id"] == rid
    assert ok(add(MIA), 200)["id"] == known["id"]


def test_weiterblaettern_verraet_keine_ausgelassenen(client, slug, pages):  # noqa: F811
    """Ausgelassene Zeilen verkürzen keine Seite und hinterlassen keine Fortsetzung."""
    group = {"owner": OWNER["gruppe"], "data": {}}
    for _ in range(3):
        ok(call(client, MIA, "POST", slug, "gruppe", json=group), 201)
    for who in (MIA, OLE):
        assert ok(call(client, who, "GET", slug, "gruppe", params={"limit": 1})) == {"records": [], "next_cursor": None}
    got = ok(call(client, ADA, "GET", slug, "gruppe", params={"limit": 2}))
    assert len(got["records"]) == 2 and got["next_cursor"]


def test_seite_in_der_datenbank_wie_im_referenzmodell(owner, ctx, every, sample_members):  # noqa: F811
    """Gesetztes `app.plugin_id` heißt Seite, solange nichts anderes dasteht."""
    pid, _, kinds, owners = every
    consent(owner, pid, TOM)
    with owner.connect() as c:
        vis = Visibility(Dataset.load(c))
    may, differs = text("SELECT cf_plugin_may(:p, :c, :r, :t, :o, :a)"), 0
    for m in dict.fromkeys([MIA, TOM, OLE, ADA, *sample_members[:4]]):
        page = ctx(as_member(m, **{"app.plugin_id": str(pid)}))
        named = m == TOM
        for right in ("read", "write", "create", "delete"):
            for k, (t, _) in kinds.items():
                for o in owners[t][:10]:
                    for a in (m, ADA if m != ADA else OLE):
                        got = page.execute(may, {"p": pid, "c": k, "r": right, "t": t, "o": o, "a": a}).scalar()
                        assert got is vis.plugin_may(m, pid, k, right, t, o, a, named=named), (m, right, k, o, a)
                        differs += got is not vis.plugin_may(m, pid, k, right, t, o, a)
        # die RLS rechnet ebenso
        got = set(page.execute(text("SELECT id FROM plugin_record WHERE plugin_id = :p"), {"p": pid}).scalars())
        assert got == {i for i, x in vis.ds.rows["plugin_record"].items() if x["plugin_id"] == pid and vis.plugin_may(
            m, pid, x["collection"], "read", x["owner_type"], x["owner_id"], x["author_id"], named=named)}, m
    assert differs > 20


# ---------------------------------------------------------------- Wartende Zustellung


REVOKED = {"alles": (None, None, True), "identitaet": ("identity", None, True), "forget_me": ("actions", None, True),
           "handeln": ("act", None, False), "ein_recht": ("identity", "members:read", False)}


@pytest.mark.parametrize("how", REVOKED)
@pytest.mark.parametrize("kind", ["ExtensionSubmitted", "ExtensionDeleted", "ExtensionAction"])
def test_wartende_zustellung_nach_jedem_widerruf(owner, slug, plugin, receiver, kind, how):  # noqa: F811
    """Formular und Knopf nennen die Person nur, bis sie irgendetwas davon zurücknimmt, bei jedem weiteren Versuch."""
    pid, aid, _ = plugin
    mia, sid = person(owner, pid, MIA), uuid7()
    payload = {"account_id": str(aid), "namespace": slug, "type": "ui.card", "key": "k", "owner_type": "member",
               "owner_id": str(MIA), "action": "los", "member_id": str(MIA)} if kind == "ExtensionAction" else \
        {"plugin_id": str(pid), "collection": "beleg", "record_id": str(uuid7()), "author": str(MIA),
         "from_form": True}

    def revoked(plugin_id: UUID, what: str | None, scope: str | None) -> None:
        stored_event(owner, "ConsentRevoked", MIA, {"plugin_id": str(plugin_id), "member_id": str(MIA), "kind": what,
                                                    "scope": scope})

    revoked(pid, None, None)  # früher widerrufen, danach wieder gehandelt
    e = stored_event(owner, kind, uuid7(), payload)
    revoked(uuid7(), None, None)  # ein anderes Plugin
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, :u, :s, :t)""", i=sid, a=aid, s=integrations.webhooks.encrypt("x"), t=[kind],
            u=f"http://127.0.0.1:{receiver.port}/s/500/{sid}")
    enqueue(owner, e)
    (d,) = deliveries(owner, sid)
    assert go(receiver, d.id) == 1
    what, scope, counts = REVOKED[how]
    revoked(pid, what, scope)
    for _ in range(2):
        (d,) = deliveries(owner, sid)
        assert go(receiver, d.id, now=d.not_before) == 1
    sent = [json.loads(b)["data"]["person"] for path, _, b in receiver.got if path.endswith(str(sid))]
    assert sent == [mia, *([None if counts else mia] * 2)]


# ---------------------------------------------------------------- Grenze je Person


def test_eine_person_sperrt_kein_plugin(client, owner, slug, plugin, monkeypatch, as_api):  # noqa: F811
    """Vorhandene und gelöschte zählen zusammen, über alle Sammlungen."""
    monkeypatch.setattr(records, "MAX_PER_PERSON", 3)
    with owner.connect() as c:
        p = registry.require(c, slug)

    def tx(who: UUID):
        return records.app_tx(PluginUser(p, who, "app"))

    def new(name: str, who: UUID = MIA) -> UUID:
        with tx(who) as c:
            own = records.Owner("member", who) if name == "beleg" else records.Owner("club")
            return records.create(c, PluginUser(p, who, "app"), name, own, {"text": "a"})[0].id

    def full(name: str) -> None:
        with pytest.raises(Problem, match="schon 3 Einträge") as e:
            new(name)
        assert e.value.code == "quota_exceeded"

    def gone(name: str, id_: UUID) -> None:
        with tx(MIA) as c:
            records.delete(c, PluginUser(p, MIA, "app"), name, id_)

    a, b, r = new("notiz"), new("notiz"), new("beleg")
    full("notiz")
    full("beleg")
    new("notiz", OLE)  # andere betrifft es nicht
    with tx(MIA) as c:  # Ändern geht weiter
        records.update(c, PluginUser(p, MIA, "app"), "beleg", r, {"text": "b"})
    gone("notiz", a)
    gone("notiz", b)  # Löschen geht immer, macht synchronisierte aber erst nach 30 Tagen frei
    full("notiz")
    gone("beleg", r)
    new("beleg")
    full("beleg")
    execute(owner, "UPDATE extension_record SET deleted_at = now() - interval '31 days' WHERE namespace = :s "
                   "AND deleted_at IS NOT NULL", s=slug)
    new("notiz")


# ---------------------------------------------------------------- Gleichzeitig


def between(monkeypatch, action) -> None:
    """`action` läuft einmal zwischen Prüfen und Schreiben, wie eine zweite Anfrage"""
    real, todo = records._quota, [action]

    def quota(*a):
        real(*a)
        if todo:
            todo.pop()()

    monkeypatch.setattr(records, "_quota", quota)


def test_forget_me_geht_beim_aendern_nicht_verloren(client, owner, slug, monkeypatch, as_api):  # noqa: F811
    rights = ["author", "role:kasse", "plugin"]
    pid, aid = insert(owner, manifest(slug, {"beleg": coll("member", rights, rights)}), [],
                      roles=(("kasse", None, TOM),))
    rid = UUID(ok(call(client, MIA, "POST", slug, "beleg", params=APP, json={"owner": ME, "data": {}}), 201)["id"])
    with owner.connect() as c:
        p = registry.require(c, slug)

    def forget() -> None:
        with db.tx(MIA) as c:
            c.execute(text("SET LOCAL lock_timeout = '2s'"))
            assert records.forget_me(c, pid) is True

    between(monkeypatch, forget)
    u = PluginUser(p, TOM, "app")
    with records.app_tx(u) as c:
        r = records.update(c, u, "beleg", rid, {"text": "geprüft"})
    assert r.from_form is False and r.version == 2
    assert one(owner, "SELECT from_form FROM plugin_record WHERE id = :i", i=rid)[0] is False
    got = ok(api(client, token(owner, aid), "GET", f"/plugin/records/beleg/{rid}"))
    assert (got["author"], got["data"]) == (None, {"text": "geprüft"})


@pytest.mark.parametrize("sync", [False, True])
def test_termin_faellt_waehrend_des_anlegens_weg(owner, slug, monkeypatch, as_api, sync):  # noqa: F811
    read = ["viewers"] if sync else ["author"]
    insert(owner, manifest(slug, {"liste": coll("event", read, ["author"], sync)}), [])
    eid = uuid7()
    execute(owner, """INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                      VALUES (:i, 'Pytest', '2030-01-01 18:00', 60, 'club', :m)""", i=eid, m=OLE)
    try:
        with owner.connect() as c:
            u = PluginUser(registry.require(c, slug), MIA, "app")
        between(monkeypatch, lambda: execute(owner, "UPDATE event SET deleted_at = now() WHERE id = :e", e=eid))
        with pytest.raises(Problem) as e, records.app_tx(u) as c:
            records.create(c, u, "liste", records.Owner("event", eid), {"text": "a"})
        assert (e.value.status, e.value.code) == (422, "invalid_owner")
    finally:
        execute(owner, "DELETE FROM event WHERE id = :e", e=eid)


# ---------------------------------------------------------------- Freigabe


def test_karten_nur_an_freigegebenen_gruppen(client, owner, slug):  # noqa: F811
    """`/ext/…` folgt derselben Freigabe wie Datensätze, beim Anlegen wie beim Ändern."""
    pid, aid = insert(owner, manifest(slug, {}), [])
    raw = token(owner, aid)
    inside = one(owner, """SELECT member_id FROM rudel_membership JOIN member m ON m.id = member_id
                           WHERE rudel_id = :r AND m.status = 'active' ORDER BY 1 LIMIT 1""", r=SCHWIMMEN)[0]
    outside = one(owner, """SELECT id FROM member m WHERE status = 'active' AND NOT EXISTS
                            (SELECT 1 FROM rudel_membership WHERE member_id = m.id AND rudel_id = :r)
                            ORDER BY 1 LIMIT 1""", r=SCHWIMMEN)[0]
    for m in (inside, outside):
        consent(owner, pid, m)
    other = one(owner, """SELECT id FROM rudel WHERE id <> :r AND visibility <> 'private' AND archived_at IS NULL
                          ORDER BY id LIMIT 1""", r=SCHWIMMEN)[0]
    event = one(owner, "SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1")[0]
    places = {"club": ("club", None), "gruppe": ("rudel", str(SCHWIMMEN)), "fremd": ("rudel", str(other)),
              "termin": ("event", str(event)), "drin": ("member", person(owner, pid, inside)),
              "draussen": ("member", person(owner, pid, outside))}

    def put(name: str):
        t, o = places[name]
        return api(client, raw, "PUT", f"/ext/{slug}/karte/{name}", json={"owner_type": t, "owner_id": o, "data": {}})

    def allowed() -> set[str]:
        got = {n: put(n) for n in places}
        assert {problem(r) for r in got.values() if r.status_code != 200} <= {(422, "invalid_owner")}
        return {n for n, r in got.items() if r.status_code == 200}

    def groups() -> list[str] | None:
        got = ok(api(client, raw, "GET", "/plugin"))["groups"]
        return got and [g["id"] for g in got]

    assert groups() is None and allowed() == set(places)
    execute(owner, "UPDATE plugin SET groups_bound = true WHERE id = :p", p=pid)
    assert groups() == [] and allowed() == set()  # nirgends ist nicht dasselbe wie unbeschränkt
    execute(owner, "INSERT INTO plugin_group VALUES (:p, :g)", p=pid, g=SCHWIMMEN)
    assert groups() == [str(SCHWIMMEN)] and allowed() == {"gruppe", "termin", "drin"}
    # Vorhandenes bleibt lesbar und löschbar
    assert len(ok(api(client, raw, "GET", f"/ext/{slug}"))["records"]) == len(places)
    ok(api(client, raw, "DELETE", f"/ext/{slug}/karte/club"))


def test_entzogenes_recht_macht_nicht_unbeschraenkt(client, owner, slug):  # noqa: F811
    """Über die echte Verwaltung, beide Wege: Recht per `PATCH` entziehen und eine Fassung ohne das Recht."""
    kinds = {t: coll(t, ["plugin"], ["plugin"]) for t in ("club", "rudel")}
    for way, s in (("patch", slug), ("fassung", f"{slug}-b")):
        doc = manifest(s, kinds, scopes=["events:read"], optional_scopes=["events:write"])
        pid, aid = insert(owner, doc, ["events:read", "events:write"])
        raw = token(owner, aid)
        put = {"owner": {"type": "rudel", "id": str(SCHWIMMEN)}, "data": {}}

        def refused(raw: str, s=s, put=put) -> None:
            assert problem(api(client, raw, "PUT", f"/plugin/records/rudel/{uuid7()}", json=put)) == \
                (422, "invalid_owner")
            card = {"owner_type": "rudel", "owner_id": str(SCHWIMMEN), "data": {}}
            assert problem(api(client, raw, "PUT", f"/ext/{s}/karte/k", json=card)) == (422, "invalid_owner")

        refused(raw)
        admin = {"headers": {"Authorization": f"Bearer {token_for(ADA)}"}}
        if way == "patch":
            r = client.patch(f"/api/v1/admin/plugins/{s}", json={"scopes": ["events:read"]}, **admin)
        else:
            doc = {**doc, "version": "1.1.0", "optional_scopes": []}
            r = client.post("/api/v1/admin/plugins", json=doc, **admin)
        assert r.status_code in (200, 201), r.text
        with owner.connect() as c:
            assert registry.require(c, s).scopes == {"events:read"}
        assert one(owner, "SELECT cf_plugin_groups(:p)", p=pid)[0] == []
        refused(token(owner, aid))  # eine neue Fassung kann den alten sperren


# ---------------------------------------------------------------- Grenze je Person: nicht für die Vereinsarbeit


def test_grenze_je_person_gilt_nicht_fuer_rollen_und_admins(owner, slug, monkeypatch, as_api, request):  # noqa: F811
    """Wer in einer Sammlung über eine Rolle oder als Admin anlegt, zählt dort nicht."""
    monkeypatch.setattr(records, "MAX_PER_PERSON", 2)
    editor, group = one(owner, """SELECT m.id, g.id FROM member m JOIN rudel_membership r ON r.member_id = m.id
                                  JOIN rudel g ON g.id = r.rudel_id AND g.visibility <> 'private'
                                  WHERE r.role = 'admin' AND m.status = 'active' AND NOT m.is_club_admin
                                    AND g.archived_at IS NULL AND m.id <> ALL (:not) ORDER BY 1, 2 LIMIT 1""",
                        **{"not": [TOM, MIA, OLE]})
    of_group, of_club = uuid7(), uuid7()  # Termine, beide von Ole angelegt
    insert(owner, manifest(slug, {
        "kasse": coll("club", ["viewers"], ["author", "role:kasse"]),
        "geraet": coll("club", ["viewers"], ["author", "role:kasse"], True),
        "vorstand": coll("club", ["viewers"], ["author", "role:club_admin"]),
        "gruppe": coll("rudel", ["viewers"], ["author", "editors"]),
        "termin": coll("event", ["viewers"], ["editors"]),
        "wunsch": coll("club", ["viewers"], ["author"]),
    }), [], roles=(("kasse", None, TOM),))
    with owner.connect() as c:
        p = registry.require(c, slug)

    def new(who: UUID, name: str) -> UUID:
        u, places = PluginUser(p, who, "app"), {
            "gruppe": records.Owner("rudel", group),
            "termin": records.Owner("event", of_club if who == OLE else of_group)}
        with records.app_tx(u) as c:
            return records.create(c, u, name, places.get(name, records.Owner("club")), {"text": "a"})[0].id

    def full(who: UUID, name: str) -> None:
        with pytest.raises(Problem, match="schon 2 Einträge") as e:
            new(who, name)
        assert e.value.code == "quota_exceeded"

    with owner.begin() as c:
        for e, visibility in ((of_group, "rudel"), (of_club, "club")):
            c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                              VALUES (:i, 'Pytest', '2030-01-01 18:00', 60, :v, :m)"""),
                      {"i": e, "v": visibility, "m": OLE})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :g)"),
                  {"i": uuid7(), "e": of_group, "g": group})

    def clean() -> None:
        for sql in ("DELETE FROM event_rudel WHERE event_id = ANY (:e)", "DELETE FROM event WHERE id = ANY (:e)"):
            execute(owner, sql, e=[of_group, of_club])

    request.addfinalizer(clean)
    for who, names in ((TOM, ("kasse", "geraet")), (ADA, ("vorstand", "gruppe")), (editor, ("gruppe", "termin"))):
        for name in names:
            for _ in range(4):
                new(who, name)
        # und nur dort: anderswo zählen sie wie alle, das Obige aber nicht mit
        new(who, "wunsch")
        new(who, "wunsch")
        full(who, "wunsch")
        new(who, names[0])
    for _ in range(2):
        new(MIA, "kasse")
    for name in ("kasse", "geraet", "wunsch"):
        full(MIA, name)
    for _ in range(2):  # einen Termin nur angelegt zu haben, ist kein Amt
        new(OLE, "termin")
    full(OLE, "termin")
    # die Grenze je Plugin gilt für alle
    monkeypatch.setattr(records, "MAX_ROWS", 1)
    with pytest.raises(Problem, match="Höchstens 1 Datensätze"):
        new(TOM, "kasse")


def test_eintraege_aus_dem_amt_zaehlen_nie(owner, slug, monkeypatch, as_api):  # noqa: F811
    """Wer eine Rolle abgibt, kann danach anlegen wie alle, auch mit Tausenden Einträgen aus dem Amt. Umgekehrt macht
    eine neue Rolle Früheres nicht zum Amt."""
    monkeypatch.setattr(records, "MAX_PER_PERSON", 2)
    write = ["author", "role:kasse"]
    pid, _ = insert(owner, manifest(slug, {
        "kasse": coll("club", ["viewers"], write), "geraet": coll("club", ["viewers"], write, True),
    }), [], roles=(("kasse", None, TOM),))
    with owner.connect() as c:
        p = registry.require(c, slug)

    def new(who: UUID, name: str) -> UUID:
        u = PluginUser(p, who, "app")
        with records.app_tx(u) as c:
            return records.create(c, u, name, records.Owner("club"), {"text": "a"})[0].id

    def marks(who: UUID) -> list[bool]:
        with owner.connect() as c:
            return sorted(c.execute(text("""
                SELECT official FROM plugin_record WHERE plugin_id = :p AND author_id = :m
                UNION ALL SELECT official FROM extension_record WHERE namespace = :s AND author_id = :m"""),
                                    {"p": pid, "s": slug, "m": who}).scalars())

    def forget(who: UUID) -> None:
        with db.tx(who) as c:
            records.ext_delete(c, who, records.ExtDelete(plugin=slug, collection="geraet", id=uuid7()))

    ids = {n: [new(TOM, n) for _ in range(4)] for n in ("kasse", "geraet")}
    assert marks(TOM) == [True] * 8
    execute(owner, "DELETE FROM plugin_role WHERE plugin_id = :p", p=pid)
    u = PluginUser(p, TOM, "app")
    for name, (first, second, *_) in ids.items():  # Ändern und Löschen machen daraus nichts Eigenes
        with records.app_tx(u) as c:
            records.update(c, u, name, first, {"text": "b"})
            records.delete(c, u, name, second)
    assert marks(TOM) == [True] * 7  # ohne `sync` ist die gelöschte Zeile weg
    new(TOM, "kasse")
    new(TOM, "geraet")
    assert marks(TOM) == [False] * 2 + [True] * 7
    for name in ids:
        with pytest.raises(Problem, match="schon 2 Einträge"):
            new(TOM, name)
    # neue Rolle: Früheres zählt weiter, nachträglich setzt den Merker auch niemand
    for table, key in (("plugin_record", "plugin_id = :p"), ("extension_record", "namespace = :s")):
        execute(owner, f"UPDATE {table} SET official = NOT official WHERE {key}", **({"p": pid} if ":p" in key else
                                                                                     {"s": slug}))
    assert marks(TOM) == [False] * 2 + [True] * 7
    # gemerkte IDs nie abgeschickter Formulare: für alle dieselbe Grenze, auch mit Rolle, und nie aus dem Amt
    execute(owner, "INSERT INTO plugin_role VALUES (:p, 'kasse', NULL, :m)", p=pid, m=MIA)
    for _ in range(4):
        forget(MIA)
    assert marks(MIA) == [False] * 2
    new(MIA, "geraet")
    assert marks(MIA) == [False] * 2 + [True]


def test_meldung_raet_nur_zu_einer_rolle_die_es_gibt(client, owner, slug, monkeypatch, as_api):  # noqa: F811
    monkeypatch.setattr(records, "MAX_PER_PERSON", 0)
    writes = {"rolle": ["author", "role:kasse"], "ohne": ["author"], "admin": ["author", "role:club_admin"]}
    insert(owner, manifest(slug, {n: coll("club", ["viewers"], w) for n, w in writes.items()}), [])
    with owner.connect() as c:
        u = PluginUser(registry.require(c, slug), MIA, "app")
    for name in writes:
        with pytest.raises(Problem, match="Lösche Einträge") as e, records.app_tx(u) as c:
            records.create(c, u, name, records.Owner("club"), {"text": "a"})
        assert ("um eine Rolle" in str(e.value)) == (name == "rolle"), name


def test_merker_aus_dem_amt_verlaesst_den_server_nicht(client, owner, slug, receiver):  # noqa: F811
    """Er verriete, wer eine Rolle hat: nicht in App, Seite, Dienst, Webhook, Command oder Ereignis.
    Nur der eigene Export nennt ihn, und nur an eigenen Zeilen."""
    write = ["author", "role:kasse", "plugin"]
    doc = manifest(slug, {"kasse": coll("club", ["viewers", "plugin"], write),
                          "geraet": coll("club", ["viewers"], write, True)})
    pid, aid = insert(owner, doc, [], roles=(("kasse", None, TOM),))
    raw, seen, rows = token(owner, aid), {}, {}
    for m in (TOM, MIA):
        consent(owner, pid, m)
        for name in ("kasse", "geraet"):
            seen[f"neu {m} {name}"] = r = add(client, slug, name, m)
            rows[m, name] = r["id"]
        sent = command(client, m, {"plugin": slug, "collection": "geraet", "id": str(uuid7()), "owner_type": "club",
                                   "owner_id": None, "data": {}})
        seen[f"command {m}"] = ok(sent, 202)
    marks = {}
    with owner.connect() as c:
        for table in ("plugin_record", "extension_record"):
            marks |= dict(c.execute(text(f"SELECT id, official FROM {table} WHERE id = ANY (:i)"),
                                    {"i": [UUID(i) for i in rows.values()]}).tuples().all())
    assert {k: marks[UUID(i)] for k, i in rows.items()} == {k: k[0] == TOM for k in rows}
    for (m, name), i in rows.items():
        for who in (TOM, MIA, handoff(slug)):
            seen[f"{who} {name}"] = ok(call(client, who, "GET", slug, name))
            seen[f"{who} {i}"] = ok(call(client, who, "GET", slug, f"{name}/{i}"))
        seen[f"ändern {i}"] = ok(call(client, m, "PUT", slug, f"{name}/{i}", json={"data": {}}))
        if name == "kasse":
            seen[f"dienst {name}"] = ok(api(client, raw, "GET", f"/plugin/records/{name}"))
            seen[f"dienst {i}"] = ok(api(client, raw, "GET", f"/plugin/records/{name}/{i}"))
    seen["erweiterungen"] = api(client, raw, "GET", f"/ext/{slug}").text
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, :u, :s, '{ExtensionSubmitted,ExtensionDeleted}')""", i=sid, a=aid,
            u=f"http://127.0.0.1:{receiver.port}/s/200/x", s=integrations.webhooks.encrypt("x"))
    for (m, name), i in rows.items():
        for kind in ("ExtensionSubmitted", "ExtensionDeleted"):
            enqueue(owner, stored_event(owner, kind, UUID(i), {
                "plugin_id": str(pid), "collection": name, "record_id": i, "author": str(m)}))
    hooks = [d.payload for d in deliveries(owner, sid)]
    assert len(hooks) >= 8
    seen["webhooks"] = hooks
    # an Mia, aber von anderen: Die Kasse hat es im Amt angelegt, der Dienst nie
    with owner.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
        for i, author in ((uuid7(), TOM), (uuid7(), None)):
            c.execute(text("""INSERT INTO plugin_record (id, plugin_id, collection, owner_type, owner_id, author_id,
                                data, bytes) VALUES (:i, :p, 'kasse', 'member', :o, :a, '{}', 2)"""),
                      {"i": i, "p": pid, "o": MIA, "a": author})
            c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, owner_id, author_id,
                                data) VALUES (:i, :s, 'geraet', CAST(:i AS text), 'member', :o, :a, '{}')"""),
                      {"i": i, "s": slug, "o": MIA, "a": author})
        assert c.execute(text("SELECT count(*) FROM plugin_record WHERE owner_id = :o AND official"),
                         {"o": MIA}).scalar() == 1
    with owner.connect() as c:
        for m, own in ((TOM, True), (MIA, False)):
            out = lifecycle.build_export(c, m)
            for file, key in (("plugin_daten.json", "plugin"), ("erweiterungen.json", "namespace")):
                got = {(x["owner_type"], x["im_amt"]) for x in out[file] if x[key] == slug}
                assert got == {("club", own), ("member", True if m == TOM else None)}, file
                assert {x["ohne_zustimmung"] for x in out[file] if x[key] == slug} == ({False} if m == TOM else
                                                                                       {False, None})
        seen["ereignisse"] = c.execute(text("SELECT payload FROM domain_event WHERE payload->>'plugin_id' = :p"),
                                       {"p": str(pid)}).scalars().all()
    assert [k for k, v in seen.items() if re.search("official|unnamed", json.dumps(v, default=str))] == []


# ---------------------------------------------------------------- Aus Sicht des Dienstes: Wer sitzt vor der Seite?


@pytest.mark.parametrize("via", ["bruecke", "browser"])
def test_dienst_kann_niemanden_markieren(client, owner, slug, via):  # noqa: F811
    """Mia kennt er aus einem Formular, Ole nicht. Was er auch an Mia hängt und was sie selbst ausschöpft: Ihre Seiten
    antworten ohne Zustimmung Byte für Byte gleich."""
    rights = ["author", "role:kasse", "plugin"]
    doc = manifest(slug, {
        "beleg": coll("member", rights, rights), "karte": coll("member", ["viewers"], rights, True),
        "wunsch": coll("club", ["viewers", "plugin"], rights), "geraet": coll("club", ["viewers"], rights, True),
        "still": coll("club", ["plugin"], ["author"])},
        blocks=[{**FORM, "id": "f", "collection": "beleg"}])
    pid, aid = insert(owner, doc, [], roles=(("kasse", None, TOM),))
    service = token(owner, aid)
    form = ok(call(client, MIA, "POST", slug, "beleg", params=APP, json={"owner": ME, "data": {}}), 201)["id"]
    me = ok(api(client, service, "GET", f"/plugin/records/beleg/{form}"))["author"]
    assert me
    pages = {m: m if via == "bruecke" else handoff(slug, m) for m in (MIA, OLE)}

    def ask(m: UUID) -> list[tuple[int, str]]:
        def go_(*a, **kw):
            r = call(client, pages[m], a[0], slug, *a[1:], **kw)
            doc = r.json()
            for k in ("id", "created_at", "updated_at"):  # unterscheiden sich bei jedem neuen Datensatz
                doc.pop(k, None)
            if "records" in doc:
                doc["records"] = [x for x in doc["records"] if x["id"] in seen_by_all]
            return r.status_code, json.dumps(doc)

        seen_by_all = {form}
        me_too = {"type": "member", "id": me}
        got = [go_("POST", n, json={"owner": o, "data": d}) for n in ("beleg", "karte", "wunsch", "still")
               for o in (ME, me_too, {"type": "member", "id": None}) for d in ({}, {"text": 1})]
        got += [go_("POST", n, json={"owner": CLUB, "data": {}}) for n in ("wunsch", "geraet", "still", "beleg")]
        got += [go_(how, f"{n}/{i}", **kw) for n, i in (("beleg", form), ("beleg", str(uuid7())), ("karte", marked))
                for how, kw in (("GET", {}), ("DELETE", {}), *(("PUT", {"json": {"data": {}, **o}}) for o in (
                    {}, {"owner": ME}, {"owner": me_too}, {"owner": {"type": "member", "id": None}},
                    {"owner": ME, "version": 9})))]
        got += [go_("GET", n, params=q) for n in ("beleg", "karte", "wunsch", "geraet") for q in (
            {}, {"mine": True}, {"owner_type": "member"}, {"owner_type": "member", "owner_id": me})]
        return got

    marked = str(uuid7())
    before = one(owner, "SELECT count(*) FROM plugin_record WHERE plugin_id = :p AND owner_type = 'member'", p=pid)[0]
    # „an mir“ beantwortet und legt die Seite nie an
    for m in (MIA, OLE):
        for n in ("beleg", "karte", "wunsch"):
            assert problem(call(client, pages[m], "POST", slug, n, json={"owner": ME, "data": {}})) == MISSING
            assert problem(call(client, pages[m], "PUT", slug, f"{n}/{form}",
                                json={"owner": ME, "data": {}})) == MISSING
    assert ask(MIA) == ask(OLE)
    # der Dienst schöpft die Grenze an Mia aus
    for i in range(50):
        ok(api(client, service, "PUT", f"/plugin/records/karte/{marked if i == 0 else uuid7()}",
               json={"owner": {"type": "member", "id": me}, "data": {}}))
    assert ask(MIA) == ask(OLE)
    # Mia hat in der App nichts mehr frei (die echte Grenze, die API läuft in einem anderen Prozess), ihre Seite merkt
    # es nicht. Einträge am Besitzer Ole, damit keine Liste der Seite sie zeigt
    execute(owner, """INSERT INTO plugin_record (id, plugin_id, collection, owner_type, owner_id, author_id, data,
                                                 bytes)
                      SELECT gen_random_uuid(), :p, 'beleg', 'member', :o, :m, '{}', 2 FROM generate_series(1, :n)""",
            p=pid, o=OLE, m=MIA, n=records.MAX_PER_PERSON)
    r = call(client, MIA, "POST", slug, "wunsch", params=APP, json={"owner": CLUB, "data": {}})
    assert problem(r) == (422, "quota_exceeded")
    assert ask(MIA) == ask(OLE)
    with db.tx(MIA) as c:
        records.forget_me(c, pid)
    assert ask(MIA) == ask(OLE)
    # der Dienst findet über seinen Filter nichts, was eine Seite angelegt hat
    assert one(owner, "SELECT count(*) FROM plugin_record WHERE plugin_id = :p AND owner_type = 'member'",
               p=pid)[0] == before + records.MAX_PER_PERSON
    # Bausteine der App und eine Seite mit Zustimmung legen weiter „an mir“ an
    ok(call(client, OLE, "POST", slug, "beleg", params=APP, json={"owner": ME, "data": {}}), 201)
    consent(owner, pid, OLE)
    ok(call(client, pages[OLE], "POST", slug, "beleg", json={"owner": ME, "data": {}}), 201)


@pytest.mark.parametrize("name", ["wunsch", "geraet"])
def test_grenze_der_seite_ohne_zustimmung_ist_fuer_alle_dieselbe(owner, slug, monkeypatch, as_api, name):  # noqa: F811
    """Eine eigene Grenze je Person wäre eine Markierung: ausschöpfen, später daran wiedererkennen."""
    write = ["author", "role:kasse"]
    pid, _ = insert(owner, manifest(slug, {"wunsch": coll("club", ["viewers"], write),
                                           "geraet": coll("club", ["viewers"], write, True)}), [],
                    roles=(("kasse", None, TOM),))
    monkeypatch.setattr(records, "MAX_PER_PERSON", 2)
    monkeypatch.setattr(records, "MAX_ROWS", 9)
    monkeypatch.setattr(integrations, "NS_MAX_ROWS", 9)
    with owner.connect() as c:
        p = registry.require(c, slug)

    def new(who: UUID, tx=records.plugin_tx) -> str:
        u = PluginUser(p, who, "app")
        try:
            with tx(u) as c:
                records.create(c, u, name, records.Owner("club"), {"text": "a"})
        except Problem as e:
            assert e.code == "quota_exceeded"
            return str(e)
        return "ok"

    assert [new(MIA) for _ in range(4)] == ["ok"] * 4  # mehr als die Grenze je Person
    full = [new(m) for m in (MIA, OLE, TOM, ADA)]  # auch mit Rolle
    assert len(set(full)) == 1 and "ohne Zustimmung" in full[0]
    # Die App und Seiten mit Zustimmung haben die andere Hälfte; was über die Seite kam, zählt dort nicht mit
    assert [new(MIA, records.app_tx) for _ in range(2)] == ["ok"] * 2
    assert "schon 2 Einträge" in new(MIA, records.app_tx)
    consent(owner, pid, OLE)
    assert new(OLE) == "ok"


def test_schreibsperre_nennt_die_seite_ohne_zustimmung_nicht(client, owner, slug, pages):  # noqa: F811
    """Dass jemand gesperrt ist, geht das Plugin nichts an: Es klingt wie ein fehlendes Recht."""
    sid = uuid7()
    execute(owner, """INSERT INTO member_sanction (id, member_id, kind, until, reason, created_by)
                      VALUES (:i, :m, 'mute', now() + interval '1 day', 'Probe', :a)""", i=sid, m=MIA, a=ADA)
    try:
        body = {"owner": CLUB, "data": {}}
        assert problem(call(client, MIA, "POST", slug, "offen", json=body)) == (403, "forbidden")
        assert problem(call(client, MIA, "POST", slug, "offen", json=body, params=APP)) == (403, "muted")
        consent(owner, pages[0], MIA)
        assert problem(call(client, MIA, "POST", slug, "offen", json=body)) == (403, "muted")
    finally:
        execute(owner, "DELETE FROM member_sanction WHERE id = :i", i=sid)


@pytest.mark.parametrize("name", ["wunsch", "geraet"])
def test_formular_nennt_nicht_wer_vorher_vor_der_seite_sass(client, owner, slug, name):  # noqa: F811
    """Ändert die Person in der App, was sie ohne Zustimmung über die Seite angelegt hat, erfährt der Dienst nicht
    rückwirkend, wer das war."""
    pid, aid = insert(owner, manifest(slug, {
        "wunsch": coll("club", ["viewers", "plugin"], ["author"]),
        "geraet": coll("club", ["viewers"], ["author"], True)}), [])
    body = {"owner": CLUB, "data": {}}
    for how, named in (({}, False), ({"params": APP}, True)):
        i = ok(call(client, MIA, "POST", slug, name, json=body, **how), 201)["id"]
        ok(call(client, MIA, "PUT", slug, f"{name}/{i}", json={"data": {"text": "b"}}, params=APP))
        table = "extension_record" if name == "geraet" else "plugin_record"
        assert one(owner, f"SELECT from_form FROM {table} WHERE id = :i", i=i)[0] is named
        said = one(owner, """SELECT payload->>'from_form' FROM domain_event WHERE type = 'ExtensionSubmitted'
                             AND payload->>'record_id' = :i ORDER BY seq DESC LIMIT 1""", i=i)[0]
        assert said == str(named).lower()
        if name == "wunsch":
            got = ok(api(client, token(owner, aid), "GET", f"/plugin/records/{name}/{i}"))
            assert (got["author"] is not None) is named


# ---------------------------------------------------------------- Bytes je Person


@pytest.fixture(params=[False, True], ids=["online", "sync"])
def room(request, owner, slug, monkeypatch, as_api):  # noqa: F811
    """Ein Plugin mit 10.000 Bytes: 1000 je Person, 5000 für alle Seiten ohne Zustimmung"""
    sync = request.param
    write = ["author", "viewers", "role:kasse", "plugin"]
    pid, aid = insert(owner, manifest(slug, {"tafel": coll("club", ["viewers"], write, sync)}), [],
                      roles=(("kasse", None, TOM),))
    monkeypatch.setattr(records, "MAX_BYTES", 10_000)
    monkeypatch.setattr(integrations, "NS_MAX_BYTES", 10_000)
    monkeypatch.setattr(records, "PERSON_SHARE", 10)
    with owner.connect() as c:
        p = registry.require(c, slug)

    def write_(who: UUID, size: int, id_: UUID | None = None, tx=records.app_tx) -> UUID | str:
        u, data = PluginUser(p, who, "app"), {"text": "ü" * (size // 2)}  # zwei Bytes je Zeichen
        try:
            with tx(u) as c:
                if id_ is None:
                    return records.create(c, u, "tafel", records.Owner("club"), data)[0].id
                return records.update(c, u, "tafel", id_, data).id
        except Problem as e:
            assert e.code == "quota_exceeded"
            return str(e)

    return SimpleNamespace(write=write_, pid=pid, aid=aid, p=p, sync=sync,
                           table="extension_record" if sync else "plugin_record")


def test_eine_person_fuellt_kein_plugin_mit_bytes(owner, room):  # noqa: F811
    big = [room.write(MIA, 400) for _ in range(2)]
    assert all(isinstance(i, UUID) for i in big)
    assert "belegen" in room.write(MIA, 400)
    assert "belegen" in room.write(MIA, 700, big[0])  # auch durch Vergrößern nicht
    assert isinstance(room.write(OLE, 800), UUID)
    room.write(MIA, 100, big[0])  # Kürzen geht immer und macht Platz
    assert isinstance(room.write(MIA, 300), UUID)
    # im Amt zählt es bei niemandem, auch nach dem Verlust der Rolle nicht
    mine = [room.write(TOM, 800) for _ in range(3)]
    assert all(isinstance(i, UUID) for i in mine)
    execute(owner, "DELETE FROM plugin_role WHERE plugin_id = :p", p=room.pid)
    assert isinstance(room.write(TOM, 800), UUID)
    assert "belegen" in room.write(TOM, 800)
    assert room.write(TOM, 700, mine[0]) == mine[0]


def test_fremde_eintraege_vergroessern_zaehlt_bei_wem_es_tut(owner, room):  # noqa: F811
    of_ole = [room.write(OLE, 20) for _ in range(4)]
    assert room.write(MIA, 800, of_ole[0]) == of_ole[0]
    assert "belegen" in room.write(MIA, 800, of_ole[1])
    assert isinstance(room.write(OLE, 800), UUID)  # Ole verliert seinen Platz nicht
    # wer ihn danach selbst vergrößert, übernimmt ihn
    assert "belegen" in room.write(OLE, 820, of_ole[0])
    assert room.write(TOM, 820, of_ole[0]) == of_ole[0]
    assert isinstance(room.write(MIA, 800), UUID)


def test_gemeinsame_haelfte_gilt_auch_beim_aendern(owner, room):  # noqa: F811
    """Für jede Person dieselbe Antwort, und nie die Grenze je Person."""
    page = {"tx": records.plugin_tx}
    small = [room.write(MIA, 20, **page) for _ in range(4)]
    of_app = [room.write(OLE, 20) for _ in range(8)]  # nicht über die Seite angelegt, dort aber vergrößert
    grown = [room.write(m, 900, i, **page) for m, i in zip((MIA, OLE, MIA, MIA, MIA), [*small[:2], *of_app[:3]],
                                                           strict=True)]
    assert all(isinstance(i, UUID) for i in grown)
    full = [room.write(m, 900, i, **page) for m in (MIA, OLE, TOM, ADA) for i in (small[2], of_app[3])]
    assert len(set(full)) == 1 and "ohne Zustimmung" in full[0]
    assert full[0] == room.write(MIA, 900, **page)
    assert room.write(MIA, 10, small[2], **page) == small[2]  # Kürzen geht immer
    assert isinstance(room.write(MIA, 800), UUID)  # die App hat ihre Hälfte und Mia ihren Platz noch
    assert isinstance(room.write(PIA, 800), UUID)


def test_gleichzeitig_vergroessert_kommt_nur_eines_durch(room):  # noqa: F811
    for who, size, tx in ((MIA, 600, records.app_tx), (None, 3000, records.plugin_tx)):
        ids = [room.write(MIA, 20, tx=tx) for _ in range(2)]
        with ThreadPoolExecutor(2) as pool:
            got = list(pool.map(lambda x, size=size, tx=tx: room.write(x[0], size, x[1], tx),
                                zip((who or MIA, who or OLE), ids, strict=True)))
        assert sorted(isinstance(g, str) for g in got) == [False, True], got


def test_echte_grenzen_mit_sync(owner, slug, monkeypatch, as_api):  # noqa: F811
    """2 MB, Einträge zu 16 KB: ein Viertel je Person, die Hälfte für Seiten ohne Zustimmung, auch über `PUT`."""
    monkeypatch.setattr(integrations, "MAX_PER_OWNER", 1000)  # statt vieler Gruppen
    free = {"schema": {"type": "object", "properties": {k: {"type": "string"} for k in "ab"}}}
    insert(owner, manifest(slug, {"tafel": {**coll("club", ["viewers"], ["viewers"], True), **free}}), [])
    with owner.connect() as c:
        p = registry.require(c, slug)
    big = {"a": "x" * 8000, "b": "x" * 8000}

    def write(who: UUID, tx, data: dict, id_: UUID | None = None) -> UUID | None:
        u = PluginUser(p, who, "app")
        try:
            with tx(u) as c:
                if id_:
                    return records.update(c, u, "tafel", id_, data).id
                return records.create(c, u, "tafel", records.Owner("club"), data)[0].id
        except Problem as e:
            assert e.code == "quota_exceeded"
            return None

    size = len(json.dumps(big))
    mia = [i for _ in range(127) if (i := write(MIA, records.app_tx, big))]
    assert len(mia) == 500_000 // size
    small = [write(MIA, records.plugin_tx, {}) for _ in range(127)]
    assert None not in small
    assert len([i for i in small if write(MIA, records.plugin_tx, big, i)]) == 1_000_000 // size
    assert write(OLE, records.app_tx, big)  # für andere ist noch Platz


def test_wer_vergroessert_hat_bleibt_auf_dem_server(client, owner, slug, room):  # noqa: F811
    """`bytes_by` steht in keiner Antwort, der Export nennt es der Person selbst, die Anonymisierung löscht es."""
    m = make_member(owner, "plugin-gross")
    execute(owner, """INSERT INTO rules_acceptance (id, member_id, rules_version)
                      SELECT :i, :m, max(version) FROM club_rules HAVING max(version) IS NOT NULL""", i=uuid7(), m=m)
    i = room.write(OLE, 20)
    assert room.write(m, 400, i) == i
    by = f"SELECT bytes_by FROM {room.table} WHERE id = :i"
    assert one(owner, by, i=i)[0] == m
    execute(owner, f"UPDATE {room.table} SET bytes_by = :o, bytes_pages = true WHERE id = :i", o=OLE, i=i)
    assert one(owner, f"SELECT bytes_by, bytes_pages FROM {room.table} WHERE id = :i", i=i)[:] == (m, False)
    for params in ({}, APP):
        assert not re.search("bytes|" + str(m), json.dumps(ok(call(client, OLE, "GET", slug, f"tafel/{i}",
                                                                 params=params))))
    with owner.connect() as c:
        said = lifecycle.build_export(c, m)["plugins.json"]["vergroessert"]
        assert [(x["plugin"], x["sammlung"], x["id"]) for x in said] == [(slug, "tafel", i)]
        assert lifecycle.build_export(c, OLE)["plugins.json"]["vergroessert"] == []
        c.rollback()
        c.execute(text("UPDATE member SET status = 'inactive', deactivated_at = now() - interval '31 days' "
                       "WHERE id = :m"), {"m": m})
        assert lifecycle.anonymize_member(c, m) is not None
        assert c.execute(text(by), {"i": i}).scalar_one() is None
        c.rollback()
