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

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import initial_sync

RLS_TABLES = ["rudel", "rudel_membership", "event", "occurrence", "occurrence_stats", "commitment",
              "conversation", "message", "message_reaction", "notification", "department", "club_role", "member_role",
              "rudel_join_request", "rudel_capability_grant", "place", "occurrence_responsible",
              "conversation_participant", "member_block"]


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


def test_personas_sanity(vis):
    """Die Fixtures decken die interessanten Fälle ab (sonst wäre der Vergleich wenig wert)."""
    mia, eva = PERSONAS["mia"], PERSONAS["eva"]
    s_mia, s_eva = vis.synced(mia), vis.synced(eva)
    assert len(s_mia["message"]) > 500
    assert len(s_eva["message"]) < len(s_mia["message"])
    assert any(not vis.ds.rows["occurrence"][o]["in_window"] for o in s_mia["occurrence"]), \
        "eigene Zusage außerhalb des Fensters fehlt"
