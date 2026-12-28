/** Vereins-Admin › Meldungen (F-CHAT-08, F-ADM-06): was auf eine Entscheidung wartet und, getrennt davon, Verhaltensregeln, Bildfreigabe und Wortfilter. */
import { imageApproval } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin, useRules } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { AdminPage, Hint, toReview, useAdminAction, useShareCounts } from '../../src/ui/admin';
import { Topic, UnsavedBar, useDraft } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { ImageApprovals } from '../../src/ui/image-approvals';
import { Group, SwitchRow, Tabs, Text, TextField } from '../../src/ui/kit';
import { ReportQueue } from '../../src/ui/report-queue';
import { useTheme } from '../../src/ui/theme';
import { WordFilterTopic } from '../../src/ui/word-filter';

export default function AdminReports() {
  const { t: tr } = useI18n();
  const isClubAdmin = useIsClubAdmin();
  const cfg = useClubConfig();
  const terms = useAllTerms();
  const images = useAdminAction();
  const g = useTerms();
  const [tab, setTab] = useState<'queue' | 'rules'>('queue');
  const [open, setOpen] = useState<'rules' | 'filter' | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [waiting, setWaiting] = useState(0);
  const share = useShareCounts();
  const onPending = useCallback((reports: number) => (setPending(reports), share({ reports })), [share]);
  const onImages = useCallback((images: number) => (setWaiting(images), share({ images })), [share]);
  const toggle = (k: 'rules' | 'filter') => () => setOpen(open === k ? null : k);
  return (
    <AdminPage testID="admin-reports" title={tr('admin.reports.title')} subtitle={isClubAdmin ? tr('admin.reports.subtitle') : undefined} action={images}>
      <Tabs
        label={tr('admin.reports.title')}
        value={tab}
        onChange={setTab}
        options={[
          { key: 'queue', label: tr('admin.reports.tabQueue'), count: toReview({ reports: pending ?? undefined, images: waiting }), testID: 'reports-tab-queue' },
          { key: 'rules', label: tr('admin.reports.tabRules'), testID: 'reports-tab-rules' },
        ]}
      />
      {tab === 'queue' ? (
        <>
          <ImageApprovals onCount={onImages} />
          <ReportQueue summary onPending={onPending} />
          {isClubAdmin ? <Hint>{tr('admin.reports.escalates', { compound: g.compound, groups: g.other })}</Hint> : null}
        </>
      ) : (
        <View style={{ maxWidth: 760 }}>
          <Group>
            <RulesTopic key="rules" open={open === 'rules'} onToggle={toggle('rules')} />
            {isClubAdmin ? (
              <SwitchRow
                key="images"
                testID="image-approval"
                label={tr('content.approval.setting')}
                help={tr('content.approval.settingHelp', { events: terms.event.other })}
                value={imageApproval(cfg)}
                onChange={(on) => void images.save('moderation', { image_approval: on }, on ? tr('content.approval.on') : tr('content.approval.off'))}
              />
            ) : null}
            {isClubAdmin ? <WordFilterTopic key="filter" open={open === 'filter'} onToggle={toggle('filter')} /> : null}
          </Group>
        </View>
      )}
    </AdminPage>
  );
}

function RulesTopic({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const isClubAdmin = useIsClubAdmin();
  const { rules, isLoading } = useRules();
  // gespeichert wird online, der Sync bringt die neue Fassung etwas später
  const [sent, setSent] = useState<{ body: string; contact: string; version: number; changed: boolean; before: number } | null>(null);
  const stored = sent && (rules?.version ?? 0) <= sent.version ? sent : { body: rules?.body ?? '', contact: rules?.contact ?? '' };
  const draft = useDraft({ body: stored.body, contact: stored.contact });
  const { body, contact } = draft.value;
  const [proposed, setProposed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Verein ohne Regeln: Standardtext als Vorschlag ins leere Feld, in Kraft setzt ihn erst „Speichern“
  const missing = !isLoading && !rules && !sent;
  const { set } = draft;
  useEffect(() => {
    if (!missing || !isClubAdmin) return;
    let live = true;
    auth
      .apiGet<{ body: string }>('/api/v1/admin/rules-proposal')
      .then((r) => {
        if (!live) return;
        set((cur) => (cur.body ? cur : { ...cur, body: r.body }));
        setProposed(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth, missing, isClubAdmin]);

  const save = async () => {
    setBusy(true);
    try {
      const res = await runOnline<{ version: number; changed: boolean }>(auth, 'rules.update', { body, contact });
      setSent({ ...res, body, contact, before: sent?.version ?? rules?.version ?? 0 });
      draft.reset();
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const version = Math.max(sent?.version ?? 0, rules?.version ?? 0);
  let savedText: string | null = null;
  if (sent && !draft.dirty) {
    if (sent.changed && sent.version > sent.before) savedText = tr('admin.reports.savedVersion', { version: sent.version });
    else if (sent.changed) savedText = tr('admin.saved');
    else savedText = tr('admin.reports.unchanged', { version: sent.version });
  }
  const bumps = version > 0 && body.trim() !== stored.body.trim();
  const sub = missing ? tr('admin.reports.noRules') : draft.dirty && !open ? tr('admin.form.unsaved') : tr('admin.reports.version', { version });
  return (
    <Topic testID="rules" title={tr('admin.reports.rules')} sub={sub} open={open} onToggle={onToggle}>
      <View style={{ gap: 12 }}>
        {missing && proposed ? (
          <Text testID="rules-proposal" style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>
            {tr('content.rulesProposal')}
          </Text>
        ) : null}
        <TextField testID="rules-body" label={tr('admin.reports.rulesLabel')} value={body} onChangeText={(v) => draft.set((d) => ({ ...d, body: v }))} multiline style={{ minHeight: 200, lineHeight: 23 }} />
        <TextField testID="rules-contact" label={tr('admin.reports.contact')} value={contact} onChangeText={(v) => draft.set((d) => ({ ...d, contact: v }))} />
        {bumps ? (
          <Text testID="rules-bump" style={{ fontSize: FS.sm + 1, color: t.signal }}>
            {tr('admin.reports.willBump', { version: version + 1 })}
          </Text>
        ) : null}
        {error ? (
          <Text testID="rules-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {error}
          </Text>
        ) : null}
        {savedText ? (
          <Text testID="rules-saved" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: sent?.changed ? t.goingInk : t.muted }}>
            {savedText}
          </Text>
        ) : null}
        <UnsavedBar testID="rules-save" dirty={draft.dirty} invalid={!body.trim()} busy={busy} onSave={() => void save()} onDiscard={draft.reset} />
      </View>
    </Topic>
  );
}
