"""Beispiele für `docs/api/` und `docs/mcp/` aus echten Aufrufen, und die Beispielprogramme gegen den Stack.

Jeder Lauf spielt alle Aufrufe durch und vergleicht ihre Form mit den eingecheckten Aufnahmen (`docs/api/aufnahmen/`):
Kommt ein Feld dazu oder fällt eines weg, müssen sie neu aufgenommen werden. Das geht mit

    CF_DOCS_RECORD=/ziel pytest tests/test_api_examples.py && scripts/api-docs.sh

`/ziel` ist ein beschreibbares Verzeichnis des Containers; die Dateien daraus gehören nach `docs/api/aufnahmen/`.
Personen und Gruppen sind erfunden und danach wieder weg. Keys, Token und Geheimnisse stehen gekürzt in den Dateien."""

import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import webhooks
from clubforge.config import settings
from clubforge.ids import uuid7
from clubforge.notify_model import TZ
from clubforge.personal.operations import OPERATIONS

from . import test_integrations as integration
from . import test_personal_changes as changes
from . import test_personal_oauth as assistant
from .conftest import API, token_for
from .test_personal_keys import new_key, update
from .test_personal_mcp import NEW, OLD
from .test_personal_mcp import post as mcp_post
from .test_privacy import q

_cleanup, _module, _own_rows = changes._cleanup, changes._module, changes._own_rows
_accounts = integration._cleanup
receiver, site, config, _setup = integration.receiver, assistant.site, assistant.config, assistant._setup

DOCS = Path("/app/docs/api")
RECORD = os.environ.get("CF_DOCS_RECORD")
HOST = "https://verein.example.org"
SECRET = "whsec_beispiel"  # damit stimmt die Signatur in der Doku wirklich
NS = "hallenplan"
TOKEN = re.compile(r"\b(cf[akior]_|whsec_)(?!beispiel)[A-Za-z0-9_-]{16,}")
CURSOR = re.compile(r'("next_cursor": "[\w+/=-]{8})[\w+/=-]{16,}')


class Recorder:
    def __init__(self) -> None:
        self.files: dict[str, dict[str, dict]] = {}
        self.swap: dict[str, str] = {settings.public_url: HOST, API: HOST}

    def clean(self, value):
        """Eigene Adresse statt der des Teststacks, keine Zugänge, lange Cursor gekürzt"""
        s = json.dumps(value, ensure_ascii=False)
        for old, new in self.swap.items():
            s = s.replace(old, new)
        return json.loads(CURSOR.sub(r"\1…", TOKEN.sub(lambda m: f"{m[1]}…", s)))

    def add(self, file: str, name: str, title: str, method: str, path: str, status: int, response, *, body=None,
            headers=None, answer_headers=None) -> None:
        entry = {"title": title, "method": method, "path": path, "headers": headers, "body": body, "status": status,
                 "answer_headers": answer_headers, "response": response}
        self.files.setdefault(file, {})[name] = self.clean({k: v for k, v in entry.items() if v is not None})


@pytest.fixture(scope="module")
def rec():
    r = Recorder()
    yield r
    if RECORD:
        for name, data in r.files.items():
            Path(RECORD, f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n",
                                                    encoding="utf-8")


def shape(value):
    """Nur Felder und Arten; `null` und leere Listen sagen nichts, Listen zählen als ihre Einträge zusammen"""
    if isinstance(value, dict):
        # `fields`: Was Personen im Profil freigeben, ist kein festes Schema
        return {k: None if k == "fields" else shape(v) for k, v in value.items()}
    if isinstance(value, list):
        out: object = None
        for x in value:
            out = merged(out, shape(x))
        return [out]
    return None if value is None else type(value).__name__


def merged(a, b):
    if a is None or b is None:
        return b if a is None else a
    if isinstance(a, dict) and isinstance(b, dict):
        return {k: merged(a.get(k), b.get(k)) for k in {*a, *b}}
    if isinstance(a, list) and isinstance(b, list):
        return [merged(a[0], b[0])]
    return a if a == b else f"{a}|{b}"


def fits(a, b) -> bool:
    if a is None or b is None:
        return True
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(fits(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return fits(a[0], b[0])
    return a == b


def same_as_recorded(rec, file: str) -> None:
    if RECORD:
        return
    old = json.loads((DOCS / "aufnahmen" / f"{file}.json").read_text(encoding="utf-8"))
    new = rec.files[file]
    assert old.keys() == new.keys()
    for name in new:
        a, b = ({k: v for k, v in x[name].items() if k in ("method", "status", "body", "response")}
                for x in (old, new))
        assert fits(shape(a), shape(b)), f"{file}/{name} sieht anders aus als in der Doku: neu aufnehmen"


# ---------------------------------------------------------------- Der kleine Verein der Beispiele


class Club(changes.World):
    """Paula leitet den „Lauftreff am See“, Otto und Kim machen mit."""

    def __init__(self, client, owner):
        self.client, self.owner = client, owner
        self.paula, self.otto, self.kim = (changes.member(owner) for _ in range(3))
        self.open = changes.group(owner, "open", admin=self.paula, member=self.otto)
        with owner.begin() as c:
            for m, name in ((self.paula, "Paula"), (self.otto, "Otto"), (self.kim, "Kim")):
                c.execute(text("UPDATE member SET display_name = :n, first_name = :f WHERE id = :m"),
                          {"n": f"{name} Beispiel", "f": name, "m": m})
            c.execute(text("UPDATE rudel SET name = 'Lauftreff am See', description = 'Lockere Runden, jedes Tempo' "
                           "WHERE id = :g"), {"g": self.open})
        self.made = {m: new_key(client, m, ("read", "write", "people", "publish"), name="Kalender-Skript")
                     for m in (self.paula, self.otto)}

    def cmd(self, who: UUID, name: str, **data) -> dict:
        r = self.client.post(f"/api/v1/commands/{name}", content=json.dumps(data, default=str), headers={
            "Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(uuid7()),
            "Content-Type": "application/json"})
        assert r.status_code == 202, r.text
        return r.json()


@pytest.fixture(scope="module")
def club(client, owner, _own_rows, _accounts) -> Club:
    return Club(client, owner)


def tuesday(weeks: int = 1) -> datetime:
    now = datetime.now(TZ).replace(hour=18, minute=30, second=0, microsecond=0, tzinfo=None)
    return now + timedelta(days=(1 - now.weekday()) % 7 + 7 * weeks)


# ---------------------------------------------------------------- Persönliche API


def test_personal_api(rec, club, owner, client):
    def run(name: str, label: str = "Beispiel", status: int = 200, *, tag: str = "", who: UUID | None = None, trim=None,
            writes: bool = False, **data):
        update(owner, "UPDATE personal_key SET rate_count = 0 WHERE member_id = ANY(:m)", m=list(club.made))
        data = json.loads(json.dumps(data, default=str))
        path = f"/api/v1/personal/{name}"
        head = {"Authorization": f"Bearer {club.made[who or club.paula][1]}"}
        r = client.post(path, json=data, headers=head) if writes else client.get(path, params=data, headers=head)
        assert r.status_code == status, r.text
        shown = r.json()
        if trim:
            trim(shown)
            label += ", gekürzt"
        rec.add("persoenlich", name + (f"#{tag}" if tag else ""), label, "POST" if writes else "GET",
                path + (f"?{urlencode(data)}" if data and not writes else ""), status, shown,
                body=data if writes else None,
                headers={"Authorization": "Bearer cfk_…", **({"Content-Type": "application/json"} if writes else {})})
        return r.json()

    def write(name: str, *args, **kw):
        return run(name, *args, writes=True, **kw)

    def twice(name: str, **data) -> tuple[dict, str]:
        code = write(name, "Erster Aufruf: Vorschau", **data)["confirm"]
        return write(name, "Zweiter Aufruf: dieselbe Eingabe, dazu der Code", tag="bestaetigt", confirm=code,
                     **data), code

    def two_groups(out: dict) -> None:
        mine = [g for g in out["groups"] if g["id"] == str(club.open)]
        out["groups"] = [*mine, *(g for g in out["groups"] if g not in mine)][:2]

    group = {"group_ids": [club.open]}
    run("list_groups", trim=two_groups)
    made, _ = twice("create_event", **group, title="Tempotraining", start_at=tuesday().isoformat(), duration_min=90,
                    location="Seerundweg, Parkplatz Nord", capacity=20)
    write("create_event", "Fehler: Otto darf in dieser Gruppe keine Termine anlegen", 403, tag="fehler",
          who=club.otto, **group, title="Eigener Lauf", start_at=tuesday().isoformat(), duration_min=60)
    day = tuesday().date()
    listed = run("list_events", start=day, end=day, group_id=club.open)
    oid = listed["events"][0]["id"]
    assert listed["events"][0]["event_id"] == made["event_id"]

    write("respond_to_event", who=club.otto, id=oid, answer="going", request_id="lauf-am-dienstag")
    write("respond_to_event", "Fehler: derselbe Schlüssel mit anderer Eingabe", 409, tag="fehler", who=club.otto,
          id=oid, answer="declined", request_id="lauf-am-dienstag")
    run("get_event", id=oid)
    run("get_event", "Fehler: unbekannt, nicht sichtbar oder privat", 404, tag="fehler",
        id="01890000-0000-7000-8000-000000000000")
    agenda = run("my_agenda", who=club.otto, days=14)
    assert [e["id"] for e in agenda["events"]] == [oid]
    run("my_agenda", "Fehler: zu viele Tage", 422, tag="fehler", days=61)
    people = run("list_participants", id=oid)
    assert people["participants"] == [{"name": "Otto Beispiel", "answer": "going"}]
    assert run("search_members", query="Otto Beisp")["members"]

    twice("update_event", id=oid, location="Seerundweg, Parkplatz Süd", duration_min=75)
    update(owner, "UPDATE event SET participants_visibility = 'responsible' WHERE id = :e", e=made["event_id"])
    run("list_participants", "Fehler: Diese Liste sehen nur Verantwortliche", 403, tag="fehler", who=club.otto, id=oid)
    _, code = twice("cancel_occurrence", id=oid, reason="Weg gesperrt")
    write("cancel_occurrence", "Fehler: Der Termin ist schon abgesagt", 409, tag="fehler", id=oid,
          reason="Weg gesperrt")

    series = club.twice("create_event", title="Lauftreff", start_at=tuesday(2).isoformat(), duration_min=60,
                        rrule="FREQ=WEEKLY;BYDAY=TU", until=tuesday(8).date(), **group)[1]
    first = q(owner, "SELECT id FROM occurrence WHERE event_id = :e ORDER BY start_at LIMIT 1", e=series["event_id"])
    write("update_event", "Fehler: Den Beginn einer ganzen Serie ändert nur die App", 422, tag="fehler",
          id=first[0][0], scope="all", start_at=tuesday(2).replace(hour=19).isoformat())

    draft = write("create_news_draft", **group, title="Neue Startzeit", request_id="news-startzeit",
                  body="Ab **März** starten wir um 18:30 Uhr.")
    _, code = twice("publish_news", id=draft["id"])
    write("publish_news", "Fehler: Der Code ist schon benutzt", 409, tag="fehler", id=draft["id"], confirm=code)
    assert run("list_news", limit=1)["news"][0]["id"] == draft["id"]
    run("get_news", id=draft["id"])
    same_as_recorded(rec, "persoenlich")


# ---------------------------------------------------------------- Integrations-API und Webhooks


@pytest.fixture(scope="module")
def service(client, owner, club) -> tuple[UUID, str]:
    yield integration.account(client, ["events:read", "members:read", "groups:read", "news:read", "news:read:text",
                                               "notify:send", f"ext:write:{NS}"],
                              name="Hallenplan")
    with owner.begin() as c:
        c.execute(text("DELETE FROM extension_record WHERE namespace = :n"), {"n": NS})
        c.execute(text("DELETE FROM service_namespace WHERE namespace = :n"), {"n": NS})


CARD = {"v": 1, "title": "Hallenplan heute", "text": "**Halle 1** ist ab 18 Uhr frei.",
        "metrics": [{"label": "Frei", "value": "2"}], "items": [{"label": "Halle 2", "value": "belegt bis 20:00"}],
        "link": {"label": "Ganzer Plan", "url": "https://halle.example.org/plan"},
        "button": {"label": "Ich komme heute", "action": "kommt"}, "order": 10}


def test_integration_api(rec, club, owner, client, service):
    aid, token = service

    def run(name: str, path: str, label: str = "Beispiel", status: int = 200, *, tag: str = "", trim=None, body=None,
            raw: str = token):
        method = name.split(" ")[0]
        r = integration.api(client, raw, method, path, **({} if body is None else {"json": body}))
        assert r.status_code == status, r.text
        shown = r.json()
        if trim:
            trim(shown)
            label += ", gekürzt"
        rec.add("integration", name + (f"#{tag}" if tag else ""), label, method, f"/api/v1/integration{path}", status,
                shown, body=body, headers={"Authorization": "Bearer cfi_…",
                                           **({} if body is None else {"Content-Type": "application/json"})})
        return r.json()

    run("GET /me", "/me")
    run("GET /me", "/me", "Fehler: Token widerrufen, abgelaufen oder erfunden", 401, tag="fehler", raw="cfi_erfunden")
    oid = club.event(9, title="Tempotraining", location="Seerundweg, Parkplatz Nord")[1][0]
    at = q(owner, "SELECT start_at FROM occurrence WHERE id = :o", o=oid)[0][0]
    span = urlencode({"from": (at - timedelta(minutes=1)).isoformat(), "to": (at + timedelta(minutes=1)).isoformat()})

    def mine(out: dict) -> None:
        out["occurrences"] = [o for o in out["occurrences"] if o["id"] == str(oid)]

    run("GET /events", f"/events?{span}", trim=mine)
    run("GET /events", "/events?from=2027-03-01T00:00:00", "Fehler: Zeitzone fehlt", 422, tag="fehler")

    def two(out: dict) -> None:
        own = [m for m in out["members"] if m["id"] == str(club.otto)]
        out["members"] = [*own, next(m for m in out["members"] if m["fields"])]

    run("GET /members", "/members", trim=two)
    run("GET /occurrences/{occurrence_id}", f"/occurrences/{oid}")

    def named(out: dict) -> None:
        out["groups"] = [g for g in out["groups"] if g["id"] == str(club.open)]

    def few(out: dict) -> None:
        out["member_ids"] = out["member_ids"][:2]

    run("GET /groups", "/groups", trim=named)
    run("GET /groups/{rudel_id}/members", f"/groups/{club.open}/members", trim=few)
    run("GET /news", "/news?limit=1")
    start = run("GET /changes", "/changes")
    club.cmd(club.otto, "commitment.set", occurrence_id=oid, status="going")
    integration.wait_webhooks_consumed(owner, oid)
    run("GET /changes", f"/changes?cursor={start['next_cursor']}", "Nach einer Zusage", tag="spaeter")

    planner = integration.account(client, ["events:write", "members:read"], name="Wettkampfkalender")[1]
    race = {"title": "Seelauf Musterstadt", "location": "Seepark", "local_start": tuesday(4).isoformat(),
            "duration_min": 240, "visibility": "rudel", "rudel_ids": [str(club.open)]}
    event, date_ = "PUT /events/{key}", "PUT /events/{key}/dates/{day}"
    run(event, "/events/verband-4711", "Neuer Termin", body=race, raw=planner)
    run(event, "/events/verband-4711", "Derselbe Stand noch einmal", body=race, tag="gleich", raw=planner)
    plan = {**race, "title": "Schwimmtraining", "duration_min": 90, "rrule": "FREQ=WEEKLY;BYDAY=TU",
            "until_local": str(tuesday(9).date()), "responsible_ids": [str(club.otto)]}
    run(event, "/events/training-dienstag", "Serie mit Verantwortlichen", body=plan,
        tag="serie", raw=planner)
    run(date_, f"/events/training-dienstag/dates/{tuesday(5).date()}", "Ein Tag mit eigenem Beginn", raw=planner,
        body={"title": "Schwimmtraining: Technik", "local_start": tuesday(5).replace(hour=18).isoformat(),
              "duration_min": 60})
    run(date_, f"/events/training-dienstag/dates/{tuesday(6).date()}", "Ein Tag fällt aus", tag="absage", raw=planner,
        body={"cancelled": True, "reason": "Bad geschlossen"})
    run("GET /events/own", "/events/own", raw=planner)
    run("DELETE /events/{key}", "/events/verband-4711", raw=planner)
    run("DELETE /events/{key}", "/events/verband-9999", "Fehler: Unbekannter Schlüssel", 404, tag="fehler", raw=planner)
    _, poor = integration.account(client, [], name="Ohne Rechte")
    run("GET /members", "/members", "Fehler: Dem Konto fehlt das Recht", 403, tag="fehler", raw=poor)

    ext, card = "PUT /ext/{namespace}/{type}/{key}", f"/ext/{NS}/ui.card/heute"
    run(ext, card, "Karte für alle Mitglieder", body={"owner_type": "club", "data": CARD})
    run(ext, f"/ext/{NS}/belegung/{oid}", "Eigene Daten an einem Einzeltermin", tag="eigene",
        body={"owner_type": "occurrence", "owner_id": str(oid), "data": {"halle": 1, "schluessel": "Kasten"}})
    run(ext, card, "Fehler: Der Baustein passt nicht zu seinem Schema", 422, tag="fehler",
        body={"owner_type": "club", "data": {"v": 1}})
    run(ext, card, "Fehler: Die Anfrage selbst ist falsch aufgebaut, hier fehlt `data`", 422, tag="form",
        body={"owner_type": "club"})
    run("GET /ext/{namespace}", f"/ext/{NS}?type=belegung")
    run("DELETE /ext/{namespace}/{type}/{key}", f"/ext/{NS}/belegung/{oid}")

    note = {"title": "Halle 1 gesperrt", "body": "Wasserschaden, Training in Halle 2", "audience": "rudel",
            "rudel_ids": [str(club.open)], "url": "/rudel"}
    run("POST /notify", "/notify", status=202, body=note)
    run("POST /notify", "/notify", "Dieselbe Nachricht noch einmal binnen einer Stunde", tag="dublette", body=note)

    # Mitgliederliste: ausgewählt, aber nicht eingeschaltet, also nur ein Probelauf
    aid, sync = integration.account(client, ["members:sync"], name="Mitgliederabgleich")
    people = {"members": [
        {"external_id": "1001", "first_name": "Erika", "last_name": "Beispiel", "joined_year": 2019,
         "emails": ["erika@example.org"], "groups": ["Laufen"]},
        {"external_id": "1002", "first_name": "Max", "last_name": "Muster", "active": False}]}
    source = q(owner, """SELECT kind, enabled, config::text AS config, config_changed_at, now() AS now
                         FROM member_source""")[0]
    try:
        update(owner, """UPDATE member_source SET kind = 'service', enabled = false,
                         config = jsonb_build_object('service_account', CAST(:a AS text))""", a=str(aid))
        sent = run("PUT /member-source", "/member-source", "Vor der Freigabe: nur ein Probelauf", 202, body=people,
                   raw=sync)
        for _ in range(60):
            if q(owner, "SELECT finished_at FROM sync_run WHERE id = :i", i=sent["id"])[0][0]:
                break
            time.sleep(0.5)
        run("GET /member-source/{run_id}", f"/member-source/{sent['id']}", raw=sync)
    finally:
        update(owner, """UPDATE member_source SET kind = :kind, enabled = :enabled, config = CAST(:config AS jsonb),
                         config_changed_at = :config_changed_at""",
               **{k: v for k, v in source._mapping.items() if k != "now"})
        update(owner, "DELETE FROM sync_run WHERE created_at >= :t", t=source.now)
    run("PUT /member-source", "/member-source", "Fehler: Kein Admin hat das Konto ausgewählt", 409, tag="fehler",
        body=people, raw=sync)
    same_as_recorded(rec, "integration")


def test_webhook_payloads(rec, club, owner, client, service, receiver):
    """Jede Ereignisart des Katalogs, ausgelöst wie in der App und zugestellt an einen eigenen Empfänger"""
    aid, token = service
    wanted: list[tuple[str, str, str, UUID]] = []

    def expect(type_: str, label: str, aggregate, tag: str = "") -> None:
        wanted.append((type_ + (f"#{tag}" if tag else ""), label, type_, UUID(str(aggregate))))

    def event(title: str, **more) -> tuple[UUID, UUID]:
        eid = uuid7()
        club.cmd(club.paula, "event.create", id=eid, title=title, local_start=tuesday(3).isoformat(), duration_min=60,
                 visibility="rudel", rudel_ids=[club.open], **more)
        return eid, q(owner, "SELECT id FROM occurrence WHERE event_id = :e", e=eid)[0][0]

    eid, oid = event("Tempotraining")
    expect("EventCreated", "Termin oder Serie angelegt", eid)
    fields = {"title": "Tempotraining lang", "local_start": tuesday(3).isoformat(), "duration_min": 90,
              "visibility": "rudel", "rudel_ids": [club.open]}
    club.cmd(club.paula, "event.update", event_id=eid, generation=q(
        owner, "SELECT generation FROM event WHERE id = :e", e=eid)[0][0], fields=fields)
    expect("EventUpdated", "Termin oder Serie geändert", eid)
    club.cmd(club.paula, "occurrence.update", occurrence_id=oid, location="Parkplatz Süd")
    expect("OccurrenceChanged", "Einzeltermin geändert", oid)
    club.cmd(club.paula, "occurrence.update", occurrence_id=oid, local_start=tuesday(3).replace(hour=19).isoformat())
    expect("OccurrenceRescheduled", "Einzeltermin verschoben", oid)
    club.cmd(club.otto, "commitment.set", occurrence_id=oid, status="going")
    expect("CommitmentChanged", "Zusage, mit Person", oid)
    _, hidden = event("Vorstandsrunde", participants_visibility="responsible")
    club.cmd(club.otto, "commitment.set", occurrence_id=hidden, status="maybe")
    expect("CommitmentChanged", "Zusage bei einem Termin, dessen Teilnehmerliste nur Verantwortliche sehen", hidden,
           "gezaehlt")
    club.cmd(club.paula, "occurrence.cancel", occurrence_id=oid, reason="Weg gesperrt")
    expect("OccurrenceCancelled", "Einzeltermin abgesagt", oid)
    club.cmd(club.paula, "occurrence.uncancel", occurrence_id=oid)
    expect("OccurrenceUncancelled", "Absage zurückgenommen", oid)
    _, gone = event("Doppelt eingetragen")
    club.cmd(club.paula, "occurrence.delete", occurrence_id=gone)
    expect("OccurrenceDeleted", "Einzeltermin gelöscht", gone)
    dropped, _ = event("Aus Versehen")
    club.cmd(club.paula, "event.delete", event_id=dropped)
    expect("EventDeleted", "Termin oder Serie gelöscht", dropped)
    nid = uuid7()
    club.cmd(club.paula, "news.create", id=nid, title="Neue Startzeit", body="Ab März um 18:30 Uhr.",
             audience="rudel", rudel_ids=[club.open], publish="now")
    expect("NewsPublished", "Neuigkeit veröffentlicht", nid)
    club.cmd(club.kim, "rudel.join", rudel_id=club.open)
    expect("RudelMemberJoined", "Kim tritt der Gruppe bei", club.open)
    club.cmd(club.kim, "rudel.leave", rudel_id=club.open)
    expect("RudelMemberLeft", "Kim verlässt die Gruppe", club.open)
    club.cmd(club.paula, "rudel.add_member", rudel_id=club.open, member_id=club.kim)
    expect("RudelMemberAdded", "Paula nimmt Kim auf", club.open)
    assert integration.put(client, token, "heute", data=CARD, ns=NS).status_code == 200
    card = integration.record_id(NS, "ui.card", "heute")
    club.cmd(club.otto, "ext.action", record_id=card, action="kommt")
    expect("ExtensionAction", "Otto drückt den Knopf in der Karte", card)
    for status in ("inactive", "active"):  # wie beim Austritt und Wiedereintritt über die Mitgliederquelle
        update(owner, "UPDATE member SET status = :s WHERE id = :m", s=status, m=club.kim)
    expect("MemberUnlisted", "Kim steht nicht mehr in der Mitgliederliste", club.kim)
    expect("MemberListed", "Kim steht in der Mitgliederliste", club.kim)
    assert {t for _, _, t, _ in wanted} == set(webhooks.ACCOUNT_CATALOG)

    # Abo erst danach: Der Worker des Stacks soll nicht selbst an den Empfänger zustellen
    for _, _, _, aggregate in wanted:
        integration.wait_webhooks_consumed(owner, aggregate)
    _, sid, _ = integration.subscription(owner, client, receiver, 200, sorted(webhooks.ACCOUNT_CATALOG), [],
                                          account_id=aid)
    update(owner, "UPDATE webhook_subscription SET secret_enc = :s WHERE id = :i", s=webhooks.encrypt(SECRET), i=sid)
    for name, label, type_, aggregate in wanted:
        ev = q(owner, """SELECT id, type, aggregate_type, aggregate_id, actor_id, payload, occurred_at
                         FROM domain_event
                         WHERE type = :t AND aggregate_id = :a ORDER BY seq LIMIT 1""", t=type_, a=aggregate)[0]
        integration.enqueue(owner, ev)
        row = next(d for d in integration.deliveries(owner, sid) if d.event_id == ev.id)
        assert integration.go(receiver, row.id) == 1
        _, head, body = next(g for g in reversed(receiver.got) if json.loads(g[2])["delivery_id"] == str(row.id))
        shown = {"Host": "werkzeug.example.org", "Content-Type": head["content-type"],
                 "User-Agent": head["user-agent"], "X-Clubforge-Event": head["x-clubforge-event"],
                 "X-Clubforge-Delivery": head["x-clubforge-delivery"],
                 "X-Clubforge-Signature": head["x-clubforge-signature"]}
        assert webhooks.verify(SECRET, head["x-clubforge-signature"], body)
        assert body.decode() == webhooks.dumps(json.loads(body))  # so steht der Rohtext wieder in der Doku
        rec.add("webhooks", name, label, "POST", "/clubforge", 204, None, body=json.loads(body), headers=shown)
    same_as_recorded(rec, "webhooks")


# ---------------------------------------------------------------- MCP und Anmeldeseite


def test_mcp(rec, club, owner, client):
    def add(name: str, label: str, r, trim=None) -> dict:
        sent = json.loads(r.request.content)
        out = r.json()
        shown = json.loads(r.text)
        if trim:
            trim(shown["result"])
            label += ", gekürzt"
        keep = ("authorization", "accept", "content-type", "mcp-protocol-version", "mcp-method", "mcp-name")
        names = {"mcp-protocol-version": "MCP-Protocol-Version", "content-type": "Content-Type"}
        head = {names.get(k, k.title()): r.request.headers[k] for k in keep if k in r.request.headers}
        back = {"WWW-Authenticate": r.headers["www-authenticate"]} if r.status_code == 401 else None
        rec.add("mcp", name, label, "POST", "/mcp", r.status_code, shown, body=sent, headers=head, answer_headers=back)
        return out

    raw = club.made[club.otto][1]
    who = {"name": "beispiel", "version": "1"}
    update(owner, "UPDATE personal_key SET rate_count = 0 WHERE member_id = ANY(:m)", m=list(club.made))

    def one_tool(result: dict) -> None:
        result["tools"] = [t for t in result["tools"] if t["name"] == "respond_to_event"]

    add("initialize", "Vorstellen, Fassungen bis 2025-11-25",
        mcp_post(client, raw, "initialize", {"protocolVersion": OLD, "capabilities": {}, "clientInfo": who}, None))
    add("discover", "Vorstellen, Fassung 2026-07-28", mcp_post(client, raw, "server/discover"))
    add("tools/list", "Werkzeuge", mcp_post(client, raw, "tools/list", version=OLD), one_tool)
    oid = club.event(12, title="Hügelläufe")[1][0]
    params = {"name": "respond_to_event", "arguments": {"id": str(oid), "answer": "going"}}
    out = add("tools/call", "Aufruf", mcp_post(client, raw, "tools/call", params, OLD))
    assert out["result"]["structuredContent"]["answer"] == "going"
    add("tools/call#neu", "Derselbe Aufruf in der Fassung 2026-07-28", mcp_post(client, raw, "tools/call", params, NEW))
    paula = club.made[club.paula][1]
    params = {"name": "cancel_occurrence", "arguments": {"id": str(oid), "reason": "Gewitter"}}
    out = add("vorschau", "Vorschau einer Absage", mcp_post(client, paula, "tools/call", params, OLD))
    assert out["result"]["structuredContent"]["done"] is False
    missing = {"name": "get_event", "arguments": {"id": "01890000-0000-7000-8000-000000000000"}}
    out = add("fehler", "Der Aufruf klappt nicht", mcp_post(client, raw, "tools/call", missing, OLD))
    assert out["result"]["isError"]
    add("unbekannt", "Ein Werkzeug, das es nicht gibt",
        mcp_post(client, raw, "tools/call", {"name": "delete_all"}, OLD))
    add("ohne-zugang", "Ohne Zugang", mcp_post(client, None, "tools/list", version=OLD))
    same_as_recorded(rec, "mcp")


def test_oauth(rec, club, owner, client, site):
    rec.swap |= {f"http://{site.host}": "https://assistent.example.org", site.host: "assistent.example.org"}
    b = assistant.Browser(club.otto)
    for name, label, path in (
            ("ressource", "Beschreibung der Ressource", "/.well-known/oauth-protected-resource/mcp"),
            ("server", "Beschreibung des Anmeldeservers", "/.well-known/oauth-authorization-server")):
        r = client.get(path)
        assert r.status_code == 200, r.text
        rec.add("oauth", name, label, "GET", path, 200, r.json())
    rec.add("oauth", "client", "Beschreibung des Assistenten auf seinem eigenen Server", "GET", "/client.json", 200,
            json.loads(site.answers["/client.json"][2]), headers={"Host": "assistent.example.org"})

    page = b.ask(site)
    assert page.status_code == 200, page.text
    r = b.decide(page, ("read", "write"))
    back = assistant.back(r)
    asked = urlsplit(str(page.request.url))
    rec.swap[back["code"]] = "einmal-code"
    # in der Adresse stehen die Werte kodiert, `clean` kennt nur die Klartexte
    params = {k: rec.clean(v) for k, v in parse_qsl(asked.query)}
    rec.add("oauth", "authorize", "Anmeldeseite öffnen", "GET", f"{asked.path}?{urlencode(params)}", 200, None)
    assert back.keys() == {"code", "state", "iss"} and back["iss"] == settings.public_url

    def token(name: str, label: str, r, status: int = 200) -> dict:
        assert r.status_code == status, r.text
        form = {k: rec.clean(v) for k, v in parse_qsl(r.request.content.decode())}
        rec.add("oauth", name, label, "POST", "/api/v1/oauth/token", status, r.json(),
                body=urlencode(form, safe=":/").replace("%E2%80%A6", "…"),
                headers={"Content-Type": "application/x-www-form-urlencoded"})
        return r.json()

    pair = token("token", "Einmal-Code gegen Token tauschen", b.redeem(site, back["code"]))
    assert pair["scope"] == "read write"
    r = mcp_post(client, pair["access_token"], "tools/list", version=OLD)
    assert r.status_code == 200, r.text
    # Kennungen wie `cfo_…` gelten nur an /mcp
    r = client.get("/api/v1/personal/list_groups", headers={"Authorization": f"Bearer {pair['access_token']}"})
    assert r.status_code == 401
    token("erneuern", "Erneuern", b.refresh(site, pair["refresh_token"]))
    token("abgelehnt", "Fehler: Der Code gilt nur einmal", b.redeem(site, back["code"]), 400)
    same_as_recorded(rec, "oauth")


# ---------------------------------------------------------------- Beispielprogramme


def program(name: str, *args: str, key: str = "", stdin: str = "", **env: str):
    return subprocess.run([sys.executable, DOCS / "beispiele" / name, *args], input=stdin, text=True, timeout=60,
                          capture_output=True, env={"PATH": os.environ["PATH"], "PYTHONIOENCODING": "utf-8",
                                                    "CLUBFORGE_URL": API, "CLUBFORGE_KEY": key, **env})


def test_programs_with_a_key(club, owner):
    update(owner, "UPDATE personal_key SET rate_count = 0 WHERE member_id = ANY(:m)", m=list(club.made))
    key = club.made[club.paula][1]
    before = q(owner, "SELECT count(*) FROM event WHERE created_by = :m", m=club.paula)[0][0]
    args = ("Lauftreff am See", "Sommerfest", tuesday(0 if datetime.now(TZ).weekday() != 1 else 1).isoformat(), "180")

    def count() -> int:
        return q(owner, "SELECT count(*) FROM event WHERE created_by = :m", m=club.paula)[0][0] - before

    r = program("termin_anlegen.py", *args, key=key, stdin="nein\n")
    assert "Legt einen Termin am" in r.stdout and "Nichts geändert" in r.stderr and count() == 0, r
    r = program("termin_anlegen.py", *args, key=key, stdin="ja\n")
    assert r.returncode == 0 and "Angelegt:" in r.stdout and count() == 1, r
    r = program("naechste_termine.py", key=key)
    assert r.returncode == 0 and "Sommerfest" in r.stdout and "Noch ohne Antwort" in r.stdout, r
    r = program("naechste_termine.py", key="cfk_erfunden")
    assert r.returncode == 1 and "invalid_key" in r.stderr, r
    r = program("mcp_aufruf.py", "my_agenda", '{"days": 7}', key=key)
    assert r.returncode == 0 and "respond_to_event: " in r.stdout and "Sommerfest" in r.stdout, r
    r = program("mcp_aufruf.py", "my_agenda", '{"days": 99}', key=key)
    assert r.returncode == 1 and "days" in r.stderr, r


def test_programs_keep_events(owner, client, club):
    aid, token = integration.account(client, ["events:write", "members:read"], name="Abgleich")
    env = {"CLUBFORGE_TOKEN": token, "GRUPPE": str(club.open)}

    def run(name: str, *args: str) -> str:
        r = program(name, *args, **env)
        assert r.returncode == 0, r
        return r.stdout

    def mine() -> list:
        return q(owner, """SELECT e.id, e.title FROM event e JOIN event_source s ON s.event_id = e.id
                           WHERE s.account_id = :a AND e.deleted_at IS NULL ORDER BY e.title""", a=aid)

    assert run("wettkampf_abgleich.py", "--vorschau").count("created") == 2 and not mine()
    assert run("wettkampf_abgleich.py").count("created") == 2 and len(mine()) == 2
    assert run("wettkampf_abgleich.py").count("unchanged") == 2
    r = program("wettkampf_abgleich.py", CLUBFORGE_TOKEN="cfi_erfunden", GRUPPE=str(club.open))
    assert r.returncode == 1 and "invalid_token" in r.stderr, r
    out = run("trainingsplan_uebertragen.py")
    assert "Serie: created (12 Termine)" in out and out.count("updated") == 3, out
    out = run("trainingsplan_uebertragen.py")
    assert "Serie: unchanged (11 Termine)" in out and "updated" not in out, out
    update(owner, "UPDATE event SET deleted_at = now() WHERE id = ANY(:e)", e=[r.id for r in mine()])


def test_older_example_writes_its_card(owner, client, service):
    path = DOCS.parent / "beispiele" / "hallenbelegung.py"
    for cmd, word in (("karte", "Karte geschrieben"), ("loeschen", "'deleted': True")):
        r = program(str(path), cmd, CLUBFORGE_TOKEN=service[1], NAMESPACE=NS)
        assert r.returncode == 0 and word in r.stdout, r


# ---------------------------------------------------------------- Was die Seiten sonst behaupten


def test_other_claims(client, owner, club, service):
    # OpenAPI ohne Zugang, die der Integrationen auch bei ausgeschaltetem Modul
    paths = client.get("/api/openapi.json").json()["paths"]
    assert {f"/api/v1/personal/{o}" for o in OPERATIONS} <= paths.keys()
    aid, token = service
    modules = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0][0]
    integration.set_modules(owner, {**modules, "integrations": False})
    try:
        assert client.get("/api/v1/integration/openapi.json").status_code == 200
        assert client.get("/api/v1/integration/docs").status_code == 200
        r = integration.api(client, token, "GET", "/me")
        assert (r.status_code, r.json()["code"]) == (404, "not_found")
    finally:
        integration.set_modules(owner, modules)
    r = integration.api(client, token, "GET", "/events/own")
    assert (r.status_code, r.json()["code"]) == (403, "missing_scope")
    # Kein Zugang gilt an der Stelle eines anderen, und keiner an der internen API
    key = club.made[club.paula][1]
    update(owner, "UPDATE personal_key SET rate_count = 0 WHERE member_id = ANY(:m)", m=list(club.made))
    for raw, path in ((key, "/api/v1/integration/me"), (token, "/api/v1/personal/my_agenda"),
                      (key, "/api/v1/me/personal-keys"), (token, "/api/v1/me/personal-keys")):
        assert client.get(path, headers={"Authorization": f"Bearer {raw}"}).status_code == 401, path
    # Der Satz folgt der Sprache, der Code nicht
    r = client.get("/api/v1/personal/my_agenda", params={"days": 61},
                   headers={"Authorization": f"Bearer {key}", "Accept-Language": "en"})
    assert r.json()["code"] == "invalid_input" and "Eine Angabe" not in r.json()["detail"]
    assert client.get("/api/v1/version").json().keys() >= {"version"}
    assert client.get("/mcp").status_code == client.delete("/mcp").status_code == 405
    # Löschen, was es nicht gibt, ist kein Fehler
    r = integration.api(client, token, "DELETE", f"/ext/{NS}/belegung/gibt-es-nicht")
    assert r.status_code == 200 and r.json()["deleted"] is False
