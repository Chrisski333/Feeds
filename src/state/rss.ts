import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { RssAccount, RssFeed } from '../api/types';
import { nextColor, uid } from '../lib/id';

interface RssStore {
  /** RSS accounts: freely named collections of feeds */
  accounts: RssAccount[];
  feeds: RssFeed[];
  /** read articles: key → timestamp */
  read: Record<string, number>;
  /** locally saved articles */
  saved: Record<string, number>;
  addAccount: (name: string, color?: string) => RssAccount;
  updateAccount: (id: string, patch: Partial<Omit<RssAccount, 'id'>>) => void;
  /** Removes the account together with its feeds */
  removeAccount: (id: string) => void;
  reorderAccounts: (ids: string[]) => void;
  add: (f: RssFeed) => void;
  update: (id: string, patch: Partial<RssFeed>) => void;
  remove: (id: string) => void;
  markRead: (key: string, read?: boolean) => void;
  markAllRead: (keys: string[]) => void;
  toggleSaved: (key: string) => void;
}

const MAX_READ = 5000;

/** A feed belongs to an account if it is listed there */
export function feedsOf(feeds: RssFeed[], accounts: RssAccount[], accountId: string): RssFeed[] {
  const fallback = accounts[0]?.id;
  return feeds.filter((f) => (f.accountId && accounts.some((a) => a.id === f.accountId) ? f.accountId : fallback) === accountId);
}

export const useRss = create<RssStore>()(
  persist(
    (set, get) => ({
      accounts: [],
      feeds: [],
      read: {},
      saved: {},
      addAccount: (name, color) => {
        const acc: RssAccount = {
          id: uid('rssacc_'),
          name: name.trim() || 'RSS-Feeds',
          color: color ?? nextColor(get().accounts.map((a) => a.color)),
          addedAt: new Date().toISOString(),
        };
        set((s) => ({ accounts: [...s.accounts, acc] }));
        return acc;
      },
      updateAccount: (id, patch) => set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)) })),
      removeAccount: (id) =>
        set((s) => {
          const gone = new Set(feedsOf(s.feeds, s.accounts, id).map((f) => f.id));
          return { accounts: s.accounts.filter((a) => a.id !== id), feeds: s.feeds.filter((f) => !gone.has(f.id)) };
        }),
      reorderAccounts: (ids) =>
        set((s) => ({ accounts: [...s.accounts].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) })),
      add: (f) =>
        set((s) => {
          // The same address may appear in different accounts, but not twice in the same one
          if (s.feeds.some((x) => x.url === f.url && (x.accountId ?? s.accounts[0]?.id) === f.accountId)) return s;
          return { feeds: [...s.feeds, f] };
        }),
      update: (id, patch) => set((s) => ({ feeds: s.feeds.map((f) => (f.id === id ? { ...f, ...patch } : f)) })),
      remove: (id) => set((s) => ({ feeds: s.feeds.filter((f) => f.id !== id) })),
      markRead: (key, read = true) =>
        set((s) => {
          const next = { ...s.read };
          if (read) next[key] = Date.now();
          else delete next[key];
          return { read: prune(next) };
        }),
      markAllRead: (keys) =>
        set((s) => {
          const next = { ...s.read };
          const now = Date.now();
          for (const k of keys) next[k] = now;
          return { read: prune(next) };
        }),
      toggleSaved: (key) =>
        set((s) => {
          const next = { ...s.saved };
          if (next[key]) delete next[key];
          else next[key] = Date.now();
          return { saved: next };
        }),
    }),
    {
      name: 'amf.rss',
      version: 1,
    },
  ),
);

function prune(map: Record<string, number>): Record<string, number> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_READ) return map;
  entries.sort((a, b) => b[1] - a[1]);
  return Object.fromEntries(entries.slice(0, MAX_READ));
}

/** Read – unless the article was revised afterwards (it then moves back to the top) */
export function isRssRead(read: Record<string, number>, post: { key: string; revisedAt?: string }): boolean {
  const at = read[post.key];
  return !!at && !(post.revisedAt && Date.parse(post.revisedAt) > at);
}

/** Settings of the RSS account a feed belongs to */
export function rssOptionsFor(feed: RssFeed): { sortBy?: 'date' | 'received'; reportRevisions?: boolean } {
  const { accounts } = useRss.getState();
  const acc = accounts.find((a) => a.id === feed.accountId) ?? accounts[0];
  return { sortBy: acc?.sortBy, reportRevisions: acc?.reportRevisions };
}
