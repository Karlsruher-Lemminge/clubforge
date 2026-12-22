"""Plugins aus Sicht der App (`/api/v1/plugins`, Schnittstellen § 4)."""

from fastapi import APIRouter

from ..auth import CurrentPrincipal
from ..db import tx
from . import consent, registry

router = APIRouter(prefix="/api/v1/plugins")


@router.get("")
def installed(p: CurrentPrincipal) -> list[dict]:
    """Eingeschaltete Plugins mit Seiten, Blöcken und den Stellen, die die Person sieht. Ist das Modul aus, eine leere
    Liste statt eines Fehlers: Die App fragt bei jedem Start. Ausblenden ist nur Anzeige, Daten schützt der Server."""
    out = []
    with tx(p.member_id) as conn:
        for x in registry.load_all(conn):
            m = x.manifest
            roles = registry.roles(conn, x.id, p.member_id)
            out.append({
                "slug": x.slug, "version": x.version, "name": m.name.model_dump(exclude_none=True),
                "identity": m.identity, "scopes": sorted(x.scopes),
                "pages": [i.model_dump(mode="json", exclude_none=True) for i in m.pages],
                "blocks": [i.model_dump(mode="json", exclude_none=True) for i in m.blocks],
                "slots": [i.model_dump(mode="json", exclude_none=True, exclude={"visible_to"}) for i in m.slots
                          if i.visible_to is None or roles & set(i.visible_to)],
                "consent": consent.valid(conn, x.id),
                "settings": registry.page_settings(conn, x.id)})
    return out
