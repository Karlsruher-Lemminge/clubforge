"""Werkzeuge aus Plugins für Assistenten (Manifest `tools`, docs/mcp/werkzeuge.md#werkzeuge-aus-plugins).

Ein Werkzeug liest eine Sammlung und sonst nichts: Weder Dienst noch fremder Code läuft dabei, und kein Plugin erfährt
davon. Gelesen wird mit den Rechten der Person, aber weniger als in der App. Was nur Verfassende oder Rollen lesen,
gehört auch anderen; daraus nennt das Werkzeug nur Einträge, die sie selbst angelegt hat. An privaten Gruppen hängen nie
Datensätze (`cf_plugin_owner_ok`). Personen stehen höchstens als Kennung des Plugins da.

Die Beschreibung schreibt der Anbieter, und der Assistent liest sie. Deshalb schaltet ein Vereins-Admin die Werkzeuge je
Plugin ein (`plugin.assistant`), und eine geänderte Beschreibung braucht eine neue Freigabe (`changes.widened`)."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import Connection, text

from .. import club_config
from ..db import tx
from ..errors import Problem, current_locale
from ..plugins import records, registry
from ..plugins.manifest import AssistantTool
from ..plugins.registry import Plugin
from ..plugins.session import PluginUser
from .operations import CONTENT, In
from .principal import Personal

PREFIX = "p_"  # kein Name in `operations` beginnt so; Namen von Plugins enthalten kein `_`


@dataclass(frozen=True)
class PluginTool:
    plugin: Plugin
    tool: AssistantTool

    @property
    def name(self) -> str:
        return f"{PREFIX}{self.plugin.slug}_{self.tool.id}"

    @property
    def description(self) -> str:
        en = current_locale() == "en"
        name = (en and self.plugin.name.en) or self.plugin.name.de
        return f"Plugin „{name}“: {(en and self.tool.description.en) or self.tool.description.de}"


class ReadIn(In):
    owner_id: UUID | None = Field(None, description="Nur Einträge an dieser Gruppe oder diesem Termin")
    limit: int = Field(20, ge=1, le=50)
    cursor: str | None = Field(None, max_length=200, description="`next` der vorigen Antwort")


class Entry(BaseModel):
    id: UUID
    owner_type: str = Field(description="Woran der Eintrag hängt: `club`, `rudel` (Gruppe), `event`, `occurrence` "
                                        "(Einzeltermin) oder `member`")
    owner_id: UUID | None = Field(description="Bei `member` immer `null`: Es ist die Person selbst")
    mine: bool = Field(description="Die Person hat ihn selbst angelegt")
    created_at: datetime
    updated_at: datetime
    content: dict[str, Any] = Field(description=CONTENT)


class ReadOut(BaseModel):
    entries: list[Entry] = Field(description="Neueste zuerst")
    next: str | None = Field(description="Für die nächste Seite als `cursor` angeben; `null`: das war alles")


def _on(conn: Connection) -> set[UUID]:
    return set(conn.execute(text("SELECT cf_plugin_assistants()")).scalars())


def offered(p: Personal) -> list[PluginTool]:
    """Werkzeuge, die der Zugang gerade benutzen darf"""
    if "read" not in p.rights:
        return []
    with tx(p.member_id) as conn:
        if not club_config.modules(club_config.load(conn))["integrations"]:
            return []
        on = _on(conn)
        return [PluginTool(x, t) for x in registry.load_all(conn)
                if x.id in on and x.manifest.tools and registry.may_use(conn, x, p.member_id) for t in x.manifest.tools]


def find(p: Personal, name: str) -> PluginTool | None:
    if not name.startswith(PREFIX):
        return None
    return next((t for t in offered(p) if t.name == name), None)


def run(p: Personal, t: PluginTool, data: ReadIn) -> ReadOut:
    c = t.plugin.manifest.collections[t.tool.collection]
    who = PluginUser(t.plugin, p.member_id, "app")
    with tx(p.member_id) as conn:
        conn.execute(text("SELECT set_config('app.plugin_id', :p, true)"), {"p": str(t.plugin.id)})
        records._as_app(conn)
        shared = "viewers" in c.read and c.owner != "member"
        owner = None
        if data.owner_id is not None:
            if c.owner in ("club", "member"):
                raise Problem(422, "invalid_owner", "Dieser Besitzer ist unbekannt oder hier nicht erlaubt")
            owner = records.Owner(c.owner, data.owner_id)
        rows, nxt = records.list_records(conn, who, t.tool.collection, owner=owner, mine=not shared,
                                         cursor=data.cursor, limit=data.limit)
        out = records.outgoing(conn, who, rows, "subject")
    wanted = t.tool.fields or list(c.schema_.get("properties", {}))
    return ReadOut(entries=[Entry(
        id=r.id, owner_type=r.owner.type, owner_id=None if r.owner.type == "member" else r.owner.id,
        mine=r.author == p.member_id, created_at=r.created_at, updated_at=r.updated_at,
        content={f: o["data"][f] for f in wanted if f in o["data"]}) for r, o in zip(rows, out, strict=True)], next=nxt)
