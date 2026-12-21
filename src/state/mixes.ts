import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** A source in a combined feed ("mix") */
export type SourceRef =
  | { type: 'account'; accountId: string; feedId: string; feedName?: string }
  | { type: 'rss'; feedId: string }
  /** all feeds of an RSS account – including ones added later */
  | { type: 'rssAccount'; rssAccountId: string };

export interface Mix {
  id: string;
  name: string;
  /** Icon name from the AUTEVICO Mediaverse Feeds icon set */
  icon: string;
  sources: SourceRef[];
  /** The mix automatically contains all accounts (start feed) and RSS feeds */
  includeAllAccounts?: boolean;
  includeAllRss?: boolean;
  showReposts?: boolean;
  showReplies?: boolean;
  /** Only posts with media */
  mediaOnly?: boolean;
}

export const ALL_MIX_ID = 'all';

interface MixStore {
  mixes: Mix[];
  /** Order/visibility of the tabs on the home page */
  hiddenTabs: string[];
  add: (m: Mix) => void;
  update: (id: string, patch: Partial<Mix>) => void;
  remove: (id: string) => void;
  move: (id: string, dir: -1 | 1) => void;
  toggleTab: (id: string) => void;
  /** Order of the tabs on the home page (drag and drop) */
  tabOrder: string[];
  setTabOrder: (ids: string[]) => void;
}

export const useMixes = create<MixStore>()(
  persist(
    (set) => ({
      mixes: [],
      hiddenTabs: [],
      tabOrder: [],
      setTabOrder: (tabOrder) => set({ tabOrder }),
      add: (m) => set((s) => ({ mixes: [...s.mixes, m] })),
      update: (id, patch) => set((s) => ({ mixes: s.mixes.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),
      remove: (id) => set((s) => ({ mixes: s.mixes.filter((m) => m.id !== id) })),
      move: (id, dir) =>
        set((s) => {
          const i = s.mixes.findIndex((m) => m.id === id);
          const j = i + dir;
          if (i < 0 || j < 0 || j >= s.mixes.length) return s;
          const next = [...s.mixes];
          [next[i], next[j]] = [next[j], next[i]];
          return { mixes: next };
        }),
      toggleTab: (id) =>
        set((s) => ({
          hiddenTabs: s.hiddenTabs.includes(id) ? s.hiddenTabs.filter((x) => x !== id) : [...s.hiddenTabs, id],
        })),
    }),
    {
      name: 'amf.mixes',
      version: 1,
    },
  ),
);

export function sourceKey(s: SourceRef): string {
  return s.type === 'account' ? `a:${s.accountId}:${s.feedId}` : s.type === 'rssAccount' ? `ra:${s.rssAccountId}` : `r:${s.feedId}`;
}

/** Sorts tabs by the saved order; new tabs keep their place at the end */
export function sortByOrder<T extends { id: string }>(items: T[], order: string[]): T[] {
  const pos = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length + items.findIndex((x) => x.id === id) : i;
  };
  return [...items].sort((a, b) => pos(a.id) - pos(b.id));
}
