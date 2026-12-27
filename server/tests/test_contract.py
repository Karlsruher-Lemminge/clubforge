"""Contract-Test der Berechtigungen (SPEC-v2 § 5.3, Spike S11).

Für eine Stichprobe von Mitgliedern (alle Personas + Zufall) müssen übereinstimmen:
  (a) authz.py (Python-Referenzmodell)
  (b) RLS (Abfrage als cf_api im Kontext des Mitglieds)
  (c) PowerSync (was das Gerät nach dem ersten Sync hätte)
  (d) Suche (Treffer für ein Kontrollwort)
"""

import json
import os
import re
import time
from uuid import UUID

import pytest
import yaml
from sqlalchemy import text

from clubforge import club_config
from clubforge.authz import HELD_COLUMNS, HELD_VIDEO_COLUMNS, Dataset, Visibility
from clubforge.ids import stable

from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import initial_sync

RLS_TABLES = ["rudel", "rudel_membership", "event", "occurrence", "occurrence_stats", "commitment",
              "conversation", "message", "message_reaction", "notification", "department", "club_role", "member_role",
              "rudel_join_request", "rudel_capability_grant", "place", "occurrence_responsible",
              "conversation_participant", "member_block", "member_profile_field", "consent_log",
              "sync_member_public", "sync_member_rudel_field", "member_department", "notification_pref",
              "member_setting", "rudel_notification_pref", "event_notification_pref", "notification_delivery",
              "poll", "poll_option", "poll_vote", "poll_result", "poll_ballot", "ride", "ride_passenger",
              "news_post", "news_post_rudel", "news_reaction",
              "maintenance_window", "system_notice", "commitment_guest", "report",
              "member_sanction", "club_rules", "rules_acceptance", "audit_log", "attachment", "route",
              "club_setting", "member_email", "deletion_request", "export_job", "problem_report",
              "service_account", "service_token", "webhook_subscription", "webhook_delivery", "extension_record",
              "plugin", "plugin_version", "plugin_record", "extension_record_own",
              "gcal_config", "gcal_target", "gcal_mapping", "gcal_queue", "event_preview", "app_account_block",
              "event_rudel", "event_invitee", "event_responsible", "attendance", "attendance_total",
              "attendance_withdrawn"]


@pytest.fixture(scope="module")
def vis(owner) -> Visibility:
    with owner.begin() as c:
        # Terminvorschau: das Fenster (heute … +90 Tage) rückt der Worker nur stündlich nach; authz rechnet mit jetzt
        c.execute(text("SELECT cf_refresh_event_preview(NULL)"))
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
        report[str(m)] = {k: v for k, v in stats.items() if k != "bucket_names"} | {k: len(v) for k, v in rows.items()}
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


# Streams mit der Person als Parameter (ein Bucket je Person); alle anderen teilen sich die Buckets
PER_PERSON = {"me", "memberships_own", "events_personal", "events_committed", "direct", "news_own"}


# PowerSync legt je Stream und Parameterwert einen Bucket an und begrenzt die Buckets je Verbindung (Standard 1000;
# darüber bricht der Sync ab). Vereins- und Personen-Streams sind eine feste Zahl, dazu kommen je Rudel der Person
# höchstens BUCKETS_PER_RUDEL (Rudel, Mitgliedschaften, Fähigkeiten, Termine, Unterhaltungen, Neuigkeiten,
# Beitrittsanfragen als Rudel-Admin). Bei 9 Rudeln sind das rund 70, die Grenze von 1000 läge bei gut 140 Rudeln.
BUCKETS_FIXED = 16
BUCKETS_PER_RUDEL = 7


def test_buckets_stay_shared_with_me_ok(owner):
    """`auth.user_id() IN me_ok` (App-Sperre, 0021) macht keine Buckets je Person: Vereins-Streams haben für zwei
    Personas dieselben Namen, Rudel-Streams je gemeinsamem Rudel ebenso; die Zahl wächst nur mit den Rudeln."""
    personas = (PERSONAS["ada"], PERSONAS["pia"])
    names = {}
    for m in personas:
        _, stats = initial_sync(POWERSYNC, token_for(m))
        names[m] = set(stats["bucket_names"])
        with owner.connect() as c:
            rudel = c.execute(text("SELECT count(*) FROM rudel_membership WHERE member_id = :m"), {"m": m}).scalar()
        assert 12 <= len(names[m]) <= BUCKETS_FIXED + BUCKETS_PER_RUDEL * rudel, (m, len(names[m]), rudel)
        assert {b.split("#", 1)[1].split("|")[0] for b in names[m] if str(m) in b} == PER_PERSON

    def shared(m: UUID) -> set[str]:
        return {b for b in names[m] if b.split("#", 1)[1].split("|")[0] not in PER_PERSON}

    club = {b for b in shared(personas[0]) if b.endswith("|0[]")}
    assert club and club == {b for b in shared(personas[1]) if b.endswith("|0[]")}
    both = shared(personas[0]) & shared(personas[1])
    assert both - club, "kein gemeinsamer Rudel-Bucket"
    assert all('|0["' in b for b in both - club)  # je Rudel parametrisiert, nicht je Person


def test_search_respects_visibility(vis, sample_members, owner, client):
    """Suche über die API (als cf_api mit RLS): genau die sichtbaren Nachrichten mit dem Kontrollwort. Treffer nur nach
    Bedeutung (semantische Suche, falls der Stack sie hat) dürfen dazukommen, aber nur sichtbare."""
    with owner.connect() as c:
        marked = {r.id for r in c.execute(text("SELECT id FROM message WHERE body LIKE '%Kontrollwort%'"))}
    checked = 0
    for m in sample_members:
        visible = vis.visible(m)["message"]
        expected = {i for i in visible if i in marked}
        if len(expected) > 50:
            continue
        r = client.get("/api/v1/search", params={"q": "Kontrollwort", "limit": 50},
                       headers={"Authorization": f"Bearer {token_for(m)}"})
        assert r.status_code == 200, r.text
        hits = [h for h in r.json()["hits"] if h["type"] == "message"]
        actual = {UUID(h["id"]) for h in hits if h["match"] != "meaning"}
        assert actual == expected, _diff(str(m), expected, actual)
        unseen = {UUID(h["id"]) for h in hits} - set(visible)
        assert not unseen, f"{m}: Treffer nach Bedeutung, die die Person nicht sehen darf: {unseen}"
        checked += 1
    assert checked >= 5


def _search_ids(client, m: UUID, q: str, kind: str) -> set[UUID]:
    r = client.get("/api/v1/search", params={"q": q, "limit": 50, "types": kind},
                   headers={"Authorization": f"Bearer {token_for(m)}"})
    assert r.status_code == 200, r.text
    assert {h["type"] for h in r.json()["hits"]} <= {kind}
    return {UUID(h["id"]) for h in r.json()["hits"]}


def test_search_rides_respect_visibility(vis, sample_members, client):
    """Mitfahrten (F-SRCH-01 AK2): genau die sichtbaren, nicht abgesagten Fahrten mit dem Wort im Treffpunkt."""
    rides = vis.ds.rows["ride"]
    marked = {i for i, x in rides.items() if x["status"] == "active"
              and "bahnhof" in f"{x['meeting_point']} {x['note'] or ''}".lower()}
    assert marked, "Testverein ohne Fahrten ab einem Bahnhof"
    checked = 0
    for m in sample_members:
        expected = {i for i in vis.visible(m)["ride"] if i in marked}
        if len(expected) > 50:
            continue
        actual = _search_ids(client, m, "Bahnhof", "ride")
        assert actual == expected, _diff(str(m), expected, actual)
        checked += 1
    assert checked >= 5


def test_search_files_respect_visibility(vis, sample_members, client):
    """Dateien (F-SRCH-01 AK2): genau die sichtbaren Anhänge mit dem Namen, Profil- und
    Gruppenbilder nie. Ohne S3 ist das Modul
    „Anhänge“ aus und die Suche findet keine Dateien."""
    names = ["Tagesordnung", "Trainingslager", "Lageplan", "Speiseplan", "Ersatzschlauch", "Jugendherberge",
             "Startblock", "Kassenbuch"]
    atts = vis.ds.rows["attachment"]
    s3 = "attachments" not in club_config.unavailable()
    for m in sample_members:
        for name in names:
            actual = _search_ids(client, m, name, "file")
            if not s3:
                assert actual == set(), (m, name)
                continue
            expected = {i for i in vis.visible(m)["attachment"]
                        if atts[i]["owner_type"] not in ("member", "rudel") and name.lower() in atts[i]["name"].lower()}
            assert actual == expected, _diff(f"{m} {name}", expected, actual)
    if s3:
        tom = PERSONAS["tom"]
        assert _search_ids(client, tom, "Trainingslager", "file"), "Tom sieht den Anhang seines Entwurfs"
        assert not _search_ids(client, tom, "tom", "file"), "Profilbilder sind keine Dateien der Suche"
        assert not _search_ids(client, tom, "Startblock", "file"), "Gruppenbilder auch nicht"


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


def test_contacts_as_seen_by_device(owner, sample_members):
    """Ansprechpersonen (F-MEM-06): „Hilfe zur App“ kommt mit, wer eine verborgene Rolle hat, erfährt nur die Person."""
    with owner.connect() as c:
        helps = dict(c.execute(text("SELECT id::text, app_help FROM member")).all())
        shown = {str(i) for i in c.execute(text("SELECT id FROM club_role WHERE show_in_profile")).scalars()}
    for m in sample_members[:4]:
        data: dict = {}
        initial_sync(POWERSYNC, token_for(m), data=data)
        assert all(bool(r["app_help"]) == helps[i] for i, r in data["member"].items())
        assert {i for r in data["sync_member_public"].values() for i in json.loads(r["role_ids"] or "[]")} <= shown
        assert {r["member_id"] for r in data.get("member_role", {}).values()} <= {str(m)}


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


def test_held_images_sync_without_file(vis):
    """Gemeldete und nicht freigegebene Bilder (Migration 0061): Per RLS sieht sie nur, wer sie hochgeladen hat; aufs
    Gerät kommt für alle anderen und für sie selbst ein Platzhalter, der nichts über die Datei verrät."""
    rows = vis.ds.rows["attachment"]
    reported, waits = (stable("seed-attachment", k) for k in ("lager-gemeldet", "abend-wartet"))
    assert [rows[i]["review_state"] for i in (reported, waits)] == ["reported", "pending"], "Seed fehlt"
    tom, mia, ada = (PERSONAS[k] for k in ("tom", "mia", "ada"))
    assert reported in vis.visible(tom)["attachment"] and reported not in vis.visible(mia)["attachment"]
    assert waits in vis.visible(mia)["attachment"] and waits not in vis.visible(ada)["attachment"]  # auch Admins nicht
    for m in (tom, mia, ada):
        data: dict = {}
        initial_sync(POWERSYNC, token_for(m), data=data)
        got = data["attachment"]
        assert str(reported) in got or m == ada, m
        assert str(waits) in got, m
        for i, row in got.items():
            held = vis.attachment_held(UUID(i))
            known = {k for k, v in row.items() if v is not None}  # bei Bildern kommen die Spalten der Videos leer an
            allowed = HELD_COLUMNS | (HELD_VIDEO_COLUMNS if row["kind"] == "video" else set())
            assert held == (known <= allowed), (m, i, sorted(known))
            assert held or row["file_id"], (m, i)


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
    # geheime Wahl: jede Person bekommt höchstens die eigene Zeile, und eine Stimme mit Person gibt es dort nie
    assert s["poll_ballot"] and all(rows["poll_ballot"][b]["member_id"] == m for m in PERSONAS.values()
                                    for b in vis.synced(m)["poll_ballot"])
    assert not any(rows["poll"][v["poll_id"]]["secret"] for v in votes.values())


def test_attendance_sanity(vis):
    """Die Anwesenheit des Seeds (`seed attendance`) deckt die Regeln ab (F-RSVP-06): Einträge ohne Zusage, abweichende
    Verantwortliche, eingeschränkte Teilnehmerliste, eigener Eintrag außerhalb des Fensters, Admin ohne Verantwortung;
    wer den Termin nur sieht, bekommt keinen fremden Eintrag und keine Zahl."""
    rows = vis.ds.rows
    att, occ = rows["attendance"], rows["occurrence"]
    assert att and rows["attendance_total"], "Seed (seed attendance) fehlt"
    committed = {(c["occurrence_id"], c["member_id"]) for c in rows["commitment"].values()}
    assert any((a["occurrence_id"], a["member_id"]) not in committed for a in att.values()), "niemand ohne Zusage"
    assert any(rows["event"][occ[a["occurrence_id"]]["event_id"]]["participants_visibility"] == "responsible"
               for a in att.values()), "keine eingeschränkte Teilnehmerliste"
    ada, mia, eva = PERSONAS["ada"], PERSONAS["mia"], PERSONAS["eva"]
    own = {i for i, a in att.items() if a["member_id"] == mia}
    assert any(not occ[att[i]["occurrence_id"]]["in_window"] for i in own), "kein eigener Eintrag außerhalb"
    assert own <= vis.synced(mia)["attendance"]
    assert any(att[i]["member_id"] != eva and att[i]["occurrence_id"] in vis.occ_responsible[eva]
               for i in vis.synced(eva)["attendance"]), "abweichende Verantwortliche ohne Eintrag"
    assert any(ada not in vis.responsibles[occ[att[i]["occurrence_id"]]["event_id"]]
               for i in vis.synced(ada)["attendance"]), "Admin ohne Verantwortung"
    assert any(not vis.occurrence(ada, a["occurrence_id"]) for a in att.values()), "nichts, was der Admin nicht sieht"
    assert all(vis.occurrence(ada, att[i]["occurrence_id"]) for i in vis.synced(ada)["attendance"])
    seen = [(m, i) for m in rows["member"] if not vis.is_club_admin(m) for i, a in att.items()
            if vis.occurrence(m, a["occurrence_id"]) and not vis.attendance(m, i)]
    assert seen, "niemand sieht einen Termin, aber nicht dessen Anwesenheit"
    assert not any(t in vis.synced(m) for m in PERSONAS.values() for t in ("attendance_total",))


# ---------------------------------------------------------------- App-Sperre (F-CHAT-08 AK6, F-ADM-05, Migration 0021)


def test_every_stream_query_honours_app_block():
    """Gesperrte Personen fallen aus dem Sync, weil jede Abfrage als letzte Bedingung `auth.user_id() IN me_ok`
    trägt. Eine neue Abfrage ohne diese Bedingung fällt hier auf, auch wenn die Stichprobe sie nicht trifft."""
    with open("/app/sync-config.yaml") as f:
        cfg = yaml.safe_load(f)
    assert re.fullmatch(r"SELECT id FROM member WHERE id = auth\.user_id\(\) AND app_blocked_at IS NULL "
                        r"AND app_deletion_at IS NULL AND status = 'active'", cfg["with"]["me_ok"].strip())
    queries = [(name, q) for name, st in cfg["streams"].items() for q in st.get("queries", [st.get("query")])]
    assert len(queries) > 90
    missing = [name for name, q in queries
               if not re.search(r"(WHERE|AND) auth\.user_id\(\) IN me_ok$", " ".join(q.split()))
               or " OR " in q.upper()]
    assert not missing, f"Abfragen ohne App-Sperre: {missing}"


def test_blocked_member_syncs_nothing(owner):
    """Mit gesetzter App-Sperre liefert PowerSync nichts mehr, auch mit einem gültigen Token (Mia: Daten in fast
    allen Streams); das Referenzmodell erwartet dasselbe. Danach ist alles wieder da."""
    mia = PERSONAS["mia"]
    with owner.begin() as c:
        c.execute(text("UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'Pytest' WHERE id = :m"),
                  {"m": mia})
    try:
        with owner.connect() as c:
            assert not any(Visibility(Dataset.load(c)).synced(mia).values())
        deadline, rows = time.time() + 30, {}
        while time.time() < deadline:
            rows, _ = initial_sync(POWERSYNC, token_for(mia))
            if not rows:
                break
            time.sleep(1)
        assert not rows, {t: len(v) for t, v in rows.items()}
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL WHERE id = :m"),
                      {"m": mia})
    deadline, rows = time.time() + 30, {}
    while not rows.get("commitment") and time.time() < deadline:
        rows, _ = initial_sync(POWERSYNC, token_for(mia))
        time.sleep(0 if rows.get("commitment") else 1)
    assert rows.get("commitment"), "nach dem Entsperren kommt nichts zurück"


def test_inactive_member_syncs_nothing(owner):
    """Wer nicht mehr aktiv ist (Mitgliederquelle), synchronisiert mit dem noch gültigen Token nichts mehr (`me_ok`
    prüft den Status, Migration 0043); die API lehnt schon über `session_principal` ab."""
    mia = PERSONAS["mia"]
    token = token_for(mia)  # vor dem Austritt ausgestellt, wie ein laufendes Gerät
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": mia})
    try:
        with owner.connect() as c:
            assert not any(Visibility(Dataset.load(c)).synced(mia).values())
        deadline, rows = time.time() + 30, {}
        while time.time() < deadline:
            rows, _ = initial_sync(POWERSYNC, token)
            if not rows:
                break
            time.sleep(1)
        assert not rows, {t: len(v) for t, v in rows.items()}
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": mia})


def test_streams_select_star_only_without_aud(owner):
    """`SELECT *` in einem Stream nur auf Tabellen ohne `aud_*`-Spalten: sonst gingen Zielgruppen (z. B. die
    Teilnehmerliste) aufs Gerät, und jede neue Spalte liefe unbemerkt mit."""
    with open("/app/sync-config.yaml") as f:
        cfg = yaml.safe_load(f)
    queries = [q for st in cfg["streams"].values() for q in st.get("queries", [st.get("query")])]
    star = {m for q in queries for m in re.findall(r"SELECT \* FROM (\w+)", " ".join(q.split()))}
    assert star, "keine Abfrage mit SELECT * gefunden – Muster prüfen"
    with owner.connect() as c:
        aud = {r[0] for r in c.execute(text("""SELECT DISTINCT table_name FROM information_schema.columns
                                                 WHERE table_schema = 'public' AND column_name LIKE 'aud\\_%'"""))}
    assert not star & aud, f"SELECT * auf Tabellen mit aud_*: {sorted(star & aud)}"


def test_plugin_records_stay_on_the_server(owner):
    """Sammlungen ohne `sync` (Migration 0054) gehen nie in den Sync, und wer einen synchronisierten Datensatz verfasst
    hat und ob über eine Rolle, erreicht kein Gerät: `author_id`, `official`, `unnamed` und `bytes_by` stehen in keiner
    Abfrage."""
    with open("/app/sync-config.yaml") as f:
        cfg = yaml.safe_load(f)
    queries = [" ".join(q.split()) for st in cfg["streams"].values() for q in st.get("queries", [st.get("query")])]
    ext = [q for q in queries if "extension_record" in q]
    assert len(ext) >= 4
    hidden = ("author_id", "official", "unnamed", "bytes_", "*")
    assert not [q for q in ext if any(x in q for x in hidden)]
    # das Merkmal für den Hinweis am Knopf überall, wo die Zeile selbst ausgeliefert wird
    assert all("names_sender" in q for q in ext if "extension_record_own" not in q)
    assert not [q for q in queries if "plugin_record" in q]
    with owner.connect() as c:
        published = {r[0] for r in c.execute(text("SELECT tablename FROM pg_publication_tables "
                                                  "WHERE pubname = 'powersync'"))}
        assert "extension_record" in published and "plugin_record" not in published
        assert not c.execute(text("SELECT has_table_privilege('cf_powersync', 'plugin_record', 'SELECT')")).scalar()
