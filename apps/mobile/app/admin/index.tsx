/**
 * Verwaltung (SPEC.md § 3.14, SPEC-plattform § 4.2/4.3): Übersicht für Vereins-Admins. Einstellungen des Vereins sind
 * Daten, keine Programmversion: Was hier steht, gilt sofort auf allen Geräten.
 */
import { type SourceState, sourceStatus } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { useAllTerms, useModule } from '../../src/club-config';
import { useSession } from '../../src/session';
import { AdminPage, SingleAdminWarning } from '../../src/ui/admin';
import { CalendarDays, Contact, FileText, Flag, History, MapPin, Plug, Search, Settings, Trash2, Users, Wrench } from '../../src/ui/icons';
import { Group, ListRow, Section } from '../../src/ui/kit';

export default function AdminHome() {
  const terms = useAllTerms();
  const integrations = useModule('integrations');
  const gcal = useModule('gcal');
  const go = (path: string) => () => router.push(path as never);
  const { auth } = useSession();
  // Zahl der Vereins-Admins und Stand der Mitgliederquelle nur online; bei jedem Öffnen neu, damit Änderungen auf den
  // Unterseiten sofort wirken
  const [activeAdmins, setActiveAdmins] = useState<number | null>(null);
  const [source, setSource] = useState<SourceState | null>(null);
  const [openDeletions, setOpenDeletions] = useState<number | null>(null);
  useFocusEffect(
    useCallback(() => {
      void auth
        .apiGet<{ active_admins: number }>('/api/v1/admin/members?limit=1')
        .then((r) => setActiveAdmins(r.active_admins))
        .catch(() => undefined);
      void auth
        .apiGet<SourceState>('/api/v1/admin/member-source')
        .then(setSource)
        .catch(() => undefined);
      void auth
        .apiGet<{ requests: unknown[] }>('/api/v1/admin/deletion-requests?status=open')
        .then((r) => setOpenDeletions(r.requests.length))
        .catch(() => undefined);
    }, [auth]),
  );
  return (
    <AdminPage testID="admin-home" title="Verwaltung" subtitle="Nur für Vereins-Admins. Änderungen gelten sofort auf allen Geräten.">
      <SingleAdminWarning activeAdmins={activeAdmins} />
      <Section title="Verein einstellen">
        <Group>
          <ListRow testID="admin-verein" icon={Settings} title="Name, Farben, Logo und Begriffe" subtitle="z. B. „Team“ statt „Gruppe“" onPress={go('/admin/verein')} />
          <ListRow testID="admin-module" icon={Settings} title="Module" subtitle="Funktionen ein- und ausschalten, z. B. Mitfahrten oder Umfragen" onPress={go('/admin/module')} />
          <ListRow testID="admin-inhalte" icon={FileText} title="Info-Seiten und Links" subtitle="Seiten und Links im Profil und in der Seitenleiste" onPress={go('/admin/inhalte')} />
          <ListRow testID="admin-standards" icon={CalendarDays} title="Standardwerte" subtitle={`Für neue ${terms.event.other} und für Benachrichtigungen`} onPress={go('/admin/standards')} />
          <ListRow testID="admin-profil" icon={Contact} title="Profil und Sportarten" subtitle="Angebotene Profilfelder und die Auswahl der Sportarten" onPress={go('/admin/profil')} />
        </Group>
      </Section>
      <Section title="Verwalten">
        <Group>
          <ListRow testID="admin-mitglieder" icon={Users} title={terms.member.other} subtitle="Suche, Rollen, Vereins-Admin, Sitzungen, Sperre" onPress={go('/admin/mitglieder')} />
          <ListRow testID="admin-struktur" icon={Users} title={`${terms.department.other}, Rollen und ${terms.group.other}`} subtitle="Benennen, sortieren, zuordnen" onPress={go('/admin/struktur')} />
          <ListRow testID="admin-orte" icon={MapPin} title="Orte" subtitle={`Vereinsorte für ${terms.event.other} und Fahrten`} onPress={go('/admin/orte')} />
          <ListRow testID="admin-suche" icon={Search} title="Suche" subtitle="Synonyme und Neuindizierung" onPress={go('/admin/suche')} />
          <ListRow testID="admin-wartung" icon={Wrench} title="Wartung und Hinweise" subtitle="Wartungsfenster und Systemhinweise für alle" onPress={go('/admin/wartung')} />
          <ListRow testID="admin-meldungen" icon={Flag} title="Meldungen und Verhaltensregeln" subtitle="Gemeldete Inhalte prüfen, Regeln pflegen" onPress={go('/admin/meldungen')} />
          <ListRow
            testID="admin-deletions"
            icon={Trash2}
            title="Löschanfragen"
            subtitle={openDeletions ? `${openDeletions} offen` : 'Wünsche, Konto und Daten zu löschen'}
            onPress={go('/admin/loeschanfragen')}
          />
          <ListRow testID="admin-audit" icon={History} title="Protokoll" subtitle="Wer hat wann was geändert (2 Jahre)" onPress={go('/admin/protokoll')} />
          {integrations ? (
            <ListRow testID="admin-integrations" icon={Plug} title="Integrationen" subtitle="Dienstkonten, Tokens und Webhooks für externe Werkzeuge" onPress={go('/admin/integrationen')} />
          ) : null}
          {gcal ? (
            <ListRow testID="admin-gcal" icon={CalendarDays} title="Google-Kalender" subtitle={`${terms.event.other} in die Google-Kalender des Vereins übertragen`} onPress={go('/admin/google-kalender')} />
          ) : null}
        </Group>
      </Section>
      <Section title="Mitgliederquelle">
        <Group>
          <ListRow
            testID="admin-source"
            icon={Users}
            title="Mitgliederquelle"
            subtitle={source ? sourceStatus(source) : 'Abgleich mit easyVerein oder CSV, Probelauf, Bericht und Konflikte'}
            onPress={go('/admin/mitgliederquelle')}
          />
        </Group>
      </Section>
    </AdminPage>
  );
}
