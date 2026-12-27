"""Name einer gelöschten Person aus Glocke, Zustellaufträgen und Zusammenfassungen anderer entfernen (Anonymisierung).

Die Zeilen tragen nur fertigen Text, keine Person. Mehrteilige Namen („Mia Muster“) werden überall ersetzt. Einteilige
nur dort, wo die App selbst den Namen einer Person einsetzt: Den Anzeigenamen wählt jede Person frei, „Training“ oder
„Mai“ träfe sonst Titel und Texte anderer („Neues Training: Kraulen“, „3. Mai“).
"""

import json
import re
from uuid import UUID

from sqlalchemy import Connection, text

from .i18n import template

ANON_NAME = "Ehemaliges Mitglied"

# Regel → Spalte → (Vorlage, Platzhalter mit dem Namen einer Person). `test_every_template_with_a_name_is_known` meldet
# neue Vorlagen mit {author}, {driver} oder {who}; {name} steht auch für Gruppen und Integrationen.
SLOTS: dict[str, dict[str, list[tuple[str, str]]]] = {
    "mention": {"title": [("notify.mentioned", "author"), ("notify.replied", "author")],
                "bundle_title": [("notify.bundle_dm", "author")]},
    "direct_message": {"title": [("notify.dm", "author"), ("notify.dm_in", "author")],
                       "bundle_title": [("notify.bundle_dm", "author")]},
    "chat_message": {"title": [("notify.chat_in", "author")]},
    "poll_new": {"title": [("notify.poll_started", "author")]},
    "reaction": {"title": [("notify.reacted", "name"), ("notify.reacted_two", "a"), ("notify.reacted_two", "b"),
                           ("notify.reacted_more", "name")]},
    "late_decline": {"title": [("notify.late_decline", "name"), ("notify.late_decline_two", "a"),
                               ("notify.late_decline_two", "b"), ("notify.late_decline_more", "name")]},
    "carpool_new": {"body": [("notify.ride_new_body", "driver")]},
    "carpool_joined": {"title": [("notify.ride_joined", "who"), ("notify.ride_left", "who")]},
    "carpool_changed": {"body": [("notify.ride_changed_body", "driver")]},
    "carpool_cancelled": {"body": [("notify.ride_removed_body", "driver"), ("notify.ride_cancelled_body", "driver")]},
    "rudel_join_request": {"body": [("notify.join_request_body", "who")]},
    "news_new": {"body": [("notify.news_snippet", "author"), ("notify.news_by", "author")]},
    "image_pending": {"body": [("notify.image_pending_by", "author")]},
    "deletion_request": {"body": [("notify.deletion_body", "name")]},
}
# Zusammenfassung (digest.collect): Felder, die nur den Namen enthalten, und der Titel ungelesener Direktnachrichten
DIGEST_FIELDS = ("author", "driver")
DIGEST_TITLE = [("digest.dm", "author"), ("digest.dm_subject", "author")]


def _slot(key: str, var: str, locale: str, name: str) -> re.Pattern[str]:
    """Vorlage als Muster, vom Anfang an. Dahinter darf noch etwas stehen (Grund einer Absage), außer der Name schließt
    die Vorlage ab: „Neue Nachricht von Mai“ ist nicht „Neue Nachricht von Mai Muster“."""
    before, after = template(locale, key).split("{" + var + "}")
    gap = [".*?".join(re.escape(x) for x in re.split(r"\{\w+\}", part)) for part in (before, after)]
    return re.compile(f"({gap[0]}){re.escape(name)}(?={gap[1] or '$'})", re.DOTALL)


def _in_slots(value: str | None, slots: list[tuple[str, str]], names: set[str]) -> str | None:
    if value is None:
        return None
    for name in names:
        for key, var in slots:
            for locale in ("de", "en"):
                if found := _slot(key, var, locale, name).match(value):
                    value = found[1] + ANON_NAME + value[found.end():]
    return value


def _digest_slots(data: dict, names: set[str]) -> dict:
    for items in data.get("sections", {}).values():
        for item in items:
            for f in DIGEST_FIELDS:
                if item.get(f) in names:
                    item[f] = ANON_NAME
    for item in data.get("sections", {}).get("unread", []):
        if item.get("url", "").startswith("/chats/"):
            item["title"] = _in_slots(item.get("title"), DIGEST_TITLE, names)
    return data


def forget_name(conn: Connection, member_id: UUID, names: set[str]) -> int:
    """Längere Namen anderer Mitglieder, die einen mehrteiligen enthalten („Mia Muster“ in „Mia Muster-Beispiel“),
    bleiben, ebenso Meldungen über Nachrichten einer anderen Person gleichen Namens. Sonst gewinnt bei Namensgleichheit
    das Löschen."""
    names = {n.strip() for n in names if n and n.strip()}
    if not names:
        return 0
    single = {n for n in names if len(n.split()) == 1}
    full = names - single
    others = {n for r in conn.execute(text("SELECT display_name, first_name, last_name FROM member WHERE id <> :m"),
                                      {"m": member_id}) for n in (r.display_name, f"{r.first_name} {r.last_name}")
              if n and n not in full and any(x in n for x in full)}
    pattern = re.compile(r"(?<!\w)(?:" + "|".join(re.escape(n) for n in sorted(full | others, key=len, reverse=True))
                         + r")(?!\w)") if full else None

    def clean(v):
        if isinstance(v, str):
            return pattern.sub(lambda x: ANON_NAME if x[0] in full else x[0], v) if pattern else v
        if isinstance(v, dict):
            return {k: clean(x) for k, x in v.items()}
        return [clean(x) for x in v] if isinstance(v, list) else v

    n = 0
    for table, rule, cols in (("notification", "type", ("title", "body")),
                              ("notification_delivery", "rule_key", ("title", "body", "bundle_title"))):
        # die Zusammenfassung ist JSON, dort können Umlaute maskiert sein: immer ansehen
        rows = conn.execute(text(f"""SELECT id, {rule} AS rule, {", ".join(cols)} FROM {table}
                                     WHERE member_id <> :m AND ({rule} = 'digest' AND body IS NOT NULL OR EXISTS (
                                       SELECT 1 FROM unnest(CAST(:n AS text[])) x
                                       WHERE position(x IN concat_ws(' ', {", ".join(cols)})) > 0))
                                     AND NOT EXISTS (
                                       SELECT 1 FROM message s JOIN member o ON o.id = s.author_id
                                       WHERE s.id = {table}.message_id AND o.id <> :m
                                         AND o.display_name = ANY(CAST(:n AS text[])))"""),
                            {"m": member_id, "n": list(names)}).all()
        for r in rows:
            old = {c: getattr(r, c) for c in cols}
            slots = SLOTS.get(r.rule, {})
            new = {c: _in_slots(clean(v), slots.get(c, []), single) for c, v in old.items()}
            if r.rule == "digest" and r.body:
                data = _digest_slots(clean(json.loads(r.body)), single)
                new["body"] = json.dumps(data, ensure_ascii=False) if data != json.loads(r.body) else r.body
            if new != old:
                conn.execute(text(f"UPDATE {table} SET {', '.join(f'{c} = :{c}' for c in cols)}, updated_at = now() "
                                  "WHERE id = :id"), {**new, "id": r.id})
                n += 1
    return n
