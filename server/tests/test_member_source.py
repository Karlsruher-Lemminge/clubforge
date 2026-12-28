"""Mitgliederquelle (SPEC.md § 8.2, F-ADM-03/04, F-AUTH-02, SPEC-v2 § 7): E-Mail-Normalisierung, CSV, Fake-easyVerein,
Planung (rein), Abgleich und Provisionierung in einer Wegwerf-Datenbank, Login-Zuordnung und REST im Testverein.

Der Abgleich läuft in einer eigenen Datenbank (Migrationen von Grund auf): Gegen den Testverein würde er fast alle
deaktivieren. Im Testverein prüfen die REST-Tests nur Rechte, Probelauf und den Löschschutz (der echte Worker führt
die Läufe aus und bricht ab). Die Provisionierung läuft gegen den Zitadel des Stacks (Volume zitadel-bootstrap), mit
Wegwerf-Adressen, die der Test am Ende wieder löscht: Gemockt bliebe ungeprüft, ob Zitadel die Aufrufe so annimmt.
"""

import json
import os
import subprocess
import time
import uuid
from datetime import UTC, date, datetime
from types import SimpleNamespace
from uuid import UUID

import httpx
import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.exc import DBAPIError

from clubforge import member_sync
from clubforge.config import settings
from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.login_broker import ProviderCfg, resolve_member
from clubforge.member_source import (
    CSV_TEMPLATE,
    EasyVerein,
    EmailField,
    IdentityField,
    SourceConfig,
    SourceError,
    SourceRecord,
    csv_header,
    easyverein_record,
    email_list,
    inspect_easyverein,
    mail_key,
    normalize_email,
    parse_csv,
)
from clubforge.member_sync import Current, plan
from clubforge.notify_recipients import Ctx, sync_conflict

from .conftest import PERSONAS, token_for

ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
ADMIN_PW = os.environ.get("CF_ADMIN_DB_PASSWORD")


# ---------------------------------------------------------------- E-Mail-Normalisierung


def test_normalize_email():
    assert normalize_email("  Max.Muster@Example.COM ") == "max.muster@example.com"
    assert normalize_email("max .muster@example.org") == "max.muster@example.org"  # Leerzeichen innen
    assert normalize_email("max muster@example.org") == "maxmuster@example.org"  # geschütztes Leerzeichen
    assert normalize_email("​jo@example.org") == "jo@example.org"
    # Unicode-NFC: zerlegtes „ö“ wird zum zusammengesetzten
    assert normalize_email("Jörg@Example.org") == "jörg@example.org"
    # Punkte in Gmail-Adressen bleiben (konservativ)
    assert normalize_email("Vor.Name@gmail.com") == "vor.name@gmail.com"
    for bad in (None, "", "   ", "keine-adresse", "a@b", "a@@b.de", "a..b@example.org", "x@example.o"):
        assert normalize_email(bad) is None, bad


G, GM = "gmail.com", "googlemail.com"
GMAIL = [(f"vorname@{G}", f"vor.name@{GM}"), (f"vorname@{G}", f"v.o.r.name+verein@{G}"),
         ("vor.name@example.org", "vor.name@example.org"), ("gmail.com@example.org", "gmail.com@example.org")]


def test_mail_key_matches_the_database(owner):
    with owner.connect() as c:
        for key, address in GMAIL:
            assert mail_key(address) == key == c.execute(text("SELECT cf_mail_key(:a)"), {"a": address}).scalar()


def test_email_list_priority_and_duplicates():
    assert email_list([("primary", " A@Example.org"), ("company", "a@example.org"), ("private", "kaputt"),
                       ("workspace", "b@example.org")]) == (("primary", "a@example.org"),
                                                            ("workspace", "b@example.org"))


# ---------------------------------------------------------------- CSV


def test_csv_template_parses():
    res = parse_csv(CSV_TEMPLATE)
    assert res.errors == [] and res.warnings == []
    a, b = res.records
    assert (a.external_id, a.first_name, a.active, a.joined_year, a.groups) == ("1001", "Erika", True, 2019,
                                                                                  ("Triathlon", "Laufen"))
    assert not b.active and b.emails == (("primary", "max.muster@example.org"), ("other", "max@example.net"))


def test_csv_errors_and_warnings():
    content = ("﻿Externe_ID,Vorname,Nachname,Status,Email,Extra\n"
               "1,Ina,Iks,,ina@example.org,x\n"
               "2,,Ohne,aktiv,ohne@example.org,\n"
               "1,Ina,Doppelt,aktiv,ina2@example.org,\n"
               "3,Uli,Ungültig,vielleicht,uli@example.org,\n"
               "4,Kai,Kaputt,aktiv,keine-adresse,\n"
               "\n")
    res = parse_csv(content)
    assert [r.external_id for r in res.records] == ["1", "4"]
    assert res.records[1].emails == ()
    assert [e["line"] for e in res.errors] == [3, 4, 5]
    assert "doppelt" in res.errors[1]["error"] and "Status" in res.errors[2]["error"]
    assert any("extra" in w["warning"] for w in res.warnings)
    assert any("keine-adresse" in w.get("warning", "") for w in res.warnings)
    assert parse_csv("vorname;nachname\nA;B\n").errors[0]["error"].startswith("Spalten fehlen")


def test_csv_recognizes_other_headers_and_choices():
    """Listen anderer Programme: bekannte Überschriften, Datum statt Jahr, Tabulator; eine Auswahl geht vor."""
    res = parse_csv("Mitgliedsnummer\tVorname\tName\tEintritt\tE-Mail\tSparte\n"
                    "7\tErika\tBeispiel\t31.12.2019\terika@example.org\tLaufen|Rad\n")
    assert not res.errors
    r = res.records[0]
    assert (r.external_id, r.last_name, r.joined_year, r.groups) == ("7", "Beispiel", 2019, ("Laufen", "Rad"))
    content = "id;vorname;name;email;dienstlich\n7;Erika;Beispiel;a@example.org;b@example.org\n"
    assert parse_csv(content, {"email": "dienstlich"}).records[0].emails == (("primary", "b@example.org"),)
    assert "Spalten fehlen" in parse_csv("vorname;name\nA;B\n").errors[0]["error"]
    # Die Auswahl zeigt die Überschriften wie in der Datei; „keine Spalte“ gilt auch für eine bekannte
    head = "Nr;Vorname;Name;E-Mail;Sparte\n"
    header, found = csv_header(head, {"externe_id": "nr", "abteilungen": ""})
    assert header == ["Nr", "Vorname", "Name", "E-Mail", "Sparte"]
    assert found == {"externe_id": "Nr", "vorname": "Vorname", "nachname": "Name", "email": "E-Mail"}


def test_csv_address_columns_are_optional():
    head = "Nr;Vorname;Name;E-Mail;Straße;Hausnr.;PLZ;Wohnort;Land\n"
    a, b = parse_csv(head + "1;Erika;Beispiel;e@example.org;Musterweg;1;12345;Musterstadt;\n"
                            "2;Max;Muster;m@example.org;;;;Musterstadt;\n").records
    assert a.address == {"street": "Musterweg 1", "zip": "12345", "city": "Musterstadt"}
    assert b.address is None  # nur der Ort ist keine Adresse
    assert parse_csv("id;vorname;name;email\n1;Erika;Beispiel;e@example.org\n").records[0].address is None


# ---------------------------------------------------------------- Fake-easyVerein (API v2.0)

EV_BASE = "https://easyverein.example.org/api/v2.0"


def ev_member(i: int, first: str, last: str, *, primary: str | None = None, private: str | None = None,
              groups: tuple[tuple[str, str], ...] = (), resigned: str | None = None, workspace: str | None = None):
    return {"id": i, "joinDate": "2018-03-01T00:00:00", "resignationDate": resigned,
            "contactDetails": {"firstName": first, "familyName": last, "primaryEmail": primary,
                               "companyEmail": None, "companyEmailInvoice": "", "privateEmail": private},
            "memberGroups": [{"memberGroup": {"id": 70 + n, "name": name, "short": short}}
                             for n, (name, short) in enumerate(groups)],
            "customFields": [{"value": workspace, "customField": {"name": "Workspace-Adresse"}}] if workspace else []}


class FakeEasyVerein:
    """Antwortet wie easyVerein: Seiten mit `next`, zwei Filter, `tokenRefreshNeeded`, Token-Erneuerung, 429."""

    def __init__(self, members: list[dict], token: str = "a" * 40, refresh_needed: bool = False,
                 rate_limited: int = 0):
        self.members, self.token, self.refresh_needed, self.rate_limited = members, token, refresh_needed, rate_limited
        self.calls: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(f"{request.url.path}?{request.url.query.decode()}")
        if request.headers.get("Authorization") != f"Bearer {self.token}":
            return httpx.Response(401, json={"detail": "Invalid token."})
        if self.rate_limited:
            self.rate_limited -= 1
            return httpx.Response(429, headers={"Retry-After": "2"}, json={})
        headers = {"tokenRefreshNeeded": "True" if self.refresh_needed else "False"}
        if request.url.path.endswith("/refresh-token"):
            self.token, self.refresh_needed = "b" * 40, False
            return httpx.Response(200, json={"Bearer": self.token}, headers=headers)
        q = request.url.params
        if "resignationDate__isnull" in q:
            pool = [m for m in self.members if m["resignationDate"] is None]
        else:
            pool = [m for m in self.members if m["resignationDate"] and m["resignationDate"][:10]
                    >= q["resignationDate__gte"]]
        page = int(q.get("page", "1"))
        chunk = pool[(page - 1) * 2: page * 2]  # kleine Seiten, damit `next` greift
        nxt = None
        if page * 2 < len(pool):
            params = {k: v for k, v in q.items() if k != "page"} | {"page": str(page + 1)}
            nxt = str(httpx.URL(f"{EV_BASE}/member", params=params))
        return httpx.Response(200, json={"count": len(pool), "next": nxt, "results": chunk}, headers=headers)


def test_easyverein_fake_pages_and_mapping():
    members = [ev_member(1, "Erika", "Beispiel", primary="Erika@Example.org", private="erika@example.net",
                         groups=(("Triathlon", "TRI"),), workspace="erika@verein.example.org"),
               ev_member(2, "Max", "Muster", private="max@example.org", resigned="2099-12-31T00:00:00"),
               ev_member(3, "Ina", "Alt", primary="ina@example.org", resigned="2020-01-31T00:00:00"),
               ev_member(4, "Kim", "Ohne"), ev_member(5, "Lou", "Fünf", primary="lou@example.org")]
    fake = FakeEasyVerein(members)
    ev = EasyVerein(EV_BASE, fake.token, lambda t: None, transport=httpx.MockTransport(fake))
    today = date(2026, 10, 15)
    raw = ev.members(today)
    assert sorted(m["id"] for m in raw) == [1, 2, 4, 5]  # Ausgetretene kommen nicht, Austritt in Zukunft schon
    assert any("page=2" in c for c in fake.calls)
    assert all("_isApplication=false" in c for c in fake.calls)
    recs = {r.external_id: r for r in (easyverein_record(m, today, "Workspace-Adresse") for m in raw) if r}
    assert recs["1"].emails == (("primary", "erika@example.org"), ("private", "erika@example.net"),
                                ("workspace", "erika@verein.example.org"))
    assert recs["1"].groups == ("Triathlon", "TRI") and recs["1"].joined_year == 2018
    assert recs["2"].active and recs["2"].emails == (("private", "max@example.org"),)
    assert recs["4"].emails == ()
    assert not easyverein_record(members[2], today).active


def test_easyverein_address_only_on_request():
    m = ev_member(1, "Erika", "Beispiel", primary="erika@example.org")
    m["contactDetails"] |= {"street": "Musterweg 1", "zip": "12345", "city": "Musterstadt", "country": None}
    fake = FakeEasyVerein([m])
    ev = EasyVerein(EV_BASE, fake.token, lambda t: None, transport=httpx.MockTransport(fake))
    today = date(2026, 10, 15)
    ev.members(today)
    assert not any("street" in c for c in fake.calls)
    fake.calls.clear()
    raw = ev.members(today, address=True)
    assert all("privateEmail,street,zip,city,country" in httpx.QueryParams(c.split("?", 1)[1])["query"]
               for c in fake.calls)
    assert easyverein_record(raw[0], today).address == {"street": "Musterweg 1", "zip": "12345",
                                                        "city": "Musterstadt"}


def test_phone_only_on_request_mobile_first():
    m = ev_member(1, "Erika", "Beispiel", primary="erika@example.org")
    m["contactDetails"] |= {"mobilePhone": "0171 0000000 (privat)", "privatePhone": " 0721 / 00000 "}
    fake = FakeEasyVerein([m])
    ev = EasyVerein(EV_BASE, fake.token, lambda t: None, transport=httpx.MockTransport(fake))
    today = date(2026, 10, 15)
    raw = ev.members(today, address=True)
    assert not any("Phone" in c for c in fake.calls)
    fake.calls.clear()
    ev.members(today, phone=True)
    assert all("privateEmail,mobilePhone,privatePhone}" in httpx.QueryParams(c.split("?", 1)[1])["query"]
               for c in fake.calls)
    assert easyverein_record(raw[0], today).phone == "0721 / 00000"  # die erste brauchbare
    m["contactDetails"]["mobilePhone"] = "+49 171 0000000"
    r = easyverein_record(m, today)
    assert r.phone == "+49 171 0000000" and "0171" not in repr(r) and "49" not in repr(r)
    row = parse_csv("Nr;Vorname;Name;E-Mail;Handy\n1;Erika;Beispiel;e@example.org;0171 0000000\n").records[0]
    assert row.phone == "0171 0000000"


def test_schedule_interval_is_configurable():
    """Takt des geplanten Abgleichs: Standard täglich, wählbar 1, 6 oder 24 Stunden."""
    assert SourceConfig().interval_hours == 24
    assert SourceConfig.model_validate({"interval_hours": 6}).interval_hours == 6
    with pytest.raises(ValueError):
        SourceConfig.model_validate({"interval_hours": 2})
    now = datetime(2026, 10, 15, 12, 0, tzinfo=UTC)
    assert member_sync.schedule_due(None, now, 24)
    assert not member_sync.schedule_due(datetime(2026, 10, 15, 6, 0, tzinfo=UTC), now, 24)
    assert member_sync.schedule_due(datetime(2026, 10, 15, 6, 0, tzinfo=UTC), now, 6)
    assert member_sync.schedule_due(datetime(2026, 10, 14, 12, 0, tzinfo=UTC), now, 24)


def test_easyverein_extra_address_and_identity_fields():
    """SPEC-anmeldung § 3: weitere Adressen und Kennungen aus Zusatzfeldern (Namen wie in sync-easyverein)."""
    m = ev_member(7, "Uta", "Feld", primary="uta@example.org")
    m["customFields"] = [
        {"customField": {"name": "Google Workspace E-Mail"}, "value": "uta.feld@verein.example.org"},
        {"customField": {"name": "Alte Login-E-Mail"}, "value": "Uta@Example.NET"},
        {"customField": {"name": "Google Workspace ID"}, "value": " 112233445566 "},
        {"customField": {"name": "Leer"}, "value": ""},
    ]
    rec = easyverein_record(m, date(2026, 10, 15), None,
                            [EmailField(field="Google Workspace E-Mail", source="workspace"),
                             EmailField(field="Alte Login-E-Mail"), EmailField(field="Leer")],
                            [IdentityField(field="Google Workspace ID", provider="google")])
    assert rec.emails == (("primary", "uta@example.org"), ("workspace", "uta.feld@verein.example.org"),
                          ("other", "uta@example.net"))
    assert rec.identities == (("google", "112233445566"),)


def test_inspect_lists_fields_and_groups_without_people():
    def with_field(m: dict, name: str, value: str) -> dict:
        m["customFields"].append({"value": value, "customField": {"name": name}})
        return m

    members = [ev_member(1, "Erika", "Beispiel", primary="erika@example.org", groups=(("Laufen", "LA"),)),
               ev_member(2, "Max", "Muster", private="max@example.net", groups=(("Laufen", "LA"), ("Rad", "RA"))),
               ev_member(3, "Jo", "Test", primary="jo@example.org", workspace="jo@verein.example")]
    with_field(members[0], "Notfallkontakt", "opa@example.com")
    with_field(members[1], "Zweitkontakt", "jo@example.org")  # gehört schon Jo
    with_field(members[2], "Schuhgröße", "43")
    rep = inspect_easyverein(members)
    fields = {f["field"] or f["key"]: f for f in rep["fields"]}
    assert rep["members"] == 3 and set(fields) == {"primary", "private", "Workspace-Adresse", "Notfallkontakt",
                                                   "Zweitkontakt"}
    assert (fields["private"]["filled"], fields["private"]["only"]) == (1, 1)
    assert fields["Workspace-Adresse"]["suggested"] and fields["Workspace-Adresse"]["only"] == 0
    assert not fields["Notfallkontakt"]["suggested"] and not fields["Zweitkontakt"]["suggested"]
    assert rep["groups"] == [{"name": "Laufen", "count": 2}, {"name": "Rad", "count": 1}]
    assert "example" not in json.dumps(rep) and "Erika" not in json.dumps(rep)


def test_skipped_contact_fields_do_not_count():
    m = ev_member(1, "Erika", "Beispiel", primary="a@example.org", private="b@example.org")
    assert easyverein_record(m, date.today(), skip_fields=["private"]).emails == (("primary", "a@example.org"),)


def test_sync_identities_replaces_source_rows(owner):
    from clubforge.member_sync import sync_identities

    with owner.connect() as c:
        mid, ext = c.execute(text("SELECT id, external_id FROM member WHERE external_id IS NOT NULL "
                                  "AND status = 'active' AND id <> ALL(:p) ORDER BY id LIMIT 1"),
                             {"p": list(PERSONAS.values())}).one()
    try:
        with owner.begin() as c:
            c.execute(text("""INSERT INTO auth_provider (id, type, template, label, issuer, client_id)
                              VALUES ('pytest-src', 'oidc', 'google', 'Test', 'https://accounts.google.com', 'x')"""))
            rec = SourceRecord(ext, "A", "B", identities=(("pytest-src", "s-1"), ("unbekannt", "s-9")))
            assert sync_identities(c, [rec], ["pytest-src", "unbekannt"]) == {"added": 1, "removed": 0, "taken": 0}
            rec2 = SourceRecord(ext, "A", "B", identities=(("pytest-src", "s-2"),))
            assert sync_identities(c, [rec2], ["pytest-src"]) == {"added": 1, "removed": 1, "taken": 0}
            assert c.execute(text("SELECT subject, origin FROM member_identity WHERE member_id = :m "
                                  "AND provider = 'pytest-src'"), {"m": mid}).all() == [("s-2", "source")]
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM auth_provider WHERE id = 'pytest-src'"))


def test_easyverein_token_refresh_is_stored_before_use():
    fake = FakeEasyVerein([ev_member(1, "A", "B", primary="a@example.org")], refresh_needed=True)
    stored: list[str] = []
    ev = EasyVerein(EV_BASE, fake.token, stored.append, transport=httpx.MockTransport(fake))
    ev.members(date(2026, 10, 15))
    assert ev.refresh_needed
    assert ev.refresh_if_needed() is True
    assert stored == ["b" * 40] and ev.token == "b" * 40
    assert ev.refresh_if_needed() is False
    ev.check()  # das neue Token funktioniert, das alte nicht mehr
    with pytest.raises(SourceError, match="Token"):
        EasyVerein(EV_BASE, "a" * 40, stored.append, transport=httpx.MockTransport(fake)).check()


def test_easyverein_rate_limit_and_foreign_next():
    fake = FakeEasyVerein([ev_member(1, "A", "B")], rate_limited=2)
    waits: list[float] = []
    ev = EasyVerein(EV_BASE, fake.token, lambda t: None, transport=httpx.MockTransport(fake), sleep=waits.append)
    assert len(ev.members(date(2026, 10, 15))) == 1 and waits == [2.0, 2.0]

    def evil(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"results": [], "next": "https://anderswo.example.org/member?page=2"})

    ev = EasyVerein(EV_BASE, "t" * 40, lambda t: None, transport=httpx.MockTransport(evil))
    with pytest.raises(SourceError, match="Folgeseite"):
        ev.members(date(2026, 10, 15))


# ---------------------------------------------------------------- Planung (rein)

D1, D2 = uuid.uuid4(), uuid.uuid4()


def cur(n: int, ext: str | None, *, status="active", admin=False, emails=(), deps=frozenset(), first="Vor",
        last=None, year=None) -> Current:
    return Current(UUID(int=n), ext, first, last or f"Nach{n}", status, year, admin,
                   tuple(("primary", e) for e in emails), frozenset(deps))


def rec(ext: str, *, emails=(), active=True, groups=(), first="Vor", last=None, n=None, year=None) -> SourceRecord:
    return SourceRecord(ext, first, last or f"Nach{n or ext}", active, year, tuple(("primary", e) for e in emails),
                        groups)


def test_plan_new_update_unchanged_deactivate():
    current = {c.id: c for c in (
        cur(1, "e1", emails=("a@example.org",), last="Nach1"),
        cur(2, "e2", emails=("b@example.org",), last="Nach2"),
        cur(3, "e3", emails=("c@example.org",)),
        cur(4, "e4", status="inactive", emails=("d@example.org",)),
        cur(5, None, admin=True, emails=("admin@example.org",)),
    )}
    records = [rec("e1", emails=("a@example.org",), n=1),
               rec("e2", emails=("b2@example.org",), last="Neu", groups=("Triathlon", "Unbekannt")),
               rec("e4", emails=("d@example.org",), n=4),
               rec("e9", emails=("neu@example.org",), groups=("tri",))]
    p = plan(current, records, {"Triathlon": D1, "TRI": D1})
    ops = {c.member_id: c for c in p.changes}
    assert ops[UUID(int=2)].op == "update"
    assert set(ops[UUID(int=2)].fields) == {"last_name", "emails", "departments"}
    assert ops[UUID(int=3)].op == "deactivate"  # nicht mehr in der Quelle
    assert ops[UUID(int=4)].op == "reactivate"
    new = [c for c in p.changes if c.op == "new"]
    assert len(new) == 1 and new[0].member_id == stable("member_ext", "e9")
    assert new[0].fields["departments"][1] == frozenset({D1})  # Zuordnung ohne Groß-/Kleinschreibung
    assert UUID(int=1) not in ops and p.unchanged == 1
    assert p.unmapped_groups == ["Unbekannt"]
    # Admin ohne Eintrag in der Quelle bleibt aktiv, als Konflikt
    assert [c["kind"] for c in p.conflicts] == ["admin_missing"]
    assert UUID(int=5) not in ops


def test_plan_links_by_unique_address_and_refuses_ambiguity():
    current = {c.id: c for c in (
        cur(1, None, emails=("solo@example.org",)),
        cur(2, None, emails=("familie@example.org",)),
        cur(3, None, emails=("familie@example.org", "drei@example.org")),
    )}
    p = plan(current, [rec("x1", emails=("solo@example.org",), n=1), rec("x2", emails=("familie@example.org",))],
             {})
    link = next(c for c in p.changes if c.member_id == UUID(int=1))
    assert link.op == "update" and link.fields["external_id"] == (None, "x1")
    amb = [c for c in p.conflicts if c["kind"] == "ambiguous_match"]
    assert len(amb) == 1 and set(amb[0]["member_ids"]) == {str(UUID(int=2)), str(UUID(int=3))}
    # Mehrdeutige werden nie automatisch geändert oder deaktiviert
    assert not [c for c in p.changes if c.member_id in (UUID(int=2), UUID(int=3))]


def test_plan_never_hands_over_an_admin_or_a_person_claimed_twice():
    """Adressen trägt in der Quelle oft jeder selbst ein: Wer dort die eines Admins nennt, bekommt nicht sein Konto"""
    admin = cur(1, None, admin=True, emails=("vorstand@example.org",))
    p = plan({admin.id: admin}, [rec("x9", emails=("neu@example.org", "vorstand@example.org"))], {})
    assert p.changes == []
    assert [(c["kind"], c["key"], c["member_ids"]) for c in p.conflicts] == [
        ("ambiguous_match", "ext:x9", [str(admin.id)])
    ]
    p = plan({admin.id: admin}, [rec("x9", emails=("vorstand@example.org",))], {}, distinct={"x9": {admin.id}})
    assert [(c.op, c.record.external_id) for c in p.changes] == [("new", "x9")]  # laut Admin jemand anderes
    solo = cur(2, None, emails=("familie@example.org",))
    p = plan({solo.id: solo}, [rec("a", emails=("familie@example.org",), first="Kind", last="Nach2")], {})
    assert p.changes == [] and [c["key"] for c in p.conflicts] == ["ext:a"]  # anderer Name
    # ein ausgetretener Datensatz mit derselben Adresse deaktiviert niemanden
    p = plan({solo.id: solo}, [rec("alt", emails=("familie@example.org",), active=False, last="Nach2"),
                               rec("neu", emails=("familie@example.org",), last="Nach2")], {})
    assert p.changes == [] and [c["key"] for c in p.conflicts] == ["ext:neu"]
    p = plan(
        {solo.id: solo},
        [rec("a", emails=("familie@example.org",)), rec("b", emails=("b@example.org", "familie@example.org"))],
        {},
    )
    assert p.changes == [] and [c["key"] for c in p.conflicts] == ["ext:a", "ext:b"]


@pytest.mark.parametrize(("a", "b", "same"), [
    (("Max", "Müller"), ("Maximilian", "MULLER"), True), (("Eva Maria", "Groß"), ("Eva", "Gross"), True),
    (("Max", "Müller"), ("Moritz", "Müller"), False), (("Max", "Müller"), ("Max", "Maier"), False),
    (("", "Müller"), ("Max", "Müller"), False), (("Max", ""), ("Max", ""), False)])
def test_same_name(a, b, same):
    assert member_sync.same_name(rec("x", first=a[0], last=a[1] or " "),
                                 cur(1, None, first=b[0], last=b[1] or " ")) is same


def test_plan_address_conflicts_and_deletion_guard():
    current = {c.id: c for c in [cur(i, f"e{i}", emails=(f"m{i}@example.org",)) for i in range(1, 41)]}
    records = [rec(f"e{i}", emails=(f"m{i}@example.org",), n=i) for i in range(1, 39)]  # e39, e40 fehlen
    records[0] = rec("e1", emails=("familie@example.org",), n=1)
    records[1] = rec("e2", emails=("familie@example.org",), n=2)
    records[2] = rec("e3", n=3)  # ohne Adresse
    p = plan(current, records, {})
    kinds = sorted((c["kind"], c["key"]) for c in p.conflicts)
    assert kinds == [("duplicate_email", "familie@example.org"), ("no_email", "ext:e3")]
    assert p.deactivations == 2 and p.limit == 2 and not p.blocked()
    owned = plan(current, records, {}, owners={"familie@example.org": UUID(int=2)})
    assert [c["kind"] for c in owned.conflicts] == ["no_email"] and owned.can_login == p.can_login + 1
    stale = plan(current, records, {}, owners={"familie@example.org": UUID(int=9)})  # hat die Adresse nicht (mehr)
    assert sorted(c["kind"] for c in stale.conflicts) == ["duplicate_email", "no_email"]
    p = plan(current, records[:-1], {})  # drei von 40 > 5 %
    assert p.deactivations == 3 and p.blocked() and p.blocked(confirmed=2) and not p.blocked(confirmed=3)
    assert p.stats()["would_abort"] is True


def test_plan_inactive_new_records_are_skipped():
    p = plan({}, [rec("e1", emails=("a@example.org",), active=False)], {})
    assert p.changes == [] and p.skipped_inactive == 1


# ---------------------------------------------------------------- Abgleich und Provisionierung (Wegwerf-Datenbank)

needs_db = pytest.mark.skipif(not ADMIN_PW, reason="CF_ADMIN_DB_PASSWORD fehlt")
RUN = uuid.uuid4().hex[:8]


def mail(name: str) -> str:
    return f"{name}.{RUN}@example.org"


def _env(db: str) -> dict[str, str]:
    return {**os.environ, "CF_DB_NAME": db, "CF_DB_USER": settings.db_user, "CF_DB_PASSWORD": settings.db_password}


def _py(db: str, code: str) -> str:
    r = subprocess.run(["python", "-c", code], env=_env(db), capture_output=True, text=True, cwd="/app")
    assert r.returncode == 0, f"{r.stdout}\n{r.stderr}"
    return r.stdout.strip()


@pytest.fixture(scope="module")
def ms_db():
    if not ADMIN_PW:
        pytest.skip("CF_ADMIN_DB_PASSWORD fehlt")
    name = f"cf_ms_{RUN}"
    dsn = f"host={settings.db_host} user=postgres password={ADMIN_PW}"
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'CREATE DATABASE "{name}" OWNER cf_owner')
    with psycopg.connect(f"{dsn} dbname={name}", autocommit=True) as c:
        c.execute("CREATE EXTENSION IF NOT EXISTS pg_search")
    r = subprocess.run(["alembic", "upgrade", "head"], env=_env(name), capture_output=True, text=True, cwd="/app")
    assert r.returncode == 0, r.stderr
    yield name
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


@pytest.fixture(scope="module")
def ms(ms_db):
    e = create_engine(settings.db_url.replace(f"/{settings.db_name}", f"/{ms_db}"))
    yield e
    e.dispose()


def q(eng, sql: str, **params):
    with eng.connect() as c:
        return c.execute(text(sql), params).all()


def run_csv(db: str, eng, content: str, *, dry_run: bool, confirm: int | None = None) -> tuple[str, dict, dict]:
    rid = uuid7()
    with eng.begin() as c:
        c.execute(text("""INSERT INTO sync_run (id, source, dry_run, trigger, input, input_hash, confirm_deactivations)
                          VALUES (:id, 'csv', :d, 'manual', :i, :h, :c)"""),
                  {"id": rid, "d": dry_run, "i": content, "h": member_sync.hash_input(content), "c": confirm})
    status = _py(db, f"from uuid import UUID; from clubforge import member_sync; "
                     f"print(member_sync.execute(UUID('{rid}')))")
    row = q(eng, "SELECT status, stats, report, error FROM sync_run WHERE id = :id", id=rid)[0]
    assert row.status == status
    return status, row.stats, row.report


def csv_rows(*rows: str) -> str:
    return "externe_id;vorname;nachname;status;eintrittsjahr;email;email_2;abteilungen\n" + "\n".join(rows) + "\n"


DEPT_A, DEPT_B = stable("department", "ms-a"), stable("department", "ms-b")
AUTO = stable("rudel", "ms-auto")


@needs_db
def test_a_setup_bestand(ms_db, ms):
    """Admin per CLI (nicht in der Quelle), ein Bestandsmitglied mit passender Adresse, eines, das gehen wird."""
    r = subprocess.run(["python", "-m", "clubforge.admin", "create-admin", "--email", mail("vorstand"), "--first",
                        "Vera", "--last", "Vorstand"], env=_env(ms_db), capture_output=True, text=True, cwd="/app")
    assert r.returncode == 0 and "angelegt" in r.stdout, r.stderr
    for who in ("alt", "weg"):
        subprocess.run(["python", "-m", "clubforge.admin", "create-member", "--email", mail(who), "--first",
                        who.title(), "--last", "Bestand"], env=_env(ms_db), check=True, capture_output=True, cwd="/app")
    weg = q(ms, "SELECT member_id FROM member_email WHERE email_normalized = :e", e=mail("weg"))[0][0]
    with ms.begin() as c:
        for key, name in (("ms-a", "Abteilung A"), ("ms-b", "Abteilung B")):
            c.execute(text("INSERT INTO department (id, name) VALUES (:id, :n)"), {"id": stable("department", key),
                                                                                    "n": name})
        c.execute(text("""INSERT INTO rudel (id, name, slug, kind, department_id)
                          VALUES (:id, 'A allgemein', 'ms-auto', 'department_auto', :d)"""), {"id": AUTO, "d": DEPT_A})
        c.execute(text("""INSERT INTO session (id, member_id, kind, token_hash, expires_at, max_expires_at)
                          VALUES (:id, :m, 'web', :h, now() + interval '1 day', now() + interval '2 days')"""),
                  {"id": uuid7(), "m": weg, "h": uuid.uuid4().hex})
        c.execute(text("""INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth)
                          VALUES (:id, :m, 'https://fcm.googleapis.com/fcm/send/ms', :k, :a)"""),
                  {"id": uuid7(), "m": weg, "k": "B" * 87, "a": "A" * 22})
        c.execute(text("INSERT INTO ical_token (id, member_id, token_hash, token_enc) VALUES (:id, :m, :h, 'x')"),
                  {"id": uuid7(), "m": weg, "h": uuid.uuid4().hex})
        c.execute(text("UPDATE member_source SET kind = 'csv', config = CAST(:c AS jsonb) WHERE id = 1"),
                  {"c": json.dumps({"departments": {"Abt-A": str(DEPT_A), "Abt-B": str(DEPT_B)}})})


CSV_V1 = None


@needs_db
def test_b_probelauf_aendert_nichts_und_zeigt_bericht(ms_db, ms):
    global CSV_V1
    CSV_V1 = csv_rows(f"1001;Alt;Bestand;aktiv;2010;{mail('alt').upper()};;Abt-A",
                      f"1002;Nele;Neu;aktiv;2024;{mail('nele')};;Abt-A|Vorstand",
                      f"1003;Fa;Milie;aktiv;;{mail('familie')};;",
                      f"1004;Fe;Milie;aktiv;;{mail('familie')};;",
                      "1005;Ohne;Adresse;aktiv;;;;",
                      f"1006;Ex;Mitglied;ausgetreten;;{mail('ex')};;")
    snap = "SELECT (SELECT count(*) FROM member), (SELECT count(*) FROM member_email), (SELECT max(updated_at) FROM " \
           "member), (SELECT count(*) FROM sync_conflict), (SELECT count(*) FROM domain_event)"
    before = q(ms, snap)
    status, stats, rep = run_csv(ms_db, ms, CSV_V1, dry_run=True)
    assert status == "ok" and q(ms, snap) == before
    assert (stats["new"], stats["updated"], stats["deactivated"], stats["skipped_inactive"]) == (4, 1, 1, 1)
    assert stats["would_abort"] is True  # 1 von 3 aktiven > 5 %
    assert rep["unmapped_groups"] == ["Vorstand"]
    assert {c["kind"] for c in rep["conflicts"]} == {"admin_missing", "duplicate_email", "no_email"}
    link = next(c for c in rep["changes"] if c["external_id"] == "1001")
    assert link["fields"]["external_id"] == [None, "1001"] and link["fields"]["departments"] == [[], ["Abteilung A"]]


@needs_db
def test_c_loeschschutz_und_fehlerzeilen(ms_db, ms):
    status, stats, _ = run_csv(ms_db, ms, CSV_V1, dry_run=False)
    assert status == "aborted" and q(ms, "SELECT count(*) FROM member")[0][0] == 3
    status, _, _ = run_csv(ms_db, ms, CSV_V1, dry_run=False, confirm=2)  # falsche Zahl bestätigt
    assert status == "aborted"
    broken = CSV_V1 + "1007;;Ohne Vorname;aktiv;;x@example.org;;\n"
    status, _, rep = run_csv(ms_db, ms, broken, dry_run=False, confirm=1)
    assert status == "failed" and rep["errors"][0]["line"] == 8
    assert q(ms, "SELECT count(*) FROM member")[0][0] == 3
    events = [r[0] for r in q(ms, "SELECT type FROM domain_event WHERE type LIKE 'MemberSync%'")]
    assert events.count("MemberSyncFailed") == 3


@needs_db
def test_d_abgleich_uebernimmt(ms_db, ms):
    status, stats, _ = run_csv(ms_db, ms, CSV_V1, dry_run=False, confirm=1)
    assert status == "ok", stats
    alt = q(ms, "SELECT id, external_id, joined_year, status FROM member WHERE external_id = '1001'")[0]
    assert alt.status == "active" and alt.joined_year == 2010
    assert q(ms, "SELECT email_normalized, source FROM member_email WHERE member_id = :m", m=alt.id) == [
        (mail("alt"), "primary")]
    nele = stable("member_ext", "1002")
    assert q(ms, "SELECT display_name, email FROM member WHERE id = :m", m=nele) == [("Nele Neu", mail("nele"))]
    # Abteilung → Abteilungs-Rudel (F-RUD-04), „Alle Mitglieder“ per Trigger
    auto = q(ms, "SELECT member_id, source FROM rudel_membership WHERE rudel_id = :r ORDER BY member_id", r=AUTO)
    assert sorted(auto) == sorted([(alt.id, "auto"), (nele, "auto")])
    assert q(ms, """SELECT count(*) FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
                    WHERE r.kind = 'all_members'""")[0][0] == 7
    # Austritt: Zugang sofort beendet
    weg = q(ms, "SELECT id, status, deactivated_at FROM member WHERE email = :e", e=mail("weg"))[0]
    assert weg.status == "inactive" and weg.deactivated_at is not None
    assert q(ms, "SELECT revoked_reason FROM session WHERE member_id = :m", m=weg.id) == [("inactive",)]
    assert q(ms, "SELECT count(*) FROM push_subscription WHERE member_id = :m", m=weg.id)[0][0] == 0
    assert q(ms, "SELECT revoked_at IS NOT NULL FROM ical_token WHERE member_id = :m", m=weg.id) == [(True,)]
    conflicts = {(r.kind, r.key) for r in q(ms, "SELECT kind, key FROM sync_conflict WHERE resolved_at IS NULL")}
    assert conflicts == {("duplicate_email", mail("familie")), ("no_email", "ext:1005"),
                         ("admin_missing", f"member:{q(ms, 'SELECT id FROM member WHERE is_club_admin')[0][0]}")}
    types = [r[0] for r in q(ms, "SELECT type FROM domain_event ORDER BY seq")]
    assert types.count("MemberProvisioned") == 4 and "MemberDeactivated" in types and "MemberSyncConflict" in types
    assert types.count("RudelMemberJoined") == 2
    # derselbe Stand noch einmal: nichts zu tun, keine neuen Konflikte
    status, stats, _ = run_csv(ms_db, ms, CSV_V1, dry_run=False)
    assert status == "ok" and stats["unchanged"] == 5 and stats["new_conflicts"] == 0


@needs_db
def test_e_aenderung_austritt_wiedereintritt(ms_db, ms):
    v2 = csv_rows(f"1001;Alt;Bestand;aktiv;2010;{mail('alt')};;Abt-A",
                  f"1002;Nele;Neu-Name;aktiv;2024;{mail('nele2')};{mail('nele')};Abt-B",
                  f"1003;Fa;Milie;ausgetreten;;{mail('familie')};;",
                  f"1004;Fe;Milie;aktiv;;{mail('familie')};;",
                  f"1005;Ohne;Adresse;aktiv;;{mail('ohne')};;",
                  f"1008;Weg;Bestand;aktiv;;{mail('weg')};;")  # verknüpft über die Adresse, kommt zurück
    status, stats, rep = run_csv(ms_db, ms, v2, dry_run=False, confirm=1)
    assert status == "ok", rep
    assert (stats["updated"], stats["deactivated"], stats["reactivated"]) == (2, 1, 1)
    nele = stable("member_ext", "1002")
    assert q(ms, "SELECT last_name, display_name, email FROM member WHERE id = :m", m=nele) == [
        ("Neu-Name", "Nele Neu", mail("nele2"))]  # Anzeigename gehört der App
    assert q(ms, "SELECT email_normalized, priority FROM member_email WHERE member_id = :m ORDER BY priority",
             m=nele) == [(mail("nele2"), 1), (mail("nele"), 2)]
    assert q(ms, "SELECT count(*) FROM rudel_membership WHERE rudel_id = :r AND member_id = :m", r=AUTO,
             m=nele)[0][0] == 0
    weg = q(ms, "SELECT status, deactivated_at, external_id FROM member WHERE email = :e", e=mail("weg"))[0]
    assert weg == ("active", None, "1008")
    open_ = {r.kind for r in q(ms, "SELECT kind FROM sync_conflict WHERE resolved_at IS NULL")}
    assert open_ == {"admin_missing"}  # Familienadresse und fehlende Adresse sind behoben
    assert "MemberReactivated" in [r[0] for r in q(ms, "SELECT type FROM domain_event")]


@needs_db
def test_e2_adressen_folgen_der_quelle(ms_db, ms):
    """F-MEM-05 AK4: Übernahme nur mit Schalter und Feld, neu immer „niemand“, die Freigabe bleibt, Abschalten löscht
    nur Übernommenes, das Feld abzuwählen nichts; im Bericht stehen nur Zahlen."""
    def content(*addresses: str) -> str:
        people = (f"1001;Alt;Bestand;aktiv;2010;{mail('alt')};;Abt-A",
                  f"1002;Nele;Neu-Name;aktiv;2024;{mail('nele2')};{mail('nele')};Abt-B",
                  f"1004;Fe;Milie;aktiv;;{mail('familie')};;", f"1005;Ohne;Adresse;aktiv;;{mail('ohne')};;",
                  f"1008;Weg;Bestand;aktiv;;{mail('weg')};;")
        rows = "\n".join(f"{p};{a}" for p, a in zip(people, [*addresses, *[";;"] * 5], strict=False))
        return "externe_id;vorname;nachname;status;eintrittsjahr;email;email_2;abteilungen;strasse;plz;ort\n" + rows

    def stored() -> dict:
        return {r.external_id: (r.value["street"], r.visibility, r.origin) for r in q(ms, """
            SELECT m.external_id, f.value, f.visibility, f.origin FROM member_profile_field f
            JOIN member m ON m.id = f.member_id WHERE f.field = 'address'""")}

    def switch(on: bool) -> None:
        with ms.begin() as c:
            c.execute(text("""UPDATE member_source SET config = config || jsonb_build_object('import_address',
                                CAST(:on AS boolean))"""), {"on": on})

    def offer(on: bool) -> None:
        with ms.begin() as c:
            c.execute(text("""INSERT INTO club_setting (id, key, value) VALUES (:id, 'profile', CAST(:v AS jsonb))
                              ON CONFLICT (key) DO UPDATE SET value = excluded.value"""),
                      {"id": stable("club_setting", "profile"),
                       "v": json.dumps({"disciplines": [], "fields": ["city", *(["address"] if on else [])]})})

    def share(ext: str) -> None:
        with ms.begin() as c:
            c.execute(text("""UPDATE member_profile_field SET visibility = 'members' WHERE field = 'address'
                                AND member_id = (SELECT id FROM member WHERE external_id = :e)"""), {"e": ext})

    first = content("Musterweg 1;12345;Musterstadt", "Musterweg 2;12345;Musterstadt", "Musterweg 3;12345;Musterstadt")
    fe = q(ms, "SELECT id FROM member WHERE external_id = '1004'")[0][0]
    with ms.begin() as c:
        c.execute(text("""INSERT INTO member_profile_field (id, member_id, field, value, visibility)
                          VALUES (:id, :m, 'address', CAST(:v AS jsonb), 'members')"""),
                  {"id": stable("profile_field", fe, "address"), "m": fe,
                   "v": json.dumps({"street": "Selbstweg 9", "zip": "12345", "city": "Musterstadt"})})
    own = {"1004": ("Selbstweg 9", "members", "self")}
    _, stats, _ = run_csv(ms_db, ms, first, dry_run=False)
    assert "addresses" not in stats and stored() == own  # Standard aus
    switch(True)
    _, stats, _ = run_csv(ms_db, ms, first, dry_run=False)
    assert "addresses" not in stats and stored() == own  # Schalter an, der Verein bietet das Feld nicht an
    offer(True)
    status, stats, rep = run_csv(ms_db, ms, first, dry_run=False)
    assert status == "ok" and stats["addresses"] == {"delivered": 3, "added": 2, "changed": 0, "removed": 0, "own": 1}
    assert stored() == own | {"1001": ("Musterweg 1", "nobody", "source"), "1002": ("Musterweg 2", "nobody", "source")}
    assert "Musterweg" not in json.dumps([stats, rep])
    assert q(ms, "SELECT count(*) FROM domain_event e WHERE e::text LIKE '%Musterweg%'")[0][0] == 0

    share("1001")
    run_csv(ms_db, ms, content("Neuer Weg 5;12345;Musterstadt"), dry_run=False)
    assert stored() == own | {"1001": ("Neuer Weg 5", "members", "source")}  # 1002 fehlt jetzt in der Quelle
    alt = "SELECT p.fields FROM sync_member_public p JOIN member m ON m.id = p.id WHERE m.external_id = '1001'"
    assert q(ms, alt)[0][0]["address"]["street"] == "Neuer Weg 5"
    # liefert die Quelle gar keine Adresse, bleibt alles
    _, stats, rep = run_csv(ms_db, ms, content(), dry_run=False)
    assert stats["addresses"]["delivered"] == 0 and "keine vollständigen Adressen" in rep["warnings"][0]["warning"]
    assert "1001" in stored()

    switch(False)
    assert stored() == own and q(ms, alt)[0][0] == {}
    switch(True)
    run_csv(ms_db, ms, first, dry_run=False)
    assert stored()["1001"] == ("Musterweg 1", "nobody", "source")
    # Feld abgewählt (etwa von einer älteren App): verborgen, aber nichts gelöscht und nichts Neues übernommen
    share("1001")
    before = stored()
    offer(False)
    assert stored() == before and q(ms, alt)[0][0] == {}
    _, stats, _ = run_csv(ms_db, ms, content("Anderer Weg 7;12345;Musterstadt"), dry_run=False)
    assert "addresses" not in stats and stored() == before
    offer(True)
    assert q(ms, alt)[0][0]["address"]["street"] == "Musterweg 1"
    offer(False)
    switch(False)  # löscht auch bei abgewähltem Feld
    assert stored() == own


@needs_db
def test_e3_telefon_folgt_der_quelle(ms_db, ms):
    """Wie die Adresse: nur mit Schalter, zuerst „niemand“, Eigenes bleibt, Abschalten löscht nur Übernommenes"""
    def content(alt: str) -> str:
        return ("externe_id;vorname;nachname;status;email;email_2;telefon\n"
                f"1001;Alt;Bestand;aktiv;{mail('alt')};;{alt}\n"
                f"1002;Nele;Neu-Name;aktiv;{mail('nele2')};{mail('nele')};0171 0000002\n"
                f"1004;Fe;Milie;aktiv;{mail('familie')};;0171 0000004\n1005;Ohne;Adresse;aktiv;{mail('ohne')};;\n"
                f"1008;Weg;Bestand;aktiv;{mail('weg')};;\n")

    def stored() -> dict:
        return {r.external_id: (r.value, r.visibility, r.origin) for r in q(ms, """
            SELECT m.external_id, f.value, f.visibility, f.origin FROM member_profile_field f
            JOIN member m ON m.id = f.member_id WHERE f.field = 'phone'""")}

    def write(sql: str, **kw) -> None:
        with ms.begin() as c:
            c.execute(text(sql), kw)

    def switch(on: bool) -> None:
        write("UPDATE member_source SET config = config || jsonb_build_object('import_phone', CAST(:on AS boolean))",
              on=on)

    fe = q(ms, "SELECT id FROM member WHERE external_id = '1004'")[0][0]
    write("""INSERT INTO member_profile_field (id, member_id, field, value, visibility)
             VALUES (:id, :m, 'phone', '"0721 00000"', 'members')""", id=stable("profile_field", fe, "phone"), m=fe)
    write("DELETE FROM club_setting WHERE key = 'profile'")  # ohne Einstellung bietet der Verein das Feld an
    own = {"1004": ("0721 00000", "members", "self")}
    _, stats, _ = run_csv(ms_db, ms, content("0171 0000001"), dry_run=False)
    assert "phones" not in stats and stored() == own
    switch(True)
    _, stats, rep = run_csv(ms_db, ms, content("0171 0000001"), dry_run=False)
    assert stats["phones"] == {"delivered": 3, "added": 2, "changed": 0, "removed": 0, "own": 1}
    assert stored() == own | {"1001": ("0171 0000001", "nobody", "source"),
                              "1002": ("0171 0000002", "nobody", "source")}
    assert "0171" not in json.dumps([stats, rep])
    write("""UPDATE member_profile_field SET visibility = 'members' WHERE field = 'phone' AND origin = 'source'""")
    run_csv(ms_db, ms, content("0171 0000009"), dry_run=False)
    assert stored()["1001"] == ("0171 0000009", "members", "source")
    write("""INSERT INTO club_setting (id, key, value) VALUES (:id, 'profile', '{"fields": ["city"]}')""",
          id=stable("club_setting", "profile"))
    _, stats, _ = run_csv(ms_db, ms, content("0171 0000001"), dry_run=False)
    assert "phones" not in stats and stored()["1001"][0] == "0171 0000009"  # abgewählt: nichts Neues, nichts gelöscht
    switch(False)
    assert stored() == own


@needs_db
def test_e5_geburtstag_folgt_der_quelle(ms_db, ms):
    """Wie das Telefon; ob andere das Jahr sehen, bleibt die Wahl der Person"""
    def content(alt: str) -> str:
        return ("externe_id;vorname;nachname;status;email;email_2;geburtsdatum\n"
                f"1001;Alt;Bestand;aktiv;{mail('alt')};;{alt}\n1002;Nele;Neu-Name;aktiv;{mail('nele2')};;1990\n"
                f"1004;Fe;Milie;aktiv;{mail('familie')};;\n1005;Ohne;Adresse;aktiv;{mail('ohne')};;\n"
                f"1008;Weg;Bestand;aktiv;{mail('weg')};;\n")

    def row() -> tuple | None:
        r = q(ms, """SELECT f.value, f.visibility, f.origin FROM member_profile_field f JOIN member m
                     ON m.id = f.member_id WHERE f.field = 'birthday' AND f.origin = 'source'""")
        return tuple(r[0]) if r else None

    def write(sql: str) -> None:
        with ms.begin() as c:
            c.execute(text(sql))

    write("DELETE FROM club_setting WHERE key = 'profile'")
    _, stats, _ = run_csv(ms_db, ms, content("17.05.1984"), dry_run=False)
    assert "birthdays" not in stats and row() is None
    write("UPDATE member_source SET config = config || '{\"import_birthday\": true}'")
    _, stats, rep = run_csv(ms_db, ms, content("17.05.1984"), dry_run=False)
    assert stats["birthdays"] == {"delivered": 1, "added": 1, "changed": 0, "removed": 0, "own": 0}
    assert row() == ({"day": 17, "month": 5, "year": 1984, "day_month_only": True}, "nobody", "source")
    assert "1984" not in json.dumps([stats, rep])
    write("""UPDATE member_profile_field SET visibility = 'members', value = value || '{"day_month_only": false}'
             WHERE field = 'birthday'""")
    run_csv(ms_db, ms, content("1984-05-18"), dry_run=False)
    assert row() == ({"day": 18, "month": 5, "year": 1984, "day_month_only": False}, "members", "source")
    write("UPDATE member_source SET config = config - 'import_birthday'")
    assert row() is None


@needs_db
def test_e4_jahrgang_und_geschlecht_folgen_der_quelle(ms_db, ms):
    """Nur mit Schalter, nur das Jahr, ohne Werte im Bericht; wer austritt, verliert die Zeile"""
    def content(*traits: str) -> str:
        return ("externe_id;vorname;nachname;status;email;email_2;geburtsdatum;geschlecht\n" + "".join(
            f"{ext};{name};aktiv;{mail(box)};;{t}\n" for (ext, name, box), t in zip(
                (("1001", "Alt;Bestand", "alt"), ("1002", "Nele;Neu-Name", "nele2"), ("1004", "Fe;Milie", "familie"),
                 ("1005", "Ohne;Adresse", "ohne"), ("1008", "Weg;Bestand", "weg")),
                (*traits, ";", ";", ";", ";", ";"), strict=False)))

    def stored() -> dict:
        return {r.external_id: (r.birth_year, r.gender) for r in q(ms, """
            SELECT m.external_id, t.birth_year, t.gender FROM member_trait t JOIN member m ON m.id = t.member_id""")}

    def switch(on: bool) -> None:
        with ms.begin() as c:
            c.execute(text("""UPDATE member_source SET config = config
                                || jsonb_build_object('import_traits', CAST(:on AS boolean))"""), {"on": on})

    first = content("17.05.1984;w", "2001-02-03;m")
    _, stats, _ = run_csv(ms_db, ms, first, dry_run=False)
    assert "traits" not in stats and stored() == {}
    switch(True)
    _, stats, rep = run_csv(ms_db, ms, first, dry_run=False)
    assert stats["traits"] == {"delivered": 2, "changed": 2, "removed": 0}
    assert stored() == {"1001": (1984, "w"), "1002": (2001, "m")} and "1984" not in json.dumps([stats, rep])
    _, stats, _ = run_csv(ms_db, ms, content("17.05.1985;w"), dry_run=False)
    assert stats["traits"] == {"delivered": 1, "changed": 1, "removed": 1} and stored() == {"1001": (1985, "w")}
    _, stats, rep = run_csv(ms_db, ms, content(), dry_run=False)
    assert stored() == {"1001": (1985, "w")} and "weder Geburtsdatum noch" in rep["warnings"][0]["warning"]
    switch(False)
    assert stored() == {}


@needs_db
def test_f_provisionierung_gegen_zitadel(ms_db, ms):
    if not os.path.exists("/zitadel/bootstrap/admin.pat"):
        pytest.skip("Zitadel-Bootstrap nicht eingebunden")
    code = ("import json; from clubforge import zitadel; from clubforge.member_source import SourceConfig; "
            "print(json.dumps(zitadel.provision(SourceConfig(provision_zitadel=True))))")
    z = zitadel_client()
    smtp = z.get("/admin/v1/smtp").status_code == 200  # Mailversand von Zitadel eingerichtet (bootstrap.apply_smtp)
    foreign: list[str] = []
    try:
        first = code.replace("provision_zitadel=True", f"provision_zitadel=True, invite_new={smtp}")
        out = json.loads(_py(ms_db, first))
        assert out["errors"] == [] and out["created"] == 5, out  # alt, nele, fe, ohne, weg
        if smtp:  # Einladung führt in Login V2 (nicht die alte Oberfläche ohne Port)
            assert out["invited"] == 5
            text_ = mailpit_text(mail("nele2"))
            assert f"{json.load(open('/zitadel/bootstrap/oidc.json'))['issuer']}/ui/v2/login/verify?userId=" in text_
        rows = {r.external_id: r for r in q(ms, """SELECT external_id, zitadel_sub, idp_email, idp_locked, email
                                                   FROM member WHERE external_id IS NOT NULL""")}
        assert rows["1003"].zitadel_sub is None  # ausgetreten, nie angelegt
        user = z.get(f"/v2/users/{rows['1002'].zitadel_sub}").json()["user"]
        assert user["human"]["email"] == {"email": mail("nele2"), "isVerified": True}
        assert user["username"] == mail("nele2")
        # unverändert: nichts zu tun
        again = json.loads(_py(ms_db, code))
        assert {k: v for k, v in again.items() if isinstance(v, int)} == dict.fromkeys(
            ("created", "linked", "email_updated", "locked", "unlocked", "invited"), 0)
        # Adresse ändert sich, Austritt sperrt, Wiedereintritt entsperrt
        with ms.begin() as c:
            c.execute(text("UPDATE member SET email = :e WHERE external_id = '1002'"), {"e": mail("nele3")})
            c.execute(text("UPDATE member SET status = 'inactive' WHERE external_id = '1001'"))
        out = json.loads(_py(ms_db, code))
        assert (out["email_updated"], out["locked"]) == (1, 1), out
        user = z.get(f"/v2/users/{rows['1002'].zitadel_sub}").json()["user"]
        assert user["human"]["email"]["email"] == mail("nele3") and user["username"] == mail("nele3")
        if os.environ.get("CF_SMTP_HOST"):  # Info-Mail an die alte und die neue Adresse (SPEC-v2 § 7)
            for to in (mail("nele2"), mail("nele3")):
                body = mailpit_text(to, subject="Anmelde-Adresse")
                assert mail("nele3") in body and mail("nele2") in body and "nicht abbestellen" in body
        assert z.get(f"/v2/users/{rows['1001'].zitadel_sub}").json()["user"]["state"] == "USER_STATE_INACTIVE"
        with ms.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE external_id = '1001'"))
        assert json.loads(_py(ms_db, code))["unlocked"] == 1
        assert z.get(f"/v2/users/{rows['1001'].zitadel_sub}").json()["user"]["state"] == "USER_STATE_ACTIVE"
        # Konto mit derselben Adresse gibt es schon: wird übernommen statt doppelt angelegt
        with ms.begin() as c:
            c.execute(text("UPDATE member SET zitadel_sub = NULL, idp_email = NULL WHERE external_id = '1004'"))
        assert json.loads(_py(ms_db, code))["linked"] == 1
        assert q(ms, "SELECT zitadel_sub FROM member WHERE external_id = '1004'")[0][0] == rows["1004"].zitadel_sub
        # fremdes Konto mit unbestätigter Adresse und ohne passende member_id: nicht übernehmen, Konflikt
        other = z.post("/v2/users/human", json={
            "username": mail("fremd"), "organization": {"orgId": json.load(open("/zitadel/bootstrap/oidc.json"))[
                "org_id"]}, "profile": {"givenName": "Fremd", "familyName": "Konto"},
            "email": {"email": mail("fremd"), "isVerified": False}}).json()["userId"]
        foreign.append(other)
        with ms.begin() as c:
            c.execute(text("UPDATE member SET zitadel_sub = NULL, idp_email = NULL, email = :e "
                           "WHERE external_id = '1005'"), {"e": mail("fremd")})
        out = json.loads(_py(ms_db, code))
        assert out["linked"] == 0 and [e["name"] for e in out["errors"]] == ["Ohne Adresse"], out
        assert q(ms, "SELECT zitadel_sub FROM member WHERE external_id = '1005'")[0][0] is None
        assert q(ms, "SELECT count(*) FROM sync_conflict WHERE kind = 'provisioning' AND resolved_at IS NULL "
                     "AND detail LIKE '%unbestätigt%'")[0][0] == 1
    finally:
        z = zitadel_client()
        for (sub,) in q(ms, "SELECT zitadel_sub FROM member WHERE zitadel_sub IS NOT NULL"):
            z.delete(f"/v2/users/{sub}")
        for sub in foreign:
            z.delete(f"/v2/users/{sub}")


def mailpit_text(to: str, timeout: float = 20, subject: str | None = None) -> str:
    m = httpx.Client(base_url=os.environ.get("CF_MAILPIT_URL", "http://mailpit:8025"), timeout=10)
    query = f"to:{to}" + (f' subject:"{subject}"' if subject else "")
    deadline = time.time() + timeout
    while time.time() < deadline:
        found = m.get("/api/v1/search", params={"query": query}).json().get("messages") or []
        if found:
            return m.get(f"/api/v1/message/{found[0]['ID']}").json().get("Text", "")
        time.sleep(0.5)
    raise AssertionError(f"keine Mail an {to}")


ZITADEL = ProviderCfg(id="zitadel", type="oidc", template="zitadel", label="Zitadel", icon="key",
                      issuer="https://login.example.org", client_id="web", secret=None, scopes="openid",
                      extra_params={}, link_by_email=True, allowed_domains=[], required_claims={}, settings={},
                      enabled=True, position=0)
OVERRIDE = """INSERT INTO member_identity (id, provider, subject, member_id, origin, by_admin)
              VALUES (gen_random_uuid(), 'zitadel', :s, :m, 'admin', :a)"""


def match_member(claims: dict) -> UUID:
    return resolve_member(ZITADEL, claims)


def zitadel_client() -> httpx.Client:
    pat = open("/zitadel/bootstrap/admin.pat").read().strip()
    issuer = json.load(open("/zitadel/bootstrap/oidc.json"))["issuer"]
    return httpx.Client(base_url="http://zitadel-api:8080", timeout=20, headers={
        "Authorization": f"Bearer {pat}", "Host": httpx.URL(issuer).host, "X-Forwarded-Proto": "https"})


# ---------------------------------------------------------------- Login-Zuordnung (Testverein)


@pytest.fixture
def cleanup_login(owner):
    """Test-Subs wieder entfernen. Die Anmeldung über die Adresse bindet ein Mitglied ohne Kennung an den Sub
    (member_identity); ohne Zurücksetzen hinge z. B. Mia nach den Tests an einem Fake-Sub, und ihr echter Login in
    E2E scheiterte an identity_conflict."""
    subs: list[str] = []
    yield subs
    with owner.begin() as c:
        c.execute(text("DELETE FROM member_identity WHERE provider = 'zitadel' AND subject = ANY(:s)"), {"s": subs})
        c.execute(text("DELETE FROM sync_conflict WHERE kind = 'login_rejected' AND key = ANY(:s)"), {"s": subs})


def test_login_matches_any_source_address_and_records_rejections(owner, cleanup_login):
    sub = f"pytest-{uuid.uuid4().hex}"
    cleanup_login.append(sub)
    with owner.connect() as c:
        # zweite Adresse eines Mitglieds (Seed: @example.net), dessen sub noch frei ist
        mid, addr = c.execute(text("""SELECT m.id, e.email_normalized FROM member_email e JOIN member m
                                       ON m.id = e.member_id WHERE e.priority = 2 AND m.status = 'active'
                                       AND NOT EXISTS (SELECT 1 FROM member_identity i WHERE i.member_id = m.id
                                                       AND i.provider = 'zitadel')
                                       AND e.source = 'private' LIMIT 1""")).one()
    assert match_member({"sub": sub, "email": addr.upper(), "email_verified": True}) == mid
    with owner.begin() as c:  # die Anmeldung hat die Kennung gebunden; für den nächsten Fall wieder frei
        c.execute(text("DELETE FROM member_identity WHERE provider = 'zitadel' AND subject = :s"), {"s": sub})
    # geteilte Familienadresse (Seed): Konflikt, kein Login, für die Admins festgehalten
    with pytest.raises(Problem) as e:
        match_member({"sub": sub, "email": "familie.beispiel@example.org", "email_verified": True})
    assert e.value.code == "member_conflict"
    with owner.connect() as c:
        row = c.execute(text("""SELECT detail, cardinality(member_ids), resolved_at FROM sync_conflict
                                WHERE kind = 'login_rejected' AND key = :s"""), {"s": sub}).one()
    assert row == ("member_conflict", 2, None)


def test_gmail_spellings_are_the_same_mailbox(owner, cleanup_login):
    """googlemail.com und Punkte: dieselbe Person. Die genaue Adresse geht vor; andere Anbieter bleiben streng."""
    sub, name = f"pytest-{uuid.uuid4().hex}", f"pytest{uuid.uuid4().hex[:12]}"
    cleanup_login.append(sub)
    ids = [uuid7(), uuid7()]
    with owner.begin() as c:
        people = c.execute(text("""SELECT id FROM member m WHERE status = 'active' AND app_blocked_at IS NULL
                                     AND NOT EXISTS (SELECT 1 FROM member_identity i WHERE i.member_id = m.id)
                                   LIMIT 2""")).scalars().all()
        c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                          VALUES (:id, :m, :e, 'private', 9)"""),
                  {"id": ids[0], "m": people[0], "e": f"vor.{name}@googlemail.com"})
    login = "SELECT cf_email_login_member(:e, NULL)"
    try:
        assert match_member({"sub": sub, "email": f"Vor{name}@gmail.com", "email_verified": True}) == people[0]
        with owner.begin() as c:
            assert c.execute(text("SELECT confirmed_at IS NOT NULL FROM member_email WHERE id = :i"),
                             {"i": ids[0]}).scalar()
            assert c.execute(text(login), {"e": f"vor{name}@gmail.com"}).scalar() == people[0]
            assert c.execute(text(login), {"e": f"vor{name}@example.org"}).scalar() is None
            c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                              VALUES (:id, :m, :e, 'private', 9)"""),
                      {"id": ids[1], "m": people[1], "e": f"vor{name}@gmail.com"})
            assert c.execute(text(login), {"e": f"vor{name}@gmail.com"}).scalar() == people[1]
            assert c.execute(text(login), {"e": f"vor.{name}@googlemail.com"}).scalar() == people[0]
            assert c.execute(text(login), {"e": f"v.or{name}@gmail.com"}).scalar() is None  # zwei Personen
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_email WHERE id = ANY(:i)"), {"i": ids})


def test_identity_override_wins(owner, cleanup_login):
    sub = f"pytest-{uuid.uuid4().hex}"
    cleanup_login.append(sub)
    with owner.begin() as c:
        c.execute(text(OVERRIDE), {"s": sub, "m": MIA, "a": ADA})
    assert match_member({"sub": sub, "email": "irgendwer@example.net", "email_verified": True}) == MIA


def test_second_identity_by_address_is_rejected(owner, cleanup_login):
    """M2: Hat das Mitglied schon eine Zitadel-Identität, reicht die Adresse für eine zweite nicht; Admins sehen die
    Ablehnung und ordnen sie zu (member_identity, origin = admin)."""
    sub, known = f"pytest-{uuid.uuid4().hex}", f"pytest-{uuid.uuid4().hex}"
    cleanup_login.extend([sub, known])
    # Die erste Identität bindet der Test selbst; auf einer frischen Datenbank hat noch niemand eine
    with owner.connect() as c:
        mid, addr = c.execute(text("""SELECT m.id, e.email_normalized FROM member_email e
                                      JOIN member m ON m.id = e.member_id
                                      WHERE m.status = 'active' AND m.app_blocked_at IS NULL
                                        AND NOT EXISTS (SELECT 1 FROM member_identity i WHERE i.member_id = m.id
                                                        AND i.provider = 'zitadel')
                                        AND (SELECT count(*) FROM member_email x
                                             WHERE x.email_normalized = e.email_normalized) = 1
                                        AND m.id <> ALL(:personas)
                                      ORDER BY m.id LIMIT 1"""), {"personas": list(PERSONAS.values())}).one()
    assert match_member({"sub": known, "email": addr, "email_verified": True}) == mid
    with pytest.raises(Problem) as e:
        match_member({"sub": sub, "email": addr, "email_verified": True})
    # eigener Code (#3): nicht „Adresse passt auf mehrere Mitglieder“, das wäre hier falsch
    assert e.value.code == "identity_conflict"
    with owner.connect() as c:
        row = c.execute(text("""SELECT member_ids, resolved_at, detail FROM sync_conflict
                                WHERE kind = 'login_rejected' AND key = :s"""), {"s": sub}).one()
        assert row == ([mid], None, "identity_conflict")
        assert c.execute(text("SELECT subject FROM member_identity WHERE member_id = :m AND provider = 'zitadel'"),
                         {"m": mid}).scalar() == known
    with owner.begin() as c:
        c.execute(text(OVERRIDE), {"s": sub, "m": mid, "a": ADA})
    assert match_member({"sub": sub, "email": addr, "email_verified": True}) == mid
    assert match_member({"sub": known, "email": addr, "email_verified": True}) == mid  # die bekannte geht weiter


def test_api_cannot_write_member_email_or_override(api_engine, owner):
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        # Adressen und Kennungen nur die eigenen (Login läuft über cf_match_identity), Konflikte nur Admins
        assert {r[0] for r in c.execute(text("SELECT DISTINCT member_id FROM member_email"))} == {MIA}
        assert {r[0] for r in c.execute(text("SELECT DISTINCT member_id FROM member_identity"))} <= {MIA}
        assert c.execute(text("SELECT count(*) FROM sync_conflict")).scalar() == 0
        assert c.execute(text("SELECT count(*) FROM sync_run")).scalar() == 0
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(ADA)})
        assert c.execute(text("SELECT count(DISTINCT member_id) FROM member_email")).scalar() > 100
    with api_engine.begin() as c:  # ohne Kontext (wie beim Login) nichts, die Zuordnung geht nur über die Funktion
        assert c.execute(text("SELECT count(*) FROM member_email")).scalar() == 0
        with owner.connect() as o:  # member.email liest die API nicht (Spaltenrechte, Migration 0043)
            addr = o.execute(text("SELECT email FROM member WHERE id = :m"), {"m": MIA}).scalar()
        assert c.execute(text("SELECT count(*) FROM member_identity")).scalar() == 0
        assert [r.id for r in c.execute(text("SELECT * FROM cf_match_identity('zitadel', 'unbekannt', :e, true)"),
                                        {"e": addr})] == [MIA]
    for sql in ("INSERT INTO member_email (id, member_id, email_normalized, source, priority) "
                "VALUES (gen_random_uuid(), :m, 'x@example.org', 'manual', 9)",
                "INSERT INTO member_identity (id, provider, subject, member_id, origin) "
                "VALUES (gen_random_uuid(), 'zitadel', 'x', :m, 'login')",
                "UPDATE member_source SET kind = 'csv'"):
        with api_engine.connect() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
            try:
                n = c.execute(text(sql), {"m": MIA}).rowcount  # UPDATE unter RLS trifft nichts
            except DBAPIError:
                n = 0  # INSERT verletzt die Policy
            c.rollback()
        assert n == 0, sql


def test_sync_conflict_notifies_club_admins(owner):
    ev = SimpleNamespace(type="MemberSyncFailed", aggregate_id=uuid7(), actor_id=None,
                         payload={"status": "aborted", "error": "Löschschutz: …", "dry_run": False})
    with owner.connect() as c:
        notices = list(sync_conflict(Ctx(c, ev, datetime.now(UTC))))
        admins = set(c.execute(text("SELECT id FROM member WHERE is_club_admin AND status = 'active'")).scalars())
    assert {n.member_id for n in notices} == admins and ADA in admins
    assert notices[0].title == "Abgleich abgebrochen: Löschschutz" and notices[0].url == "/admin/member-source"
    ev.type, ev.payload = "MemberSyncConflict", {"new_conflicts": 2, "provisioning_errors": 0}
    with owner.connect() as c:
        assert next(iter(sync_conflict(Ctx(c, ev, datetime.now(UTC))))).title == "Abgleich der Mitglieder: 2 neue " \
                                                                                  "Konflikte"


# ---------------------------------------------------------------- REST (Testverein)


def api(client, who: UUID, method: str, path: str, body: dict | None = None) -> httpx.Response:
    return client.request(method, f"/api/v1/admin/member-source{path}", json=body,
                          headers={"Authorization": f"Bearer {token_for(who)}"})


@pytest.fixture
def restore_source(owner):
    with owner.connect() as c:
        src = c.execute(text("SELECT kind, config, enabled, config_changed_at FROM member_source")).one()
        t0 = c.execute(text("SELECT now()")).scalar()
    yield
    with owner.begin() as c:
        c.execute(text("""UPDATE member_source SET kind = :k, config = CAST(:c AS jsonb), enabled = :e,
                                                   config_changed_at = :t, secret_enc = NULL, secret_set_at = NULL
                          WHERE id = 1"""),
                  {"k": src.kind, "c": json.dumps(src.config), "e": src.enabled, "t": src.config_changed_at})
        c.execute(text("DELETE FROM sync_run WHERE created_at >= :t"), {"t": t0})
        c.execute(text("DELETE FROM notification WHERE type = 'sync_conflict' AND created_at >= :t"), {"t": t0})
        c.execute(text("DELETE FROM notification_delivery WHERE rule_key = 'sync_conflict' AND created_at >= :t"),
                  {"t": t0})


def wait_run(client, run_id: str, timeout: float = 60) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = api(client, ADA, "GET", f"/runs/{run_id}").json()
        if r["status"] not in ("queued", "running"):
            return r
        time.sleep(0.5)
    raise AssertionError(f"Lauf {run_id} nicht fertig")


def test_rest_only_club_admins(client):
    for method, path, body in (("GET", "", None), ("PUT", "", {"kind": "csv"}), ("POST", "/enable", {"enabled": True}),
                               ("POST", "/runs", {"dry_run": True, "csv": CSV_TEMPLATE}), ("GET", "/conflicts", None),
                               ("GET", "/csv-template", None), ("GET", "/without-address", None),
                               ("POST", "/check-address", {"email": "ada.admin@example.org"}),
                               ("POST", "/csv-columns", {"csv": CSV_TEMPLATE}),
                               ("POST", f"/conflicts/{uuid7()}/resolve", {"member_id": str(MIA), "reason": "abc"})):
        r = api(client, MIA, method, path, body)
        assert r.status_code == 403 and r.json()["code"] == "forbidden", (method, path)
    assert api(client, ADA, "GET", "").status_code == 200


def test_rest_csv_dry_run_then_deletion_guard(client, owner, restore_source):
    """Im Testverein: Probelauf zeigt den Abbruch an, Übernahme bricht am Löschschutz ab; nichts ändert sich."""
    r = api(client, ADA, "PUT", "", {"kind": "csv", "config": {"departments": {}}})
    assert r.status_code == 200 and r.json()["kind"] == "csv"
    assert api(client, ADA, "POST", "/enable", {"enabled": True}).json()["code"] == "not_scheduled"
    r = api(client, ADA, "POST", "/runs", {"dry_run": False, "from_run": str(uuid7())})
    assert r.status_code == 409 and r.json()["code"] == "dry_run_required"
    content = csv_rows("T-1;Ada;Admin;aktiv;;ada.admin@example.org;;",
                       "T-2;Mia;Mitglied;aktiv;;mia.mitglied@example.org;;")
    with owner.connect() as c:
        before = c.execute(text("SELECT count(*), max(updated_at) FROM member WHERE status = 'active'")).one()
    dry = api(client, ADA, "POST", "/runs", {"dry_run": True, "csv": content}).json()["id"]
    assert api(client, ADA, "POST", "/runs", {"dry_run": True, "csv": content}).json()["code"] == "run_pending"
    run = wait_run(client, dry)
    assert run["status"] == "ok" and run["stats"]["would_abort"] is True
    assert run["stats"]["deactivated"] > run["stats"]["deactivate_limit"]
    listing = api(client, ADA, "GET", "").json()
    assert listing["runs"][0]["id"] == dry and listing["runs"][0]["can_apply"] is True
    applied = api(client, ADA, "POST", "/runs", {"dry_run": False, "from_run": dry}).json()["id"]
    run = wait_run(client, applied)
    assert run["status"] == "aborted" and "Löschschutz" in run["error"]
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*), max(updated_at) FROM member WHERE status = 'active'")).one() == before


def test_rest_setup_helpers(client, restore_source):
    """Spalten einer Datei, Felder der Quelle und wem eine Adresse gehört."""
    assert api(client, ADA, "PUT", "", {"kind": "csv"}).status_code == 200
    cols = api(client, ADA, "POST", "/csv-columns", {"csv": "Nr;Vorname;Name;Mail;Sonst\n"}).json()
    assert cols["columns"] == {"externe_id": "Nr", "vorname": "Vorname", "nachname": "Name", "email": "Mail"}
    assert cols["header"][-1] == "Sonst"
    r = api(client, ADA, "POST", "/runs", {"inspect": True, "csv": csv_rows("T-1;Ada;Admin;;;a@example.org;;Laufen")})
    run = wait_run(client, r.json()["id"])
    assert run["status"] == "ok" and run["report"]["groups"] == [{"name": "Laufen", "count": 1}]
    state = api(client, ADA, "GET", "").json()
    assert state["inspected"]["members"] == 1 and all(x["id"] != run["id"] for x in state["runs"])
    # die Ermittlung ist kein Probelauf: übernehmen lässt sie sich nicht
    r = api(client, ADA, "POST", "/runs", {"dry_run": False, "from_run": run["id"]})
    assert r.status_code == 409 and r.json()["code"] == "dry_run_required"
    assert state["access"]["active"] >= state["access"]["seen"] > 0
    probe = api(client, ADA, "POST", "/check-address", {"email": " Ada.Admin@example.org"}).json()
    assert probe["state"] == "ok" and probe["members"][0]["id"] == str(ADA)
    for email, want in (("familie.beispiel@example.org", "shared"), ("niemand@example.org", "unknown")):
        assert api(client, ADA, "POST", "/check-address", {"email": email}).json()["state"] == want
    assert api(client, ADA, "POST", "/check-address", {"email": "kein"}).status_code == 422


@pytest.fixture
def service(owner):
    """Dienstkonten mit und ohne das Recht, die Mitgliederliste zu liefern; Modul Integrationen an."""
    from clubforge.integrations import new_token

    with owner.begin() as c:
        before = c.execute(text("SELECT value FROM club_setting WHERE key = 'modules'")).scalar()
        c.execute(text("UPDATE club_setting SET value = value || '{\"integrations\": true}' WHERE key = 'modules'"))
        out = []
        for scopes in (["members:sync"], ["members:sync"], ["members:read"]):
            aid, (raw, digest, prefix) = uuid7(), new_token()
            c.execute(text("INSERT INTO service_account (id, name, scopes) VALUES (:id, :n, :s)"),
                      {"id": aid, "n": f"pytest {aid.hex[-10:]}", "s": scopes})
            c.execute(text("""INSERT INTO service_token (id, account_id, prefix, token_hash, expires_at)
                              VALUES (:id, :a, :p, :h, now() + interval '1 day')"""),
                      {"id": uuid7(), "a": aid, "p": prefix, "h": digest})
            out.append((aid, raw))
    time.sleep(5.5)  # club_config.cached() in der API
    yield out
    with owner.begin() as c:
        c.execute(text("UPDATE club_setting SET value = CAST(:v AS jsonb) WHERE key = 'modules'"),
                  {"v": json.dumps(before)})
        c.execute(text("DELETE FROM service_account WHERE id = ANY(:i)"), {"i": [a for a, _ in out]})


def test_service_delivers_the_member_list(client, owner, restore_source, service):
    """Ein Dienst liefert, wirksam wird es erst mit Auswahl und Freigabe; Löschschutz wie bei jeder Quelle."""
    (chosen, token), (_, other), (reader, weak) = service

    def deliver(raw: str, members: list[dict]) -> httpx.Response:
        return client.put("/api/v1/integration/member-source", json={"members": members},
                          headers={"Authorization": f"Bearer {raw}"})

    people = [{"external_id": "S-1", "first_name": "Ada", "last_name": "Admin", "emails": ["ada.admin@example.org"],
               "groups": ["Laufen"]}]
    assert deliver(token, people).json()["code"] == "source_not_chosen"
    assert deliver(weak, people).json()["code"] == "missing_scope"
    r = api(client, ADA, "PUT", "", {"kind": "service", "config": {"departments": {}, "service_account": str(reader)}})
    assert r.status_code == 422 and r.json()["code"] == "service_missing"
    cfg = {"departments": {}, "service_account": str(chosen)}
    state = api(client, ADA, "PUT", "", {"kind": "service", "config": cfg}).json()
    offered = {s["id"] for s in state["services"]}
    assert str(chosen) in offered and str(reader) not in offered
    assert api(client, ADA, "POST", "/runs", {"dry_run": True}).json()["code"] == "no_delivery"
    assert deliver(other, people).json()["code"] == "source_not_chosen"
    assert deliver(token, people * 2).status_code == 422  # Kennung doppelt
    assert deliver(token, []).status_code == 422
    for bad in ({"external_id": "S\x001"}, {"last_name": "Ad\x00min"}, {"groups": ["Lau\x07fen"]}):
        assert deliver(token, [people[0] | bad]).status_code == 422
    with owner.begin() as c:  # auf eine Gruppe beschränkt: keine Liste des ganzen Vereins
        c.execute(text("UPDATE service_account SET rudel_id = (SELECT id FROM rudel LIMIT 1) WHERE id = :a"),
                  {"a": chosen})
    assert deliver(token, people).json()["code"] == "source_not_chosen"
    assert str(chosen) not in {s["id"] for s in api(client, ADA, "GET", "").json()["services"]}
    with owner.begin() as c:
        c.execute(text("UPDATE service_account SET rudel_id = NULL WHERE id = :a"), {"a": chosen})
    with owner.connect() as c:
        before = c.execute(text("SELECT count(*), max(updated_at) FROM member WHERE status = 'active'")).one()
    first = deliver(token, people)
    assert first.status_code == 202 and first.json()["dry_run"] is True
    run = wait_run(client, first.json()["id"])
    assert run["status"] == "ok" and run["stats"]["would_abort"] is True
    assert run["report"]["unmapped_groups"] == ["Laufen"]
    own = client.get(f"/api/v1/integration/member-source/{run['id']}", headers={"Authorization": f"Bearer {token}"})
    assert own.json()["status"] == "ok" and own.json()["stats"]["records"] == 1 and "report" not in own.json()
    assert client.get(f"/api/v1/integration/member-source/{run['id']}",
                      headers={"Authorization": f"Bearer {other}"}).status_code == 404
    # noch einmal über dieselbe Lieferung rechnen, dann einschalten: Die nächste Lieferung gleicht wirklich ab
    again = wait_run(client, api(client, ADA, "POST", "/runs", {"dry_run": True}).json()["id"])
    assert again["status"] == "ok" and again["stats"]["records"] == 1
    assert api(client, ADA, "POST", "/enable", {"enabled": True}).json()["enabled"] is True
    live = deliver(token, people)
    assert live.json()["dry_run"] is False
    run = wait_run(client, live.json()["id"])
    assert run["status"] == "aborted" and "Löschschutz" in run["error"]
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*), max(updated_at) FROM member WHERE status = 'active'")).one() == before


def test_rest_interval_change_keeps_sync_enabled(client, owner, restore_source):
    """Nur der Takt geändert: kein neuer Probelauf, der Abgleich bleibt an; jede andere Änderung schaltet ihn ab.
    (CSV statt easyVerein, damit der Worker des Stacks nichts plant.)"""
    cfg = {"departments": {}, "workspace_field": "Workspace"}
    with owner.begin() as c:
        c.execute(text("""UPDATE member_source SET kind = 'csv', config = CAST(:c AS jsonb), enabled = true
                          WHERE id = 1"""), {"c": json.dumps(cfg)})
    r = api(client, ADA, "PUT", "", {"kind": "csv", "config": {**cfg, "interval_hours": 6}})
    assert r.status_code == 200 and r.json()["enabled"] is True and r.json()["config"]["interval_hours"] == 6
    assert api(client, ADA, "PUT", "", {"kind": "csv", "config": {**cfg, "interval_hours": 2}}).status_code == 422
    cfg |= {"interval_hours": 6}
    r = api(client, ADA, "PUT", "", {"kind": "csv", "config": {**cfg, "import_address": True}})
    assert r.json()["enabled"] is True and r.json()["config"]["import_address"] is True
    with owner.connect() as c:
        seen = c.execute(text("""SELECT before, after FROM audit_log WHERE action = 'member_source.update'
                                 ORDER BY at DESC, id DESC LIMIT 1""")).one()
    assert seen == ({"import_address": False}, {"import_address": True})
    other = {**cfg, "workspace_field": "Anders"}
    r = api(client, ADA, "PUT", "", {"kind": "csv", "config": other})
    assert r.json()["enabled"] is False


def test_rest_easyverein_needs_token_and_dry_run(client, restore_source):
    r = api(client, ADA, "PUT", "", {"kind": "easyverein", "config": {"easyverein_url": "http://unsicher.example.org"}})
    assert r.status_code == 422
    assert api(client, ADA, "PUT", "", {"kind": "easyverein"}).status_code == 200
    assert api(client, ADA, "POST", "/runs", {"dry_run": True}).json()["code"] == "token_missing"
    r = api(client, ADA, "PUT", "", {"kind": "easyverein", "token": "t" * 40}).json()
    assert r["has_token"] is True and r["enabled"] is False and r["can_enable"] is False
    assert "token" not in json.dumps(r["config"])
    assert api(client, ADA, "POST", "/enable", {"enabled": True}).json()["code"] == "dry_run_required"
    assert api(client, ADA, "POST", "/runs", {"dry_run": False}).json()["code"] == "dry_run_required"


def test_rest_new_easyverein_url_drops_the_token(client, restore_source):
    """M3: Das Token gehört zur Adresse von easyVerein; eine neue Adresse braucht ein neues Token."""
    assert api(client, ADA, "PUT", "", {"kind": "easyverein", "token": "t" * 40}).json()["has_token"] is True
    r = api(client, ADA, "PUT", "", {"kind": "easyverein",
                                      "config": {"easyverein_url": "https://ev.example.org/api/v2.0"}}).json()
    assert r["has_token"] is False
    r = api(client, ADA, "PUT", "", {"kind": "easyverein", "token": "u" * 40,
                                      "config": {"easyverein_url": "https://ev.example.org/api/v2.0"}}).json()
    assert r["has_token"] is True


def test_rest_link_record_to_admin(client, owner):
    """Datensatz nennt die Adresse eines Admins: verknüpft wird erst nach Bestätigung, und nur mit den Genannten"""
    who, cid, ext = uuid7(), uuid7(), f"pytest-{uuid.uuid4().hex}"
    with owner.begin() as c:
        c.execute(
            text("""INSERT INTO member (id, display_name, first_name, last_name, status, is_club_admin)
                          VALUES (:i, 'Vera Vorstand', 'Vera', 'Vorstand', 'active', true)"""),
            {"i": who},
        )
        c.execute(
            text("""INSERT INTO sync_conflict (id, kind, key, member_ids, email, detail)
                          VALUES (:i, 'ambiguous_match', :k, :m, 'neu@example.org', 'x')"""),
            {"i": cid, "k": f"ext:{ext}", "m": [who]},
        )
    try:
        path = f"/conflicts/{cid}/resolve"
        assert any(
            c["id"] == str(cid) and c["resolvable"] for c in api(client, ADA, "GET", "/conflicts").json()["conflicts"]
        )
        assert api(client, MIA, "POST", path, {"member_id": str(who), "reason": "Test"}).status_code == 403
        r = api(client, ADA, "POST", path, {"member_id": str(MIA), "reason": "Test"})
        assert (r.status_code, r.json()["code"]) == (422, "not_a_candidate")
        assert (
            api(client, ADA, "POST", path, {"member_id": str(who), "reason": "persönlich gefragt"}).status_code == 200
        )
        with owner.connect() as c:
            assert c.execute(text("SELECT external_id FROM member WHERE id = :i"), {"i": who}).scalar() == ext
        assert api(client, ADA, "POST", path, {"member_id": str(who), "reason": "Test"}).status_code == 409
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM sync_conflict WHERE id = :i"), {"i": cid})
            c.execute(text("DELETE FROM rudel_membership WHERE member_id = :i"), {"i": who})
            c.execute(text("DELETE FROM member WHERE id = :i"), {"i": who})


def test_rest_resolve_login_conflict(client, owner):
    """Abgelehnte Anmeldung (Seed) einem Mitglied zuordnen: protokolliertes Override, Login landet dort."""
    with owner.connect() as c:
        cid = c.execute(text("SELECT id FROM sync_conflict WHERE kind = 'login_rejected' AND key = 'seed-unbekannt'")
                        ).scalar_one()
        dup = c.execute(text("SELECT id FROM sync_conflict WHERE kind = 'duplicate_email' LIMIT 1")).scalar_one()
    try:
        r = api(client, ADA, "POST", f"/conflicts/{dup}/resolve", {"member_id": str(MIA), "reason": "Test"})
        assert r.status_code == 409 and r.json()["code"] == "not_resolvable"
        conflicts = api(client, ADA, "GET", "/conflicts").json()["conflicts"]
        assert any(c["id"] == str(cid) and c["resolvable"] for c in conflicts)
        r = api(client, ADA, "POST", f"/conflicts/{cid}/resolve", {"member_id": str(MIA), "reason": "neue Adresse"})
        assert r.status_code == 200, r.text
        assert match_member({"sub": "seed-unbekannt", "email": "neu.im.verein@example.net",
                             "email_verified": True}) == MIA
        assert all(c["id"] != str(cid) for c in api(client, ADA, "GET", "/conflicts").json()["conflicts"])
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM member_identity WHERE provider = 'zitadel' AND subject = 'seed-unbekannt'"))
            c.execute(text("""UPDATE sync_conflict SET resolved_at = NULL, resolved_by = NULL, resolution = NULL
                              WHERE id = :id"""), {"id": cid})


def test_rest_shared_address_belongs_to_one_person(client, owner, cleanup_login):
    """Festlegen, wer eine Familienadresse benutzt: Anmeldung und Mail-Link landen dort, Aufheben stellt zurück."""
    sub, addr = f"pytest-{uuid.uuid4().hex}", "familie.beispiel@example.org"
    cleanup_login.append(sub)
    claims = {"sub": sub, "email": addr, "email_verified": True}
    login = text("SELECT cf_email_login_member(:e, NULL)")

    def put(who, member):
        return api(client, who, "PUT", "/address-owner", {"email": addr, "member_id": member and str(member)})

    def listed():
        return api(client, ADA, "GET", "/conflicts").json()

    row = next(c for c in listed()["conflicts"] if c["kind"] == "duplicate_email" and c["email"] == addr)
    people = [UUID(m["id"]) for m in row["members"]]
    assert len(people) == 2 and all(m["login_email"] != addr for m in row["members"])
    try:
        assert put(MIA, people[0]).status_code == 403
        assert put(ADA, MIA).json()["code"] == "address_not_shared"
        for who in people:  # auch umlegen
            assert put(ADA, who).status_code == 200
            with owner.connect() as c:
                assert c.execute(login, {"e": addr}).scalar() == who
            assert api(client, ADA, "POST", "/check-address", {"email": addr}).json()["state"] == "ok"
        body = listed()
        assert all(c["email"] != addr for c in body["conflicts"] if c["kind"] == "duplicate_email")
        assert [o["member"]["id"] for o in body["owners"] if o["email"] == addr] == [str(people[1])]
        with owner.begin() as c:  # nicht mehr aktiv: Die Festlegung ruht, die andere Person ist die einzige
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": people[1]})
            assert c.execute(login, {"e": addr}).scalar() == people[0]
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": people[1]})
        assert put(ADA, None).status_code == 200
        assert any(c["email"] == addr for c in listed()["conflicts"] if c["kind"] == "duplicate_email")
        with pytest.raises(Problem) as e:
            match_member(claims)
        assert e.value.code == "member_conflict"
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM email_owner WHERE email_normalized = :e"), {"e": addr})
            c.execute(text("""UPDATE sync_conflict SET resolved_at = NULL, resolved_by = NULL, resolution = NULL
                              WHERE id = :i"""), {"i": UUID(row["id"])})


def test_cleanup_deletes_old_conflicts(owner):
    """M4: Erledigte Konflikte 30 Tage nach der Erledigung löschen; abgelehnte Anmeldungen schließen nach 30 Tagen
    und fallen 30 Tage später weg (höchstens 60 Tage)."""
    ids = {k: uuid7() for k in ("done_old", "done_new", "login_old", "login_new")}
    rows = [("done_old", "login_rejected", "now() - interval '31 days'", "now() - interval '61 days'"),
            ("done_new", "no_email", "now() - interval '29 days'", "now() - interval '29 days'"),
            ("login_old", "login_rejected", "NULL", "now() - interval '31 days'"),
            ("login_new", "login_rejected", "NULL", "now() - interval '29 days'")]
    with owner.begin() as c:
        for key, kind, resolved, seen in rows:
            c.execute(text(f"""INSERT INTO sync_conflict (id, kind, key, detail, resolved_at, last_seen_at)
                               VALUES (:id, :k, :key, 'Pytest', {resolved}, {seen})"""),
                      {"id": ids[key], "k": kind, "key": f"pytest-{ids[key]}"})
        member_sync.cleanup(c)
        left = {r.id: r.resolved_at for r in c.execute(text("SELECT id, resolved_at FROM sync_conflict "
                                                            "WHERE id = ANY(:i)"), {"i": list(ids.values())})}
        c.execute(text("DELETE FROM sync_conflict WHERE id = ANY(:i)"), {"i": list(ids.values())})
    assert set(left) == {ids["done_new"], ids["login_old"], ids["login_new"]}
    assert left[ids["login_old"]] is not None and left[ids["login_new"]] is None


def test_cleanup_job(owner):
    rid = uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO sync_run (id, source, dry_run, trigger, status, input, created_at)
                          VALUES (:id, 'csv', true, 'manual', 'ok', 'x', now() - interval '8 days')"""), {"id": rid})
        member_sync.cleanup(c)
        assert c.execute(text("SELECT input FROM sync_run WHERE id = :id"), {"id": rid}).scalar() is None
        c.execute(text("DELETE FROM sync_run WHERE id = :id"), {"id": rid})
