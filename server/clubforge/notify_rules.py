"""Die Regel-Matrix aus SPEC.md § 5 als Daten (SPEC-v2 § 4: tabellengesteuert, Kanäle als Adapter).

Eine Zeile je Ereignistyp der Matrix: auslösende Ereignisse der Outbox, Empfänger-Funktion, Standardkanäle (P, M, G,
D als Kennzeichen), Bedingungen und Verzögerung. Priorität und Texte setzt die Empfänger-Funktion, weil sie vom
konkreten Termin abhängen (hoch bei Absage < 12 h). Zeilen ohne `recipients` sind vorbereitet für Funktionen, die es
noch nicht gibt; der Verteiler ignoriert sie, die Einstellungen kennen ihre Schlüssel schon.

Die Anzeige in der App (`packages/core/src/notification-matrix.ts`) spiegelt Schlüssel, Beschriftung und Standardwerte;
beide Seiten gemeinsam ändern.
"""

from datetime import timedelta

from . import notify_recipients as r
from .notify_model import MAIL_SOON_WITHIN, SEEN_GRACE, UNREAD_MAIL_AFTER, Rule, starts_within

RULES: list[Rule] = [
    # ---- Termine
    Rule("event_created", "{event.new} {in}", "{event.other}", ("EventCreated",), bell=True, digest=True,
         recipients=r.event_created),
    Rule("series_new_occurrence", "{event.new} in einer Serie, die ich verfolge", "{event.other}",
         ("OccurrencesAdded",), push=True, bell=True, recipients=r.series_new_occurrence),
    Rule("occurrence_changed", "{event.one} geändert (Zeit oder Ort)", "{event.other}",
         ("OccurrenceChanged", "OccurrenceRescheduled", "EventLocationChanged"), push=True,
         mail=True, bell=True,
         mail_when=starts_within(MAIL_SOON_WITHIN),
         hint="Mail nur, wenn {event.the.nom} in weniger als 48 Stunden beginnt", recipients=r.occurrence_changed),
    Rule("occurrence_cancelled", "{event.one} abgesagt", "{event.other}", ("OccurrenceCancelled",), push=True,
         mail=True, bell=True, hint="Priorität hoch, wenn {event.the.nom} in weniger als 12 Stunden beginnt",
         recipients=r.occurrence_cancelled),
    Rule("occurrence_uncancelled", "Absage zurückgenommen", "{event.other}", ("OccurrenceUncancelled",), push=True,
         bell=True, recipients=r.occurrence_uncancelled),
    Rule("waitlist_promoted", "Nachgerückt von der Warteliste", "Zusagen", ("WaitlistPromoted",), push=True,
         mail=True, bell=True, hint="Kommt auch in der Ruhezeit", recipients=r.waitlist_promoted),
    Rule("commitment_set_for_me", "Zusage für mich gesetzt (durch andere)", "Zusagen", ("CommitmentChanged",),
         push=True, bell=True, recipients=r.commitment_set_for_me),
    # Eigene Zusage abgelehnt oder auf die Warteliste (Issue #7): an die handelnde Person selbst; Push und Mail erst
    # nach SEEN_GRACE und nur, wenn das Gerät den Hinweis nicht als gesehen gemeldet hat. Ruhezeit wie bei Absagen.
    Rule("commitment_rejected", "Zusage hat nicht geklappt (voll, Frist abgelaufen oder Warteliste)", "Zusagen",
         ("CommitmentRejected",), push=True, mail=True, bell=True, to_actor=True,
         push_delay=SEEN_GRACE, mail_delay=SEEN_GRACE, mail_when=starts_within(MAIL_SOON_WITHIN),
         hint="Push nur, wenn du den Hinweis in der App nicht gesehen hast; Mail nur, wenn {event.the.nom} in "
              "weniger als 48 Stunden beginnt", recipients=r.commitment_rejected),
    Rule("responsible_assigned", "Als Verantwortliche:r eingetragen", "{event.other}",
         ("ResponsibleAssigned", "ResponsiblesBundled"),
         push=True, mail=True, bell=True, recipients=r.responsible_assigned),
    # Erinnerungen (F-NOT-05) legt der periodische Job an (notify.create_reminders), nicht ein Ereignis
    Rule("reminder", "Erinnerung vor {event.the.dat}", "Zusagen", push=True),
    Rule("min_participants", "Mindestteilnehmer nicht erreicht (24 h vorher)", "Verantwortliche", push=True,
         bell=True),
    # Meldet der periodische Job, sobald sich nichts mehr ändert (late_decline.py)
    Rule("late_decline", "Absage in den letzten 24 Stunden vor Beginn", "Verantwortliche", push=True, bell=True,
         hint="Mehrere Absagen zu {event.a.dat} werden gebündelt"),
    Rule("commitment_removed", "Zusage entfernt ({member.one} ausgetreten)", "Verantwortliche", ("CommitmentChanged",),
         push=True, bell=True, recipients=r.commitment_removed),
    # Legt der stündliche Lauf an (plugins/linked.py)
    Rule("helpers_missing", "Für {event.a.acc} im Helferplan fehlt noch jemand", "{event.other}",
         ("PluginLinkReminder",), push=True, mail=True, bell=True, recipients=r.helpers_missing),
    # Strecken (F-EVT-11): Push nur, wenn der Termin in weniger als 24 Stunden beginnt
    Rule("track_changed", "Strecke an {event.a.dat} hinzugefügt oder geändert", "{event.other}",
         ("RouteAdded", "RouteChanged"),
         push=True, bell=True, push_when=starts_within(timedelta(hours=24)),
         hint="Push nur, wenn {event.the.nom} in weniger als 24 Stunden beginnt", recipients=r.track_changed),
    # ---- Unterhaltungen
    Rule("chat_message", "Neue Nachricht in abonnierter Unterhaltung", "Unterhaltungen", ("MessagePosted",),
         push=True, digest=True, hint="Mehrere Nachrichten derselben Unterhaltung werden gebündelt",
         recipients=r.chat_message),
    Rule("direct_message", "Neue Direktnachricht", "Unterhaltungen", ("MessagePosted",), push=True, digest=True,
         recipients=r.direct_message),
    Rule("mention", "@Erwähnung / Antwort auf meine Nachricht", "Unterhaltungen", ("MessagePosted",), push=True,
         mail=True, bell=True, digest=True, mail_delay=UNREAD_MAIL_AFTER, only_if_unread=True,
         hint="Mail nur, wenn die Unterhaltung nach 24 Stunden noch ungelesen ist; kommt auch bei „Stumm“",
         recipients=r.mention),
    Rule("reaction", "Reaktion auf meine Nachricht", "Unterhaltungen", ("ReactionAdded",), bell=True,
         hint="Gebündelt: ein Eintrag je Nachricht", recipients=r.reaction),
    # ---- Mitfahrten (F-RIDE)
    Rule("carpool_new", "Neue Mitfahrt, wenn ich dabei bin", "Mitfahrt", ("RideOffered",), bell=True, digest=True,
         recipients=r.carpool_new),
    Rule("carpool_joined", "Jemand fährt bei mir mit / steigt aus", "Mitfahrt",
         ("RidePassengerJoined", "RidePassengerLeft"), push=True, bell=True, recipients=r.carpool_joined),
    Rule("carpool_changed", "Fahrt geändert", "Mitfahrt", ("RideUpdated",), push=True, bell=True,
         recipients=r.carpool_changed),
    Rule("carpool_cancelled", "Fahrt abgesagt / ich wurde entfernt", "Mitfahrt",
         ("RideCancelled", "RidePassengerRemoved"), push=True, mail=True, bell=True,
         hint="Priorität hoch, wenn die Abfahrt in weniger als 12 Stunden ist", recipients=r.carpool_cancelled),
    # ---- Rudel/Gruppen (Begriff des Vereins: Platzhalter, siehe terms.fmt)
    Rule("rudel_join_request", "Beitrittsanfrage (an {compound}-Admins)", "{one}", ("RudelJoinRequested",), push=True,
         bell=True, recipients=r.rudel_join_request),
    Rule("rudel_join_decided", "Beitritt bestätigt, abgelehnt oder {into} geholt", "{one}",
         ("RudelJoinDecided", "RudelMemberAdded"), push=True, bell=True, recipients=r.rudel_join_decided),
    # ---- Verein (F-ADM-10): nur wenn beim Anlegen „alle benachrichtigen“ gewählt ist, sonst nur das Banner
    Rule("maintenance_announced", "Wartung angekündigt", "Verein",
         ("MaintenanceScheduled", "MaintenanceUpdated", "MaintenanceCancelled"), bell=True,
         hint="Nur wenn die Admins beim Anlegen „alle benachrichtigen“ wählen", recipients=r.maintenance_announced),
    Rule("integration_notice", "Hinweis einer Integration", "Verein", ("IntegrationNotice",), push=True, bell=True,
         hint="Absender „Integration …“; nur wenn der Verein eine Integration eingerichtet hat",
         recipients=r.integration_notice),
    Rule("plugin_message", "Nachricht eines Plugins an mich oder meine Rolle", "Verein", ("PluginNotice",), push=True,
         bell=True, to_actor=True, hint="Für ein einzelnes Plugin abschalten: Ich › Plugins",
         recipients=r.plugin_message),
    Rule("plugin_token_expiring", "Zugang eines Plugins läuft ab (Vereins-Admins)", "Verein", ("PluginTokenExpiring",),
         bell=True, recipients=r.plugin_token_expiring),
    Rule("plugin_review", "Fassung eines Plugins wartet auf Freigabe (Vereins-Admins)", "Verein",
         ("PluginReviewWaiting",), push=True, bell=True, recipients=r.plugin_review),
    Rule("config_backup_failing", "Kopie der Einstellungen gelingt nicht (Vereins-Admins)", "Verein",
         ("ConfigBackupFailing",), mail=True, bell=True, recipients=r.config_backup_failing),
    Rule("plugin_submission", "Einsendung aus einem öffentlichen Formular, die ich prüfen soll", "Verein",
         ("PluginSubmitted",), push=True, bell=True,
         hint="Nur die erste, solange keine andere wartet", recipients=r.plugin_submission),
    Rule("service_events_blocked", "Programm hat zu viele Termine geändert (Vereins-Admins)", "Verein",
         ("ServiceEventsBlocked",), push=True, mail=True, bell=True, recipients=r.service_events_blocked),
    # ---- Umfragen (F-POLL); die Erinnerung legt der Worker-Job an (polls.create_poll_reminders)
    Rule("poll_new", "Neue Umfrage in abonnierter Unterhaltung", "Umfragen", ("PollCreated",), push=True, bell=True,
         digest=True, recipients=r.poll_new),
    Rule("poll_reminder", "Umfrage-Erinnerung (24 h vor Frist)", "Umfragen", push=True, bell=True),
    # ---- Moderation (F-CHAT-08); Mails ohne den gemeldeten Inhalt, nur Grund und Bereich
    Rule("report_new", "Neue Meldung", "Moderation", ("ReportCreated",), push=True, mail=True, bell=True,
         recipients=r.report_new),
    Rule("report_escalated", "Meldung seit 24 h offen (Eskalation)", "Moderation", ("ReportEscalated",), push=True,
         mail=True, bell=True, recipients=r.report_escalated),
    Rule("image_pending", "Bild oder Video wartet auf Freigabe", "Moderation", ("ImagePending",), push=True, bell=True,
         hint="Nur wenn der Verein Bilder und Videos erst nach Freigabe zeigt", recipients=r.image_pending),
    Rule("report_result", "Ergebnis meiner Meldung", "Moderation", ("ReportDecided",), bell=True,
         recipients=r.report_result),
    Rule("moderation_action", "Inhalt entfernt, Verwarnung oder Sperre", "Moderation",
         ("ContentModerated", "SanctionImposed"), push=True, mail=True, bell=True, recipients=r.moderation_action),
    # ---- Neuigkeiten (F-NEWS-02): je Neuigkeit genau eine der beiden Regeln (eine Glocke je Ereignis und Person)
    Rule("news_new", "Neue Neuigkeit", "Neuigkeiten", ("NewsPublished",), push=True, bell=True, digest=True,
         recipients=r.news_new),
    Rule("news_important", "Neuigkeit „Wichtig“", "Neuigkeiten", ("NewsPublished",), push=True, mail=True,
         bell=True, mail_forced=True, hint="Die Mail kommt immer, auch wenn Mails abgeschaltet sind",
         recipients=r.news_important),
    Rule("news_not_published", "Geplante Neuigkeit nicht veröffentlicht (Berechtigung fehlt)", "Neuigkeiten",
         ("NewsPublishFailed",), bell=True, recipients=r.news_not_published),
    # ---- Verein: Mitgliederquelle (F-ADM-03/04)
    Rule("sync_conflict", "Abgleich-Konflikt oder -Fehler (Vereins-Admins)", "Verein",
         ("MemberSyncConflict", "MemberSyncFailed"), mail=True, bell=True, recipients=r.sync_conflict),
    # ---- Datenschutz (SPEC.md § 10, SPEC-v2 § 3.7)
    Rule("deletion_request", "Löschanfrage {member.a.gen} (Vereins-Admins)", "Verein", ("DeletionRequested",),
         mail=True, bell=True, recipients=r.deletion_request),
    # Fehler melden (Diagnose § 3.3): Inhalt nur in der Verwaltung, die Glocke nennt Person und Kennung
    Rule("problem_report", "Fehlerbericht {member.a.gen} (Vereins-Admins)", "Verein", ("ProblemReported",),
         bell=True, recipients=r.problem_report),
    Rule("data_export_ready", "Datenexport bereit", "Verein", ("DataExportReady",), bell=True,
         recipients=r.data_export_ready),
    # Persönlicher Key (Entwurf 0.9 § 4): Wer ihn nicht selbst angelegt hat, muss es auf jeden Fall erfahren
    Rule("personal_key_created", "Neuer Schlüssel für den Zugriff durch Programme", "Verein", ("PersonalKeyCreated",),
         mail=True, bell=True, mail_forced=True, to_actor=True,
         hint="Die Mail kommt immer, auch wenn Mails abgeschaltet sind", recipients=r.personal_key_created),
    Rule("identity_changed", "Anmeldeweg verknüpft oder entfernt", "Verein",
         ("IdentityLinked", "IdentityUnlinked", "SecondFactorChanged"),
         mail=True, bell=True, mail_forced=True, to_actor=True,
         hint="Die Mail kommt immer, auch wenn Mails abgeschaltet sind", recipients=r.identity_changed),
    Rule("assistant_connected", "Neuer Assistent oder neue App mit Zugriff", "Verein", ("AssistantConnected",),
         mail=True, bell=True, mail_forced=True, to_actor=True,
         hint="Die Mail kommt immer, auch wenn Mails abgeschaltet sind", recipients=r.assistant_connected),
]

# Vorbereitet, ohne Empfänger-Funktion: die zugehörigen Funktionen gibt es noch nicht.
PLANNED: list[Rule] = [
]

BY_KEY = {rule.key: rule for rule in RULES + PLANNED}
BY_EVENT: dict[str, list[Rule]] = {}
for _rule in RULES:
    for _type in _rule.events:
        BY_EVENT.setdefault(_type, []).append(_rule)
