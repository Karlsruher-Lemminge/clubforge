"""Bilder und Videos erst nach Freigabe (Vereinseinstellung `moderation.image_approval`, Entwurf 2026-12-22 § 4.3).

Ob ein Bild wartet, entscheidet der Trigger beim Anhängen (`cf_image_needs_approval`, Migration 0061):
Gruppenkanäle, Neuigkeiten, Termine und Profilbilder, nie Direktnachrichten und Fahrt-Chats, nie bei Personen, die dort
selbst freigeben. Für Videos (0063) gilt dasselbe, freigeben lassen sie sich erst nach dem Umwandeln, ablehnen
jederzeit; scheitert das Umwandeln, verschwindet der Eintrag (Trigger `attachment_video_review`). Zuständig ist, wer
eine Meldung dieses Bildes prüfen würde (`cf_pending_images`). Schaltet der Verein die Einstellung ab, bleiben wartende
Bilder in der Liste, bis jemand entscheidet: Noch niemand hat sie angesehen."""

from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Connection, text

from . import audit, files
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem
from .outbox import emit

router = APIRouter(prefix="/api/v1")


class ImageApprove(BaseModel):
    attachment_id: UUID


class ImageReject(ImageApprove):
    reason: str = Field(max_length=300)

    @field_validator("reason")
    @classmethod
    def _reason(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Bitte gib einen Grund an")
        return v.strip()


def _decide(conn: Connection, actor: UUID, attachment_id: UUID, approve: bool, reason: str | None) -> dict:
    a = conn.execute(text("SELECT * FROM cf_pending_images() WHERE id = :a"), {"a": attachment_id}).one_or_none()
    if a is not None and approve and a.video_status == "pending":
        raise Problem(409, "video_not_ready", "Das Video wird noch umgewandelt. Freigeben lässt es sich danach.")
    if a is None or not conn.execute(text("SELECT cf_decide_image(:a, :ok)"),
                                     {"a": attachment_id, "ok": approve}).scalar_one():
        # Entschieden, gelöscht oder nicht zuständig: ohne Unterschied, damit die Antwort nichts über das Bild verrät
        raise Problem(404, "not_found", "Dieses Bild wartet nicht mehr auf Freigabe")
    if not approve:
        emit(conn, "ContentModerated", "attachment", attachment_id, actor,
             {"member_id": a.created_by, "target_type": "attachment", "conversation_id": a.conversation_id,
              "reason": reason})
    audit.write(conn, actor, "image.approve" if approve else "image.reject", "attachment", attachment_id,
                rudel_id=a.rudel_id, before={"review_state": "pending", "member_id": str(a.created_by)},
                after={"review_state": "ok"} if approve else {"removed": True}, note=reason)
    return {"attachment_id": str(attachment_id), "approved": approve}


def image_approve(conn: Connection, actor: UUID, cmd: ImageApprove) -> dict:
    return _decide(conn, actor, cmd.attachment_id, True, None)


def image_reject(conn: Connection, actor: UUID, cmd: ImageReject) -> dict:
    return _decide(conn, actor, cmd.attachment_id, False, cmd.reason)


HANDLERS: dict = {
    "image.approve": (ImageApprove, image_approve),
    "image.reject": (ImageReject, image_reject),
}


@router.get("/image-approvals")
def pending(p: CurrentPrincipal, rudel_id: UUID | None = None) -> dict:
    """Wartende Bilder und Videos, die die Person freigeben darf, die ältesten zuerst; `rudel_id` für die Seite einer
    Gruppe."""
    with tx(p.member_id) as conn:
        rows = conn.execute(text("""SELECT i.*, r.name AS rudel_name FROM cf_pending_images() i
                                    LEFT JOIN rudel r ON r.id = i.rudel_id
                                    WHERE CAST(:r AS uuid) IS NULL OR i.rudel_id = :r LIMIT 200"""),
                            {"r": rudel_id}).all()
    out = []
    for a in rows:
        video = a.kind == "video"
        variant = "full" if video else "512" if a.owner_type in files.AVATAR_OWNERS else "preview"
        show = files.enabled() and (not video or a.video_status == "ok")
        out.append({"id": str(a.id), "kind": a.kind, "status": a.video_status, "owner_type": a.owner_type,
                    "name": a.name, "author_id": str(a.created_by),
                    "author_name": a.author_name, "rudel_id": str(a.rudel_id) if a.rudel_id else None,
                    "rudel_name": a.rudel_name, "created_at": a.created_at.isoformat(timespec="milliseconds"),
                    "url": files.file_url(a, variant, False, held=True)[0] if show else None})
    return {"images": out}
