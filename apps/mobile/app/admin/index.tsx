/**
 * Verwaltung (SPEC.md § 3.14, SPEC-plattform § 4.2/4.3): Übersicht für Vereins-Admins. Einstellungen des Vereins sind
 * Daten, keine Programmversion: Was hier steht, gilt sofort auf allen Geräten.
 */
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { useAllTerms } from '../../src/club-config';
import { useSession } from '../../src/session';
import { AdminPage, Hint, SingleAdminWarning } from '../../src/ui/admin';
import { CalendarDays, Contact, FileText, Flag, History, MapPin, Search, Settings, Users, Wrench } from '../../src/ui/icons';
import { Group, ListRow, Section } from '../../src/ui/kit';

export default function AdminHome() {
  const terms = useAllTerms();
  const go = (path: string) => () => router.push(path as never);
  const { auth } = useSession();
  // Zahl der Vereins-Admins nur online; bei jedem Öffnen neu, damit eine Änderung unter „Mitglieder“ sofort wirkt
  const [activeAdmins, setActiveAdmins] = useState<number | null>(null);
  useFocusEffect(
    useCallback(() => {
      void auth
        .apiGet<{ active_admins: number }>('/api/v1/admin/members?limit=1')
        .then((r) => setActiveAdmins(r.active_admins))
        .catch(() => undefined);
    }, [auth]),
  );
  return (
    <AdminPage testID="admin-home" title="Verwaltung" subtitle="Nur für Vereins-Admins. Änderungen gelten sofort auf allen Geräten.">
      <SingleAdminWarning activeAdmins={activeAdmins} />
      <Section title="Verein einstellen">
        <Group>
          <ListRow testID="admin-verein" icon={Settings} title="Name, Farben, Logo und Begriffe" subtitle={`z. B. „${terms.group.one}“ statt „Gruppe“`} onPress={go('/admin/verein')} />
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
          <ListRow testID="admin-orte" icon={MapPin} title="Orte" subtitle="Vereinsorte für Termine und Fahrten" onPress={go('/admin/orte')} />
          <ListRow testID="admin-suche" icon={Search} title="Suche" subtitle="Synonyme und Neuindizierung" onPress={go('/admin/suche')} />
          <ListRow testID="admin-wartung" icon={Wrench} title="Wartung und Hinweise" subtitle="Wartungsfenster und Systemhinweise für alle" onPress={go('/admin/wartung')} />
          <ListRow testID="admin-meldungen" icon={Flag} title="Meldungen und Verhaltensregeln" subtitle="Gemeldete Inhalte prüfen, Regeln pflegen" onPress={go('/admin/meldungen')} />
          <ListRow testID="admin-audit" icon={History} title="Protokoll" subtitle="Wer hat wann was geändert (2 Jahre)" onPress={go('/admin/protokoll')} />
        </Group>
      </Section>
      <Section title="Mitgliederquelle">
        <Group>
          <ListRow testID="admin-source" title="Mitgliederquelle: nicht eingerichtet" subtitle="Abgleich mit der Mitgliederverwaltung (z. B. easyVerein) kommt als eigene Funktion." />
        </Group>
        <Hint>Bis dahin legt der Betrieb Mitglieder an (deploy/admin.sh); Status und Abteilungen kommen später aus der Quelle.</Hint>
      </Section>
    </AdminPage>
  );
}
