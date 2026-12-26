/**
 * Vereinswechsel (SPEC-plattform § 5.3): Sheet mit allen verbundenen Vereinen und „Verein hinzufügen“. Der Wechsel
 * baut die Sitzung neu auf; die lokale Datenbank des gewählten Vereins ist sofort lesbar.
 */
import type { ClubEntry } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { brandingOf, ClubforgeScope } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useI18n } from '../i18n';
import { stalePush } from '../push';
import { ClubforgeMark, LogoImage } from './brand';
import { FAMILY, FS, SERIF } from './fonts';
import { Check, Plus } from './icons';
import { Badge, Text } from './kit';
import { focusRing, useTheme } from './theme';

/** Name eines Vereins in der Liste; ohne Manifest (noch nicht geladen) der Host. */
export const clubLabel = (c: Pick<ClubEntry, 'host' | 'manifest'>) => c.manifest?.club.name ?? c.host;

/** Kachel mit dem Logo des Vereins auf seiner Kopfzeilenfarbe; ohne Logo der Anfangsbuchstabe. */
export function ClubTile({ club, size = 44 }: { club: ClubEntry; size?: number }) {
  const b = brandingOf(club.manifest);
  const label = clubLabel(club);
  return (
    <View style={[styles.tile, { width: size, height: size, backgroundColor: b.colors.light.navy }]}>
      {b.logo && club.manifest ? (
        <LogoImage uri={b.logo} size={size - 12} />
      ) : (
        <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: '#ffffff' }}>{label.slice(0, 1).toUpperCase()}</Text>
      )}
    </View>
  );
}

/** Das Sheet gehört zum App-Gerüst und trägt das clubforge-Design, auch wenn gerade ein Verein aktiv ist. */
export function ClubSwitcher(props: { visible: boolean; onClose: () => void }) {
  return (
    <ClubforgeScope>
      <ClubSheet {...props} />
    </ClubforgeScope>
  );
}

function ClubSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const insets = useSafeAreaInsets();
  const { list, active, switchTo, startAdd, requiredApp } = useClubs();
  const sorted = [...list.clubs].sort((a, b) => b.last_used - a.last_used);
  const [stale, setStale] = useState<string[]>([]);
  useEffect(() => {
    if (visible) void stalePush(list.clubs.map((c) => c.host)).then(setStale, () => undefined);
  }, [visible, list.clubs]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
      <View testID="club-sheet" style={[styles.sheet, { backgroundColor: t.surface, paddingBottom: Math.max(insets.bottom, 12) }]}>
        <View style={styles.head}>
          <ClubforgeMark size={28} />
          <Text accessibilityRole="header" style={{ fontFamily: SERIF, fontWeight: '700', fontSize: FS.xl, color: t.text }}>
            {tr('auth.switch.title')}
          </Text>
        </View>
        <ScrollView style={{ maxHeight: 360 }}>
          {sorted.map((c) => {
            const isActive = c.host === active?.host;
            const need = requiredApp(c.host);
            const silent = !isActive && stale.includes(c.host);
            const unsent = !isActive && c.unsent > 0 ? tr(c.unsent === 1 ? 'auth.switch.unsent' : 'auth.switch.unsentMany', { count: c.unsent }) : null;
            const label = `${clubLabel(c)}${isActive ? tr('auth.switch.active') : ''}${c.unread ? tr('auth.switch.unread', { count: c.unread }) : ''}${unsent ? `, ${unsent}` : ''}${silent ? `, ${tr('auth.switch.push')}` : ''}`;
            return (
              <Pressable
                key={c.host}
                testID={`club-item-${c.host}`}
                accessibilityRole="button"
                accessibilityState={{ selected: isActive }}
                accessibilityLabel={label}
                onPress={() => {
                  onClose();
                  if (!isActive) switchTo(c.host);
                }}
                style={({ pressed, ...s }) => [styles.row, isActive && { backgroundColor: t.surface2 }, (s as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
              >
                <ClubTile club={c} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: t.text, fontSize: FS.md, fontWeight: isActive ? '900' : '700' }}>
                    {clubLabel(c)}
                  </Text>
                  <Text numberOfLines={1} style={{ color: t.muted, fontSize: FS.xs }}>
                    {c.host}
                    {c.manifest?.server_version ? tr('auth.switch.server', { version: c.manifest.server_version }) : ''}
                  </Text>
                  {need ? (
                    <Text testID={`club-update-${c.host}`} numberOfLines={1} style={{ color: t.danger, fontSize: FS.xs, fontWeight: '700' }}>
                      {tr('auth.switch.update', { version: need })}
                    </Text>
                  ) : null}
                  {unsent ? (
                    <Text testID={`club-unsent-${c.host}`} style={{ color: t.muted, fontSize: FS.xs, fontWeight: '700' }}>
                      {unsent}
                    </Text>
                  ) : null}
                  {silent ? (
                    <Text testID={`club-push-${c.host}`} style={{ color: t.muted, fontSize: FS.xs, fontWeight: '700' }}>
                      {tr('auth.switch.push')}
                    </Text>
                  ) : null}
                </View>
                {c.unread > 0 && !isActive ? <Badge testID={`club-unread-${c.host}`} count={c.unread} /> : null}
                {isActive ? <Check size={20} color={t.primary} strokeWidth={2.4} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
        <Pressable
          testID="club-add"
          accessibilityRole="button"
          onPress={() => {
            onClose();
            startAdd();
          }}
          style={({ pressed, ...s }) => [styles.row, (s as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
        >
          <View style={[styles.tile, { width: 44, height: 44, borderWidth: 1.5, borderColor: t.border, borderStyle: 'dashed' }]}>
            <Plus size={22} color={t.primary} strokeWidth={2} />
          </View>
          <Text style={{ color: t.primary, fontSize: FS.md, fontWeight: '700' }}>{tr('auth.switch.add')}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, width: '100%', maxWidth: 560, alignSelf: 'center', marginTop: 'auto' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, minHeight: 64 },
  tile: { borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
});
