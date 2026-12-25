/**
 * Domänen-Hooks für Neuigkeiten (F-NEWS): wie data.ts nur lesend aus der lokalen Datenbank, live. „Angeheftet bis“
 * wertet das Gerät mit der aktuellen Uhrzeit aus (Parameter `now`, minütlich neu).
 */
import { Q_MAY_SEND_IMPORTANT, Q_NEWS_DRAFTS, Q_NEWS_FEED, Q_NEWS_FILTER_RUDEL, Q_NEWS_HOME, Q_NEWS_POST, Q_NEWS_TARGETS } from '@clubforge/core';
import { useQuery } from '@powersync/react';

import { useNowIso } from './data';
import { useMe } from './session';

export interface NewsRow {
  id: string;
  title: string;
  body: string;
  audience: 'club' | 'rudel';
  /** JSON-Array der Ziel-Rudel */
  rudel_ids: string | null;
  pinned_until: string | null;
  important: number;
  important_until: string | null;
  /** 1: „Wichtig“ und das Ende noch nicht erreicht */
  important_now: number;
  comments_enabled: number;
  publish_at: string | null;
  published: number;
  published_at: string | null;
  author_id: string;
  edited_at: string | null;
  /** Von der Moderation entfernt: nur noch löschen */
  moderated_at: string | null;
  created_at: string;
  author_name: string | null;
  author_color: string | null;
  pinned: number;
  rudel_names: string | null;
  reaction_count: number;
  comment_count: number;
  /** 1: von einer Person, die ich blockiert habe (nie bei „Wichtig“) */
  blocked: number;
}

export interface NewsPostRow extends NewsRow {
  /** JSON: [{emoji, member_id}] */
  reactions: string;
  pending: number;
}

export interface NewsTarget {
  id: string;
  name: string;
  kind: string;
}

export function useNewsHome() {
  const me = useMe();
  return useQuery<NewsRow>(Q_NEWS_HOME, [me, useNowIso(60_000)]);
}

export function useNewsFeed(rudelId: string) {
  const me = useMe();
  return useQuery<NewsRow>(Q_NEWS_FEED, [me, useNowIso(60_000), rudelId]);
}

export function useNewsDrafts() {
  const me = useMe();
  return useQuery<NewsRow>(Q_NEWS_DRAFTS, [me, useNowIso(60_000)]);
}

export const useNewsFilterRudel = () => useQuery<{ id: string; name: string }>(Q_NEWS_FILTER_RUDEL);

export function useNewsPost(id: string) {
  const me = useMe();
  const q = useQuery<NewsPostRow>(Q_NEWS_POST, [id, useNowIso(60_000), me]);
  return { ...q, post: q.data[0] };
}

/** Wo ich schreiben darf: `club` (über „Alle Mitglieder“) und die Rudel; nur Hinweis, der Server prüft. */
export function useNewsTargets(): { club: boolean; rudel: NewsTarget[] } {
  const me = useMe();
  const { data } = useQuery<NewsTarget>(Q_NEWS_TARGETS, [me]);
  return { club: data.some((r) => r.kind === 'all_members'), rudel: data.filter((r) => r.kind !== 'all_members') };
}

export function useMaySendImportant(): boolean {
  const me = useMe();
  return (useQuery<{ n: number }>(Q_MAY_SEND_IMPORTANT, [me]).data[0]?.n ?? 0) > 0;
}

export const parseRudelIds = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};
