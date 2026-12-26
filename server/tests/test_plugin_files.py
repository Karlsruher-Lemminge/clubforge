"""Dateien an Datensätzen der Plugins (Migration 0078, plugins/files.py). Hochladen braucht S3; die Regeln beim
Anhängen prüfen eingetragene Zeilen, damit sie auch ohne S3 laufen."""

import json
import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from clubforge import files, integrations, lifecycle
from clubforge.config import settings
from clubforge.ids import stable, uuid7
from clubforge.plugins import files as plugin_files
from clubforge.storage import Client

from .conftest import token_for
from .test_attachments import jpeg_with_exif, png, real_pdf, track
from .test_integrations import api, one
from .test_plugin_records import CLUB, ME, call, ok, problem
from .test_plugin_records_db import consent, manifest
from .test_plugin_web import as_api, execute, handoff  # noqa: F401
from .test_plugins_registry import ADA, MIA, OLE, TOM, _clean, ctx, insert, slug  # noqa: F401
from .test_privacy import make_member

needs_s3 = pytest.mark.skipif(not settings.s3.enabled, reason="ohne S3")
SCHEMA = {"type": "object", "properties": {
    "text": {"type": "string"}, "belege": {"type": "array", "items": {"type": "string", "format": "file"}}}}


def rules(owner_type: str, read: list[str], write: list[str], **more) -> dict:
    return {"schema": SCHEMA, "owner": owner_type, "read": read, "write": write, "sync": False, "files": {}, **more}


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    """Beleg an der Person (Kasse und Dienst lesen), Pinnwand am Verein (alle lesen und schreiben)"""
    everyone = ["viewers", "plugin"]
    doc = manifest(slug, {
        "beleg": rules("member", ["author", "role:kasse", "plugin"], ["author", "role:kasse", "plugin"]),
        "wand": rules("club", everyone, everyone),
        "klein": rules("club", everyone, everyone, files={"types": ["pdf"], "max_mb": 1}),
        "ohne": {**rules("club", everyone, everyone), "schema": {"type": "object", "properties": {
            "text": {"type": "string"}}}, "files": None}})
    del doc["collections"]["ohne"]["files"]
    pid, aid = insert(owner, doc, [], roles=(("kasse", None, TOM),))
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    for m in (MIA, TOM, OLE):
        consent(owner, pid, m)
    yield pid, aid, raw
    ids = [r[0] for r in rows(owner, "SELECT id FROM plugin_record_file WHERE plugin_id = :p", p=pid)]
    execute(owner, "DELETE FROM plugin_record_file WHERE plugin_id = :p", p=pid)
    if settings.s3.enabled:
        files.purge_files(datetime.now(UTC) + timedelta(seconds=5), only=ids)
    execute(owner, "DELETE FROM file WHERE id = ANY(:i)", i=ids)


def rows(owner, sql: str, **p):
    with owner.connect() as c:
        return c.execute(text(sql), p).all()


def upload(client, who: UUID | str, slug: str, data: bytes, collection: str = "wand",  # noqa: F811
           name: str = "a.png"):
    token = who if isinstance(who, str) else token_for(who)
    return client.post(f"/api/v1/plugins/{slug}/files/{collection}", params={"name": name}, content=data,
                       headers={"Authorization": f"Bearer {token}"})


def ready(owner, pid: UUID, m: UUID, collection: str = "wand", *, size: int = 10, purge: str = "1 day") -> str:
    """Datei wie nach dem Hochladen, ohne Inhalt in S3"""
    i = uuid7()
    execute(owner, """INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, key_base, variants,
                                        purge_after)
                      VALUES (:i, :m, 'file', 'plugin', 'application/pdf', :s, 'a.pdf', 'x', '[]',
                              now() + CAST(:t AS interval))""", i=i, m=m, s=size, t=purge)
    execute(owner, """INSERT INTO plugin_record_file (id, plugin_id, collection, uploaded_by, kind, mime, size, name)
                      VALUES (:i, :p, :c, :m, 'file', 'application/pdf', :s, 'a.pdf')""",
            i=i, p=pid, c=collection, m=m, s=size)
    return str(i)


def put(client, who, slug: str, ids: list[str], *, to: str = "wand", id_: str | None = None, own=CLUB, **more):  # noqa: F811
    data = {"data": {"belege": ids, **more}}
    if id_:
        return call(client, who, "PUT", slug, f"{to}/{id_}", json=data)
    return call(client, who, "POST", slug, to, json={"owner": own, **data})


def get(client, who, slug: str, r: dict, file: str, **params):  # noqa: F811
    return call(client, who, "GET", slug, f"{r['collection']}/{r['id']}/files/{file}", params=params)


def due(owner, file: str) -> bool | None:
    """Zum Löschen vorgemerkt; None: hängt und bleibt"""
    return one(owner, "SELECT purge_after <= now() FROM file WHERE id = :i", i=UUID(file))[0]


# ---------------------------------------------------------------- Hochladen und lesen (S3)


@needs_s3
def test_bild_von_anfang_bis_ende(client, owner, slug, plugin):  # noqa: F811
    f = ok(upload(client, MIA, slug, jpeg_with_exif(), "beleg", "Quittung ä.jpg"), 201)
    assert (f["kind"], f["mime"], f["width"], f["height"]) == ("image", "image/webp", 200, 400)
    assert due(owner, f["id"]) is False  # wartet noch
    r = ok(put(client, MIA, slug, [f["id"]], to="beleg", own=ME), 201)
    assert r["files"] == [f] and due(owner, f["id"]) is None
    for who in (MIA, TOM):
        got = get(client, who, slug, r, f["id"])
        assert got.status_code == 200 and len(got.content) == f["size"] and b"Testkamera" not in got.content
        assert got.headers["content-type"] == "image/webp" and got.headers["x-content-type-options"] == "nosniff"
        assert got.headers["content-disposition"].startswith("attachment")
        assert "no-store" in got.headers["cache-control"]
        assert got.headers["content-security-policy"] == files.CSP
    assert get(client, MIA, slug, r, f["id"], variant="preview").status_code == 200
    # wer den Datensatz nicht liest, bekommt auch die Datei nicht, und erfährt nicht, ob es sie gibt
    assert problem(get(client, OLE, slug, r, f["id"])) == (404, "not_found")
    service = api(client, plugin[2], "GET", f"/plugin/records/beleg/{r['id']}/files/{f['id']}")
    assert service.status_code == 200 and len(service.content) == f["size"]
    assert ok(api(client, plugin[2], "GET", f"/plugin/records/beleg/{r['id']}"))["files"] == [f]
    ok(call(client, MIA, "DELETE", slug, f"beleg/{r['id']}"))
    assert due(owner, f["id"]) is True
    assert files.purge_files(datetime.now(UTC) + timedelta(seconds=5), only=[UUID(f["id"])]) == 1
    with pytest.raises(FileNotFoundError):
        Client().get(files.object_key(UUID(f["id"]), "full"))


@needs_s3
def test_was_eine_sammlung_annimmt(client, owner, slug, plugin):  # noqa: F811
    assert problem(upload(client, MIA, slug, png(), "ohne")) == (422, "no_files")
    assert problem(upload(client, MIA, slug, png(), "gibtsnicht"))[0] == 404
    assert problem(upload(client, MIA, slug, png(), "klein")) == (415, "unsupported_type")
    assert problem(upload(client, MIA, slug, track(20), "wand", "a.gpx")) == (415, "unsupported_type")
    big = real_pdf() + b"\n%" + os.urandom(1_100_000).hex().encode()
    assert problem(upload(client, MIA, slug, big, "klein", "a.pdf")) == (413, "too_large")
    f = ok(upload(client, MIA, slug, real_pdf(), "klein", "a.pdf"), 201)
    assert (f["kind"], f["mime"]) == ("file", "application/pdf")
    r = ok(put(client, MIA, slug, [f["id"]], to="klein"), 201)
    assert problem(get(client, MIA, slug, r, f["id"], variant="preview")) == (404, "not_found")
    assert rows(owner, "SELECT 1 FROM plugin_record_file WHERE plugin_id = :p AND record_id IS NULL", p=plugin[0]) == []


@needs_s3
def test_seite_ohne_zustimmung(client, owner, slug, plugin, as_api):  # noqa: F811
    page = handoff(slug, ADA)
    assert problem(upload(client, page, slug, png())) == (403, "consent_required")
    consent(owner, plugin[0], ADA)
    f = ok(upload(client, page, slug, png()), 201)
    r = ok(put(client, page, slug, [f["id"]]), 201)
    assert get(client, page, slug, r, f["id"]).status_code == 200


@needs_s3
def test_platz_je_plugin_und_person(client, owner, slug, plugin, monkeypatch):  # noqa: F811
    share = plugin_files.MAX_BYTES // plugin_files.PERSON_SHARE
    ready(owner, plugin[0], MIA, size=share)
    execute(owner, "UPDATE file SET created_at = now() - interval '2 days' WHERE uploaded_by = :m AND size = :s",
            m=MIA, s=share)
    assert problem(upload(client, MIA, slug, png())) == (422, "quota_exceeded")
    assert upload(client, OLE, slug, png()).status_code == 201
    for m in (OLE, TOM, ADA):
        ready(owner, plugin[0], m, size=share - 1000)
        execute(owner, "UPDATE file SET created_at = now() - interval '2 days' WHERE uploaded_by = :m AND size = :s",
                m=m, s=share - 1000)
    assert problem(upload(client, TOM, slug, real_pdf(), name="a.pdf")) == (422, "quota_exceeded")


# ---------------------------------------------------------------- Anhängen


def test_nur_eigenes_und_nur_an_einem_datensatz(client, owner, slug, plugin):  # noqa: F811
    pid = plugin[0]
    mine, foreign, other = ready(owner, pid, MIA), ready(owner, pid, OLE), ready(owner, pid, MIA, "beleg")
    late = ready(owner, pid, MIA, purge="-1 minute")
    for wrong in (foreign, other, late, str(uuid4())):
        assert problem(put(client, MIA, slug, [mine, wrong])) == (422, "unknown_file"), wrong
    assert rows(owner, "SELECT 1 FROM plugin_record WHERE plugin_id = :p", p=pid) == []  # nichts halb gespeichert
    r = ok(put(client, MIA, slug, [mine, mine.upper()]), 201)
    assert [f["id"] for f in r["files"]] == [mine]
    assert problem(put(client, MIA, slug, [mine])) == (422, "unknown_file")
    assert problem(put(client, MIA, slug, ["keine"])) == (422, "invalid_record")
    assert problem(put(client, MIA, slug, [str(uuid7()) for _ in range(21)])) == (422, "invalid_record")


def test_aendern_durch_andere(client, owner, slug, plugin):  # noqa: F811
    pid = plugin[0]
    a, b, c = ready(owner, pid, MIA), ready(owner, pid, MIA), ready(owner, pid, OLE)
    r = ok(put(client, MIA, slug, [a, b]), 201)
    # Ole behält, was da ist, und hängt Eigenes an
    r = ok(put(client, OLE, slug, [a, b, c], id_=r["id"], text="neu"))
    assert {f["id"] for f in r["files"]} == {a, b, c}
    r = ok(put(client, OLE, slug, [b, c], id_=r["id"]))
    assert {f["id"] for f in r["files"]} == {b, c} and due(owner, a) is True and due(owner, b) is None
    assert problem(put(client, MIA, slug, [a, b, c], id_=r["id"])) == (422, "unknown_file")
    # der Dienst lässt stehen oder streicht, anhängen kann er nichts
    path = f"/plugin/records/wand/{r['id']}"
    assert problem(api(client, plugin[2], "PUT", path, json={"data": {"belege": [b, ready(owner, pid, MIA)]}})) == \
        (422, "unknown_file")
    got = ok(api(client, plugin[2], "PUT", path, json={"data": {"belege": [b]}}))
    assert [f["id"] for f in got["files"]] == [b] and due(owner, c) is True


def test_nur_ueber_den_datensatz(client, owner, slug, plugin):  # noqa: F811
    """Die Wege für Anhänge kennen die Datei nicht: Sonst ginge sie mit einer Nachricht oder am Datensatz vorbei"""
    f = ready(owner, plugin[0], MIA)
    r = ok(put(client, MIA, slug, [f]), 201)
    head = {"Authorization": f"Bearer {token_for(MIA)}"}
    if settings.s3.enabled:
        chat = one(owner, """SELECT id FROM conversation WHERE kind = 'dm' AND participant_ids ? :m
                             ORDER BY created_at LIMIT 1""", m=str(MIA))[0]
        plain = client.post("/api/v1/files", params={"name": "a.png"}, content=png(), headers=head).json()["file_id"]
        for file_id, status in ((plain, 202), (f, 404)):  # Gegenprobe: derselbe Aufruf geht mit einem Anhang
            keyed = {**head, "Idempotency-Key": str(uuid7())}
            sent = client.post("/api/v1/commands/message.send", headers=keyed, json={
                "id": str(uuid7()), "conversation_id": str(chat), "body": "Bild",
                "attachments": [{"id": str(uuid7()), "file_id": file_id}]})
            assert sent.status_code == status, sent.text
    assert client.delete(f"/api/v1/files/uploads/{f}", headers=head).json() == {"discarded": False}
    assert rows(owner, "SELECT 1 FROM attachment WHERE file_id = :f", f=UUID(f)) == [] and due(owner, f) is None
    assert client.get(f"/api/v1/files/{f}/url", headers=head).status_code == 404
    assert [x["id"] for x in r["files"]] == [f]


def test_einfuhr(client, owner, slug, plugin):  # noqa: F811
    """Vorhandenes bleibt hängen; fremde Dateien schleust auch eine eingelesene Datei nicht hinein"""
    consent(owner, plugin[0], ADA)
    f, foreign = ready(owner, plugin[0], MIA), ready(owner, plugin[0], MIA)
    r = ok(put(client, MIA, slug, [f]), 201)

    def load(files: list[str], id_: str | None) -> dict:
        row = {"data": {"text": "neu", "belege": files}, "owner": CLUB, **({"id": id_} if id_ else {})}
        got = client.post(f"/api/v1/admin/plugins/{slug}/records/wand/import",
                          headers={"Authorization": f"Bearer {token_for(ADA)}"},
                          json={"format": "json", "content": json.dumps({"records": [row]}), "dry_run": False})
        return ok(got)

    for id_ in (None, r["id"]):
        assert [e["code"] for e in load([f, foreign], id_)["errors"]] == ["unknown_file"]
    assert load([f], r["id"])["updated"] == 1 and due(owner, f) is None


def test_angaben_nur_mit_datensatz(client, owner, slug, plugin, ctx):  # noqa: F811
    f = ready(owner, plugin[0], MIA, "beleg")
    ok(put(client, MIA, slug, [f], to="beleg", own=ME), 201)
    seen = text("SELECT count(*) FROM plugin_record_file WHERE id = :i")
    for m, n in ((MIA, 1), (TOM, 1), (OLE, 0)):
        assert ctx({"app.member_id": str(m)}).execute(seen, {"i": UUID(f)}).scalar_one() == n
    # aus einer Seite eines anderen Plugins ist auch Eigenes nicht zu sehen
    inside = {"app.member_id": str(MIA), "app.plugin_id": str(uuid7())}
    assert ctx(inside).execute(seen, {"i": UUID(f)}).scalar_one() == 0


# ---------------------------------------------------------------- Löschen und Datenschutz


def test_mit_plugin_und_datensatz_geht_die_datei(owner, client, slug, plugin):  # noqa: F811
    a, b = ready(owner, plugin[0], MIA), ready(owner, plugin[0], MIA)
    ok(put(client, MIA, slug, [a]), 201)
    execute(owner, "DELETE FROM plugin_record WHERE plugin_id = :p", p=plugin[0])
    assert due(owner, a) is True and due(owner, b) is False
    execute(owner, "DELETE FROM plugin WHERE id = :p", p=plugin[0])
    assert due(owner, b) is True
    execute(owner, "DELETE FROM file WHERE id = ANY(:i)", i=[UUID(a), UUID(b)])


@pytest.mark.parametrize("erase", [False, True])
def test_auskunft_und_anonymisierung(client, owner, slug, plugin, erase):  # noqa: F811
    m = make_member(owner, "dateien")
    execute(owner, """INSERT INTO rules_acceptance (id, member_id, rules_version)
                      SELECT :i, :m, max(version) FROM club_rules HAVING max(version) IS NOT NULL""",
            i=stable("rules_acceptance", m, "dateien"), m=m)
    consent(owner, plugin[0], m)
    kept, loose = ready(owner, plugin[0], m), ready(owner, plugin[0], m)
    r = ok(put(client, MIA, slug, []), 201)
    ok(put(client, m, slug, [kept], id_=r["id"]))
    with owner.begin() as c:
        export = lifecycle.build_export(c, m)["dateien.json"]
    export = json.loads(json.dumps(export, default=str))
    assert {(f["id"], f["angehaengt_an"], f["angehaengt_an_id"], f["plugin"]) for f in export} == \
        {(kept, "plugin_record", r["id"], slug), (loose, None, None, slug)}
    if erase:
        execute(owner, "INSERT INTO deletion_request (id, member_id, erase_messages) VALUES (:i, :m, true)",
                i=uuid7(), m=m)
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive', deactivated_at = now() - interval '31 days' "
                       "WHERE id = :m"), {"m": m})
        assert lifecycle.anonymize_member(c, m) is not None
    execute(owner, "DELETE FROM deletion_request WHERE member_id = :m", m=m)
    # die nie angehängte geht immer mit der Person; die andere gehört dem Datensatz
    assert due(owner, loose) is True and due(owner, kept) is None
    assert [f["id"] for f in ok(call(client, MIA, "GET", slug, f"wand/{r['id']}"))["files"]] == [kept]
