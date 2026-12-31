"""Plugins aus Sicht der App (`/api/v1/plugins`, Schnittstellen § 4)."""

from collections.abc import Collection as Items

from fastapi import APIRouter
from sqlalchemy import Connection, text

from ..auth import CurrentPrincipal
from ..db import tx
from . import consent, public_form, registry
from .manifest import Manifest, Slot

router = APIRouter(prefix="/api/v1/plugins")


def allowed(rights: Items[str], roles: Items[str]) -> bool:
    """Darf die Person das an irgendeinem Besitzer? Den Einzelfall entscheidet der Server beim Datensatz. Dieselbe Regel
    wie `cf_plugin_may` ohne Besitzer (0054), gemeinsame Fälle in tests/plugin_records/rights.json."""
    return any(r in ("author", "viewers", "editors") or r.removeprefix("role:") in roles
               for r in rights if r != "plugin")


def write_by(rights: Items[str], roles: Items[str]) -> dict[str, bool]:
    """Wodurch die Person schreibt; mit `group_ids` leitet die App daraus ab, wo sie ein Formular zeigt (Fälle:
    tests/plugin_records/owners.json). Eine Rolle ersetzt die Mitgliedschaft in einer Gruppe, nie die Freigabe."""
    by_role = any(f"role:{r}" in rights for r in roles)
    return {"write": allowed(rights, roles), "write_by_role": by_role,
            "write_needs_edit": "editors" in rights and not by_role and not {"author", "viewers"} & set(rights)}


def _collections(m: Manifest, roles: Items[str]) -> dict[str, dict]:
    """Nur was die Person lesen oder schreiben darf; wer sonst was darf, verrät die Antwort nicht."""
    return {name: {"schema": c.schema_, "owner": c.owner, "sync": c.sync, **write_by(c.write, roles)}
            for name, c in m.collections.items() if allowed(c.read, roles) or allowed(c.write, roles)}


def _group_ids(conn: Connection, x: registry.Plugin) -> list[str] | None:
    """Freigegebene Gruppen, die die Person selbst sieht (RLS), private nie. None: nicht beschränkt; eine leere Liste
    heißt dagegen keine, auch wenn alle ausgewählten inzwischen privat sind."""
    ids = conn.execute(text("SELECT cf_plugin_groups(:p)"), {"p": x.id}).scalar()
    return None if ids is None else [str(i) for i in conn.execute(
        text("SELECT id FROM rudel WHERE id = ANY(:i) ORDER BY id"), {"i": ids}).scalars()]


def _slot(m: Manifest, s: Slot) -> dict:
    """`for_roles`: für wen der Eintrag da ist, zum Anzeigen; die Schlüssel der Rollen bleiben hier."""
    out = s.model_dump(mode="json", exclude_none=True, exclude={"visible_to"})
    named = {r.id: r.label.model_dump(exclude_none=True) for r in m.roles}
    if s.page is not None and s.visible_to and (names := [named[r] for r in s.visible_to if r in named]):
        out["for_roles"] = names
    return out


@router.get("")
def installed(p: CurrentPrincipal) -> list[dict]:
    """Eingeschaltete Plugins, die die Person nutzen darf, mit den Blöcken und den Seiten und Stellen, die sie sieht.
    Ist das Modul aus, eine leere Liste statt eines Fehlers: Die App fragt bei jedem Start. Stellen auszublenden ist
    nur Anzeige, Daten schützt der Server. `slots` ist leer, wenn der Admin die Einträge ausgeblendet hat."""
    out = []
    with tx(p.member_id) as conn:
        for x in registry.load_all(conn):
            if not registry.may_use(conn, x, p.member_id):
                continue
            m = x.manifest
            roles = registry.roles(conn, x.id, p.member_id)
            shown = registry.shows_entries(conn, x.id)
            out.append({
                "slug": x.slug, "version": x.version, "name": m.name.model_dump(exclude_none=True),
                "publisher": m.publisher.name,
                "identity": m.identity, "scopes": sorted(x.scopes),
                "pages": [i.model_dump(mode="json", exclude_none=True) for i in registry.visible_pages(m, roles)],
                "blocks": [i.model_dump(mode="json", exclude_none=True) for i in m.blocks],
                "slots": [_slot(m, i) for i in m.slots
                          if shown and (i.visible_to is None or roles & set(i.visible_to))],
                "collections": _collections(m, roles), "group_ids": _group_ids(conn, x),
                "group": registry.own_group(conn, x),
                "consent": consent.valid(conn, x.id),
                # Wartende Einsendungen aus öffentlichen Formularen; null, wenn die Person hier nichts prüft
                "submissions": public_form.waiting(conn, x, roles),
                "settings": registry.page_settings(conn, x.id)})
    return out


@router.get("/off")
def switched_off(p: CurrentPrincipal) -> dict:
    """Kurznamen der Plugins, die abgeschaltet oder für die Person nicht freigegeben sind, damit die App deren Karten
    ausblendet: Sie bleiben im Sync, und in der Liste oben fehlt auch jede Integration ohne Plugin.

    Genannt werden alle, auch solche, von denen die Person gerade keine Karte hat: Die App fragt nur beim Öffnen und bei
    neuer Verbindung. Käme die erste Karte danach, stünde sie sonst bis zur nächsten Frage offen da.

    `manages`: betreut Plugins, ohne Vereins-Admin sein zu müssen; nur für den Eintrag im Menü."""
    with tx(p.member_id) as conn:
        r = conn.execute(text("""SELECT cf_plugins_off() || cf_plugins_barred() AS slugs,
                                        cf_manages_any_plugin() AS manages""")).one()
        return {"slugs": r.slugs, "manages": r.manages}
