"""Contract-Test der Berechtigungen (SPEC-v2 § 5.3, Spike S11).

Für eine Stichprobe von Mitgliedern (alle Personas + Zufall) müssen übereinstimmen:
  (a) authz.py (Python-Referenzmodell)
  (b) RLS (Abfrage als cf_api im Kontext des Mitglieds)
  (c) PowerSync (was das Gerät nach dem ersten Sync hätte)
  (d) Suche (Treffer für ein Kontrollwort)
"""

import json
import os
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.authz import Dataset, Visibility
from clubforge.ids import stable

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import initial_sync

RLS_TABLES = ["rudel", "rudel_membership", "event", "occurrence", "occurrence_stats", "commitment",
              "conversation", "message", "message_reaction", "notification", "department", "club_role", "member_role",
              "rudel_join_request", "rudel_capability_grant", "place", "occurrence_responsible",
              "conversation_participant", "member_block", "member_profile_field", "consent_log",
              "sync_member_public", "sync_member_rudel_field", "member_department", "notification_pref",
              "member_setting", "rudel_notification_pref", "event_notification_pref", "notification_delivery",
              "poll", "poll_option", "poll_vote", "poll_result", "ride", "ride_passenger",
              "news_post", "news_post_rudel", "news_reaction",
              "maintenance_window", "system_notice", "commitment_guest", "member_email"]


@pytest.fixture(scope="module")
def vis(owner) -> Visibility:
    with owner.connect() as c:
        return Visibility(Dataset.load(c))


def _diff(name: str, expected: set, actual: set) -> str:
    missing, extra = expected - actual, actual - expected
    return (f"{name}: {len(missing)} fehlen, {len(extra)} zu viel "
            f"(z. B. fehlt {list(missing)[:2]}, zu viel {list(extra)[:2]})")


def test_rls_matches_authz(vis, api_engine, sample_members):
    problems = []
    for m in sample_members:
        expected = vis.visible(m)
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})
            for t in RLS_TABLES:
                actual = {r[0] for r in c.execute(text(f"SELECT id FROM {t}"))}
                if actual != expected[t]:
                    problems.append(f"{m} " + _diff(t, expected[t], actual))
    assert not problems, "\n".join(problems)


def test_rls_without_context_sees_nothing(api_engine):
    with api_engine.begin() as c:
        for t in RLS_TABLES:
            if t == "rudel":
                continue  # offene Rudel sind auch ohne Kontext sichtbar (Verzeichnis)
            assert c.execute(text(f"SELECT count(*) FROM {t}")).scalar_one() == 0, t


def test_powersync_matches_authz(vis, sample_members):
    problems, report = [], {}
    for m in sample_members:
        expected = {k: {str(i) for i in v} for k, v in vis.synced(m).items()}
        rows, stats = initial_sync(POWERSYNC, token_for(m))
        report[str(m)] = stats | {k: len(v) for k, v in rows.items()}
        for t, exp in expected.items():
            if rows.get(t, set()) != exp:
                problems.append(f"{m} " + _diff(t, exp, rows.get(t, set())))
        # nichts außerhalb der bekannten Tabellen
        unknown = set(rows) - set(expected) - {"event_responsible"}
        if unknown:
            problems.append(f"{m}: unerwartete Tabellen {unknown}")
    os.makedirs("/tmp/reports", exist_ok=True)
    with open("/tmp/reports/sync-sizes.json", "w") as f:
        json.dump(report, f, indent=1)
    assert not problems, "\n".join(problems[:40])


def test_search_respects_visibility(vis, sample_members, owner, client):
    """Suche über die API (als cf_api mit RLS): genau die sichtbaren Nachrichten mit dem Kontrollwort."""
    with owner.connect() as c:
        marked = {r.id for r in c.execute(text("SELECT id FROM message WHERE body LIKE '%Kontrollwort%'"))}
    checked = 0
    for m in sample_members:
        expected = {i for i in vis.visible(m)["message"] if i in marked}
        if len(expected) > 50:
            continue
        r = client.get("/api/v1/search", params={"q": "Kontrollwort", "limit": 50},
                       headers={"Authorization": f"Bearer {token_for(m)}"})
        assert r.status_code == 200, r.text
        actual = {UUID(h["id"]) for h in r.json()["hits"] if h["type"] == "message"}
        assert actual == expected, _diff(str(m), expected, actual)
        checked += 1
    assert checked >= 5


PUBLIC_COLUMNS = ["display_name", "first_name", "last_name", "avatar_color", "joined_year", "department_ids",
                  "role_ids", "rudel_ids", "fields"]


def test_profile_projections_match_reference(vis):
    """Die von Triggern gepflegten Projektionen entsprechen dem Referenzmodell (F-MEM-02/03): nur aktive Mitglieder,
    nur Felder mit Freigabe `members` bzw. `my_rudel`, das Geburtsjahr nur ohne „nur Tag und Monat“."""
    rows = vis.ds.rows
    expected = {m: vis.public_projection(m) for m in rows["member"]}
    expected = {m: e for m, e in expected.items() if e is not None}
    assert set(rows["sync_member_public"]) == set(expected), "Zeilen von sync_member_public"
    problems = []
    for m, e in expected.items():
        row = rows["sync_member_public"][m]
        for c in PUBLIC_COLUMNS:
            if row[c] != e[c]:
                problems.append(f"{m} {c}: {row[c]!r} statt {e[c]!r}")
    assert not problems, "\n".join(problems[:20])
    exp_rudel = vis.rudel_field_rows()
    assert set(rows["sync_member_rudel_field"]) == set(exp_rudel), "Zeilen von sync_member_rudel_field"
    for i, e in exp_rudel.items():
        got = rows["sync_member_rudel_field"][i]
        assert (got["rudel_id"], got["member_id"], got["fields"]) == (e["rudel_id"], e["member_id"], e["fields"]), i


def test_profile_fields_as_seen_by_device(vis, sample_members):
    """Was ein Gerät aus den synchronisierten Projektionen über andere zusammensetzt, ist genau das, was das
    Referenzmodell zu sehen erlaubt: Felder `members` immer, `my_rudel` nur bei gemeinsamem Rudel, `nobody` nie."""
    problems, with_fields = [], 0
    for m in sample_members:
        data: dict = {}
        initial_sync(POWERSYNC, token_for(m), data=data)
        seen: dict[str, dict] = {o: dict(json.loads(r["fields"])) for o, r in data["sync_member_public"].items()}
        for r in data.get("sync_member_rudel_field", {}).values():
            seen.setdefault(r["member_id"], {}).update(json.loads(r["fields"]))
        for o in vis.ds.rows["member"]:
            if o == m:
                continue
            exp = vis.visible_profile_fields(m, o)
            got = seen.get(str(o), {})
            with_fields += bool(exp)
            if got != exp:
                problems.append(f"{m} sieht von {o}: {got} statt {exp}")
        # eigene Rohdaten: alle eigenen Felder, nie die anderer
        own = {r["field"] for r in data.get("member_profile_field", {}).values()}
        assert own == {x["field"] for x in vis.ds.rows["member_profile_field"].values() if x["member_id"] == m}
    assert with_fields > 20, "Seed (seed profiles) fehlt: zu wenige Mitglieder mit sichtbaren Feldern"
    assert not problems, "\n".join(problems[:20])


def test_personas_sanity(vis):
    """Die Fixtures decken die interessanten Fälle ab (sonst wäre der Vergleich wenig wert)."""
    mia, eva = PERSONAS["mia"], PERSONAS["eva"]
    s_mia, s_eva = vis.synced(mia), vis.synced(eva)
    assert len(s_mia["message"]) > 500
    assert len(s_eva["message"]) < len(s_mia["message"])
    assert any(not vis.ds.rows["occurrence"][o]["in_window"] for o in s_mia["occurrence"]), \
        "eigene Zusage außerhalb des Fensters fehlt"
    # Mitfahrten (`seed rides`): Mia hat eine Fahrt außerhalb des Fensters; Ole ist nach zwei Nachrichten aus dem
    # Fahrt-Chat ausgestiegen und sieht die dritte nicht (F-RIDE-04 AK2)
    rows = vis.ds.rows
    assert any(not rows["ride"][r]["in_window"] for r in s_mia["ride"]), "Fahrt außerhalb des Fensters fehlt"
    chats = {stable("ride_chat", stable("ride", "vereinsabend-tom"))}
    in_chat = {i for i, x in rows["message"].items() if x["conversation_id"] in chats}
    ole = PERSONAS["ole"]
    assert chats <= vis.synced(ole)["conversation"], "Fahrt-Chat fehlt (seed rides)"
    assert 0 < len(in_chat & vis.synced(ole)["message"]) < len(in_chat & s_mia["message"])
    # Migration 0019: Eva und Pia sehen den Termin nur über die Fahrt (nicht im Rudel); bei eingeschränkter
    # Teilnehmerliste sieht jemand die Fahrt, aber nicht die Mitfahrenden
    occ = rows["ride"][stable("ride", "schwimmen-ehemals")]["occurrence_id"]
    for k in ("eva", "pia"):
        assert occ in vis.synced(PERSONAS[k])["occurrence"], k
        assert not vis.event_base(PERSONAS[k], rows["occurrence"][occ]["event_id"]), k
    restricted = stable("ride", "wettkampf-ada")
    hidden = {i for i, x in rows["ride_passenger"].items() if x["ride_id"] == restricted}
    assert hidden and any(vis.ride(m, restricted) and not any(vis.ride_passenger(m, i) for i in hidden)
                          for m in rows["member"]), "eingeschränkte Teilnehmerliste ohne Fall (seed rides)"


def test_polls_sanity(vis):
    """Die Umfragen des Seeds (`seed polls`) decken die Sichtbarkeitsregeln ab: Stimmen anderer bei nicht anonymen,
    freigegebenen Umfragen kommen an, anonyme und noch nicht freigegebene nie, die eigenen immer."""
    rows = vis.ds.rows
    assert len(rows["poll"]) >= 8, "Seed (seed polls) fehlt"
    mia = PERSONAS["mia"]
    s = vis.synced(mia)
    votes = rows["poll_vote"]
    assert any(votes[v]["member_id"] != mia for v in s["poll_vote"]), "keine fremden Stimmen bei Mia"
    for m in PERSONAS.values():
        for v in vis.synced(m)["poll_vote"]:
            p = rows["poll"][votes[v]["poll_id"]]
            if votes[v]["member_id"] != m:
                assert not p["anonymous"] and vis.poll_revealed(p["id"]), (m, v)
    hidden = [i for i, p in rows["poll"].items() if p["results_visibility"] == "after_close" and p["closed_at"] is None]
    assert hidden and all(i not in vis.synced(m)["poll_result"] for i in hidden for m in PERSONAS.values())
    assert any(votes[v]["member_id"] == mia and rows["poll"][votes[v]["poll_id"]]["anonymous"] for v in s["poll_vote"])
