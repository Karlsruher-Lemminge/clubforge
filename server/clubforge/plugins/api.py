"""Plugins aus Sicht der App (`/api/v1/plugins`, Schnittstellen § 4)."""

from collections.abc import Collection as Items

from fastapi import APIRouter
from sqlalchemy import Connection, text

from ..auth import CurrentPrincipal
from ..db import tx
from . import consent, registry
from .manifest import Manifest
from .scopes import SCOPES

router = APIRouter(prefix="/api/v1/plugins")


def allowed(rights: Items[str], roles: Items[str]) -> bool:
    """Darf die Person das an irgendeinem Besitzer? Den Einzelfall entscheidet der Server beim Datensatz. Dieselbe Regel
    wie `cf_plugin_may` ohne Besitzer (0054), gemeinsame Fälle in tests/plugin_records/rights.json."""
    return any(r in ("author", "viewers", "editors") or r.removeprefix("role:") in roles
               for r in rights if r != "plugin")


def _collections(m: Manifest, roles: Items[str]) -> dict[str, dict]:
    """Nur was die Person lesen oder schreiben darf; wer sonst was darf, verrät die Antwort nicht."""
    return {name: {"schema": c.schema_, "owner": c.owner, "sync": c.sync, "write": allowed(c.write, roles)}
            for name, c in m.collections.items() if allowed(c.read, roles) or allowed(c.write, roles)}


def _group_ids(conn: Connection, x: registry.Plugin) -> list[str] | None:
    """Freigegebene Gruppen, die die Person selbst sieht (RLS), private nie. None: Kein wirksames Recht hängt an einer
    Freigabe; eine leere Liste heißt dagegen: keine."""
    if not any(SCOPES[s].groups for s in x.scopes):
        return None
    return [str(i) for i in conn.execute(text("""SELECT id FROM rudel WHERE id = ANY(:i) AND visibility <> 'private'
                                                 ORDER BY id"""), {"i": list(x.group_ids)}).scalars()]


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
                "publisher": m.publisher.name,
                "identity": m.identity, "scopes": sorted(x.scopes),
                "pages": [i.model_dump(mode="json", exclude_none=True) for i in m.pages],
                "blocks": [i.model_dump(mode="json", exclude_none=True) for i in m.blocks],
                "slots": [i.model_dump(mode="json", exclude_none=True, exclude={"visible_to"}) for i in m.slots
                          if i.visible_to is None or roles & set(i.visible_to)],
                "collections": _collections(m, roles), "group_ids": _group_ids(conn, x),
                "consent": consent.valid(conn, x.id),
                "settings": registry.page_settings(conn, x.id)})
    return out
