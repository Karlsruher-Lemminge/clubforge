"""Plugins für eine private Gruppe und Sammlungen, die mit Terminen verknüpft sind (SPEC-verknuepfte-sammlungen.md).
Geprüft mit dem Manifest des Beispiels „Helferplan“; den Abgleich macht der laufende Worker."""

import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.ids import uuid7
from clubforge.plugins import changes, linked
from clubforge.plugins.manifest import ManifestError, parse_manifest

from .conftest import token_for
from .test_app_account import eventually
from .test_integrations import one
from .test_plugin_records import call, ok, problem
from .test_plugins_admin import call as admin
from .test_plugins_admin import upload_zip
from .test_plugins_registry import (  # noqa: F401
    ADA,
    MIA,
    OLE,
    PIA,
    SCHWIMMEN,
    TOM,
    _clean,
    insert,
    remove_all,
    slug,
)
from .test_privacy import beside_worker

HERE = Path(__file__).resolve().parent
ROOT = next(p for p in (HERE.parent, HERE.parents[1]) if (p / "plugins/vorlagen").is_dir())
DOC = json.loads((ROOT / "plugins/beispiele/helferplan/plugin/clubforge-plugin.json").read_text())
APP = {"ids": "member"}
FAR = date.today() + timedelta(days=100)


def doc(slug: str, **kw) -> dict:  # noqa: F811
    return {**json.loads(json.dumps(DOC)), "id": slug, **kw}


@pytest.fixture
def plan(owner, slug):  # noqa: F811
    """Private Gruppe mit Mia (Admin), Ole und Pia; Tom ist nicht dabei"""
    group = uuid7()
    pid, _ = insert(owner, doc(slug), [])
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel (id, slug, name, visibility) VALUES (:i, :s, 'Pytest Helfer', 'private')"),
                  {"i": group, "s": f"pytest-{group}"})
        for m, role in ((MIA, "admin"), (OLE, "member"), (PIA, "member")):
            c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :g, :m, :r)"),
                      {"i": uuid7(), "g": group, "m": m, "r": role})
        c.execute(text("UPDATE plugin SET private_group = :g WHERE id = :p"), {"g": group, "p": pid})
    yield SimpleNamespace(pid=pid, slug=slug, group=group)

    def clean() -> None:
        with owner.begin() as c:
            events = list(c.execute(text("SELECT event_id FROM event_rudel WHERE rudel_id = :g"),
                                    {"g": group}).scalars())
            of_event = "WHERE occurrence_id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))"
            for sql in ("DELETE FROM plugin_record WHERE plugin_id = :p",
                        f"DELETE FROM commitment {of_event}", f"DELETE FROM late_decline {of_event}",
                        f"DELETE FROM occurrence_responsible {of_event}",
                        "DELETE FROM occurrence_stats WHERE id IN (SELECT id FROM occurrence WHERE event_id = ANY(:e))",
                        "DELETE FROM occurrence WHERE event_id = ANY(:e)",
                        "DELETE FROM event_rudel WHERE event_id = ANY(:e)",
                        "DELETE FROM event_responsible WHERE event_id = ANY(:e)",
                        "DELETE FROM event WHERE id = ANY(:e)",
                        "UPDATE plugin SET private_group = NULL WHERE id = :p",
                        "DELETE FROM conversation WHERE rudel_id = :g",
                        "DELETE FROM rudel_membership WHERE rudel_id = :g", "DELETE FROM rudel WHERE id = :g"):
                c.execute(text(sql), {"e": events, "g": group, "p": pid})

    beside_worker(clean)


def put(client, plan, who, name: str, data: dict, status: int = 201):
    r = call(client, who, "POST", plan.slug, name, params=APP,
             json={"owner": {"type": "rudel", "id": str(plan.group)}, "data": data})
    return ok(r, status) if status == 201 else problem(r)


def event(client, plan, who=MIA, status: int = 201, **kw):
    data = {"titel": "Sommerlauf", "jahr": FAR.year, "art": "intern", "helfer": 2, "haupt": 1, **kw}
    return put(client, plan, who, "veranstaltungen", {k: v for k, v in data.items() if v is not None}, status)


def sign(client, plan, rec, who=OLE, role="helfer", status: int = 201):
    return put(client, plan, who, "eintragungen", {"veranstaltung": rec["id"], "aufgabe": role}, status)


def change(client, plan, rec, who=MIA, **kw):
    data = {k: v for k, v in {**rec["data"], **kw}.items() if v is not None}
    return call(client, who, "PUT", plan.slug, f"{rec['collection']}/{rec['id']}", json={"data": data})


def listed(client, plan, name: str, who=MIA) -> list[dict]:
    return ok(call(client, who, "GET", plan.slug, name))["records"]


def of(owner, rec):
    return one(owner, """SELECT e.id, e.title, e.location, e.all_day, e.duration_min, e.local_start, e.min_participants,
                                o.id, o.cancelled_at, o.cancel_reason, o.start_at
                         FROM plugin_link l JOIN event e ON e.id = l.event_id JOIN occurrence o ON o.event_id = e.id
                         WHERE l.record_id = :r""", r=UUID(rec["id"]))


def status(owner, rec, who):
    r = one(owner, "SELECT status FROM commitment WHERE occurrence_id = :o AND member_id = :m", o=of(owner, rec)[7],
            m=who)
    return r and r[0]


def commit(client, who, occurrence, to: str):
    return client.post("/api/v1/commands/commitment.set", json={"occurrence_id": str(occurrence), "status": to},
                       headers={"Authorization": f"Bearer {token_for(who)}", "Idempotency-Key": str(uuid7())})


# ---------------------------------------------------------------- Zugang


def test_nur_die_gruppe_sieht_das_plugin(client, owner, plan):
    def seen(who) -> dict | None:
        r = ok(client.get("/api/v1/plugins", headers={"Authorization": f"Bearer {token_for(who)}"}))
        return next((p for p in r if p["slug"] == plan.slug), None)

    assert seen(MIA)["group"] == {"id": str(plan.group), "name": "Pytest Helfer", "admin": True}
    assert seen(OLE)["group"]["admin"] is False
    assert seen(TOM) is None and seen(ADA) is None  # auch Vereins-Admins nur als Mitglied
    rec = event(client, plan)
    assert call(client, TOM, "GET", plan.slug, "veranstaltungen").status_code in (403, 404)
    with owner.begin() as c:
        c.execute(text("UPDATE rudel SET archived_at = now() WHERE id = :g"), {"g": plan.group})
    assert seen(MIA) is None
    with owner.begin() as c:
        c.execute(text("UPDATE rudel SET archived_at = NULL WHERE id = :g"), {"g": plan.group})
        c.execute(text("UPDATE plugin SET private_group = NULL WHERE id = :p"), {"p": plan.pid})
    assert seen(MIA) is None, "ohne gewählte Gruppe ist es zu, nicht offen"
    assert "event" not in rec


def test_freigabe_verlangt_eine_gruppe(client, owner, slug):  # noqa: F811
    d = doc(slug, min_clubforge="0.8.0")
    ok(upload_zip(client, d, {"index.html": "<!doctype html><title>x</title>"}), 201)
    group = uuid7()
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel (id, slug, name, visibility) VALUES (:i, :s, 'Pytest Helfer', 'private')"),
                  {"i": group, "s": f"pytest-{group}"})
    try:
        assert problem(admin(client, "POST", f"/{slug}/approve", json={
            "scopes": [], "private_group": str(group)})) == (422, "invalid_rudel")  # Ada ist dort nicht Mitglied
        with owner.begin() as c:
            c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id) VALUES (:i, :g, :m)"),
                      {"i": uuid7(), "g": group, "m": ADA})

        def approve(**body):
            return admin(client, "POST", f"/{slug}/approve", json={"scopes": [], **body})

        assert problem(approve()) == (422, "private_group_required")
        everyone = one(owner, "SELECT id FROM rudel WHERE kind = 'all_members'")[0]
        assert problem(approve(private_group=str(everyone))) == (422, "invalid_rudel")
        ok(approve(private_group=str(group)))
        entry = next(p for p in ok(admin(client, "GET"))["plugins"] if p["slug"] == slug)
        assert entry["private_group"] == str(group)
    finally:
        remove_all(owner, [slug])
        with owner.begin() as c:
            c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :g"), {"g": group})
            c.execute(text("DELETE FROM rudel WHERE id = :g"), {"g": group})


def test_datensaetze_nur_an_dieser_gruppe(client, plan):
    r = call(client, MIA, "POST", plan.slug, "veranstaltungen", json={
        "owner": {"type": "rudel", "id": str(SCHWIMMEN)},
        "data": {"titel": "X", "jahr": 2030, "art": "intern", "helfer": 2, "haupt": 1}})
    assert r.status_code in (403, 404, 422), r.text
    assert event(client, plan, OLE, 403)[0] == 403  # Veranstaltungen pflegt nur, wer die Gruppe verwaltet


# ---------------------------------------------------------------- Plan → Termin


def test_termin_folgt_dem_plan(client, owner, plan):
    rec = event(client, plan)
    assert of(owner, rec) is None  # Tag offen
    sign(client, plan, rec)
    rec = ok(change(client, plan, rec, tag=FAR.isoformat(), ort="Halle"))
    e = of(owner, rec)
    assert (e[1], e[2], e[3], e[4], e[6]) == ("Sommerlauf", "Halle", True, 1440, 2)
    eventually(lambda: status(owner, rec, OLE) == "going")  # stand schon vorher im Plan
    [got] = listed(client, plan, "veranstaltungen", OLE)
    assert got["event"] == {"path": f"/events/{e[7]}", "cancelled": False}

    rec = ok(change(client, plan, rec, beginn="09:30", ende="14:00", bis_tag=(FAR + timedelta(days=1)).isoformat()))
    e2 = of(owner, rec)
    assert (e2[0], e2[3], e2[4]) == (e[0], False, 24 * 60 + 270)
    assert e2[5] == datetime.combine(FAR, datetime.strptime("09:30", "%H:%M").time())
    assert status(owner, rec, OLE) == "going"

    rec = ok(change(client, plan, rec, tag=None, bis_tag=None))
    assert of(owner, rec)[8] is not None and of(owner, rec)[9] == linked.REASON
    later = FAR + timedelta(days=7)
    rec = ok(change(client, plan, rec, tag=later.isoformat()))
    e3 = of(owner, rec)
    assert e3[0] == e[0] and e3[8] is None and e3[5].date() == later


@pytest.mark.parametrize("kw", [{"ende": "10:00"}, {"beginn": "9 Uhr"}, {"beginn": "10:00", "ende": "09:00"},
                                {"bis_tag": (FAR - timedelta(days=1)).isoformat()},
                                {"beginn": "10:00", "bis_tag": (FAR + timedelta(days=1)).isoformat()}])
def test_unmoegliche_zeiten(client, plan, kw):
    assert event(client, plan, status=422, tag=FAR.isoformat(), **kw) == (422, "invalid_period")


def test_loeschen_sagt_ab(client, owner, plan):
    rec = event(client, plan, tag=FAR.isoformat())
    sign(client, plan, rec)
    occ = of(owner, rec)[7]
    assert call(client, MIA, "DELETE", plan.slug, f"veranstaltungen/{rec['id']}").status_code in (200, 204)
    assert one(owner, "SELECT cancel_reason FROM occurrence WHERE id = :o", o=occ)[0] == linked.REMOVED
    eventually(lambda: not listed(client, plan, "eintragungen"))


# ---------------------------------------------------------------- Eintragungen


def test_eintragen_und_austragen(client, owner, plan):
    rec = event(client, plan, tag=FAR.isoformat())
    mine = sign(client, plan, rec)
    assert sign(client, plan, rec, status=409) == (409, "limit_reached")  # einmal je Person
    sign(client, plan, rec, PIA, "haupt")
    assert sign(client, plan, rec, MIA, "haupt", 409) == (409, "limit_reached")  # intern nur eine:r
    ok(change(client, plan, rec, haupt=2))
    sign(client, plan, rec, MIA, "haupt")
    names = {r["name"] for r in listed(client, plan, "eintragungen", OLE)}
    assert len(names) == 3
    eventually(lambda: [status(owner, rec, m) for m in (OLE, PIA, MIA)] == ["going"] * 3)
    assert call(client, OLE, "DELETE", plan.slug, f"eintragungen/{mine['id']}",
                params=APP).status_code in (200, 204)
    eventually(lambda: status(owner, rec, OLE) == "declined")
    assert sign(client, plan, {"id": str(uuid7())}, status=422) == (422, "unknown_event")


def test_zusage_in_der_app_steht_im_plan(client, owner, plan):
    rec = event(client, plan, tag=FAR.isoformat())
    occ = of(owner, rec)[7]
    ok(commit(client, OLE, occ, "going"), 202)
    eventually(lambda: [r["data"]["aufgabe"] for r in listed(client, plan, "eintragungen")] == ["helfer"])
    ok(commit(client, OLE, occ, "declined"), 202)
    eventually(lambda: not listed(client, plan, "eintragungen"))
    assert status(owner, rec, OLE) == "declined"


def test_kurz_vorher_traegt_nur_ein_admin_aus(client, owner, plan):
    rec = event(client, plan, tag=(date.today() + timedelta(days=5)).isoformat())
    mine = sign(client, plan, rec)
    eventually(lambda: status(owner, rec, OLE) == "going")
    assert problem(call(client, OLE, "DELETE", plan.slug, f"eintragungen/{mine['id']}",
                     params=APP)) == (409, "decline_closed")
    assert problem(commit(client, OLE, of(owner, rec)[7], "declined")) == (409, "decline_closed")
    assert call(client, MIA, "DELETE", plan.slug, f"eintragungen/{mine['id']}",
                params=APP).status_code in (200, 204)
    eventually(lambda: status(owner, rec, OLE) == "declined")


def test_aenderung_am_termin_kommt_zurueck(client, owner, plan):
    rec = event(client, plan, tag=FAR.isoformat(), beginn="10:00", ende="12:00")
    occ, day = of(owner, rec)[7], FAR + timedelta(days=3)
    ok(client.post("/api/v1/commands/occurrence.update", json={
        "occurrence_id": str(occ), "title": "Herbstlauf", "local_start": f"{day}T11:00:00", "duration_min": 90},
        headers={"Authorization": f"Bearer {token_for(MIA)}", "Idempotency-Key": str(uuid7())}), 202)
    eventually(lambda: listed(client, plan, "veranstaltungen")[0]["data"].get("titel") == "Herbstlauf")
    [got] = listed(client, plan, "veranstaltungen")
    assert {k: got["data"].get(k) for k in ("tag", "bis_tag", "beginn", "ende")} == {
        "tag": day.isoformat(), "bis_tag": None, "beginn": "11:00", "ende": "12:30"}
    ok(change(client, plan, got, titel="Winterlauf"))  # und wieder in die andere Richtung
    e = one(owner, """SELECT coalesce(o.title_override, e.title), o.start_at FROM occurrence o
                      JOIN event e ON e.id = o.event_id WHERE o.id = :o""", o=occ)
    assert e[0] == "Winterlauf" and e[1].date() == day


# ---------------------------------------------------------------- Stündlicher Lauf


def test_erinnern_und_aufraeumen(client, owner, plan):
    rec = event(client, plan, tag=(date.today() + timedelta(days=40)).isoformat())
    sign(client, plan, rec)
    sign(client, plan, rec, PIA)
    now = datetime.now(UTC)
    with owner.connect() as c:  # nichts davon bleibt
        def reminders() -> list[int]:
            return [r[0]["missing"] for r in c.execute(text(
                "SELECT payload FROM domain_event WHERE type = :t AND aggregate_id = :e ORDER BY seq"),
                {"t": linked.REMIND, "e": of(owner, rec)[0]})]

        linked.hourly(c, now)
        assert reminders() == []  # zwei von zwei
        c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = :g AND member_id = :m"),
                  {"g": plan.group, "m": PIA})
        linked.hourly(c, now)
        assert reminders() == [1]
        linked.hourly(c, now)
        assert reminders() == [1]
        linked.hourly(c, now + timedelta(days=27))
        assert reminders() == [1, 1]  # noch einmal zwei Wochen vorher
        c.rollback()


# ---------------------------------------------------------------- Manifest


def bad(d: dict) -> set[str]:
    with pytest.raises(ManifestError) as e:
        parse_manifest(json.dumps(d).encode())
    return {i.path for i in e.value.issues}


def test_manifest_grenzen():
    m = parse_manifest(json.dumps(DOC).encode())
    d = doc("helferplan", private_group=False)
    assert bad(d) >= {"/collections/veranstaltungen/link", "/collections/eintragungen/link"}
    d = doc("helferplan", scopes=["members:read"])
    assert "/scopes" in bad(d)
    d = doc("helferplan")
    d["collections"]["veranstaltungen"]["link"]["start_date"] = "titel"
    d["collections"]["eintragungen"]["link"]["default_role"] = "gibtsnicht"
    assert bad(d) == {"/collections/veranstaltungen/link/start_date", "/collections/eintragungen/link/default_role"}
    d = doc("helferplan")
    d["collections"]["veranstaltungen"]["owner"] = "club"
    d["collections"]["veranstaltungen"]["write"] = ["role:club_admin"]
    assert "/collections/veranstaltungen" in bad(d)
    open_ = doc("helferplan", private_group=False)
    for c in open_["collections"].values():
        del c["link"]
    assert "private_group" in changes.widened(m, parse_manifest(json.dumps(open_).encode()))
