"""Was ein Update eines Plugins ausweitet, und was von den erteilten Rechten wirkt (Entwurf Plugin-System § 3.2 und 14).

Der Admin hat einer bestimmten Fassung zugestimmt. Weitet eine neue irgendetwas aus, bleibt sie auf `review`, nicht nur
bei neuen Rechten: Auch ein größerer Lesekreis oder ein Wechsel von `identity: none` gibt mehr preis. Verglichen wird
immer mit der aktiven Fassung, auch beim Zurückrollen."""

from collections.abc import Collection as Items
from urllib.parse import urlsplit

from .manifest import Collection, Manifest
from .scopes import SCOPES


def _wanted(m: Manifest) -> set[str]:
    return {*m.scopes, *m.optional_scopes}


def _egress(m: Manifest) -> set[str]:
    return set(m.service.egress_hosts) if m.service else set()


def _embedded(m: Manifest) -> dict[str, str | None]:
    return {p.id: urlsplit(p.url).hostname for p in m.pages if p.kind == "external_app"}


def _collection(name: str, old: Collection | None, new: Collection) -> list[str]:
    at = f"collections/{name}"
    if old is None:
        return [at]
    out = [f"{at}/owner"] if new.owner != old.owner else []  # `viewers` und `editors` meinen dann andere Personen
    out += [f"{at}/{part}/{r}" for part, a, b in (("read", old.read, new.read), ("write", old.write, new.write))
            for r in sorted(set(b) - set(a))]
    out += [f"{at}/link"] if new.link is not None and new.link != old.link else []
    return out + ([f"{at}/sync"] if new.sync and not old.sync else [])


def widened(old: Manifest, new: Manifest) -> list[str]:
    """Stellen, an denen `new` mehr darf, mehr Leuten zeigt oder sonst eine Entscheidung braucht; leer heißt: ohne
    Rückfrage aktivierbar."""
    out = ["identity"] if (old.identity, new.identity) == ("none", "required") else []
    if new.private_group != old.private_group:  # welche Gruppe, sagt nur der Admin; ohne sie gilt es für mehr Leute
        out.append("private_group")
    # beide stehen in den Dialogen, denen Mitglieder zustimmen
    out += [k for k in ("name", "publisher") if getattr(new, k) != getattr(old, k)]
    if new.has_package and not old.has_package:  # erstmals ausführbarer Code, und WebRTC umgeht die CSP
        out.append("package")
    # Bisher freiwillig, jetzt Pflicht: Der Admin kann es abgelehnt haben
    scopes = (set(new.scopes) - set(old.scopes)) | (_wanted(new) - _wanted(old))
    out += [f"scopes/{s}" for s in sorted(scopes)]
    out += [f"webhooks/{w}" for w in sorted(set(new.webhooks) - set(old.webhooks))]
    if new.service and (old.service is None or (new.service.mode, new.service.url)
                        != (old.service.mode, old.service.url)):
        out.append("service")
    if old.service and new.service is None:  # keine Ausweitung, aber er behält, was er hat, und erfährt nichts mehr
        out.append("service/removed")
    out += [f"egress_hosts/{h}" for h in sorted(_egress(new) - _egress(old))]
    out += [f"connect_hosts/{h}" for h in sorted(set(new.connect_hosts) - set(old.connect_hosts))]
    hosts = set(_embedded(old).values())
    out += [f"pages/{page}" for page, host in _embedded(new).items() if host not in hosts]
    seen = set(old.stats.visible_to) if old.stats else set()
    out += [f"stats/{r}" for r in sorted(set(new.stats.visible_to if new.stats else []) - seen)]
    shown = {s.key for s in old.settings if s.page}
    out += [f"settings/{s.key}" for s in new.settings if s.page and s.key not in shown]
    tools = {t.id: t for t in old.tools}  # auch eine andere Beschreibung: Der Assistent liest sie
    out += [f"tools/{t.id}" for t in new.tools if tools.get(t.id) != t]
    checks = {c.id: c for c in old.checks}
    out += [f"checks/{c.id}" for c in new.checks if checks.get(c.id) != c]
    for name, c in new.collections.items():
        out += _collection(name, old.collections.get(name), c)
    return out


def conflicts(ever_granted: Items[str], wanted: Items[str]) -> list[str]:
    """Verlangte Rechte, die sich mit einem jemals erteilten ausschließen (`Scope.excludes`, in beide Richtungen). Das
    Manifest prüft nur sich selbst; ein Dienst behält aber, was er mit einer früheren Fassung gelesen hat."""
    def excludes(a: str, b: str) -> bool:
        return a in SCOPES and b in SCOPES[a].excludes

    return sorted(w for w in set(wanted) if any(excludes(w, g) or excludes(g, w) for g in ever_granted))


def effective_scopes(granted: Items[str], active: Manifest) -> frozenset[str]:
    """Erteilt und im aktiven Manifest. Nur das prüft der Server: Nach dem Zurückrollen bliebe sonst ein Recht wirksam,
    das die laufende Fassung nie verlangt hat."""
    return frozenset(granted) & _wanted(active)


def effective_hosts(confirmed: Items[str], active: Manifest) -> frozenset[str]:
    """Bestätigte `connect_hosts`, die das aktive Manifest noch nennt"""
    return frozenset(confirmed) & frozenset(active.connect_hosts)
