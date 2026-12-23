"""„Alles widerrufen“ unter Profil › Plugins: Der Dienst kennt die Person danach auch aus alten Einträgen nicht mehr."""

from sqlalchemy import text

from .conftest import token_for
from .test_integrations import api
from .test_plugin_records import (  # noqa: F401
    ME,
    MIA,
    OLE,
    _clean,
    call,
    consent,
    ok,
    person,
    plugin,
    slug,
)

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


def test_geloeschtes_app_konto_ruht_und_kommt_zurueck(client, owner, slug, plugin):  # noqa: F811
    """In der Bedenkzeit (`app_deletion_at`, 0050) nennt der Server dem Dienst die Person nicht mehr, auch nicht aus
    Formularen und trotz Zustimmung. Stellt sie das Konto wieder her, ist sie unter derselben Kennung wieder da."""
    pid, _, token = plugin
    form = ok(call(client, OLE, "POST", slug, "beleg", params={"ids": "member"}, json={"owner": ME, "data": {}}), 201)
    ole = person(owner, pid, OLE)

    def seen() -> tuple:
        rows = {r["id"]: r for r in ok(api(client, token, "GET", LISTED))["records"]}
        return (rows[form["id"]]["author"],
                api(client, token, "GET", LISTED, params={"owner_type": "member", "owner_id": ole}).status_code)

    def deleted(at: str) -> None:
        with owner.begin() as c:
            c.execute(text(f"UPDATE member SET app_deletion_at = {at} WHERE id = :m"), {"m": OLE})

    for agreed in (False, True):
        if agreed:
            consent(owner, pid, OLE)
        assert seen() == (ole, 200)
        deleted("now()")
        try:
            assert seen() == (None, 422)
        finally:
            deleted("NULL")
        assert seen() == (ole, 200)
