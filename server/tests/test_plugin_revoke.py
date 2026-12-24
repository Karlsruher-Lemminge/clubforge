"""„Alles widerrufen“ unter Profil › Plugins: Der Dienst kennt die Person danach auch aus alten Einträgen nicht mehr."""

from contextlib import contextmanager

import pytest
from sqlalchemy import text

from clubforge import db, webhooks
from clubforge.errors import Problem
from clubforge.ids import uuid7
from clubforge.plugins.session import current_plugin_user

from .conftest import token_for
from .test_integrations import SCHWIMMEN, api, deliveries, enqueue, go, receiver, stored_event  # noqa: F401
from .test_plugin_records import (  # noqa: F401
    ADA,
    ME,
    MIA,
    OLE,
    TOM,
    _clean,
    call,
    consent,
    ok,
    person,
    plugin,
    slug,
)
from .test_plugin_web import as_api, bearer, execute, handoff, request  # noqa: F401
from .test_plugins_registry import restrict

LISTED = "/plugin/records/beleg"


def test_dienst_liest_nach_alles_widerrufen_keine_kennung(client, owner, slug, plugin):  # noqa: F811
    pid, _, token = plugin
    consent(owner, pid, MIA)
    mia = person(owner, pid, MIA)

    def add(**params) -> str:
        r = call(client, MIA, "POST", slug, "beleg", params=params, json={"owner": ME, "data": {}})
        return ok(r, 201)["id"]

    ids = {"formular": add(ids="member"), "seite": add()}

    def read() -> dict:
        rows = {r["id"]: r for r in ok(api(client, token, "GET", LISTED))["records"]}
        return {k: (rows[i]["author"], rows[i]["owner"]["id"]) for k, i in ids.items()}

    def by_owner() -> int:
        return api(client, token, "GET", LISTED, params={"owner_type": "member", "owner_id": mia}).status_code

    assert read() == {"formular": (mia, mia), "seite": (mia, mia)} and by_owner() == 200
    ok(client.delete(f"/api/v1/plugins/{slug}/consent", headers={"Authorization": f"Bearer {token_for(MIA)}"}))
    assert read() == {"formular": (None, None), "seite": (None, None)} and by_owner() == 422


GONE = pytest.mark.parametrize("column", ["app_blocked_at", "app_deletion_at"])


@contextmanager
def away(owner, column: str, m):
    """App-Sperre (0021) oder Bedenkzeit nach dem Löschen des App-Kontos (0050)"""
    def put(at: str) -> None:
        with owner.begin() as c:
            c.execute(text(f"UPDATE member SET {column} = {at} WHERE id = :m"), {"m": m})

    put("now()")
    try:
        yield
    finally:
        put("NULL")


@GONE
def test_gesperrt_oder_geloescht_ruht_und_kommt_zurueck(client, owner, slug, plugin, column):  # noqa: F811
    """Der Server nennt dem Dienst die Person nicht mehr, auch nicht aus Formularen und trotz Zustimmung (auch im
    Hintergrund), und antwortet wie auf eine erfundene Kennung. Danach ist sie unter derselben wieder da."""
    pid, _, token = plugin
    form = ok(call(client, OLE, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {}}), 201)
    ole = person(owner, pid, OLE)

    def by_owner(who: str):
        return api(client, token, "GET", LISTED, params={"owner_type": "member", "owner_id": who})

    def seen() -> tuple:
        rows = {r["id"]: r for r in ok(api(client, token, "GET", LISTED))["records"]}
        with owner.connect() as c:
            background = c.execute(text("SELECT cf_plugin_consent(:p, :m, 'identity', true)"),
                                   {"p": pid, "m": OLE}).scalar()
        return rows[form["id"]]["author"], rows[form["id"]]["owner"]["id"], by_owner(ole).status_code, background

    for agreed in (False, True):
        if agreed:
            consent(owner, pid, OLE)
            with owner.begin() as c:
                c.execute(text("""UPDATE plugin_consent SET background = true, expires_at = now() + interval '1 day'
                                  WHERE plugin_id = :p AND member_id = :m"""), {"p": pid, "m": OLE})
        assert seen() == (ole, ole, 200, agreed)
        with away(owner, column, OLE):
            assert seen() == (None, None, 422, False)
            assert by_owner(ole).text == by_owner(str(uuid7())).text
        assert seen() == (ole, ole, 200, agreed)


@GONE
def test_rolle_ruht(client, owner, slug, plugin, column):  # noqa: F811
    pid, _, token = plugin
    consent(owner, pid, TOM)
    tom = person(owner, pid, TOM)

    def kasse() -> dict:
        return next(r for r in ok(api(client, token, "GET", "/plugin"))["roles"] if r["role"] == "kasse")

    assert kasse()["persons"] == [tom]
    with away(owner, column, TOM):
        assert kasse() == {"role": "kasse", "occupied": False, "unnamed": 0, "persons": []}
    assert kasse()["persons"] == [tom]


@GONE
@pytest.mark.parametrize("kind", ["ExtensionSubmitted", "ExtensionAction"])
def test_webhook_nennt_niemanden(owner, slug, plugin, column, kind):  # noqa: F811
    """Weder aus eigener Handlung (Formular, Knopf) noch mit Zustimmung"""
    pid, aid, _ = plugin
    sid, ole = uuid7(), person(owner, pid, OLE)
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, 'https://example.org/x', 'x', :t)""", i=sid, a=aid, t=[kind])
    payload = {"account_id": str(aid), "namespace": slug, "type": "ui.card", "key": "k", "owner_type": "member",
               "owner_id": str(OLE), "action": "los", "member_id": str(OLE)} if kind == "ExtensionAction" else \
        {"plugin_id": str(pid), "collection": "beleg", "record_id": str(uuid7()), "author": str(OLE), "from_form": True}

    def named() -> str | None:
        e = stored_event(owner, kind, uuid7(), payload)
        enqueue(owner, e)
        d = next(d for d in deliveries(owner, sid) if d.event_id == e.id).payload["data"]
        assert d.get("owner_id") in (None, d["person"])
        return d["person"]

    for agreed in (False, True):
        if agreed:
            consent(owner, pid, OLE)
        assert named() == ole
        with away(owner, column, OLE):
            assert named() is None
        assert named() == ole


def test_plugin_sitzung_bleibt_nach_der_sperre_beendet(owner, as_api, slug, plugin):  # noqa: F811
    raw = handoff(slug, OLE)

    def block(on: bool) -> None:
        with db.tx(ADA) as c:
            assert c.execute(text("SELECT cf_set_app_access(:m, :b, 'Probe')"), {"m": OLE, "b": on}).scalar()

    def session():
        return current_plugin_user(slug, request(), bearer(raw))

    assert session().member_id == OLE
    block(True)
    try:
        with pytest.raises(Problem) as e:
            session()
        assert e.value.code == "invalid_session"
    finally:
        block(False)
    with pytest.raises(Problem):
        session()
    assert current_plugin_user(slug, request(), bearer(handoff(slug, OLE))).member_id == OLE


# ---------------------------------------------------------------- Freigabe verloren (access_grant)


def subscribed(owner, aid, receiver, *types: str):  # noqa: F811
    """Abo auf den Empfänger im Test"""
    sid = uuid7()
    execute(owner, """INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                      VALUES (:i, :a, :u, :s, :t)""", i=sid, a=aid, t=list(types), s=webhooks.encrypt("whsec_probe"),
            u=f"http://127.0.0.1:{receiver.port}/s/200/{sid}")
    return sid


def submitted(owner, pid, record, kind: str = "ExtensionSubmitted"):
    return stored_event(owner, kind, record, {"plugin_id": str(pid), "collection": "beleg", "record_id": str(record),
                                              "author": str(OLE), "from_form": True})


@pytest.mark.parametrize("agreed", [False, True])
def test_ohne_freigabe_ruht_die_zustimmung(client, owner, slug, plugin, agreed):  # noqa: F811
    """Der Dienst kennt die Person nicht mehr, weder aus dem Formular noch aus der Zustimmung. Kommt die Freigabe
    zurück, gilt beides ohne neue Frage unter derselben Kennung."""
    pid, _, token = plugin
    form = ok(call(client, OLE, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {}}), 201)
    ole = person(owner, pid, OLE)
    execute(owner, "UPDATE plugin_subject SET acted_at = now() WHERE plugin_id = :p AND member_id = :m", p=pid, m=OLE)
    if agreed:
        consent(owner, pid, OLE)

    def by_owner(who: str):
        return api(client, token, "GET", LISTED, params={"owner_type": "member", "owner_id": who})

    def seen() -> tuple:
        rows = {r["id"]: r for r in ok(api(client, token, "GET", LISTED))["records"]}
        with owner.connect() as c:
            valid = c.execute(text("SELECT cf_plugin_consent(:p, :m, 'identity', false)"),
                              {"p": pid, "m": OLE}).scalar()
            kept = c.execute(text("SELECT count(*) FROM plugin_consent WHERE plugin_id = :p"), {"p": pid}).scalar()
        r = rows[form["id"]]
        return r["author"], r["owner"]["id"], by_owner(ole).status_code, valid, kept

    assert seen() == (ole, ole, 200, agreed, int(agreed))
    restrict(owner, pid, MIA)
    assert seen() == (None, None, 422, False, int(agreed))
    assert by_owner(ole).text == by_owner(str(uuid7())).text
    restrict(owner, pid, OLE)
    assert seen() == (ole, ole, 200, agreed, int(agreed))
    if agreed:
        r = client.post(f"/api/v1/plugins/{slug}/token", headers={"Authorization": f"Bearer {token_for(OLE)}"})
        assert "consent_required" not in r.text or "identity" not in r.json()["missing"]


@pytest.mark.parametrize("agreed", [False, True])
def test_ohne_freigabe_nennt_kein_ereignis_die_person(owner, slug, plugin, receiver, agreed):  # noqa: F811
    """Auch ein Auftrag, der noch vor dem Verlust angelegt war: Die Nutzdaten entstehen vor jedem Versuch neu."""
    pid, aid, _ = plugin
    ole = person(owner, pid, OLE)
    execute(owner, "UPDATE service_account SET scopes = array_append(scopes, 'members:read') WHERE id = :a", a=aid)
    sid = subscribed(owner, aid, receiver, "ExtensionSubmitted", "ExtensionAction", "RudelMemberJoined")
    if agreed:
        consent(owner, pid, OLE)
    action = {"account_id": str(aid), "namespace": slug, "type": "ui.card", "key": "k", "owner_type": "member",
              "owner_id": str(OLE), "action": "los", "member_id": str(OLE)}

    def named() -> list[str | None]:
        events = [submitted(owner, pid, uuid7()), stored_event(owner, "ExtensionAction", uuid7(), action),
                  stored_event(owner, "RudelMemberJoined", SCHWIMMEN, {"member_id": str(OLE)})]
        for e in events:
            enqueue(owner, e)
        got = {d.event_id: d.payload["data"] for d in deliveries(owner, sid)}
        assert got[events[1].id]["owner_id"] == got[events[1].id]["person"]
        return [got[e.id]["person"] for e in events]

    # der Beitritt ist keine eigene Eingabe, ihn nennt nur die Zustimmung
    before = [ole, ole, ole if agreed else None]
    assert named() == before
    waiting = deliveries(owner, sid)[0]
    restrict(owner, pid, MIA)
    assert named() == [None] * 3
    assert go(receiver, waiting.id) == 1
    sent = next(d for d in deliveries(owner, sid) if d.id == waiting.id)
    assert (sent.status, sent.payload["data"]["person"]) == ("sent", None)
    restrict(owner, pid, OLE)
    assert named() == before


def test_ohne_freigabe_entsteht_keine_kennung(owner, slug, plugin, receiver):  # noqa: F811
    pid, aid, _ = plugin
    consent(owner, pid, OLE)
    restrict(owner, pid, MIA)
    subscribed(owner, aid, receiver, "ExtensionSubmitted")
    enqueue(owner, submitted(owner, pid, uuid7()))
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM plugin_subject WHERE plugin_id = :p AND member_id = :m"),
                         {"p": pid, "m": OLE}).scalar() == 0


@pytest.mark.parametrize("kind", ["MemberDeactivated", "MemberAnonymized", "ConsentRevoked", "ExtensionDeleted"])
def test_loeschmeldungen_gehen_auch_ohne_freigabe(owner, slug, plugin, receiver, kind):  # noqa: F811
    """Sonst bliebe beim Dienst etwas liegen. Beim Datensatz genügt seine ID, die Person nennt er nicht mehr."""
    pid, aid, _ = plugin
    ole, record = person(owner, pid, OLE), uuid7()
    consent(owner, pid, OLE)
    sid = subscribed(owner, aid, receiver, kind)
    restrict(owner, pid, MIA)
    if kind == "ExtensionDeleted":
        e = submitted(owner, pid, record, kind)
        want = {"record_id": str(record), "collection": "beleg", "person": None}
    else:
        e = stored_event(owner, kind, OLE, {"plugin_id": str(pid), "member_id": str(OLE), "kind": None, "scope": None})
        want = {"person": ole} | ({"kind": None, "scope": None} if kind == "ConsentRevoked" else {})
    enqueue(owner, e)
    (d,) = deliveries(owner, sid)
    assert go(receiver, d.id) == 1
    (d,) = deliveries(owner, sid)
    assert (d.status, d.payload["data"]) == ("sent", want)


def test_widerruf_ohne_freigabe_erreicht_den_dienst(client, owner, slug, plugin, receiver):  # noqa: F811
    pid, aid, _ = plugin
    ole = person(owner, pid, OLE)
    consent(owner, pid, OLE)
    sid = subscribed(owner, aid, receiver, "ConsentRevoked")
    restrict(owner, pid, MIA)
    ok(client.delete(f"/api/v1/plugins/{slug}/consent", headers={"Authorization": f"Bearer {token_for(OLE)}"}))
    with owner.connect() as c:
        e = c.execute(text("""SELECT * FROM domain_event WHERE type = 'ConsentRevoked' AND aggregate_id = :m
                              AND payload->>'plugin_id' = :p"""), {"m": OLE, "p": str(pid)}).one()
    enqueue(owner, e)
    assert [d.payload["data"]["person"] for d in deliveries(owner, sid)] == [ole]


def test_rolle_ruht_ohne_freigabe(client, owner, slug, plugin):  # noqa: F811
    pid, _, token = plugin
    consent(owner, pid, TOM)
    restrict(owner, pid, MIA)
    roles = {r["role"]: r for r in ok(api(client, token, "GET", "/plugin"))["roles"]}
    assert roles["kasse"] == {"role": "kasse", "occupied": False, "unnamed": 0, "persons": []}
