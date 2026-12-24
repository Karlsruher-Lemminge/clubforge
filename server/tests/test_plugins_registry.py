"""Registrierung der Plugins (Migration 0052, plugins/registry.py): lesen in jedem Kontext, Kennungen, Rollen, Gruppen,
Entfernen in der Datenbank, Bindung vorhandener Namespaces.

Die Plugins entstehen hier direkt in der Datenbank; den Weg über die Verwaltung prüft test_plugins_admin.py."""

import json
import os
import re
import subprocess
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError

from clubforge.config import settings
from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.plugins import registry
from clubforge.plugins.manifest import parse_manifest

from .conftest import PERSONAS
from .test_integrations import one, set_modules

ADA, TOM, MIA, PIA, OLE = (PERSONAS[k] for k in ("ada", "tom", "mia", "pia", "ole"))
SCHWIMMEN, KASSE = stable("rudel", "schwimmen"), stable("rudel", "kasse")  # offen, privat
EXAMPLES = Path(__file__).parent / "plugin_manifests"
STARTED = datetime.now(UTC)
CONTEXTS = {"mitglied": {"app.member_id": str(MIA)}, "dienst": {"app.integration_id": str(uuid7())}, "keiner": {}}

# wie die Installation über die Verwaltung (Migration 0055)
EVERYONE = """INSERT INTO access_grant (id, target, plugin_id, subject_type)
              VALUES (gen_random_uuid(), 'plugin', :p, 'everyone')"""


def example(name: str, slug: str, **changes) -> dict:
    """Beispiel-Manifest unter eigenem Namen, damit Tests sich nicht begegnen."""
    doc = json.loads((EXAMPLES / f"{name}.json").read_text(encoding="utf-8"))
    return {**doc, "id": slug, "min_clubforge": "0.1.0", **changes}


def remove_all(owner, slugs: list[str]) -> None:
    """Aufräumen: Plugin, Konto und Namespace, auch im Zustand `removing` (ohne Namen, seit dem Start des Laufs)."""
    with owner.begin() as c:
        ids = c.execute(text("""SELECT p.id, p.account_id FROM plugin p
                                WHERE p.slug = ANY(:s) OR (p.slug IS NULL AND p.created_at >= :t)"""),
                        {"s": slugs, "t": STARTED}).all()
        c.execute(text("DELETE FROM plugin WHERE id = ANY(:i)"), {"i": [r.id for r in ids]})
        c.execute(text("DELETE FROM service_account WHERE id = ANY(:i)"), {"i": [r.account_id for r in ids]})
        c.execute(text("DELETE FROM extension_record WHERE namespace = ANY(:s)"), {"s": slugs})
        c.execute(text("DELETE FROM service_namespace WHERE namespace = ANY(:s)"), {"s": slugs})


def insert(owner, doc: dict, scopes: list[str], *, status: str = "enabled", hosts: tuple = (), roles: tuple = (),
           groups: tuple = ()) -> tuple[UUID, UUID]:
    m = parse_manifest(json.dumps(doc).encode())
    pid, aid, vid = uuid7(), uuid7(), uuid7()
    with owner.begin() as c:
        c.execute(text("INSERT INTO service_account (id, name, scopes) VALUES (:a, :n, :s)"),
                  {"a": aid, "n": f"{m.name.de} {pid}"[:60], "s": [*scopes, f"ext:write:{m.id}"]})
        c.execute(text("INSERT INTO service_namespace (namespace, account_id) VALUES (:n, :a)"), {"n": m.id, "a": aid})
        c.execute(text("""INSERT INTO plugin (id, slug, account_id, status, scopes, scopes_ever, connect_hosts)
                          VALUES (:i, :s, :a, :st, :sc, :sc, :h)"""),
                  {"i": pid, "s": m.id, "a": aid, "st": status, "sc": scopes, "h": list(hosts)})
        c.execute(text("""INSERT INTO plugin_version (id, plugin_id, version, manifest, sha256)
                          VALUES (:v, :p, :n, CAST(:m AS jsonb), 'x')"""),
                  {"v": vid, "p": pid, "n": m.version, "m": m.model_dump_json(by_alias=True, exclude_none=True)})
        c.execute(text("UPDATE plugin SET active_version = :v WHERE id = :p"), {"v": vid, "p": pid})
        for role, club_role, member in roles:
            c.execute(text("INSERT INTO plugin_role VALUES (:p, :r, :c, :m)"),
                      {"p": pid, "r": role, "c": club_role, "m": member})
        for g in groups:
            c.execute(text("INSERT INTO plugin_group VALUES (:p, :g)"), {"p": pid, "g": g})
        # wie der Admin, der ausdrücklich nicht beschränkt; mit Gruppe oder passendem Recht wirkt es nicht (0054)
        c.execute(text("UPDATE plugin SET groups_bound = false WHERE id = :p"), {"p": pid})
        c.execute(text(EVERYONE), {"p": pid})
    return pid, aid


def restrict(owner, pid: UUID, *members: UUID) -> None:
    """Freigabe nur noch für diese Personen; ohne Angabe für niemanden"""
    with owner.begin() as c:
        c.execute(text("DELETE FROM access_grant WHERE plugin_id = :p"), {"p": pid})
        for m in members:
            c.execute(text("""INSERT INTO access_grant (id, target, plugin_id, subject_type, member_id)
                              VALUES (gen_random_uuid(), 'plugin', :p, 'member', :m)"""), {"p": pid, "m": m})


@pytest.fixture
def ctx(api_engine):
    """`ctx("mitglied")` usw.: Verbindung als cf_api in diesem Kontext. Der nächste Aufruf rollt die vorige zurück."""
    last = []

    def close() -> None:
        while last:
            last.pop().close()

    def make(name_or_vars):
        close()
        c = api_engine.connect()
        last.append(c)
        for k, v in (CONTEXTS[name_or_vars] if isinstance(name_or_vars, str) else name_or_vars).items():
            c.execute(text("SELECT set_config(:k, :v, true)"), {"k": k, "v": v})
        return c

    yield make
    close()


@pytest.fixture
def slug():
    return f"pytest-{str(uuid7())[-8:]}"


@pytest.fixture(autouse=True)
def _clean(owner, slug):
    before = one(owner, "SELECT value FROM club_setting WHERE key = 'modules'")
    set_modules(owner, {**(before[0] if before else {}), "integrations": True})
    yield
    remove_all(owner, [slug, f"{slug}-b"])
    set_modules(owner, before[0] if before else None)


# ---------------------------------------------------------------- Lesen


@pytest.mark.parametrize("context", sorted(CONTEXTS))
def test_lesen_geht_in_jedem_kontext(owner, ctx, slug, context):
    pid, aid = insert(owner, example("auslagen", slug), ["identity:roles", "notify:member"],
                      roles=(("kasse", None, MIA),), groups=(SCHWIMMEN,))
    c = ctx(context)
    p = registry.load(c, slug)
    assert p is not None and (p.id, p.account_id, p.slug, p.version, p.status) == (pid, aid, slug, "1.0.0", "enabled")
    assert (p.name.de, p.name.en, p.group_ids) == ("Auslagen", "Expenses", {SCHWIMMEN})
    assert registry.by_account(c, aid) == p == registry.require(c, slug, "identity:roles")
    assert p in registry.load_all(c)
    assert registry.roles(c, pid, MIA) == {"kasse"} and registry.roles(c, pid, ADA) >= {"club_admin"}
    s = registry.subject(c, pid, MIA)
    assert registry.member_of(c, pid, s) == MIA


def test_tabellen_selbst_sieht_nur_die_verwaltung(owner, ctx, slug):
    insert(owner, example("auslagen", slug), [])
    tables = ("service_namespace", "plugin", "plugin_version", "plugin_role", "plugin_group", "plugin_setting")
    for context in CONTEXTS:
        for t in tables:
            assert ctx(context).execute(text(f"SELECT count(*) FROM {t}")).scalar() == 0, (context, t)
    assert ctx({"app.member_id": str(ADA)}).execute(text("SELECT count(*) FROM plugin")).scalar() >= 1
    with pytest.raises(DBAPIError, match="permission denied"):
        ctx({"app.member_id": str(ADA)}).execute(text("SELECT * FROM plugin_subject"))


def test_nicht_eingeschaltet_heisst_nicht_da(owner, ctx, slug):
    pid, aid = insert(owner, example("auslagen", slug), [], status="disabled")
    c = ctx("keiner")
    assert registry.load(c, slug) is None and registry.by_account(c, aid) is None
    assert registry.roles(c, pid, ADA) == frozenset()
    with pytest.raises(Problem) as e:
        registry.require(c, slug)
    assert (e.value.status, e.value.code) == (404, "plugin_not_found")
    with owner.begin() as o:  # eingeschaltet, aber noch nie freigegeben
        o.execute(text("UPDATE plugin SET status = 'enabled', active_version = NULL WHERE id = :p"), {"p": pid})
    assert registry.load(ctx("keiner"), slug) is None


def test_modul_aus_heisst_kein_plugin(owner, ctx, slug):
    insert(owner, example("auslagen", slug), [])
    set_modules(owner, {"integrations": False})
    assert registry.load(ctx("keiner"), slug) is None and registry.load_all(ctx("mitglied")) == []


def test_wirksam_ist_nur_erteilt_und_im_manifest(owner, ctx, slug):
    """`members:read` ist erteilt, steht aber nicht im aktiven Manifest (so nach dem Zurückrollen)."""
    doc = example("trainingsstatistik", slug, connect_hosts=["api.example.org"])
    insert(owner, doc, ["stats:read", "members:read"], hosts=("api.example.org", "alt.example.org"))
    p = registry.require(ctx("keiner"), slug, "stats:read")
    assert p.scopes == {"stats:read"} and p.connect_hosts == {"api.example.org"}
    with pytest.raises(Problem) as e:
        registry.require(ctx("keiner"), slug, "stats:read", "members:read")
    assert (e.value.status, e.value.code, e.value.extra) == (403, "missing_scope", {"scope": "members:read"})


def test_private_gruppe_faellt_sofort_heraus(owner, ctx, slug):
    insert(owner, example("wettkampfkalender", slug), [], groups=(SCHWIMMEN, KASSE))
    assert registry.load(ctx("keiner"), slug).group_ids == {SCHWIMMEN}


# ---------------------------------------------------------------- Kennungen


def test_kennungen_sind_getrennt_und_je_plugin_verschieden(owner, ctx, slug):
    pid, _ = insert(owner, example("auslagen", slug), [])
    other, _ = insert(owner, example("auslagen", f"{slug}-b"), [])
    c = ctx("keiner")
    s, stats = registry.subject(c, pid, MIA), registry.stats_subject(c, pid, MIA)
    foreign = registry.subject(c, other, MIA)
    assert len({s, stats, foreign, MIA}) == 4
    assert s == registry.subject(c, pid, MIA) and stats == registry.stats_subject(c, pid, MIA)
    assert registry.member_of(c, pid, stats) is None  # der Verlauf lässt sich nicht benennen
    assert registry.member_of(c, pid, foreign) is None and registry.member_of(c, pid, uuid7()) is None


def test_gleichzeitig_angelegt_bleibt_eine_kennung(owner, api_engine, slug):
    from concurrent.futures import ThreadPoolExecutor

    pid, _ = insert(owner, example("auslagen", slug), [])

    def get(_) -> UUID:
        with api_engine.begin() as c:
            return registry.subject(c, pid, TOM)

    with ThreadPoolExecutor(5) as pool:
        assert len(set(pool.map(get, range(10)))) == 1


def test_ohne_identitaet_und_fuer_anonymisierte_keine_kennung(owner, ctx, slug):
    anonymous, _ = insert(owner, example("kummerkasten", slug), [])
    known, _ = insert(owner, example("auslagen", f"{slug}-b"), [])
    gone = uuid7()
    with owner.begin() as o:
        o.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, status, anonymized_at)
                          VALUES (:i, 'Ehemaliges Mitglied', 'Ehemaliges', 'Mitglied', 'inactive', now())"""),
                  {"i": gone})
    try:
        for pid, member in ((anonymous, MIA), (known, gone), (known, uuid7()), (uuid7(), MIA)):
            for fn in (registry.subject, registry.stats_subject):
                with pytest.raises(Problem) as e:
                    fn(ctx("keiner"), pid, member)
                assert e.value.code == "no_subject" and str(member) not in json.dumps(e.value.body())
        with owner.begin() as o:  # wer schon eine hat, behält sie, bis der Dienst Bescheid weiß; zurück führt sie nicht
            s = o.execute(text("INSERT INTO plugin_subject (plugin_id, member_id) VALUES (:p, :m) RETURNING subject"),
                          {"p": known, "m": gone}).scalar()
        assert registry.subject(ctx("keiner"), known, gone) == s
        assert registry.member_of(ctx("keiner"), known, s) is None
    finally:
        with owner.begin() as o:
            o.execute(text("DELETE FROM plugin_subject WHERE member_id = :m"), {"m": gone})
            o.execute(text("DELETE FROM rudel_membership WHERE member_id = :m"), {"m": gone})
            o.execute(text("DELETE FROM member WHERE id = :m"), {"m": gone})


# ---------------------------------------------------------------- Rollen, Einstellungen, Dienst


@pytest.mark.parametrize("column", ["app_blocked_at", "app_deletion_at"])
def test_rollen_ueber_vereinsrolle_und_nur_aus_dem_manifest(owner, ctx, slug, column):
    role = one(owner, """SELECT mr.club_role_id AS id, mr.member_id
                         FROM member_role mr JOIN member m ON m.id = mr.member_id
                         WHERE m.status = 'active' AND m.app_blocked_at IS NULL ORDER BY mr.id LIMIT 1""")
    pid, _ = insert(owner, example("auslagen", slug), [],
                    roles=(("projekt", role.id, None), ("kasse", None, OLE), ("alt", None, OLE)))
    c = ctx("keiner")
    assert "projekt" in registry.roles(c, pid, role.member_id)
    assert registry.roles(c, pid, OLE) == {"kasse"}  # „alt“ nennt das Manifest nicht
    with owner.begin() as o:
        o.execute(text(f"UPDATE member SET {column} = now() WHERE id = :m"), {"m": OLE})
    try:
        assert registry.roles(ctx("keiner"), pid, OLE) == frozenset()
    finally:
        with owner.begin() as o:
            o.execute(text(f"UPDATE member SET {column} = NULL WHERE id = :m"), {"m": OLE})


def test_seite_bekommt_nur_freigegebene_einstellungen(owner, ctx, slug):
    doc = example("auslagen", slug)
    doc["settings"].append({"key": "hinweis", "type": "text", "label": {"de": "Hinweis"}, "page": True})
    pid, _ = insert(owner, doc, [])
    with owner.begin() as o:
        o.execute(text("""INSERT INTO plugin_setting (plugin_id, key, value, secret_enc) VALUES
                          (:p, 'hinweis', '"Hallo"', NULL), (:p, 'limit', '50', NULL),
                          (:p, 'buchhaltung_token', NULL, 'x')"""),
                  {"p": pid})
    assert registry.page_settings(ctx("mitglied"), pid) == {"hinweis": "Hallo"}


def test_dienst_liest_nur_das_eigene_plugin(owner, ctx, slug):
    pid, aid = insert(owner, example("auslagen", slug), [], roles=(("kasse", None, MIA),), groups=(SCHWIMMEN, KASSE))
    _, other = insert(owner, example("auslagen", f"{slug}-b"), [])
    own = ctx({"app.integration_id": str(aid)}).execute(text("SELECT cf_plugin_service(NULL)")).scalar()
    assert {"role": "kasse", "member_id": str(MIA)} in own["roles"]
    assert [g["id"] for g in own["groups"]] == [str(SCHWIMMEN)]
    foreign = ctx({"app.integration_id": str(other)}).execute(text("SELECT cf_plugin_service(NULL)")).scalar()
    assert foreign["groups"] == [] and {r["role"] for r in foreign["roles"]} == {"club_admin"}
    for context in CONTEXTS:
        assert ctx(context).execute(text("SELECT cf_plugin_service(NULL)")).scalar() is None


# ---------------------------------------------------------------- Namespace und Entfernen


def test_dienstkonto_kommt_nicht_in_den_namespace_eines_plugins(owner, ctx, slug):
    insert(owner, example("auslagen", slug), [])
    stranger = uuid7()
    with owner.begin() as o:
        o.execute(text("INSERT INTO service_account (id, name, scopes) VALUES (:i, :n, :s)"),
                  {"i": stranger, "n": f"Fremd {slug}", "s": [f"ext:write:{slug}", "ext:write:pytest-frei"]})
    c = ctx({"app.integration_id": str(stranger)})
    try:
        assert c.execute(text("SELECT cf_integration_namespace(:n, true)"), {"n": slug}).scalar() == "taken"
        assert c.execute(text("SELECT cf_integration_may_write(:n)"), {"n": slug}).scalar() is False
        # frei, aber erst nach dem Belegen beschreibbar; ohne Recht lässt sich nichts belegen
        may = text("SELECT cf_integration_may_write('pytest-frei')")
        assert c.execute(may).scalar() is False
        assert c.execute(text("SELECT cf_integration_namespace('pytest-frei', true)")).scalar() == "own"
        assert c.execute(may).scalar() is True
        assert c.execute(text("SELECT cf_integration_namespace('pytest-fremd', true)")).scalar() == "free"
    finally:
        c.rollback()  # hält sonst das Konto fest
        with owner.begin() as o:
            o.execute(text("DELETE FROM service_account WHERE id = :i"), {"i": stranger})


def test_entfernen_nur_als_admin_und_restlos(owner, ctx, slug):
    pid, aid = insert(owner, example("auslagen", slug), ["identity:roles"], roles=(("kasse", None, MIA),),
                      groups=(SCHWIMMEN,))
    with owner.begin() as o:
        o.execute(text("INSERT INTO plugin_subject (plugin_id, member_id) VALUES (:p, :m)"), {"p": pid, "m": MIA})
        o.execute(text("INSERT INTO plugin_setting (plugin_id, key, secret_enc) VALUES (:p, 'k', 'x')"), {"p": pid})
        o.execute(text("""INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, data)
                          VALUES (:i, :a, :n, 'notiz', 'x', 'club', '{"geheim": 1}')"""),
                  {"i": uuid7(), "a": aid, "n": slug})
    with pytest.raises(DBAPIError, match="Vereins-Admins"):
        ctx("mitglied").execute(text("SELECT cf_plugin_remove(:p)"), {"p": pid})
    with owner.begin() as o:
        o.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
        o.execute(text("SELECT cf_plugin_remove(:p)"), {"p": pid})
    left = one(owner, """SELECT status, slug, active_version, scopes, (SELECT count(*) FROM plugin_version v
                         WHERE v.plugin_id = p.id) AS versions FROM plugin p WHERE id = :p""", p=pid)
    assert tuple(left) == ("removing", None, None, [], 0)
    for t in ("plugin_role", "plugin_group", "plugin_setting", "plugin_subject"):
        assert one(owner, f"SELECT count(*) FROM {t} WHERE plugin_id = :p", p=pid)[0] == 0, t
    gone = one(owner, "SELECT data, deleted_at IS NOT NULL FROM extension_record WHERE namespace = :n", n=slug)
    assert tuple(gone) == ({}, True)
    assert one(owner, "SELECT disabled_at IS NOT NULL, scopes FROM service_account WHERE id = :a", a=aid) == (True, [])
    insert(owner, example("auslagen", slug), [])  # der Name ist sofort wieder frei


# ---------------------------------------------------------------- Migration auf Bestand


@pytest.fixture
def old_db():
    """Wegwerf-Datenbank auf dem Stand vor dem Plugin-System."""
    pw = os.environ.get("CF_ADMIN_DB_PASSWORD")
    if not pw:
        pytest.skip("CF_ADMIN_DB_PASSWORD fehlt")
    name = f"cf_plug_{uuid.uuid4().hex[:8]}"
    dsn = f"host={settings.db_host} user=postgres password={pw}"
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'CREATE DATABASE "{name}" OWNER cf_owner')
    with psycopg.connect(f"{dsn} dbname={name}", autocommit=True) as c:
        c.execute("CREATE EXTENSION IF NOT EXISTS pg_search")

    def alembic(*args: str) -> None:
        r = subprocess.run([sys.executable, "-m", "alembic", *args], cwd=Path(__file__).parents[1],
                           env={**os.environ, "CF_DB_NAME": name}, capture_output=True, text=True, timeout=300)
        assert r.returncode == 0, r.stdout + r.stderr

    alembic("upgrade", _before("0052"))
    e = create_engine(settings.db_url.replace(f"/{settings.db_name}", f"/{name}"))
    yield e, alembic
    e.dispose()
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def _before(rev: str) -> str:
    """Die Koordination hängt 0052 beim Zusammenführen um; die Vorgängerin steht nur in der Datei."""
    f = next((Path(__file__).parents[1] / "alembic" / "versions").glob(f"{rev}_*.py"))
    return re.search(r'^down_revision = "(\w+)"', f.read_text(), re.M)[1]


def test_vorhandene_namespaces_bekommt_wer_zuletzt_schrieb(old_db):
    eng, alembic = old_db
    a, b = uuid7(), uuid7()
    with eng.begin() as c:
        for i, n in ((a, "Alt"), (b, "Neu")):
            c.execute(text("INSERT INTO service_account (id, name) VALUES (:i, :n)"), {"i": i, "n": n})
        rec = """INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, data, updated_at)
                 VALUES (:i, :a, :n, 't', :k, 'club', '{}', CAST(:t AS timestamptz))"""
        for acc, ns, key, at in ((a, "einzeln", "x", "2026-01-01"), (a, "doppelt", "x", "2026-01-01"),
                                 (b, "doppelt", "y", "2026-02-01"), (None, "verwaist", "x", "2026-01-01"),
                                 (b, "ueberschrieben", "x", "2026-03-01")):
            c.execute(text(rec), {"i": uuid7(), "a": acc, "n": ns, "k": key, "t": at})
        # „ueberschrieben“: Die Zeile nennt nur das letzte Konto, das erste kennt das Audit-Log
        for acc, at in ((a, "2026-02-01"), (b, "2026-03-01")):
            c.execute(text("""INSERT INTO audit_log (id, at, action, after) VALUES (:i, CAST(:t AS timestamptz),
                              'integration.ext.put', CAST(:d AS jsonb))"""),
                      {"i": uuid7(), "t": at, "d": json.dumps({"namespace": "ueberschrieben", "account_id": str(acc)})})
    alembic("upgrade", "0052")
    with eng.connect() as c:
        bound = dict(c.execute(text("SELECT namespace, account_id FROM service_namespace")).tuples().all())
        log = {r.note: r.after for r in c.execute(text(
            "SELECT note, after FROM audit_log WHERE action = 'integration.namespace.bound'"))}
    assert bound == {"einzeln": a, "doppelt": b, "verwaist": None, "ueberschrieben": b}
    assert set(log) == {"doppelt", "ueberschrieben"}
    assert all(x["account_id"] == str(b) and x["other_accounts"] == [str(a)] for x in log.values())
    alembic("downgrade", "-1")
    alembic("upgrade", "0052")
