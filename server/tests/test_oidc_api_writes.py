"""Apps ändern etwas im Namen der Person: derselbe Weg wie mit einem Key (personal/changes.py)."""

import time

import pytest

from clubforge.oidc import provider
from clubforge.personal.changes import PER_HOUR, PREVIEWS_PER_HOUR

from . import test_oidc_provider as o
from . import test_personal_changes as changes
from .test_oidc_api import SCOPE, bearer, edit, reasons, renew, tokens
from .test_oidc_provider import NOBODY, Browser, only, share
from .test_personal_changes import BASE, soon
from .test_personal_keys import update
from .test_privacy import q

_cleanup, _module, _own_rows, w = changes._cleanup, changes._module, changes._own_rows, changes.w
_apps, _tidy, new_app = o._module, o._tidy, o.new_app


@pytest.fixture(autouse=True)
def _no_wait(monkeypatch):
    monkeypatch.setattr(provider, "CONSENT_WAIT_S", 0.0)


def acting(w, new_app, rights, scope="openid api:read api:write api:publish"):
    a, b = new_app(api_rights=rights), Browser(w.paula)
    return a, b, tokens(b, a, scope=scope)["access_token"]


def test_an_app_writes_like_a_key(w, new_app, owner):
    a, _, raw = acting(w, new_app, ["read", "write"])
    _, (occ,) = w.event()
    done = w.call("respond_to_event", key=raw, id=occ, answer="going", request_id="lauf-0001")
    assert w.call("respond_to_event", key=raw, id=occ, answer="going", request_id="lauf-0001") == done
    draft = {"title": "Neues", "body": "Text", "group_ids": [w.open], "request_id": "lauf-0002"}
    news = w.call("create_news_draft", key=raw, **draft)["id"]
    assert w.call("create_news_draft", key=raw, **draft)["id"] == news
    assert w.call("create_news_draft", 409, key=raw, **{**draft, "title": "X"})["code"] == "idempotency_conflict"
    # Ereignis und Protokoll nennen die App
    cid = q(owner, "SELECT id FROM oauth_connection WHERE app_id = :a", a=a.id)[0][0]
    via = {"kind": "app", "id": str(cid), "name": "Kasse"}
    seen = [r[0] for r in q(owner, "SELECT payload->'via' FROM domain_event WHERE actor_id = :m AND payload ? 'via'",
                            m=w.paula)]
    assert via in seen and {v["kind"] for v in seen} == {"key", "app"}  # der Termin entstand über den Key
    rows = q(owner, """SELECT after->>'operation' FROM audit_log WHERE actor_id = :m AND action = 'personal.change'
                       AND after->'via'->>'kind' = 'app' ORDER BY at""", m=w.paula)
    assert [r[0] for r in rows] == ["respond_to_event", "create_news_draft"]


def test_preview_and_code_belong_to_one_access(w, new_app, owner):
    _, _, raw = acting(w, new_app, ["read", "write"])
    data = {"title": "Fest", "start_at": soon(), "duration_min": 30, "group_ids": [w.open]}
    first = w.call("create_event", key=raw, **data)
    assert first["done"] is False and first["preview"]["content"]["title"] == "Fest"
    # weder der Key derselben Person noch eine andere App lösen den Code ein
    assert w.call("create_event", 409, confirm=first["confirm"], **data)["code"] == "confirmation_invalid"
    other = acting(w, new_app, ["read", "write"])[2]
    assert w.call("create_event", 409, key=other, confirm=first["confirm"], **data)["code"] == "confirmation_invalid"
    made = w.call("create_event", key=raw, confirm=first["confirm"], **data)
    assert q(owner, "SELECT created_by FROM event WHERE id = :e", e=made["event_id"]) == [(w.paula,)]
    assert w.call("create_event", 409, key=raw, confirm=first["confirm"], **data)["code"] == "confirmation_used"


def test_every_right_counts_for_itself(w, new_app):
    _, (occ,) = w.event()
    reader = acting(w, new_app, ["read"])[2]
    assert w.call("respond_to_event", 403, key=reader, id=occ, answer="going")["code"] == "missing_right"
    assert w.call("create_news_draft", 403, key=reader, title="X", group_ids=[w.open])["code"] == "missing_right"
    writer = acting(w, new_app, ["read", "write"])[2]
    draft = w.call("create_news_draft", key=writer, title="Neues", body="Text", group_ids=[w.open])["id"]
    assert w.call("publish_news", 403, key=writer, id=draft)["code"] == "missing_right"
    publisher = acting(w, new_app, ["publish"])[2]
    first = w.call("publish_news", key=publisher, id=draft)
    assert w.call("publish_news", key=publisher, id=draft, confirm=first["confirm"])["done"] is True


def test_limits_count_apps_and_keys_together(w, new_app, owner):
    _, (occ,) = w.event()  # eine Änderung und eine Vorschau über den Key
    raw = acting(w, new_app, ["read", "write"])[2]
    for n, columns, values in ((PER_HOUR - 1, "used_at", "now()"),
                               (PREVIEWS_PER_HOUR - 1, "code_hash, expires_at", "gen_random_uuid()::text, now()")):
        update(owner, f"""INSERT INTO personal_change (id, member_id, credential_id, operation, input_hash, {columns})
                          SELECT gen_random_uuid(), :m, :k, 'respond_to_event', 'x', {values}
                          FROM generate_series(1, :n)""", m=w.paula, k=w.made[w.paula][0], n=n)
    assert w.call("respond_to_event", 429, key=raw, id=occ, answer="going")["code"] == "change_limit"
    assert w.call("cancel_occurrence", 429, key=raw, id=occ, reason="x")["code"] == "preview_limit"


def test_the_own_permissions_of_the_person_apply(w, new_app):
    _, (occ,) = w.event()
    b = Browser(w.otto)
    raw = tokens(b, new_app(api_rights=["read", "write"]), scope=SCOPE)["access_token"]
    w.call("cancel_occurrence", 403, key=raw, id=occ, reason="x")  # Otto ist nur Mitglied
    assert w.call("respond_to_event", key=raw, id=occ, answer="going")["answer"] == "going"


# ---------------------------------------------------------------- Nachricht, Protokoll, Ende


def bells(owner, m, n: int) -> list:
    end = time.monotonic() + 30
    sql = """SELECT title, body, target_url FROM notification WHERE member_id = :m AND type = 'assistant_connected'
             ORDER BY created_at"""
    while len(rows := q(owner, sql, m=m)) < n and time.monotonic() < end:
        time.sleep(0.5)
    return rows


def test_bell_and_log_for_every_consent(w, new_app, owner):
    """Der laufende Worker schreibt die Glocke; wer mehr erlaubt, bekommt eine neue"""
    a, b, _ = acting(w, new_app, ["read"])
    [(title, text, url)] = bells(owner, w.paula, 1)
    assert title == "„Kasse“ ist mit deinem Konto verbunden" and "in deinem Namen" in text and url == "/profile/apps"
    edit(w.client, a, api_rights=["read", "write"])
    tokens(b, a, scope=SCOPE)
    assert len(bells(owner, w.paula, 2)) == 2
    b.redeem(a, o.back(b.ask(a, scope=SCOPE))["code"])  # ohne neue Zustimmung
    time.sleep(3)
    assert len(bells(owner, w.paula, 2)) == 2
    assert not q(owner, """SELECT 1 FROM event_dead_letter d JOIN domain_event e ON e.id = d.event_id
                           WHERE e.actor_id = :m""", m=w.paula)
    mine = {"Authorization": f"Bearer {o.token_for(w.paula)}"}
    assert w.client.delete(f"/api/v1/me/apps/{a.id}/api", headers=mine).status_code == 204
    log = q(owner, """SELECT action, before, after FROM audit_log WHERE target_id = :a AND actor_id = :m
                      AND action LIKE 'app.api%' ORDER BY at""", a=a.id, m=w.paula)
    assert [tuple(r) for r in log] == [("app.api_allow", None, {"rights": ["read"]}),
                                       ("app.api_allow", None, {"rights": ["read", "write"]}),
                                       ("app.api_end", {"rights": ["read", "write"]}, None)]


def test_a_lost_role_ends_the_access(w, new_app, owner):
    """Über den Worker: Er beendet die Anmeldung, der Zugriff endet mit ihr"""
    a = new_app(claims=["roles"], roles={"kasse": only(w.paula)}, api_rights=["read"])
    b = Browser(w.paula)
    raw = tokens(b, a)["access_token"]
    assert w.client.get(f"{BASE}/my_agenda", headers=bearer(raw)).status_code == 200
    share(w.client, a, NOBODY, "kasse")
    end = time.monotonic() + 30
    while reasons(owner, a) == [None] and time.monotonic() < end:
        time.sleep(0.5)
    assert reasons(owner, a) == ["login_ended"]
    assert w.client.get(f"{BASE}/my_agenda", headers=bearer(raw)).status_code == 401


def test_a_lost_answer_may_be_repeated_once(w, new_app, owner):
    a, b = new_app(api_rights=["read"]), Browser(w.paula)
    first = tokens(b, a)["refresh_token"]
    lost, again = renew(b, a, first).json(), renew(b, a, first).json()
    assert w.client.get(f"{BASE}/my_agenda", headers=bearer(lost["access_token"])).status_code == 401
    assert w.client.get(f"{BASE}/my_agenda", headers=bearer(again["access_token"])).status_code == 200
    assert renew(b, a, first).status_code == 400 and reasons(owner, a) == ["token_reuse"]
    # nach 30 Sekunden nicht mehr
    late = tokens(b, a)["refresh_token"]
    assert renew(b, a, late).status_code == 200
    update(owner, """UPDATE oauth_token SET used_at = now() - interval '31 seconds' WHERE used_at IS NOT NULL
                     AND connection_id IN (SELECT id FROM oauth_connection WHERE app_id = :a)""", a=a.id)
    assert renew(b, a, late).status_code == 400
