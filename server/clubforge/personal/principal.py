"""Wer unter `/api/v1/personal` und `/mcp` handelt: eine Person über einen ihrer Keys oder, nur an `/mcp`, über einen
Assistenten, dem sie zugestimmt hat (oauth.py).

Ein Key (`cfk_…`) ist keine Anmeldung an clubforge: `auth.current` kennt ihn nicht und lehnt ihn überall sonst ab, wie
die Plugin-Sitzung. Umgekehrt gilt hier weder Cookie noch Token der App. Wirksam ist, was der Key darf, der Verein
freigibt, das Modul zulässt und die Person selbst darf; geprüft wird bei jeder Anfrage."""

from dataclasses import dataclass
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, Header, Response
from sqlalchemy import text

from .. import club_config
from ..db import tx
from ..errors import Problem, current_locale, say
from ..integrations import token_hash
from . import MODULE, RIGHT_LABEL

KEY_PREFIX = "cfk_"
PER_MINUTE = 60


@dataclass(frozen=True)
class Personal:
    member_id: UUID
    rights: frozenset[str]  # Recht des Zugangs ∩ Freigabe des Vereins
    via: Literal["key", "oauth"]
    credential_id: UUID
    label: str

    def need(self, right: str) -> None:
        if right not in self.rights:
            label = RIGHT_LABEL[right]
            raise Problem(403, "missing_right",
                          say("detail.personal_right", "Dafür fehlt das Recht „{right}“. Entweder hat dieser Zugang es "
                              "nicht, oder der Verein gibt es dir nicht frei. Wende dich an die Vereins-Admins.",
                              right=label.en if current_locale() == "en" else label.de), right=right)


class RateLimited(Problem):
    """429 mit `Retry-After` in Sekunden"""

    def __init__(self, code: str, detail: str, retry_after: int = 60) -> None:
        super().__init__(429, code, detail)
        self.retry_after = retry_after


def current_personal(response: Response, authorization: Annotated[str | None, Header()] = None) -> Personal:
    response.headers["Cache-Control"] = "no-store"
    if not authorization or authorization[:7].lower() != "bearer " or \
            not (raw := authorization[7:].strip()).startswith(KEY_PREFIX):
        raise Problem(401, "unauthenticated", "Key fehlt (Authorization: Bearer cfk_…)")
    with tx() as conn:
        club_config.require_module(conn, MODULE)
        k = conn.execute(text("SELECT * FROM cf_personal_login(:h)"), {"h": token_hash(raw)}).one_or_none()
    if k is None:
        raise Problem(401, "invalid_key", "Diesen Key gibt es nicht")
    if k.state != "ok":
        raise Problem(401, f"key_{k.state}",
                      "Dieser Key ist abgelaufen" if k.state == "expired" else "Dieser Key wurde widerrufen")
    if k.used > PER_MINUTE:
        raise RateLimited("rate_limited", say("detail.personal_rate", "Höchstens {n} Anfragen pro Minute und Zugang",
                                              n=PER_MINUTE))
    return Personal(k.member_id, frozenset(k.granted), "key", k.key_id, k.name)


CurrentPersonal = Annotated[Personal, Depends(current_personal)]
