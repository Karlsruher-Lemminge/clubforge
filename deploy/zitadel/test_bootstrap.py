"""Test für `ensure_native_redirects`, `ensure_web_redirects`, `ensure_issuer` und `ensure_login_v2` gegen eine
gefälschte Zitadel-Management-API (nur Standardbibliothek).

Die Antworten haben die Form der Zitadel-v4-Management-API (`/management/v1/projects/{id}/apps/_search`,
`GET …/apps/{appId}` mit `app.oidcConfig`, `PUT …/oidc_config`). Aufruf im Repo-Wurzelverzeichnis:

  docker run --rm -v "$PWD/deploy/zitadel:/z:ro" -w /z python:3.13-slim python -B -m unittest -v test_bootstrap
"""

import json
import os
import tempfile
import threading
import unittest
from unittest import mock
from http.server import BaseHTTPRequestHandler, HTTPServer

os.environ.update(APP_ORIGIN="https://app.example.org", LOGIN_ORIGIN="https://login.example.org",
                  TEST_USER_PASSWORD="x", NATIVE_REDIRECT_URI="org.example.app:/oauth/neu")
import bootstrap  # noqa: E402

PROJECT = "300000000000000001"
APP_ID = "300000000000000002"


def native_config(redirects: list[str]) -> dict:
    """oidcConfig, wie Zitadel sie beim Lesen liefert (inkl. Felder, die beim Schreiben nicht zurückgegeben werden)."""
    return {
        "redirectUris": redirects,
        "responseTypes": ["OIDC_RESPONSE_TYPE_CODE"],
        "grantTypes": ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
        "appType": "OIDC_APP_TYPE_NATIVE",
        "clientId": "300000000000000003@clubforge",
        "authMethodType": "OIDC_AUTH_METHOD_TYPE_NONE",
        "postLogoutRedirectUris": [f"{u}/logout" for u in redirects],
        "version": "OIDC_VERSION_1_0",
        "devMode": True,
        "accessTokenType": "OIDC_TOKEN_TYPE_JWT",
        "accessTokenRoleAssertion": False,
        "idTokenRoleAssertion": False,
        "idTokenUserinfoAssertion": True,
        "clockSkew": "0s",
        "additionalOrigins": [],
        "allowedOrigins": [],
        "skipNativeAppSuccessPage": False,
    }


class FakeZitadel(BaseHTTPRequestHandler):
    state: dict = {}

    def log_message(self, *args):
        pass

    def _send(self, code: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> dict:
        return json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")

    def do_POST(self):
        body = self._body()
        self.state["calls"].append(("POST", self.path, body))
        assert self.headers["Authorization"] == "Bearer tok"
        if self.path == f"/management/v1/projects/{PROJECT}/apps/_search":
            apps = [a for a in self.state["apps"] if a["name"] == body["queries"][0]["nameQuery"]["name"]]
            return self._send(200, {"details": {"totalResult": str(len(apps))}, "result": apps})
        self._send(404, {"code": 5, "message": "Not Found"})

    def do_GET(self):
        self.state["calls"].append(("GET", self.path, None))
        if self.path == "/v2/features/instance":
            return self._send(200, {"loginV2": self.state["login_v2"]})
        for app in self.state["apps"]:
            if self.path == f"/management/v1/projects/{PROJECT}/apps/{app['id']}":
                return self._send(200, {"app": app})
        self._send(404, {"code": 5, "message": "Not Found"})

    def do_PUT(self):
        body = self._body()
        self.state["calls"].append(("PUT", self.path, body))
        if self.path == "/v2/features/instance":
            self.state["login_v2"] = {**body["loginV2"], "source": "SOURCE_INSTANCE"}
            return self._send(200, {"details": {"sequence": "4"}})
        app = next((a for a in self.state["apps"]
                    if self.path == f"/management/v1/projects/{PROJECT}/apps/{a['id']}/oidc_config"), None)
        if app is None:
            return self._send(404, {"code": 5, "message": "Not Found"})
        if self.state.get("put_fails"):
            return self._send(403, {"code": 7, "message": "missing permission"})
        # Zitadel ersetzt die Konfiguration; lesende Felder (clientId, version, allowedOrigins) sind keine Eingabe
        app["oidcConfig"].update(body)
        self._send(200, {"details": {"sequence": "7", "changeDate": "2026-10-13T12:00:00Z"}})


class EnsureNativeRedirects(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), FakeZitadel)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        bootstrap.API = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        legacy = bootstrap.LEGACY_NATIVE_REDIRECT
        login_v2 = {"required": True, "baseUri": "https://login.alt.example.org/ui/v2/login/", "source": "SOURCE_INSTANCE"}
        FakeZitadel.state = {"calls": [], "login_v2": login_v2, "apps": [
            {"id": APP_ID, "name": "native", "state": "APP_STATE_ACTIVE", "oidcConfig": native_config([legacy])},
            {"id": "300000000000000009", "name": "web", "oidcConfig": native_config(["https://app.example.org/cb"])},
        ]}

    def puts(self):
        return [c for c in FakeZitadel.state["calls"] if c[0] == "PUT"]

    def test_fehlende_rueckleitung_wird_ergaenzt(self):
        bootstrap.ensure_native_redirects("tok", PROJECT)
        (put,) = self.puts()
        self.assertEqual(put[1], f"/management/v1/projects/{PROJECT}/apps/{APP_ID}/oidc_config")
        cfg = FakeZitadel.state["apps"][0]["oidcConfig"]
        # Bestehendes bleibt, Neues kommt hinten dran (auch beim Abmelden)
        self.assertEqual(cfg["redirectUris"], [bootstrap.LEGACY_NATIVE_REDIRECT, "org.example.app:/oauth/neu"])
        self.assertEqual(cfg["postLogoutRedirectUris"],
                         [f"{bootstrap.LEGACY_NATIVE_REDIRECT}/logout", "org.example.app:/oauth/neu/logout"])

    def test_put_ersetzt_nichts_anderes(self):
        before = native_config([bootstrap.LEGACY_NATIVE_REDIRECT])
        bootstrap.ensure_native_redirects("tok", PROJECT)
        (put,) = self.puts()
        body = put[2]
        for key in bootstrap.OIDC_KEEP:
            if key in before:
                self.assertEqual(body[key], before[key], key)
        # Nur Eingabefelder der Management-API, keine lesenden (clientId, version, allowedOrigins)
        self.assertFalse({"clientId", "version", "allowedOrigins"} & set(body))
        self.assertEqual(body["appType"], "OIDC_APP_TYPE_NATIVE")
        self.assertEqual(body["authMethodType"], "OIDC_AUTH_METHOD_TYPE_NONE")
        self.assertTrue(body["devMode"])

    def test_zweiter_lauf_aendert_nichts(self):
        bootstrap.ensure_native_redirects("tok", PROJECT)
        bootstrap.ensure_native_redirects("tok", PROJECT)
        self.assertEqual(len(self.puts()), 1)

    def test_nur_abmelde_rueckleitung_fehlt(self):
        cfg = FakeZitadel.state["apps"][0]["oidcConfig"]
        cfg["redirectUris"] = list(bootstrap.NATIVE_REDIRECTS)
        cfg["postLogoutRedirectUris"] = [bootstrap.NATIVE_LOGOUT_REDIRECTS[1]]
        bootstrap.ensure_native_redirects("tok", PROJECT)
        (put,) = self.puts()
        self.assertEqual(put[2]["redirectUris"], bootstrap.NATIVE_REDIRECTS)
        self.assertEqual(put[2]["postLogoutRedirectUris"],
                         [bootstrap.NATIVE_LOGOUT_REDIRECTS[1], bootstrap.NATIVE_LOGOUT_REDIRECTS[0]])

    def test_vollstaendig_kein_put(self):
        cfg = FakeZitadel.state["apps"][0]["oidcConfig"]
        cfg["redirectUris"] = list(bootstrap.NATIVE_REDIRECTS)
        cfg["postLogoutRedirectUris"] = list(bootstrap.NATIVE_LOGOUT_REDIRECTS)
        bootstrap.ensure_native_redirects("tok", PROJECT)
        self.assertEqual(self.puts(), [])

    def test_ohne_native_app_kein_put(self):
        FakeZitadel.state["apps"] = [a for a in FakeZitadel.state["apps"] if a["name"] != "native"]
        bootstrap.ensure_native_redirects("tok", PROJECT)
        self.assertEqual(self.puts(), [])

    def test_fehler_der_api_bricht_ab(self):
        FakeZitadel.state["put_fails"] = True
        with self.assertRaisesRegex(RuntimeError, "403"):
            bootstrap.ensure_native_redirects("tok", PROJECT)


    def test_neuer_app_host_ergaenzt_web_rueckleitung(self):
        web = FakeZitadel.state["apps"][1]["oidcConfig"]
        web["postLogoutRedirectUris"] = ["https://alt.example.org/"]
        bootstrap.ensure_web_redirects("tok", PROJECT)
        (put,) = self.puts()
        self.assertEqual(put[1], f"/management/v1/projects/{PROJECT}/apps/300000000000000009/oidc_config")
        self.assertEqual(web["redirectUris"],
                         ["https://app.example.org/cb", "https://app.example.org/api/v1/auth/callback"])
        self.assertEqual(web["postLogoutRedirectUris"], ["https://alt.example.org/", "https://app.example.org/"])
        bootstrap.ensure_web_redirects("tok", PROJECT)
        self.assertEqual(len(self.puts()), 1)


    def test_anmeldeseite_folgt_login_origin(self):
        bootstrap.ensure_login_v2("tok")
        (put,) = self.puts()
        want = {"loginV2": {"required": True, "baseUri": "https://login.example.org/ui/v2/login/"}}
        self.assertEqual(put[1:], ("/v2/features/instance", want))
        bootstrap.ensure_login_v2("tok")
        self.assertEqual(len(self.puts()), 1)


class Aussteller(unittest.TestCase):
    """Nach einem neuen LOGIN_ORIGIN folgt der Aussteller in oidc.json, der Rest bleibt."""

    def test_aussteller_folgt_login_origin(self):
        out = os.path.join(tempfile.mkdtemp(), "oidc.json")
        old = {"issuer": "https://login.alt.example.org", "project_id": PROJECT, "web": {"client_secret": "s"}}
        with mock.patch.object(bootstrap, "OUT", out), mock.patch.object(bootstrap.os, "chown"):
            bootstrap.ensure_issuer(old)
            self.assertEqual(json.load(open(out)), {**old, "issuer": "https://login.example.org"})
            os.remove(out)
            bootstrap.ensure_issuer({**old, "issuer": "https://login.example.org"})
            self.assertFalse(os.path.exists(out))


class Vereinsmarke(unittest.TestCase):
    """Die Anmeldeseite übernimmt Farben und Logos der Vereinsmarke (CLUB_*), wenn BRAND_* nicht gesetzt ist."""

    KEYS = ("CLUB_PRIMARY", "CLUB_DARK", "CLUB_ACCENT", "CLUB_PRIMARY_DARK", "CLUB_LOGO", "CLUB_LOGO_LIGHT", "CLUB_FAVICON",
            "BRAND_PRIMARY", "BRAND_LOGO")

    def load(self, **env):
        import importlib
        import tempfile

        d = tempfile.mkdtemp()
        for name in ("a-weiss.svg", "a-dunkel.svg"):
            open(f"{d}/{name}", "w").close()
        old = {k: os.environ.pop(k, None) for k in self.KEYS}
        os.environ.update(env)
        try:
            mod = importlib.reload(bootstrap)
            # BRAND_DIR gilt beim Import; für den Dateitest nachträglich umbiegen und neu berechnen
            mod.BRAND_DIR = d
            return mod, d
        finally:
            for k in self.KEYS:
                os.environ.pop(k, None)
                if old[k] is not None:
                    os.environ[k] = old[k]

    def test_standard_ohne_angaben(self):
        mod, _ = self.load()
        self.assertEqual(mod.BRAND_COLORS["primaryColor"], "#095291")
        self.assertEqual(mod.BRAND_COLORS["backgroundColorDark"], "#021934")
        self.assertEqual(mod.BRAND_ASSETS["logo"], "")

    def test_farben_aus_vereinsmarke(self):
        mod, _ = self.load(CLUB_PRIMARY="#117733", CLUB_DARK="#0a2a14", CLUB_ACCENT="#88ccaa")
        self.assertEqual(mod.BRAND_COLORS["primaryColor"], "#117733")
        self.assertEqual(mod.BRAND_COLORS["fontColor"], "#0a2a14")
        self.assertEqual(mod.BRAND_COLORS["backgroundColorDark"], "#0a2a14")
        self.assertEqual(mod.BRAND_COLORS["primaryColorDark"], "#88ccaa")

    def test_brand_hat_vorrang(self):
        mod, _ = self.load(CLUB_PRIMARY="#117733", BRAND_PRIMARY="#123456")
        self.assertEqual(mod.BRAND_COLORS["primaryColor"], "#123456")

    def test_logo_dateien_nur_wenn_lokal_vorhanden(self):
        import importlib
        import tempfile

        d = tempfile.mkdtemp()
        open(f"{d}/a-weiss.svg", "w").close()
        os.environ.update(CLUB_LOGO="/branding/a-weiss.svg", CLUB_LOGO_LIGHT="/branding/fehlt.svg")
        try:
            bootstrap.BRAND_DIR = d
            self.assertEqual(bootstrap._club_file("CLUB_LOGO"), "a-weiss.svg")
            self.assertEqual(bootstrap._club_file("CLUB_LOGO_LIGHT"), "")
            os.environ["CLUB_LOGO"] = "https://example.org/x.svg"
            self.assertEqual(bootstrap._club_file("CLUB_LOGO"), "")
        finally:
            os.environ.pop("CLUB_LOGO", None)
            os.environ.pop("CLUB_LOGO_LIGHT", None)
            importlib.reload(bootstrap)


class SmtpMarker(unittest.TestCase):
    """Der Marker liegt im Volume, das auch API und Worker lesen: kein ungesalzener Hash über das SMTP-Passwort."""

    CFG = {"host": "smtp.example.org:587", "user": "u", "password": "kurz"}

    def marker(self, key: str | None) -> str:
        old = os.environ.pop("CF_SECRET_KEY", None)
        if key is not None:
            os.environ["CF_SECRET_KEY"] = key
        try:
            return bootstrap.smtp_marker(self.CFG)
        finally:
            os.environ.pop("CF_SECRET_KEY", None)
            if old is not None:
                os.environ["CF_SECRET_KEY"] = old

    def test_hmac_mit_dem_schluessel(self):
        import hashlib
        plain = hashlib.sha256(json.dumps(self.CFG, sort_keys=True).encode()).hexdigest()
        a, b = self.marker("schluessel-a"), self.marker("schluessel-b")
        self.assertNotIn(plain, (a, b))
        self.assertNotEqual(a, b)
        self.assertEqual(a, self.marker("schluessel-a"))

    def test_ohne_schluessel_kein_marker(self):
        self.assertEqual(self.marker(None), "")


if __name__ == "__main__":
    unittest.main()
