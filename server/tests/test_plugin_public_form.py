"""Öffentliche Formulare der Plugins (Migration 0079, plugins/public_form.py): der einzige Weg, auf dem jemand ohne
Anmeldung in den Verein schreibt. Geprüft wird vor allem, dass Ungeprüftes nirgends sonst auftaucht."""

import html
import json
import re
import time
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from clubforge import integrations, login_email
from clubforge.ids import uuid7
from clubforge.plugins import jobs, public_form
from clubforge.plugins.manifest import ManifestError, parse_manifest

from .conftest import token_for
from .test_chats import wait_dispatched
from .test_integrations import api, one
from .test_plugin_records import call, ok, problem
from .test_plugin_records_db import manifest
from .test_plugin_web import execute, handoff
from .test_plugins_registry import ADA, MIA, TOM, _clean, ctx, insert, slug  # noqa: F401

SCHEMA = {"type": "object", "required": ["name", "sparte"], "properties": {
    "name": {"type": "string", "minLength": 2, "maxLength": 60}, "sparte": {"type": "string"},
    "alter": {"type": "integer", "minimum": 0, "maximum": 120}, "text": {"type": "string", "maxLength": 500},
    "ab": {"type": "string", "format": "date"}, "foto": {"type": "boolean"}}}
FORM = {"id": "probe", "title": {"de": "Probetraining", "en": "Trial session"}, "collection": "anfragen",
        "text": {"de": "Komm vorbei"}, "review": ["kasse"], "keep_days": 14, "fields": [
            {"field": "name", "label": {"de": "Dein Name"}, "kind": "text"},
            {"field": "sparte", "label": {"de": "Sparte"}, "kind": "select", "options": [
                {"value": "schwimmen", "label": {"de": "Schwimmen"}}, {"value": "rad", "label": {"de": "Rad"}}]},
            {"field": "alter", "label": {"de": "Alter"}, "kind": "number"},
            {"field": "ab", "label": {"de": "Ab wann"}, "kind": "date"},
            {"field": "foto", "label": {"de": "Fotos sind in Ordnung"}, "kind": "boolean"},
            {"field": "text", "label": {"de": "Nachricht"}, "kind": "multiline"}]}
GOOD = {"f.name": "Kim Beispiel", "f.sparte": "rad", "f.alter": "12", "f.ab": "2027-01-10", "f.foto": "1",
        "f.text": "Hallo\r\nzusammen"}


def doc_for(slug: str, form: dict = FORM, **changes) -> dict:  # noqa: F811
    rights = ["role:kasse", "plugin"]
    return manifest(slug, {"anfragen": {"schema": SCHEMA, "owner": "club", "read": rights, "write": rights,
                                        "sync": False}}, public_forms=[form], **changes)


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    """Formular „Probetraining“, noch zu; Kasse (Tom) prüft"""
    forget(owner)
    pid, aid = insert(owner, doc_for(slug), [], roles=(("kasse", None, TOM),))
    # ohne Adresse des Dienstes widerriefe das Öffnen des Formulars sein Token
    execute(owner, "UPDATE plugin SET service_url = 'https://example.org/dienst' WHERE id = :p", p=pid)
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    yield pid, aid, raw
    forget(owner)


def forget(owner) -> None:
    execute(owner, "DELETE FROM login_attempt WHERE kind IN ('form', 'form_ip')")


def waiting(owner, pid: UUID) -> list:
    with owner.connect() as c:
        return c.execute(text("SELECT * FROM plugin_submission WHERE plugin_id = :p ORDER BY created_at"),
                         {"p": pid}).all()


def patch(client, slug: str, body: dict, who: UUID = ADA):  # noqa: F811
    return client.patch(f"/api/v1/admin/plugins/{slug}", json=body,
                        headers={"Authorization": f"Bearer {token_for(who)}"})


def opened(client, slug: str) -> None:  # noqa: F811
    ok(patch(client, slug, {"public_forms": ["probe"]}))


def token(pid: UUID, age: float = 60, form: str = "probe") -> str:
    """Formular, das vor `age` Sekunden aufgerufen wurde"""
    ms = int((time.time() - age) * 1000)
    return public_form.seal(pid, form, UUID(int=(uuid7().int & ((1 << 80) - 1)) | (ms << 80)))


def send(client, slug: str, pid: UUID, form: str = "probe", **more):  # noqa: F811
    data = {"token": token(pid), public_form.TRAP: "", **GOOD, **more}
    return client.post(f"/formular/{slug}/{form}", content=urlencode(data),
                       headers={"Content-Type": "application/x-www-form-urlencoded"})


def review(client, slug: str, who: UUID = TOM, method: str = "GET", path: str = ""):  # noqa: F811
    return client.request(method, f"/api/v1/plugins/{slug}/submissions{path}",
                          headers={"Authorization": f"Bearer {token_for(who)}"})


# ---------------------------------------------------------------- Öffnen


def test_zu_bis_der_admin_es_oeffnet(client, owner, slug, plugin):  # noqa: F811
    """Zu, unbekannt und abgeschaltet sehen von außen gleich aus"""
    url = f"/formular/{slug}/probe"
    shut = client.get(url)
    assert shut.status_code == 404 and send(client, slug, plugin[0]).status_code == 404
    assert client.get("/formular/gibt-es-nicht/probe").text == client.get(f"/formular/{slug}/anderes").text == shut.text
    assert problem(patch(client, slug, {"public_forms": ["anderes"]})) == (422, "invalid_form")
    assert patch(client, slug, {"public_forms": ["probe"]}, MIA).status_code == 403
    opened(client, slug)
    r = client.get(url)
    assert r.status_code == 200 and "Dein Name" in r.text and "14 Tagen" in r.text
    csp = r.headers["content-security-policy"]
    assert "script" not in csp and "default-src 'none'" in csp and "<script" not in r.text
    assert r.headers["cache-control"] == "no-store" and "set-cookie" not in r.headers
    assert "Trial session" in client.get(url, headers={"Accept-Language": "en"}).text
    ok(patch(client, slug, {"status": "disabled"}))
    assert client.get(url).status_code == 404 and send(client, slug, plugin[0]).status_code == 404
    ok(patch(client, slug, {"status": "enabled", "public_forms": []}))
    assert client.get(url).status_code == 404 and waiting(owner, plugin[0]) == []


def test_geaendertes_formular_ist_wieder_zu(client, owner, slug, plugin):  # noqa: F811
    """Der Admin öffnet eine bestimmte Fassung: Neue Felder oder Regeln der Sammlung verlangen eine neue Entscheidung"""
    opened(client, slug)
    before = doc_for(slug)
    for change in (doc_for(slug, {**FORM, "fields": FORM["fields"][:5]}), doc_for(slug, {**FORM, "keep_days": 90}),
                   {**before, "collections": {"anfragen": {**before["collections"]["anfragen"],
                                                           "read": ["viewers", "plugin"]}}}):
        for doc, status in ((change, 404), (before, 200)):
            m = parse_manifest(json.dumps(doc).encode()).model_dump_json(by_alias=True, exclude_none=True)
            execute(owner, "UPDATE plugin_version SET manifest = CAST(:m AS jsonb) WHERE plugin_id = :p",
                    m=m, p=plugin[0])
            assert client.get(f"/formular/{slug}/probe").status_code == status
            assert (send(client, slug, plugin[0]).status_code == 200) == (status == 200)


def test_nicht_fuer_beschraenkte_plugins(client, owner, slug, plugin):  # noqa: F811
    """Am Verein darf ein beschränktes Plugin nichts anlegen; die Einsendungen ließen sich nie übernehmen"""
    execute(owner, "UPDATE plugin SET groups_bound = true WHERE id = :p", p=plugin[0])
    assert problem(patch(client, slug, {"public_forms": ["probe"]})) == (422, "form_restricted")


@pytest.mark.parametrize("change, path", [
    ({"collection": "fehlt"}, "/public_forms/0/collection"), ({"review": ["fremd"]}, "/public_forms/0/review/0"),
    ({"review": ["club_admin"]}, "/public_forms/0/review/0"),  # steht nicht unter `write`
    ({"fields": FORM["fields"][1:]}, "/public_forms/0/fields"),  # Pflichtfeld fehlt
])
def test_manifest(change, path):
    with pytest.raises(ManifestError) as e:
        parse_manifest(json.dumps(doc_for("pytest-x", {**FORM, **change})).encode())
    assert path in {i.path for i in e.value.issues}


def test_manifest_ohne_personen_und_nur_am_verein():
    doc = doc_for("pytest-x")
    c = doc["collections"]["anfragen"]
    c["schema"] = {**SCHEMA, "properties": {**SCHEMA["properties"], "wer": {"type": "string", "format": "uuid"}}}
    doc["public_forms"] = [{**FORM, "fields": [*FORM["fields"], {"field": "wer", "label": {"de": "Wer"},
                                                               "kind": "member"}]}]
    c["owner"] = "member"
    with pytest.raises(ManifestError) as e:
        parse_manifest(json.dumps(doc).encode())
    assert {"/public_forms/0/fields/6/kind", "/public_forms/0/collection"} <= {i.path for i in e.value.issues}


# ---------------------------------------------------------------- Absenden


def test_wartet_unsichtbar_und_wird_uebernommen(client, owner, slug, plugin):  # noqa: F811
    pid, _, raw = plugin
    opened(client, slug)
    assert "Angekommen" in send(client, slug, pid).text
    row, = waiting(owner, pid)
    want = {"name": "Kim Beispiel", "sparte": "rad", "alter": 12, "ab": "2027-01-10", "foto": True,
            "text": "Hallo\nzusammen"}
    assert row.data == want and timedelta(days=13, hours=23) < row.expires_at - datetime.now(UTC) <= timedelta(days=14)
    # Weder die Kasse noch der Dienst noch die Ausfuhr sehen es, bevor jemand es übernimmt
    assert ok(call(client, TOM, "GET", slug, "anfragen"))["records"] == []
    assert ok(api(client, raw, "GET", "/plugin/records/anfragen"))["records"] == []
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM plugin_record WHERE plugin_id = :p"), {"p": pid}).scalar() == 0
    form, = ok(review(client, slug))
    assert (form["id"], [f["field"] for f in form["fields"]][:2]) == ("probe", ["name", "sparte"])
    assert [x["data"] for x in form["waiting"]] == [want]
    assert ok(review(client, slug, MIA)) == [] == ok(review(client, slug, ADA))  # Admin ohne die Rolle
    mine = {p["slug"]: p["submissions"] for p in client.get("/api/v1/plugins", headers={
        "Authorization": f"Bearer {token_for(TOM)}"}).json()}
    assert mine[slug] == 1
    path = f"/{row.id}"
    for who in (MIA, ADA):
        assert problem(review(client, slug, who, "POST", f"{path}/accept")) == (404, "submission_not_found")
        assert review(client, slug, who, "DELETE", path).status_code == 404
    assert ok(review(client, slug, TOM, "POST", f"{path}/accept")) == {"id": str(row.id)}
    record, = ok(call(client, TOM, "GET", slug, "anfragen"))["records"]
    assert (record["id"], record["data"]) == (str(row.id), want) and waiting(owner, pid) == []
    assert review(client, slug, TOM, "POST", f"{path}/accept").status_code == 404
    note = one(owner, """SELECT before, after, actor_id FROM audit_log WHERE action = 'plugin_submission.accept'
                         AND target_id = :p""", p=pid)
    assert note.actor_id == TOM and "Kim" not in str(note.after) and note.after["record"] == str(row.id)


def test_ablehnen_loescht(client, owner, slug, plugin):  # noqa: F811
    opened(client, slug)
    send(client, slug, plugin[0])
    row, = waiting(owner, plugin[0])
    ok(review(client, slug, TOM, "DELETE", f"/{row.id}"))
    assert waiting(owner, plugin[0]) == [] and ok(call(client, TOM, "GET", slug, "anfragen"))["records"] == []


@pytest.mark.parametrize("how", ["aus", "update"])
def test_wartendes_bleibt_pruefbar_wenn_das_formular_zugeht(client, owner, slug, plugin, how):  # noqa: F811
    opened(client, slug)
    send(client, slug, plugin[0])
    if how == "aus":
        ok(patch(client, slug, {"public_forms": []}))
    else:
        m = parse_manifest(json.dumps(doc_for(slug, {**FORM, "keep_days": 90})).encode())
        execute(owner, "UPDATE plugin_version SET manifest = CAST(:m AS jsonb) WHERE plugin_id = :p",
                m=m.model_dump_json(by_alias=True, exclude_none=True), p=plugin[0])
    assert client.get(f"/formular/{slug}/probe").status_code == 404
    form, = ok(review(client, slug))
    ok(review(client, slug, TOM, "POST", f"/{form['waiting'][0]['id']}/accept"))
    assert len(ok(call(client, TOM, "GET", slug, "anfragen"))["records"]) == 1


def test_scheitert_die_uebernahme_wartet_sie_weiter(client, owner, slug, plugin):  # noqa: F811
    opened(client, slug)
    send(client, slug, plugin[0])
    row, = waiting(owner, plugin[0])
    execute(owner, "UPDATE plugin SET groups_bound = true WHERE id = :p", p=plugin[0])
    assert review(client, slug, TOM, "POST", f"/{row.id}/accept").status_code == 403
    assert [r.id for r in waiting(owner, plugin[0])] == [row.id]


def test_eine_seite_des_plugins_liest_nichts(client, slug, plugin):  # noqa: F811
    opened(client, slug)
    r = client.get(f"/api/v1/plugins/{slug}/submissions",
                   headers={"Authorization": f"Bearer {handoff(slug, TOM)}"})
    assert problem(r) == (403, "app_required")


@pytest.mark.parametrize("more, field", [
    ({"f.name": ""}, "name"), ({"f.name": "K"}, "name"), ({"f.sparte": "geheim"}, "sparte"),
    ({"f.alter": "1e999"}, "alter"),
    ({"f.alter": "zwölf"}, "alter"), ({"f.alter": "12,5"}, "alter"), ({"f.ab": "10.01.2027"}, "ab"),
])
def test_falsche_angaben_bleiben_stehen(client, owner, slug, plugin, more, field):  # noqa: F811
    opened(client, slug)
    r = send(client, slug, plugin[0], **more)
    assert r.status_code == 422 and waiting(owner, plugin[0]) == []
    n = [f["field"] for f in FORM["fields"]].index(field) + 1
    assert re.findall(r'id="feld-(\d)-fehler"', r.text) == [str(n)] and 'aria-invalid="true"' in r.text
    assert "zusammen</textarea>" in r.text  # die übrigen Eingaben sind noch da


def test_eingaben_sind_nur_text(client, slug, plugin):  # noqa: F811
    opened(client, slug)
    evil = '"><script>alert(1)</script>'
    r = send(client, slug, plugin[0], **{"f.name": evil, "f.text": "</textarea>" + evil, "f.alter": evil, "f.x": evil})
    assert r.status_code == 422 and "<script" not in r.text and html.escape(evil, quote=True)[:10] in r.text.replace(
        "&#34;", "&quot;")
    assert r.text.count("</textarea>") == 1


def test_formular_token(client, owner, slug, plugin):  # noqa: F811
    pid = plugin[0]
    opened(client, slug)
    for bad in (token(pid, 1), token(pid, 25 * 3600), token(pid, form="anderes"), token(uuid7()), "", "x.y",
                f"{uuid7()}.{'0' * 64}"):
        r = send(client, slug, pid, token=bad)
        assert r.status_code == 409 and "Kim Beispiel" in r.text, bad
    assert send(client, slug, pid, **{public_form.TRAP: "https://example.org"}).status_code == 409
    assert waiting(owner, pid) == []
    # Neu laden nach dem Absenden: dieselbe Einsendung
    same = token(pid)
    assert [send(client, slug, pid, token=same).status_code for _ in range(2)] == [200, 200]
    assert len(waiting(owner, pid)) == 1


def test_grenzen(client, owner, slug, plugin):  # noqa: F811
    pid = plugin[0]
    opened(client, slug)
    # Tests kommen aus dem Docker-Netz, dort gilt je Anschluss das Zehnfache und die Grenze des Formulars greift zuerst
    codes = [send(client, slug, pid).status_code for _ in range(61)]
    assert codes == [200] * 60 + [429] and len(waiting(owner, pid)) == 60
    forget(owner)
    execute(owner, """INSERT INTO plugin_submission (id, plugin_id, form, data, expires_at)
                      SELECT gen_random_uuid(), :p, 'probe', '{}', now() + interval '1 day'
                      FROM generate_series(1, 140)""", p=pid)
    assert send(client, slug, pid).status_code == 503 and len(waiting(owner, pid)) == 200
    big = client.post(f"/formular/{slug}/probe", content="f.text=" + "x" * 300_000)
    assert big.status_code == 413


def test_ipv6_zaehlt_das_netz():
    class Req:
        def __init__(self, host: str) -> None:
            self.client = type("C", (), {"host": host})

    a, b, c = (login_email._client_ip(Req(h)) for h in ("2001:db8::1", "2001:db8::ffff:2", "2001:db8:0:1::1"))
    assert a == b != c and login_email._client_ip(Req("192.0.2.7")) == "192.0.2.7"


def test_frist(client, owner, slug, plugin):  # noqa: F811
    opened(client, slug)
    send(client, slug, plugin[0])
    for days, left in ((13, 1), (15, 0)):
        with owner.begin() as c:
            jobs.housekeeping(c, datetime.now(UTC) + timedelta(days=days))
        assert len(waiting(owner, plugin[0])) == left


def test_glocke_meldet_nur_die_erste_ohne_inhalt(client, owner, slug, plugin):  # noqa: F811
    opened(client, slug)
    send(client, slug, plugin[0])
    send(client, slug, plugin[0])
    wait_dispatched(owner, plugin[0])
    with owner.connect() as c:
        got = c.execute(text("""SELECT member_id, title, body, target_url FROM notification
                                WHERE type = 'plugin_submission' AND target_url = :u"""),
                        {"u": f"/einsendungen/{slug}"}).all()
    assert [(r.member_id, r.title) for r in got] == [(TOM, "Neue Einsendung: Probetraining")]
    assert "Kim" not in got[0].body


# ---------------------------------------------------------------- Rechte in der Datenbank


def test_die_api_schreibt_nicht_selbst(owner, ctx, slug, plugin):  # noqa: F811
    execute(owner, """INSERT INTO plugin_submission (id, plugin_id, form, data, expires_at)
                      VALUES (:i, :p, 'probe', '{}', now() + interval '1 day')""", i=uuid7(), p=plugin[0])
    count = "SELECT count(*) FROM plugin_submission WHERE plugin_id = :p"
    for who, n in ((TOM, 1), (MIA, 0), (ADA, 0)):
        assert ctx({"app.member_id": str(who)}).execute(text(count), {"p": plugin[0]}).scalar() == n
    assert ctx({}).execute(text(count), {"p": plugin[0]}).scalar() == 0
    assert ctx({}).execute(text("SELECT cf_plugin_submit(:i, :p, 'probe', 'x', '{}')"),
                           {"i": uuid7(), "p": plugin[0]}).scalar() == "closed"
    for sql in ("INSERT INTO plugin_submission (id, plugin_id, form, data, expires_at) "
                "VALUES (gen_random_uuid(), :p, 'probe', '{}', now())",
                "UPDATE plugin_submission SET data = '{}' WHERE plugin_id = :p"):
        with pytest.raises(ProgrammingError):
            ctx({"app.member_id": str(TOM)}).execute(text(sql), {"p": plugin[0]})


def test_ein_anschluss_sperrt_das_formular_nicht_fuer_alle(client, owner, slug, plugin):  # noqa: F811
    """Was an der Grenze je Anschluss scheitert, zählt nicht für das Formular"""
    opened(client, slug)
    ok_ = send(client, slug, plugin[0])
    assert ok_.status_code == 200, ok_.text
    with owner.begin() as c:  # Der Anschluss dieser Anfrage hat danach seine Grenze erreicht
        c.execute(text("""INSERT INTO login_attempt (kind, key_hash)
                          SELECT 'form_ip', key_hash FROM login_attempt, generate_series(1, 400)
                          WHERE kind = 'form_ip'"""))
    assert [send(client, slug, plugin[0]).status_code for _ in range(3)] == [429] * 3
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM login_attempt WHERE kind = 'form'")).scalar() == 1
