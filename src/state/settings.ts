import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemeMode = 'system' | 'light' | 'dark' | 'dim';

export interface Settings {
  theme: ThemeMode;
  fontScale: number;
  autoplayVideos: boolean;
  autoplayGifs: boolean;
  /** Show sensitive media directly instead of blurring it */
  showSensitiveMedia: boolean;
  /** Expand content warnings automatically */
  expandContentWarnings: boolean;
  reduceMotion: boolean;
  /** CORS proxy for RSS & link previews. `{url}` is replaced by the URL-encoded address. */
  proxyUrl: string;
  showRepostsInMixes: boolean;
  showRepliesInMixes: boolean;
  /** Show identical posts that appear through several accounts only once */
  dedupeMixes: boolean;
  /** Accounts preselected in the composer */
  defaultComposeAccounts: string[];
  postLanguage: string;
  requireAltText: boolean;
  translateTo: string;
  rssRefreshMinutes: number;
  /** Unread marker for RSS articles */
  rssHideRead: boolean;
  openRssInReader: boolean;
  /** System notifications for new notifications (native app) */
  desktopNotifications: boolean;
  /** Show the post being replied to above replies */
  showReplyParents: boolean;
  /** Check for new versions automatically (native app) */
  autoUpdate: boolean;
  /** Locally muted Fediverse servers */
  mutedDomains: string[];
}

interface SettingsStore extends Settings {
  set: (patch: Partial<Settings>) => void;
  reset: () => void;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  fontScale: 1,
  autoplayVideos: true,
  autoplayGifs: true,
  showSensitiveMedia: false,
  expandContentWarnings: false,
  reduceMotion: false,
  proxyUrl: '/api/proxy?url={url}',
  showRepostsInMixes: true,
  showRepliesInMixes: true,
  dedupeMixes: true,
  defaultComposeAccounts: [],
  postLanguage: 'de',
  requireAltText: false,
  translateTo: 'de',
  rssRefreshMinutes: 15,
  rssHideRead: false,
  openRssInReader: true,
  desktopNotifications: true,
  showReplyParents: true,
  autoUpdate: true,
  mutedDomains: [],
};

export const useSettings = create<SettingsStore>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      set: (patch) => set(patch),
      reset: () => set(DEFAULT_SETTINGS),
    }),
    { name: 'amf.settings', version: 1 },
  ),
);

export const getSettings = () => useSettings.getState();
