"""Migration 0053 und plugins/session.py: wer an Dateien, Zustimmungen und Plugin-Sitzungen kommt, und wer eine
Plugin-Seite benutzt. Die Funktionen laufen hier als cf_api (`as_api`), damit RLS gilt."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from starlette.requests import Request

from clubforge import auth, db
from clubforge.errors import Problem
from clubforge.ids import uuid7
from clubforge.plugins import package, registry, session
from clubforge.plugins.session import PluginUser, current_plugin_user, plugin_tx

from .conftest import token_for
from .test_integrations import one, set_modules
from .test_plugins_registry import ADA, MIA, OLE, _clean, ctx, example, insert, old_db, slug  # noqa: F401

HOUR = timedelta(hours=1)


@pytest.fixture
def as_api(api_engine, monkeypatch):
    """`db.tx` verbindet im Testprozess sonst als Eigentümer, also ohne RLS."""
    monkeypatch.setattr(db, "engine", api_engine)


def request(method: str = "GET", headers: dict | None = None) -> Request:
    raw = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    return Request({"type": "http", "method": method, "path": "/", "query_string": b"", "headers": raw})


def bearer(token: str) -> str:
    return f"Bearer {token}"


def problem(fn, *a, **k) -> tuple[int, str]:
    with pytest.raises(Problem) as e:
        fn(*a, **k)
    return e.value.status, e.value.code


def handoff(slug: str, member=MIA) -> str:  # noqa: F811
    with db.tx(member) as c:
        return session.create_session(c, registry.require(c, slug), member, "start")[0]


def execute(owner, sql: str, **p) -> None:
    with owner.begin() as c:
        c.execute(text(sql), p)


# ---------------------------------------------------------------- Zugriff in der Datenbank


CONSENT = """INSERT INTO plugin_consent (plugin_id, member_id, kind, scope, background, expires_at)
             VALUES (:p, :m, :k, :s, :b, :e)"""


def test_zustimmungen_und_sitzungen_nur_die_eigenen(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    row = {"p": pid, "k": "identity", "s": "identity", "b": False, "e": None}
    execute(owner, CONSENT, **row, m=OLE)
    execute(owner, """INSERT INTO plugin_session (id, token_hash, plugin_id, member_id, page, expires_at)
                      VALUES (:i, :h, :p, :m, 'start', now() + interval '1 hour')""", i=uuid7(), h=slug, p=pid, m=OLE)
    mia = ctx("mitglied")
    mia.execute(text(CONSENT), {**row, "m": MIA})
    assert mia.execute(text("SELECT member_id FROM plugin_consent WHERE plugin_id = :p"), {"p": pid}).all() == [(MIA,)]
    assert mia.execute(text("DELETE FROM plugin_consent WHERE member_id = :m"), {"m": OLE}).rowcount == 0
    with pytest.raises(DBAPIError, match="row-level security"):
        mia.execute(text("UPDATE plugin_consent SET member_id = :m, scope = 'x'"), {"m": ADA})
    for context in ("mitglied", "dienst", "keiner", {"app.member_id": str(ADA)}):  # auch kein Admin
        for t in ("plugin_consent", "plugin_session"):
            n = ctx(context).execute(text(f"SELECT count(*) FROM {t} WHERE member_id = :m"), {"m": OLE}).scalar()
            assert n == 0, (context, t)


def test_zustimmung_passt_zu_art_und_laeuft_im_hintergrund_ab(owner, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    soon = datetime.now(UTC) + HOUR
    bad = [("act", "identity", False, None), ("identity", "act:event.create", False, None),
           ("identity", "commitments:read", True, None), ("sonst", "x", False, None)]
    for k, s, b, e in bad:
        with pytest.raises(DBAPIError, match="check constraint"):
            execute(owner, CONSENT, p=pid, m=MIA, k=k, s=s, b=b, e=e)
    execute(owner, CONSENT, p=pid, m=MIA, k="act", s="act:event.create", b=True, e=soon)


def test_gueltige_zustimmung_in_jedem_kontext(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    now = datetime.now(UTC)
    for s, b, e in (("identity", False, None), ("commitments:read", True, now + HOUR), ("alt", True, now - HOUR)):
        execute(owner, CONSENT, p=pid, m=MIA, k="identity", s=s, b=b, e=e)
    q = text("SELECT cf_plugin_consent(:p, :m, :s, :b)")
    for context in ("mitglied", "dienst", "keiner"):
        c = ctx(context)
        got = {(s, b): c.execute(q, {"p": pid, "m": MIA, "s": s, "b": b}).scalar()
               for s in ("identity", "commitments:read", "alt", "nie") for b in (False, True)}
        assert {k for k, v in got.items() if v} == {("identity", False), ("commitments:read", False),
                                                   ("commitments:read", True)}
        assert c.execute(q, {"p": pid, "m": OLE, "s": "identity", "b": False}).scalar() is False


def test_abgeschaltetes_plugin_sieht_nur_wen_es_kennt(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    slugs = text("SELECT slug, status FROM cf_my_plugins()")
    assert (slug, "enabled") in ctx("mitglied").execute(slugs).all()
    assert ctx("keiner").execute(slugs).all() == [] and ctx("dienst").execute(slugs).all() == []
    execute(owner, "UPDATE plugin SET status = 'disabled' WHERE id = :p", p=pid)
    assert slug not in {s for s, _ in ctx("mitglied").execute(slugs)}
    execute(owner, "INSERT INTO plugin_subject (plugin_id, member_id) VALUES (:p, :m)", p=pid, m=MIA)
    assert (slug, "disabled") in ctx("mitglied").execute(slugs).all()
    assert slug not in {s for s, _ in ctx({"app.member_id": str(OLE)}).execute(slugs)}


# ---------------------------------------------------------------- Dateien


def test_dateien_legt_nur_die_verwaltung_ab(owner, ctx, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), [])
    vid = one(owner, "SELECT active_version FROM plugin WHERE slug = :s", s=slug)[0]
    files = {"index.html": b"<p>", "js/a.js": b"\0\xff"}
    with pytest.raises(DBAPIError, match="row-level security"):
        package.store(ctx("mitglied"), vid, files)
    admin = ctx({"app.member_id": str(ADA)})
    package.store(admin, vid, files)
    package.store(admin, vid, {})
    admin.commit()
    assert ctx("mitglied").execute(text("SELECT count(*) FROM plugin_file")).scalar() == 0
    get = text("SELECT content, mime, connect_hosts, proxied FROM cf_plugin_file(:s, :v, :p)")
    r = ctx("keiner").execute(get, {"s": slug, "v": "1.0.0", "p": "js/a.js"}).one()
    assert (bytes(r.content), r.mime) == (b"\0\xff", "text/javascript; charset=utf-8")


def test_dateien_nur_aus_aktiver_und_vorheriger_fassung(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    ids = {"1.0.0": one(owner, "SELECT active_version FROM plugin WHERE id = :p", p=pid)[0]}
    with owner.begin() as c:
        for v in ("1.1.0", "1.2.0", "1.3.0"):
            ids[v] = uuid7()
            c.execute(text("""INSERT INTO plugin_version (id, plugin_id, version, manifest, sha256)
                              SELECT :i, :p, :v, manifest, 'x' FROM plugin_version WHERE id = :o"""),
                      {"i": ids[v], "p": pid, "v": v, "o": ids["1.0.0"]})
        for i in ids.values():
            package.store(c, i, {"a.js": b"1"})
        c.execute(text("""UPDATE plugin SET previous_version = :a, active_version = :b, pending_version = :c
                          WHERE id = :p"""), {"a": ids["1.1.0"], "b": ids["1.2.0"], "c": ids["1.3.0"], "p": pid})

    def served() -> set[str]:
        c = ctx("keiner")
        return {v for v in ids if c.execute(text("SELECT count(*) FROM cf_plugin_file(:s, :v, 'a.js')"),
                                            {"s": slug, "v": v}).scalar()}

    assert served() == {"1.1.0", "1.2.0"}
    execute(owner, "UPDATE plugin SET status = 'disabled' WHERE id = :p", p=pid)
    assert served() == set()


def test_entfernen_nimmt_alles_mit(owner, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    vid = one(owner, "SELECT active_version FROM plugin WHERE id = :p", p=pid)[0]
    execute(owner, CONSENT, p=pid, m=MIA, k="identity", s="identity", b=False, e=None)
    ev = uuid7()
    with owner.begin() as c:
        package.store(c, vid, {"a.js": b"1"})
        c.execute(text("""INSERT INTO plugin_session (id, token_hash, plugin_id, member_id, page, expires_at)
                          VALUES (:i, :h, :p, :m, 'start', now())"""), {"i": uuid7(), "h": slug, "p": pid, "m": MIA})
        c.execute(text("""INSERT INTO login_ticket (id, kind, token_hash, member_id, plugin_id, page, expires_at)
                          VALUES (:i, 'plugin', :h, :m, :p, 'start', now())"""),
                  {"i": uuid7(), "h": slug, "p": pid, "m": MIA})
        c.execute(text("""INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, payload, via_plugin_id)
                          VALUES (:i, 'PytestVia', 'member', :m, '{}', :p)"""), {"i": ev, "m": MIA, "p": pid})
    with owner.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
        c.execute(text("SELECT cf_plugin_remove(:p)"), {"p": pid})
    for t in ("plugin_consent", "plugin_session", "login_ticket"):
        assert one(owner, f"SELECT count(*) FROM {t} WHERE plugin_id = :p", p=pid)[0] == 0, t
    assert one(owner, "SELECT count(*) FROM plugin_file WHERE version_id = :v", v=vid)[0] == 0
    assert one(owner, "SELECT via_plugin_id FROM domain_event WHERE id = :i", i=ev)[0] == pid  # Verlauf bleibt
    execute(owner, "DELETE FROM domain_event WHERE id = :i", i=ev)


def test_einmal_code_gehoert_zu_einem_plugin(owner):
    for kind, plugin in (("plugin", None), ("sonst", None)):
        with pytest.raises(DBAPIError, match="check constraint"):
            execute(owner, """INSERT INTO login_ticket (id, kind, plugin_id, expires_at)
                              VALUES (:i, :k, :p, now())""", i=uuid7(), k=kind, p=plugin)


# ---------------------------------------------------------------- Wer benutzt die Seite?


def test_in_der_app_mit_der_gewoehnlichen_anmeldung(owner, as_api, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), ["identity:roles"])
    u = current_plugin_user(slug, request(), bearer(token_for(MIA)))
    assert (u.member_id, u.via, u.plugin.id, u.plugin.scopes) == (MIA, "app", pid, {"identity:roles"})
    _, raw = auth.create_session(MIA, "web")
    cookie = {"Cookie": f"{auth.SESSION_COOKIE}={raw}"}
    assert current_plugin_user(slug, request("GET", cookie)).member_id == MIA
    assert problem(current_plugin_user, slug, request("POST", cookie)) == (403, "csrf")
    assert current_plugin_user(slug, request("POST", cookie), None, "1").member_id == MIA
    assert problem(current_plugin_user, slug, request()) == (401, "unauthenticated")
    assert problem(current_plugin_user, f"{slug}-b", request(), bearer(token_for(MIA))) == (404, "plugin_not_found")


def test_plugin_sitzung_gilt_nur_fuer_ihr_plugin(owner, as_api, client, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), [])
    insert(owner, example("auslagen", f"{slug}-b"), [])
    raw = handoff(slug)
    u = current_plugin_user(slug, request("POST"), bearer(raw))  # kein Cookie im Spiel, also ohne X-CF-CSRF
    assert (u.member_id, u.via, u.plugin.slug) == (MIA, "handoff", slug)
    assert problem(current_plugin_user, f"{slug}-b", request(), bearer(raw)) == (401, "invalid_session")
    assert problem(current_plugin_user, slug, request(), bearer(raw + "x")) == (401, "invalid_session")
    # an der übrigen API wertlos, auch als Sitzung im Cookie
    assert client.get("/api/v1/me", headers={"Authorization": bearer(raw)}).status_code == 401
    assert client.get("/api/v1/me", headers={"Cookie": f"{auth.SESSION_COOKIE}={raw}"}).status_code == 401
    assert one(owner, "SELECT count(*) FROM plugin_session WHERE token_hash = :h", h=raw)[0] == 0


@pytest.mark.parametrize(("change", "undo"), [
    ("UPDATE plugin_session SET expires_at = now() WHERE plugin_id = :p", None),
    ("UPDATE plugin_session SET revoked_at = now() WHERE plugin_id = :p", None),
    ("UPDATE plugin SET status = 'disabled' WHERE id = :p", None),
    ("UPDATE member SET app_blocked_at = now() WHERE id = :m", "UPDATE member SET app_blocked_at = NULL WHERE id = :m"),
    ("UPDATE member SET app_deletion_at = now() WHERE id = :m",
     "UPDATE member SET app_deletion_at = NULL WHERE id = :m"),
])
def test_plugin_sitzung_endet_sofort(owner, as_api, slug, change, undo):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    raw = handoff(slug, OLE)
    assert current_plugin_user(slug, request(), bearer(raw)).member_id == OLE
    execute(owner, change, p=pid, m=OLE)
    try:
        assert problem(current_plugin_user, slug, request(), bearer(raw)) == (401, "invalid_session")
    finally:
        if undo:
            execute(owner, undo, m=OLE)


def test_modul_aus_beendet_auch_sitzungen(owner, as_api, slug):  # noqa: F811
    insert(owner, example("auslagen", slug), [])
    raw = handoff(slug)
    set_modules(owner, {"integrations": False})
    assert problem(current_plugin_user, slug, request(), bearer(raw)) == (404, "plugin_not_found")


def test_ohne_identitaet_gibt_es_keinen_benutzer(owner, as_api, slug):  # noqa: F811
    pid, _ = insert(owner, example("kummerkasten", slug), [])
    assert problem(current_plugin_user, slug, request(), bearer(token_for(MIA))) == (409, "identity_none")
    assert problem(handoff, slug) == (409, "identity_none")
    assert one(owner, "SELECT count(*) FROM plugin_session WHERE plugin_id = :p", p=pid)[0] == 0


def test_transaktion_traegt_person_und_plugin(owner, as_api, api_engine, slug):  # noqa: F811
    pid, _ = insert(owner, example("auslagen", slug), [])
    q = text("SELECT cf_member(), cf_plugin(), current_user")
    with db.tx(MIA) as c:
        u = PluginUser(registry.require(c, slug), MIA, "app")
        assert c.execute(q).one() == (MIA, None, "cf_api")
    with plugin_tx(u) as c:
        assert c.execute(q).one() == (MIA, pid, "cf_api")
    with api_engine.connect() as c:  # nichts bleibt an der Verbindung hängen
        assert c.execute(q).one() == (None, None, "cf_api")


# ---------------------------------------------------------------- Migration


def test_zurueck_und_wieder_vor(old_db):  # noqa: F811
    eng, alembic = old_db
    alembic("upgrade", "0053")
    with eng.begin() as c:
        aid, pid, mid = uuid7(), uuid7(), uuid7()
        c.execute(text("INSERT INTO service_account (id, name) VALUES (:a, 'x')"), {"a": aid})
        c.execute(text("INSERT INTO service_namespace (namespace, account_id) VALUES ('probe', :a)"), {"a": aid})
        c.execute(text("INSERT INTO plugin (id, slug, account_id, status) VALUES (:p, 'probe', :a, 'enabled')"),
                  {"p": pid, "a": aid})
        c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, status)
                          VALUES (:m, 'Test Person', 'Test', 'Person', 'active')"""), {"m": mid})
        for kind, p in (("plugin", pid), ("grant", None)):
            c.execute(text("""INSERT INTO login_ticket (id, kind, member_id, plugin_id, expires_at)
                              VALUES (:i, :k, :m, :p, now())"""), {"i": uuid.uuid4(), "k": kind, "m": mid, "p": p})
    alembic("downgrade", "0052")
    with eng.connect() as c:
        assert c.execute(text("SELECT kind FROM login_ticket")).scalars().all() == ["grant"]
    alembic("upgrade", "0053")
