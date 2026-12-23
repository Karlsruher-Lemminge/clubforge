"""App-Konto selbst löschen, getrennt vom Vereinsaustritt (Migration 0050, Entwurf Store-Reife § 4.4).

`member.app_deletion_at` beginnt 30 Tage Bedenkzeit: Sitzungen enden sofort, die Person ist für andere unsichtbar, eine
Mail an alle hinterlegten Adressen sagt, bis wann es zurückgeht (falls jemand anders am Gerät war), ihre
Zusagen und Fahrten sagt der Worker ab (`lifecycle.cancel_deleted`), danach anonymisiert er sie wie beim Austritt. Wer
sich in der Bedenkzeit anmeldet, kann nur wiederherstellen (`auth.current_any`). Online über REST, nie als Command: Eine
Löschung darf nicht in einer Offline-Warteschlange liegen.

Was danach bleibt, ist ein Sperreintrag ohne Klartext (`account_block`). Vereins-Admins holen eine Person auf ihren
Wunsch zurück, indem sie externe ID oder Adresse eingeben; angelegt wird sie beim nächsten Abgleich (`member_sync`).
"""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Header, Response
from pydantic import BaseModel, Field
from sqlalchemy import Connection, text

from . import account_block, audit, authz
from .auth import AnyPrincipal, CurrentPrincipal, Principal, account_delete_at, check_owner, clear_session_cookies
from .club_admin import check_not_last_admin
from .config import settings
from .db import tx
from .errors import Problem
from .i18n import member_locale
from .member_source import normalize_email

router = APIRouter(prefix="/api/v1")


class AppDeletionIn(BaseModel):
    erase_messages: bool = True


class AppDeletionOut(BaseModel):
    delete_at: datetime | None
    # letzte Vereins-Admin-Person: muss das Amt vorher übergeben
    last_admin: bool = False


@router.get("/me/app-deletion")
def app_deletion(p: AnyPrincipal) -> AppDeletionOut:
    if p.app_deletion_at is not None:
        return AppDeletionOut(delete_at=account_delete_at(p))
    with tx(p.member_id) as conn:
        try:
            check_not_last_admin(conn, p.member_id)
        except Problem:
            return AppDeletionOut(delete_at=None, last_admin=True)
    return AppDeletionOut(delete_at=None)


@router.post("/me/app-deletion")
def delete_app_account(body: AppDeletionIn, p: AnyPrincipal, response: Response,
                       x_cf_member: Annotated[str | None, Header()] = None) -> AppDeletionOut:
    """Auch mit App-Sperre möglich; sie bleibt an der Person und geht später auf den Sperreintrag über."""
    check_owner(p, x_cf_member)
    if p.app_deletion_at is not None:
        raise Problem(403, "app_deletion_pending", "Dein App-Konto ist schon gelöscht")
    with tx(p.member_id) as conn:
        check_not_last_admin(conn, p.member_id)
        # zweite Anfrage gleichzeitig (anderes Gerät): die Frist läuft ab der ersten
        at = conn.execute(text("""UPDATE member SET app_deletion_at = now(), app_deletion_erase = :e, updated_at = now()
                                  WHERE id = :m AND app_deletion_at IS NULL AND status = 'active'
                                  RETURNING app_deletion_at"""),
                          {"m": p.member_id, "e": body.erase_messages}).scalar()
        if at is None:
            raise Problem(403, "app_deletion_pending", "Dein App-Konto ist schon gelöscht")
        conn.execute(text("""UPDATE session SET revoked_at = now(), revoked_reason = 'app_deletion'
                             WHERE member_id = :m AND revoked_at IS NULL"""), {"m": p.member_id})
        conn.execute(text("DELETE FROM push_subscription WHERE member_id = :m"), {"m": p.member_id})
        if settings.smtp_host:
            conn.execute(text("""INSERT INTO goodbye_mail (id, kind, email, locale, started_at)
                                 SELECT gen_random_uuid(), 'started', email_normalized, :l, :at
                                 FROM member_email WHERE member_id = :m"""),
                         {"l": member_locale(conn, p.member_id), "at": at, "m": p.member_id})
        audit.write(conn, p.member_id, "app_account.delete", "member", p.member_id,
                    after={"erase_messages": body.erase_messages})
    clear_session_cookies(response)
    return AppDeletionOut(delete_at=account_delete_at(Principal(p.member_id, p.session_id, at)))


@router.post("/me/app-deletion/restore")
def restore_app_account(p: AnyPrincipal) -> dict:
    """Konto behalten. Auch nach der Frist möglich, solange der Worker die Person noch nicht anonymisiert hat;
    Zusagen und Fahrten bleiben abgesagt."""
    with tx(p.member_id) as conn:
        m = conn.execute(text("SELECT app_deletion_at, anonymized_at FROM member WHERE id = :m FOR NO KEY UPDATE"),
                         {"m": p.member_id}).one()
        if m.anonymized_at is not None:
            raise Problem(401, "session_revoked")
        if m.app_deletion_at is not None:
            conn.execute(text("""UPDATE member SET app_deletion_at = NULL, app_deletion_erase = true, updated_at = now()
                                 WHERE id = :m"""), {"m": p.member_id})
            # noch nicht verschickte Mails zum Löschen stimmen nicht mehr (RLS: nur an eigene Adressen)
            conn.execute(text("DELETE FROM goodbye_mail WHERE kind = 'started'"))
            audit.write(conn, p.member_id, "app_account.restore", "member", p.member_id)
    return {"restored": True, "blocked": p.app_blocked}


# ---------------------------------------------------------------- Vereins-Admins


class ReleaseIn(BaseModel):
    identifier: str = Field(min_length=1, max_length=320)


def _admin(conn: Connection, p: Principal) -> None:
    if not authz.db_is_club_admin(conn, p.member_id):
        raise Problem(403, "forbidden", "Nur für Vereins-Admins")


@router.get("/admin/app-accounts")
def app_accounts(p: CurrentPrincipal) -> dict:
    """Nur Zahlen: Die Einträge lassen sich niemandem zuordnen."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        blocks = account_block.load(conn)
    return {"blocked": sum(b.readable and not b.released for b in blocks),
            "released": sum(b.readable and b.released for b in blocks),
            "unreadable": sum(not b.readable for b in blocks)}


@router.post("/admin/app-accounts/release")
def release_app_account(body: ReleaseIn, p: CurrentPrincipal) -> dict:
    value = body.identifier.strip()
    mail = normalize_email(value)
    with tx(p.member_id) as conn:
        _admin(conn, p)
        ids = conn.execute(text("""UPDATE app_account_block SET released = true
                                   WHERE NOT released AND (ext_hash = :x OR :m = ANY(mail_hashes))
                                   RETURNING id"""),
                           {"x": account_block.ext_hash(value), "m": account_block.mail_hash(mail) if mail else ""}
                           ).scalars().all()
        if not ids:
            raise Problem(404, "not_found", "Zu dieser Angabe gibt es kein gelöschtes App-Konto")
        # ohne die Angabe selbst: Das Protokoll soll nicht verraten, wer gelöscht war
        audit.write(conn, p.member_id, "app_account.release", after={"released": len(ids)})
    return {"released": len(ids)}


@router.post("/admin/app-accounts/discard-unreadable")
def discard_unreadable(p: CurrentPrincipal) -> dict:
    """Nach einem Wechsel von CF_SECRET_KEY: Einträge verwerfen, die niemand mehr zuordnen kann. Betroffene legt der
    nächste Abgleich neu an, ihre Sperren gehen verloren."""
    with tx(p.member_id) as conn:
        _admin(conn, p)
        n = conn.execute(text("DELETE FROM app_account_block WHERE key_id <> :k"),
                         {"k": account_block.key_id()}).rowcount
        if n:
            audit.write(conn, p.member_id, "app_account.discard_unreadable", after={"discarded": n})
    return {"discarded": n}
