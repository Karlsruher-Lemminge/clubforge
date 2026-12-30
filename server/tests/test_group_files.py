"""Dateien je Gruppe (`group_files.py`): Was die Gruppe sieht, hängt am Ordner, nicht an der Kennung in der Anfrage.
Google ist der Fake aus `test_documents`."""

from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import text

from clubforge import documents, group_files
from clubforge.errors import Problem
from clubforge.ids import uuid7

from .test_documents import connect, google, later  # noqa: F401
from .test_integrations import _module_on, set_modules  # noqa: F401
from .test_plugin_access import bearer
from .test_plugins_registry import ADA, MIA

DOC = "application/vnd.google-apps.document"


@pytest.fixture
def group(owner, google):  # noqa: F811
    """Private Gruppe mit Mia, Ordner „Pläne“ mit Unterordner, daneben eine Datei, die niemanden angeht"""
    set_modules(owner, {"drive": True})
    rid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO rudel (id, slug, name, visibility, color)
                          VALUES (:i, 'pytest-ordner-' || CAST(:i AS text), 'pytest Ordner', 'private', '#112233')"""),
                  {"i": rid})
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'member')"),
                  {"i": uuid7(), "r": rid, "m": MIA})
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'member')"),
                  {"i": uuid7(), "r": rid, "m": ADA})
    g = google
    sub = g.folder("Rennen", g.base)
    secret = g.folder("Vorstand", g.base)
    g.items[secret]["inheritedPermissionsDisabled"] = True
    ns = SimpleNamespace(id=rid, sub=sub, secret=secret, top=g.add("Liste.pdf", g.base, data=b"%PDF-liste", size="10"),
                         deep=g.add("Ablauf", sub, DOC, data=b"%PDF-export"),
                         hidden=g.add("Ablauf geheim.pdf", secret, data=b"geheim", size="6"),
                         other=g.add("Ablauf fremd.pdf", g.folder("Fremd", None), data=b"fremd", size="5"))
    connect()
    group_files.set_folder(rid, group_files.Folder(folder_id=g.base), SimpleNamespace(member_id=ADA))
    yield ns
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_folder WHERE rudel_id = :r"), {"r": rid})
        c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r"), {"r": rid})
        c.execute(text("DELETE FROM rudel WHERE id = :r"), {"r": rid})


def me(member=MIA):
    return SimpleNamespace(member_id=member)


def names(d):
    return [f["name"] for f in d["files"]]


def refused(fn, *a, **kw):
    with pytest.raises(Problem) as e:
        fn(*a, **kw)
    return e.value.status, e.value.code


def test_gruppe_blaettert_und_sucht(group):
    top = group_files.files(group.id, me())
    assert top["name"] == "Pläne" and names(top) == ["Rennen", "Liste.pdf"]  # „Vorstand“ hat eigene Rechte
    deep = group_files.files(group.id, me(), folder=group.sub)
    assert names(deep) == ["Ablauf"] and [p["name"] for p in deep["path"]] == ["Rennen"]
    assert names(group_files.files(group.id, me(), q="Abl")) == ["Ablauf"]


def test_nichts_ausserhalb_des_ordners(group):
    for fid in (group.other, group.hidden, "gibtsnicht"):
        assert refused(group_files.file_url, group.id, fid, me()) == (404, "not_found"), fid
    assert refused(group_files.files, group.id, me(), folder=group.secret) == (404, "not_found")
    assert refused(group_files.files, group.id, me(), folder=group.top) == (404, "not_found")


def _open(client, group, fid, member=MIA):
    r = client.get(f"/api/v1/drive/groups/{group.id}/files/{fid}/url", headers=bearer(member))
    assert r.status_code == 200, r.text
    u = urlsplit(r.json()["url"])
    return r.json()["name"], u.path, {k: v[0] for k, v in parse_qs(u.query).items()}


@pytest.fixture
def client(group):
    from fastapi.testclient import TestClient

    from clubforge.main import app
    return TestClient(app)


def test_oeffnen_als_download(client, group, owner):
    name, path, q = _open(client, group, group.deep)
    r = client.get(path, params=q)
    assert name == "Ablauf.pdf" and r.content == b"%PDF-export" and r.headers["content-type"] == "application/pdf"
    assert r.headers["content-disposition"].startswith("attachment")
    assert "sandbox" in r.headers["content-security-policy"]
    # Signatur gilt für genau diese Datei und Person
    assert client.get(path.replace(group.deep, group.other), params=q).status_code == 403
    assert client.get(path, params={**q, "m": str(ADA)}).status_code == 403
    assert client.get(path, params={**q, "exp": "1"}).status_code == 403
    with owner.begin() as c:  # Wer inzwischen nicht mehr dabei ist, bekommt mit dem alten Link nichts
        c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"),
                  {"r": group.id, "m": MIA})
    assert client.get(path, params=q).status_code == 404


def test_nur_die_gruppe_und_nur_verbunden(group, owner, google):  # noqa: F811
    assert str(group.id) in group_files.groups(me())["groups"]
    with owner.begin() as c:
        c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id = :m"),
                  {"r": group.id, "m": ADA})
    # auch ein Vereins-Admin liest nur als Mitglied der Gruppe
    assert refused(group_files.files, group.id, me(ADA)) == (404, "no_group_folder")
    assert str(group.id) not in group_files.groups(me(ADA))["groups"]
    google.fail = 403
    assert refused(group_files.files, group.id, me()) == (502, "group_folder_failed")
    google.fail = None
    with owner.begin() as c:
        c.execute(text("DELETE FROM drive_account"))
    assert refused(group_files.files, group.id, me()) == (404, "no_group_folder")
    assert str(group.id) not in group_files.groups(me())["groups"]


def test_verwaltung(group, owner):
    other = group_files.Folder(folder_id=group.sub)
    assert refused(group_files.set_folder, group.id, other, me()) == (403, "forbidden")
    assert refused(group_files.admin_groups, me())[0] == 403
    row = next(g for g in group_files.admin_groups(me(ADA))["groups"] if g["id"] == group.id)
    assert row["folder_name"] == "Pläne" and "zeit@example.org" not in str(row["access"])
    group_files.clear_folder(group.id, me(ADA))
    assert refused(group_files.files, group.id, me()) == (404, "no_group_folder")
    with owner.connect() as c:
        log = c.execute(text("SELECT action FROM audit_log WHERE target_id = :r ORDER BY at"),
                        {"r": group.id}).scalars().all()
    assert log == ["drive.group_set", "drive.group_delete"]


def test_freigaben_werden_taeglich_nachgesehen(group, owner, google):  # noqa: F811
    google.permissions = [{"type": "anyone"}]
    documents.store_once(later(days=2))
    with owner.connect() as c:
        access = c.execute(text("SELECT access FROM rudel_folder WHERE rudel_id = :r"), {"r": group.id}).scalar_one()
        assert access["anyone"]


def test_zu_gross(group, google):  # noqa: F811
    google.items[group.top]["size"] = str(group_files.MAX_BYTES + 1)
    assert refused(group_files.file_url, group.id, group.top, me()) == (422, "drive_not_openable")
