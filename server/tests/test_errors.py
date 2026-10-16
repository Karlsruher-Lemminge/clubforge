"""Fehlertexte für Menschen (SPEC.md § 7.1): Die App zeigt `detail` an, also nie die rohe Fehlerliste von Pydantic."""

from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for
from .test_chats import cmd, code

MIA = PERSONAS["mia"]


def _readable(detail: object) -> bool:
    raw = ("[{", "'type'", "'loc'", "int_type")
    return isinstance(detail, str) and bool(detail) and not any(s in detail for s in raw)


def test_invalid_command_has_a_readable_detail(client):
    r = cmd(client, MIA, "conversation.create_dm", {"id": str(uuid7()), "member_ids": "kaputt"})
    assert (r.status_code, code(r)) == (422, "invalid_command")
    assert _readable(r.json()["detail"]), r.json()["detail"]


def test_own_validator_message_is_kept(client):
    """Eigene Prüftexte der Validatoren bleiben erhalten (hier: Personen doppelt angegeben)."""
    ole = str(PERSONAS["ole"])
    r = cmd(client, MIA, "conversation.create_dm", {"id": str(uuid7()), "member_ids": [ole, ole]})
    assert (r.status_code, code(r)) == (422, "invalid_command")
    assert r.json()["detail"] == "Personen doppelt angegeben"


def test_invalid_rest_body_is_a_problem_with_text(client):
    r = client.post("/api/v1/me/deletion-request", json={"erase_messages": "vielleicht"},
                    headers={"Authorization": f"Bearer {token_for(MIA)}"})
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "invalid_input" and _readable(body["detail"]), body
