"""Rechte der Plugins und Dienstkonten als eine Tabelle (Entwurf Plugin-System § 6 und 8).

Wer ein Recht prüft, anzeigt oder dokumentiert, liest es hier. Die Rechte der bisherigen Integrations-API stehen
unverändert darin (`integrations.FIXED_SCOPES`, `ext:write:<namespace>`). Kein Recht öffnet private Gruppen oder
private Termine. Texte tragen Platzhalter für den Gruppenbegriff des Vereins (`terms.fmt`).

`requires` nennt andere Rechte, ohne die dieses wirkungslos ist; `identity` heißt: nur mit `"identity": "required"`;
`service`: nur ein Dienst kann es nutzen, die Brücke bietet nichts dazu; `module`: Modul, das an sein muss; `groups`:
Der Admin gibt bei der Installation Gruppen frei, ohne Freigabe geht nichts; `excludes`: Rechte, die kein Plugin
zusammen mit diesem bekommt, auch nicht über `optional_scopes`."""

import re
from dataclasses import dataclass
from typing import Literal

Kind = Literal["read", "write", "act", "identity", "stats"]


@dataclass(frozen=True)
class Label:
    de: str
    en: str


@dataclass(frozen=True)
class Scope:
    key: str
    kind: Kind
    label: Label  # Klartext bei der Installation
    allows: Label  # was es genau öffnet und was nicht
    requires: tuple[str, ...] = ()
    excludes: tuple[str, ...] = ()
    identity: bool = False
    service: bool = False
    module: str | None = None
    groups: bool = False
    warning: Label | None = None  # zusätzlicher Hinweis bei der Installation
    in_manifest: bool = True


# Commands, die ein Plugin im Namen einer Person ausführen darf (§ 6.2), mit dem Text des Rechts. Positivliste: Neues
# kommt nur nach einer eigenen Vorprüfung auf private Ziele dazu. Spiegel: ACT_COMMANDS in packages/plugin-sdk
_ACT: dict[str, tuple[Label, str | None]] = {
    "commitment.set": (Label("Im Namen der Person zu- oder absagen", "Respond to events on a person's behalf"), None),
    "event.create": (Label("Im Namen der Person Termine anlegen", "Create events on a person's behalf"), None),
    "event.update": (Label("Im Namen der Person Termine ändern", "Change events on a person's behalf"), None),
    "occurrence.update": (
        Label("Im Namen der Person Einzeltermine ändern", "Change single dates on a person's behalf"), None),
    "occurrence.cancel": (
        Label("Im Namen der Person Einzeltermine absagen", "Cancel single dates on a person's behalf"), None),
    "occurrence.set_responsibles": (
        Label("Im Namen der Person Verantwortliche festlegen", "Set responsible people on a person's behalf"), None),
    "news.create": (Label("Im Namen der Person Neuigkeiten anlegen", "Create news posts on a person's behalf"), "news"),
    "news.publish": (
        Label("Im Namen der Person Neuigkeiten veröffentlichen", "Publish news posts on a person's behalf"), "news"),
}
ACT_COMMANDS: tuple[str, ...] = tuple(_ACT)
_ACT_ALLOWS = Label(
    "Nur mit Zustimmung der Person und nur, was sie selbst darf. Im Vordergrund bestätigt sie jeden Vorgang.",
    "Only with the person's consent and only what they may do themselves. In the foreground they confirm every action.")

_TABLE = (
    Scope("events:read", "read",
          Label("Termine lesen", "Read events"),
          Label("Termine an den Verein und an nicht private {other} mit Zusagezahlen und Absagegrund, dazu Ereignisse "
                "zu Terminen und Zusagen. Verantwortliche nur zusammen mit „Mitglieder lesen“.",
                "Events for the club and for non-private {other} with response counts and cancellation reason, plus "
                "webhooks about events and responses. Responsible people only together with “Read members”.")),
    # Seiten sehen sonst nur, was auch die Person sieht; Dienste lesen mit events:read ohnehin alle diese Termine
    Scope("events:read:club", "read",
          Label("Termine des ganzen Vereins zeigen", "Show events of the whole club"),
          Label("Wer das Plugin nutzen darf, sieht darin auch Termine nicht privater {other}, zu denen die Person "
                "nicht gehört. Gilt nur, solange das Plugin nicht für alle freigegeben ist.",
                "People who may use the plugin also see events of non-private {other} they do not belong to. Only "
                "works while the plugin is not open to everyone."),
          requires=("events:read",)),
    # Vorschlag nach der Freigabe des Entwurfs (Schnittstellen § 8.1): Anfangsstand für Dienste, die je Person handeln
    Scope("commitments:read", "read",
          Label("Lesen, wer zu- oder abgesagt hat", "Read who responded to events"),
          Label("Aktueller Stand je Person und Termin mit einer Kennung je Plugin statt des Namens, nur für Mitglieder "
                "freigegebener {other}, die dem Plugin eine dauerhafte Nutzung erlaubt haben. Ohne private "
                "Termine und ohne Termine, deren Teilnehmerliste nur Verantwortliche sehen.",
                "Current response per person and event with an ID per plugin instead of the name, only for members of "
                "the {other} you allow who agreed to ongoing use by the plugin. Without private events "
                "and events whose participant list only the responsible people can see."),
          requires=("events:read",), identity=True, service=True, groups=True,
          warning=Label("Zusammen mit „Mitglieder lesen“ oder „Den Namen der Person erfahren“ weiß das Plugin, wer "
                        "wann wo ist.",
                        "Together with “Read members” or “Know the person's name” the plugin knows who is where and "
                        "when.")),
    Scope("attendance:read", "read",
          Label("Lesen, wer beim Termin war", "Read who attended events"),
          Label("Eingetragene Anwesenheit je Person und Termin mit einer Kennung je Plugin statt des Namens, nur für "
                "Mitglieder freigegebener {other}, die genau dem zugestimmt haben. Ohne private Termine und ohne "
                "Termine, deren Teilnehmerliste nur Verantwortliche sehen.",
                "Recorded attendance per person and event with an ID per plugin instead of the name, only for members "
                "of the {other} you allow who agreed to exactly this. Without private events and events whose "
                "participant list only the responsible people can see."),
          requires=("events:read",), identity=True, service=True, groups=True, module="attendance",
          warning=Label("Anwesenheit sehen in der App nur die Person selbst, Verantwortliche und Vereins-Admins. Mit "
                        "diesem Recht verlässt sie clubforge.",
                        "In the app, only the person, the responsible people and club admins see attendance. With this "
                        "permission it leaves clubforge.")),
    Scope("members:read", "read",
          Label("Mitglieder lesen", "Read members"),
          Label("Das Plugin kann die Namen aus dem Mitgliederverzeichnis lesen, dazu Felder mit Freigabe „alle "
                "Mitglieder“ und die Mitglieds-ID, ohne App-gesperrte Personen.",
                "The plugin can read the names in the member directory, plus fields shared with all members and the "
                "member ID, without people blocked from the app.")),
    Scope("members:external_id", "read",
          Label("Kennung aus der Mitgliederverwaltung lesen", "Read the ID from the member administration"),
          Label("Die ID der Person in der Mitgliederquelle, um sie dort eindeutig zuzuordnen.",
                "The person's ID in the member source, to match them there."),
          identity=True),
    Scope("members:checks", "read",
          Label("Bedingungen zu Alter und Geschlecht prüfen", "Check conditions on age and gender"),
          Label("Das Plugin fragt je Person, ob sie eine feste Bedingung aus seinem Manifest erfüllt, etwa für eine "
                "Frauen- oder Mastersliga. Antwort ist ja, nein oder unbekannt, nur für Personen, die zugestimmt "
                "haben. Geburtsdatum und Geschlecht selbst bekommt es nicht; ein Ja kann sie trotzdem verraten.",
                "The plugin asks per person whether they meet a fixed condition from its manifest, for example for a "
                "women's or masters league. The answer is yes, no or unknown, only for people who agreed. It never "
                "gets the date of birth or gender itself; a yes can still reveal them."),
          identity=True),
    Scope("groups:read", "read",
          Label("{other} lesen", "Read {other}"),
          Label("Namen und IDs der nicht privaten {other}. Zusammen mit „Mitglieder lesen“ auch, wer dazugehört.",
                "Names and IDs of the non-private {other}. Together with “Read members” also who belongs to "
                "them.")),
    Scope("news:read", "read",
          Label("Ereignisse zu Neuigkeiten empfangen", "Receive news events"),
          Label("Meldung, dass eine Neuigkeit veröffentlicht wurde, ohne deren Text.",
                "A notice that a news post was published, without its text."),
          service=True, module="news"),
    Scope("news:read:text", "read",
          Label("Neuigkeiten lesen", "Read news posts"),
          Label("Veröffentlichte Neuigkeiten an den Verein und an nicht private {other} mit Titel und Text, ohne die "
                "verfassende Person, Anhänge und Kommentare.",
                "Published news posts for the club and for non-private {other} with title and text, without the "
                "author, attachments and comments."),
          service=True, module="news"),
    Scope("notify:send", "write",
          Label("Benachrichtigungen an den Verein oder an {other} senden", "Notify the club or {other}"),
          Label("Glocke und Push mit dem Namen des Plugins; höchstens 6 je Stunde, an den ganzen Verein 2 je Tag.",
                "In-app notice and push under the plugin's name; at most 6 per hour, 2 per day to the whole club."),
          service=True),
    Scope("notify:member", "write",
          Label("Einzelne Personen benachrichtigen", "Notify individual people"),
          Label("Glocke und Push an Personen, die dem Plugin zugestimmt haben, oder an die Person, die es gerade "
                "benutzt; eigenes Kontingent, je Person abschaltbar.",
                "In-app notice and push to people who agreed to the plugin, or to the person using it; separate "
                "quota, can be turned off per person."),
          identity=True),
    # Eigenes Recht statt eines Teils von notify:member: Auch ein Plugin ohne Identität darf es, weil es nur die Rolle
    # nennt und nie erfährt, wer dahintersteht
    Scope("notify:roles", "write",
          Label("Rollen des Plugins benachrichtigen", "Notify the plugin's roles"),
          Label("Glocke und Push an alle mit einer Rolle, die der Admin zugeordnet hat. Das Plugin erfährt nicht, wer "
                "das ist; eigenes Kontingent, je Person abschaltbar.",
                "In-app notice and push to everyone with a role the admin assigned. The plugin does not learn who they "
                "are; separate quota, can be turned off per person.")),
    Scope("documents:write", "write",
          Label("Dokumente ablegen", "File documents"),
          Label("Übergibt Pläne und Listen, clubforge macht daraus PDFs. Sie lassen sich in der App öffnen und kommen "
                "in den Ordner, den ein Vereins-Admin unter „Google Drive“ wählt. Das Plugin sieht nur den Link und "
                "wer den Ordner öffnen kann, nie den Zugang zu Google.",
                "Hands over plans and lists that clubforge turns into PDFs. They can be opened in the app and go to "
                "the folder a club admin chooses under “Google Drive”. The plugin only sees the link and who can open "
                "the folder, never the access to Google."),
          identity=True,
          warning=Label("Namen aus den Plänen liegen dann auch in diesem Ordner. Wer ihn öffnen kann, sieht sie.",
                        "Names in the plans are then also in that folder. Anyone who can open it sees them.")),
    Scope("events:write", "write",
          Label("Eigene Termine anlegen und ändern", "Create and change its own events"),
          Label("Unter dem Namen des Plugins, nur in freigegebenen {other} und nur selbst angelegte Termine. Was "
                "jemand von Hand ändert, bleibt. Es kann Personen als Verantwortliche eintragen, die ihm ihre "
                "Kennung gegeben haben: Sie dürfen den Termin bearbeiten und sehen, wer teilnimmt.",
                "Under the plugin's name, only in the {other} you allow and only events it created itself. Changes "
                "made by hand stay. It can make people responsible who shared their ID with it: they may edit "
                "the event and see who takes part."),
          service=True, groups=True),
    Scope("events:write:club", "write",
          Label("Eigene Termine für den ganzen Verein", "Its own events for the whole club"),
          Label("Auch Termine an alle Mitglieder statt nur an freigegebene {other}.",
                "Also events for all members instead of only the {other} you allow."),
          requires=("events:write",), service=True),
    Scope("news:write", "write",
          Label("Eigene Neuigkeiten veröffentlichen", "Publish its own news posts"),
          Label("Unter dem Namen des Plugins, nur in freigegebenen {other}.",
                "Under the plugin's name, only in the {other} you allow."),
          service=True, groups=True, module="news"),
    Scope("chat:write", "write",
          Label("In Kanälen schreiben", "Write in channels"),
          Label("Unter dem Namen des Plugins, nur in Kanälen freigegebener {other}, nie in Direktnachrichten.",
                "Under the plugin's name, only in channels of the {other} you allow, never in direct messages."),
          service=True, groups=True),
    Scope("chat:mentions", "read",
          Label("Nachrichten lesen, die das Plugin ansprechen", "Read messages that mention the plugin"),
          Label("Nur Nachrichten mit @Name oder Antworten auf das Plugin, nicht den übrigen Verlauf.",
                "Only messages with @name or replies to the plugin, not the rest of the conversation."),
          requires=("chat:write",), service=True, groups=True),
    Scope("members:sync", "write",
          Label("Mitgliederliste liefern", "Provide the member list"),
          Label("Name, Status, Mailadressen und Abteilungen aller Mitglieder aus einer anderen Vereinsverwaltung. "
                "Wirkt erst, wenn ihr das Plugin unter Mitgliederquelle auswählt; gelesen wird damit nichts.",
                "Name, status, email addresses and departments of all members from another membership system. Only "
                "takes effect once you choose the plugin as the member source; it cannot read anything."),
          service=True,
          warning=Label("Wer die Liste liefert, bestimmt, wer Mitglied ist und mit welchen Adressen man sich anmelden "
                        "kann, auch bei Vereins-Admins.",
                        "Whoever provides the list decides who is a member and which addresses can sign in, including "
                        "those of club admins.")),
    Scope("identity:name", "identity",
          Label("Den Namen der Person erfahren", "Know the person's name"),
          Label("Der Anzeigename der Person, die das Plugin öffnet.",
                "The display name of the person who opens the plugin."), identity=True),
    Scope("identity:roles", "identity",
          Label("Rollen und {other} der Person erfahren", "Know the person's roles and {other}"),
          Label("Rollen, die der Admin im Plugin zugeordnet hat, und die nicht privaten {other} der Person.",
                "Roles the admin assigned in the plugin, and the person's non-private {other}."), identity=True),
    Scope("stats:read", "stats",
          Label("Zusammengefasste Statistik lesen", "Read aggregated statistics"),
          Label("Zählungen je Terminserie und Zeitraum; Werte aus weniger als fünf Personen fehlen. Keine Namen.",
                "Counts per event series and period; values from fewer than five people are left out. No names.")),
    Scope("stats:pseudonymous", "stats",
          Label("Einzelne Zu- und Absagen ohne Namen lesen", "Read individual responses without names"),
          Label("Zeitpunkt und Art jeder Zu- und Absage mit einer eigenen Kennung nur für die Statistik statt des "
                "Namens. Ohne Termine, deren Teilnehmerliste nur Verantwortliche sehen.",
                "Time and kind of every response with a separate ID used only for statistics instead of the name. "
                "Without events whose participant list only the responsible people can see."),
          # Beide nennen Termin, Status und Zeitpunkt derselben Zusage: Darüber ließe sich jede Kennung zuordnen
          excludes=("commitments:read", "attendance:read", "act:commitment.set"),
          warning=Label("Personen in kleinen {other} bleiben an ihrem Verhalten erkennbar. Bekommt ein zweites Plugin "
                        "desselben Herausgebers Zu- und Absagen je Person, kann er beides zusammenführen und die "
                        "Personen wiedererkennen.",
                        "People in small {other} can still be recognised by their pattern. If a second plugin from the "
                        "same publisher gets responses per person, the publisher can combine both and recognise the "
                        "people.")),
    *(Scope(f"act:{command}", "act", label, _ACT_ALLOWS, identity=True, module=module)
      for command, (label, module) in _ACT.items()),
)
SCOPES: dict[str, Scope] = {s.key: s for s in _TABLE}

# `<namespace>` steht für den eigenen Namespace. Ein Plugin mit Manifest hat das Recht an seinem Namespace von selbst
# und kann es für einen anderen nicht verlangen
EXT_WRITE = Scope(
    "ext:write:<namespace>", "write",
    Label("Eigene Daten und Karten in der App speichern", "Store its own data and cards in the app"),
    Label("Erweiterungsdaten im eigenen Namespace schreiben, lesen und löschen.",
          "Write, read and delete extension data in its own namespace."), in_manifest=False)
_EXT = re.compile(r"ext:write:[a-z][a-z0-9-]{1,39}")


def get(key: str) -> Scope | None:
    """Recht zu einem Schlüssel, auch zu `ext:write:<ns>` mit eingesetztem Namespace."""
    return EXT_WRITE if _EXT.fullmatch(key) else SCOPES.get(key)


# Webhook → Recht, das er verlangt (None: betrifft nur das Plugin selbst). Die ersten müssen `webhooks.CATALOG` gleichen
WEBHOOKS: dict[str, str | None] = {
    "EventCreated": "events:read",
    "EventUpdated": "events:read",
    "EventDeleted": "events:read",
    "OccurrenceChanged": "events:read",
    "OccurrenceRescheduled": "events:read",
    "OccurrenceCancelled": "events:read",
    "OccurrenceUncancelled": "events:read",
    "OccurrenceDeleted": "events:read",
    "CommitmentChanged": "events:read",
    "NewsPublished": "news:read",
    "RudelMemberJoined": "members:read",
    "RudelMemberAdded": "members:read",
    "RudelMemberLeft": "members:read",
    "ExtensionAction": None,
    # neu mit dem Plugin-System (§ 8)
    "ExtensionSubmitted": None,
    "ExtensionDeleted": None,
    "BotMentioned": "chat:mentions",
    "MemberDeactivated": None,
    "MemberAnonymized": None,
    "ConsentRevoked": None,
    "PluginSettingsChanged": None,
    "PluginScheduled": None,
    "PluginUninstalled": None,
}
# Dieselben Ereignisse in Worten für die Freigabe: „Der Dienst erfährt, wenn …“ (Schlüssel wie in `WEBHOOKS`)
EVENTS: dict[str, Label] = {
    "EventCreated": Label("Termin angelegt", "event created"),
    "EventUpdated": Label("Termin geändert", "event changed"),
    "EventDeleted": Label("Termin gelöscht", "event deleted"),
    "OccurrenceChanged": Label("einzelner Termin einer Serie geändert", "single date changed"),
    "OccurrenceRescheduled": Label("einzelner Termin verschoben", "single date moved"),
    "OccurrenceCancelled": Label("einzelner Termin abgesagt", "single date cancelled"),
    "OccurrenceUncancelled": Label("Absage zurückgenommen", "cancellation withdrawn"),
    "OccurrenceDeleted": Label("einzelner Termin gelöscht", "single date deleted"),
    "CommitmentChanged": Label("Zusage oder Absage zu einem Termin", "response to an event"),
    "NewsPublished": Label("Neuigkeit veröffentlicht", "news post published"),
    "RudelMemberJoined": Label("Mitglied {a.dat} beigetreten", "member joined {a.acc}"),
    "RudelMemberAdded": Label("Mitglied zu {a.dat} hinzugefügt", "member added to {a.acc}"),
    "RudelMemberLeft": Label("Mitglied hat {a.acc} verlassen", "member left {a.acc}"),
    "ExtensionAction": Label("Knopf in einer Karte des Plugins gedrückt", "button in a card of the plugin pressed"),
    "ExtensionSubmitted": Label("Eintrag im Plugin angelegt oder geändert", "entry in the plugin added or changed"),
    "ExtensionDeleted": Label("Eintrag im Plugin gelöscht", "entry in the plugin deleted"),
    "BotMentioned": Label("Plugin im Chat erwähnt", "plugin mentioned in a chat"),
    "MemberDeactivated": Label("Mitglied ausgetreten", "member left the club"),
    "MemberAnonymized": Label("Mitglied gelöscht", "member deleted"),
    "ConsentRevoked": Label("Zustimmung zum Plugin entzogen", "consent to the plugin withdrawn"),
    "PluginScheduled": Label("Feste Zeit aus dem Zeitplan des Plugins", "fixed time in the plugin's schedule"),
    "PluginSettingsChanged": Label("Einstellungen des Plugins geändert", "plugin settings changed"),
    "PluginUninstalled": Label("Plugin entfernt", "plugin removed"),
}
# Bekommt jeder Dienst eines Plugins, auch ohne sie zu nennen: Ohne sie bliebe Gelöschtes beim Plugin stehen
ALWAYS_SENT = frozenset({"MemberDeactivated", "MemberAnonymized", "ConsentRevoked", "PluginSettingsChanged",
                         "PluginUninstalled", "ExtensionDeleted"})
# Was ein Dienst noch bekommt, den die aktive Fassung nicht mehr hat, bis nichts mehr aussteht (`jobs.end_hooks`)
LAST_SENT = ALWAYS_SENT - {"PluginSettingsChanged"}
