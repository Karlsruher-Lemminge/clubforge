"""„Alles widerrufen“ unter Profil › Plugins: Der Dienst kennt die Person danach auch aus alten Einträgen nicht mehr."""

from contextlib import contextmanager

import pytest
from sqlalchemy import text

from clubforge import db
from clubforge.errors import Problem
from clubforge.ids import uuid7
from clubforge.plugins.session import current_plugin_user

from .conftest import token_for
from .test_integrations import api, deliveries, enqueue, stored_event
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
