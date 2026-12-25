"""Auslieferung der Pakete (plugins/serve.py) über die laufende API."""

import pytest
from sqlalchemy import text

from clubforge.config import settings
from clubforge.plugins import package
from clubforge.plugins.headers import TEMPLATE, own_hosts, package_headers

from .test_integrations import one, set_modules
from .test_plugins_registry import _clean, ctx, example, insert, slug  # noqa: F401

APP, SYNC = settings.public_url.rstrip("/"), settings.sync_url.rstrip("/")
FILES = {"index.html": b"<!doctype html>", "js/app.js": b"export const a = 1;"}


def install(owner, slug: str, name: str = "auslagen", **kw):  # noqa: F811
    changes = kw.pop("changes", {})
    pid, _ = insert(owner, example(name, slug, **changes), [], **kw)
    vid = one(owner, "SELECT active_version FROM plugin WHERE id = :p", p=pid)[0]
    with owner.begin() as c:
        package.store(c, vid, FILES)
    return pid, vid


def only_package_headers(r, want: dict[str, str]) -> None:
    """Genau die Kopfzeilen aus `package_headers`; dazu nur, was zur Übertragung gehört."""
    got = {k.lower(): v for k, v in r.headers.items()}
    for k, v in want.items():
        assert got.pop(k.lower()) == v
    assert set(got) <= {"content-type", "content-length", "etag", "date", "server", "vary"}, got


def csp(r) -> dict[str, str]:
    return dict(p.split(" ", 1) for p in r.headers["content-security-policy"].split("; "))


def test_datei_mit_genau_den_kopfzeilen(owner, client, slug):  # noqa: F811
    install(owner, slug)
    r = client.get(f"/plugins/{slug}/1.0.0/js/app.js", headers={"Host": "fremd.example.org"})
    assert (r.status_code, r.content) == (200, FILES["js/app.js"])
    assert r.headers["content-type"] == "text/javascript; charset=utf-8"
    only_package_headers(r, package_headers(APP, SYNC, slug, "1.0.0", own_service=True))  # Dienst als Container
    head = client.head(f"/plugins/{slug}/1.0.0/js/app.js")
    assert (head.status_code, head.content, head.headers["etag"]) == (200, b"", r.headers["etag"])


@pytest.mark.parametrize("path", ["{s}/1.0.0/fehlt.js", "{s}/9.9.9/index.html", "{s}/1.0.0/", "{s}/1.0.0", "{s}",
                                  "gibt-es-nicht/1.0.0/index.html", "", "A;script-src%20*/1.0.0/x", "{s}/1.0.0;x/y",
                                  "{s}/1.0.0/clubforge-plugin.json", "open/"])
def test_unbekanntes_mit_denselben_kopfzeilen(owner, client, slug, path):  # noqa: F811
    install(owner, slug)
    r = client.get("/plugins/" + path.format(s=slug))
    assert r.status_code == 404
    assert {k.lower() for k in TEMPLATE["package"]} <= set(r.headers) and csp(r)["script-src"].endswith("/")
    assert "*" not in r.headers["content-security-policy"]


def test_nur_im_rahmen(owner, client, slug):  # noqa: F811
    """Als eigene Seite trüge das Paket die Adresse des Vereins, etwa für eine nachgebaute Anmeldung. Auch eine
    Kopie im Zwischenspeicher des Browsers hilft nicht: Sie wird nachgefragt."""
    install(owner, slug)
    url = f"/plugins/{slug}/1.0.0/index.html"
    r = client.get(url, headers={"Sec-Fetch-Dest": "iframe"})
    assert r.status_code == 200 and "Sec-Fetch-Dest" in r.headers["vary"]
    for extra in ({}, {"If-None-Match": r.headers["etag"]}):
        top = client.get(url, headers={"Sec-Fetch-Dest": "document", **extra})
        assert (top.status_code, top.text) == (404, "Nicht gefunden") and "Sec-Fetch-Dest" in top.headers["vary"]
        only_package_headers(top, package_headers(APP, SYNC, slug, "1.0.0"))
    # Ältere Browser schicken die Kopfzeile nicht: Dann hält nur die Sandbox der Antwort selbst
    old = client.get(url)
    assert old.status_code == 200
    sandbox = csp(old)["sandbox"].split()
    assert sandbox == ["allow-scripts", "allow-forms", "allow-downloads"]


def test_abgeschaltet_gibt_es_nichts(owner, client, slug):  # noqa: F811
    pid, _ = install(owner, slug)
    url = f"/plugins/{slug}/1.0.0/index.html"
    assert client.get(url).status_code == 200
    set_modules(owner, {"integrations": False})
    assert client.get(url).status_code == 404
    set_modules(owner, {"integrations": True})
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": pid})
    r = client.get(url)
    assert r.status_code == 404
    only_package_headers(r, package_headers(APP, SYNC, slug, "1.0.0"))


def test_entzogener_host_gilt_sofort_nicht_mehr(owner, client, slug):  # noqa: F811
    pid, _ = install(owner, slug, changes={"connect_hosts": ["api.example.org"]}, hosts=["api.example.org"])
    url = f"/plugins/{slug}/1.0.0/index.html"
    first = client.get(url)
    assert "https://api.example.org" in csp(first)["connect-src"].split()
    seen = {"If-None-Match": first.headers["etag"]}
    again = client.get(url, headers=seen)
    assert (again.status_code, again.content) == (304, b"")  # Gegenprobe: ohne Änderung bleibt es beim 304
    assert again.headers["content-security-policy"] == first.headers["content-security-policy"]
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET connect_hosts = '{}' WHERE id = :p"), {"p": pid})
    r = client.get(url, headers=seen)
    assert (r.status_code, r.content) == (200, FILES["index.html"])
    assert "api.example.org" not in r.headers["content-security-policy"]


def test_neuinstallation_derselben_version(owner, client, slug):  # noqa: F811
    pid, vid = install(owner, slug)
    url = f"/plugins/{slug}/1.0.0/index.html"
    tag = client.get(url).headers["etag"]
    with owner.begin() as c:
        c.execute(text("DELETE FROM plugin_file WHERE version_id = :v"), {"v": vid})
        package.store(c, vid, {"index.html": b"neu"})
    r = client.get(url, headers={"If-None-Match": tag})
    assert (r.status_code, r.content) == (200, b"neu")


def test_eigene_hosts_nie_als_ziel(owner, client, slug):  # noqa: F811
    """Am Schutz in `approve` vorbei, etwa weil die App umgezogen ist: kein Fehler, aber auch kein Zugang."""
    own = sorted(own_hosts(APP, SYNC))
    install(owner, slug, changes={"connect_hosts": [*own, "api.example.org"]}, hosts=[*own, "api.example.org"])
    r = client.get(f"/plugins/{slug}/1.0.0/index.html")
    assert r.status_code == 200
    hosts = {s.removeprefix("https://").split("/")[0] for s in csp(r)["connect-src"].split() if "/plugins/" not in s}
    assert hosts == {"api.example.org"}


def test_host_des_externen_dienstes(owner, client, slug):  # noqa: F811
    pid, vid = install(owner, slug)
    with owner.begin() as c:
        c.execute(text("""UPDATE plugin_version SET manifest = jsonb_set(manifest, '{service,mode}', '"external"')
                          WHERE id = :v"""), {"v": vid})
        c.execute(text("UPDATE plugin SET service_url = 'https://dienst.example.org/api' WHERE id = :p"), {"p": pid})
    assert "https://dienst.example.org" in csp(client.get(f"/plugins/{slug}/1.0.0/index.html"))["connect-src"].split()
