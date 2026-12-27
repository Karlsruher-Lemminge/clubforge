/**
 * Verwaltung › Mitgliederquelle (F-ADM-03/04, SPEC.md § 8.2): solange nichts übernommen ist, die Einrichtung in
 * Schritten, danach der Alltag. Nur Vereins-Admins, nur online über REST (der Server prüft das Recht; die Daten gehen
 * nie an Geräte).
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useMemberSource } from '../../src/member-source/actions';
import { SourceEveryday } from '../../src/member-source/everyday';
import { SourceSetup } from '../../src/member-source/setup';
import { AdminPage } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Loading, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function MemberSourceAdmin() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { department: D } = useAllTerms();
  const src = useMemberSource();
  const { state, error, done } = src;
  const [edit, setEdit] = useState(false);
  // Eingerichtet heißt: schon einmal übernommen und nicht mitten in einer Änderung, die noch eine Vorschau braucht
  const ready = !!state && state.kind !== 'none' && !!state.applied_at && (state.kind === 'csv' || state.enabled || state.can_enable);
  // Eine begonnene Einrichtung bleibt offen, bis sie fertig ist: Mit einem früheren Abgleich gilt eine neue Quelle sonst
  // schon nach dem ersten Schritt als eingerichtet
  const [begun, setBegun] = useState(false);
  const loaded = !!state;
  useEffect(() => {
    if (loaded && !ready) setBegun(true);
  }, [loaded, ready]);
  const setup = !!state && (edit || begun || !ready);

  return (
    <AdminPage testID="member-source-admin" title={tr('admin.ms.title')} subtitle={tr('admin.ms.subtitle', { departments: D.other })}>
      {error || done ? (
        <View accessibilityRole="alert" style={{ gap: 4 }}>
          {error ? <Text testID="ms-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
          {done ? <Text testID="ms-done" style={{ fontSize: FS.sm, color: t.text }}>{done}</Text> : null}
        </View>
      ) : null}
      {!state ? (
        error ? null : <Loading label={tr('common.loading')} />
      ) : setup ? (
        <SourceSetup
          src={src}
          state={state}
          onDone={() => {
            setEdit(false);
            setBegun(false);
          }}
          onCancel={edit && ready ? () => setEdit(false) : undefined}
        />
      ) : (
        <SourceEveryday
          src={src}
          state={state}
          onEdit={() => {
            src.clear();
            setEdit(true);
          }}
        />
      )}
    </AdminPage>
  );
}
