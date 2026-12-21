/**
 * Date memory for RSS entries. AUTEVICO Mediaverse Feeds remembers for every
 * entry when it first appeared and which date it carried at that time. That
 * determines its position in the feed (`sortAt`):
 *
 * - Pre-dated entries (date in the future) stay where AUTEVICO Mediaverse Feeds
 *   discovered them until their date is reached; afterwards at their date.
 * - If a feed later re-dates an entry that is already known (some news sites do
 *   this on every revision, others simply report the fetch time as the date),
 *   the entry keeps its old position – so it does not keep popping up at the
 *   top of the feed.
 * - Entries without any (readable) date stay where they were discovered.
 * - Optionally (per RSS account) entries are sorted by time received instead
 *   of by date: then what counts is when AUTEVICO Mediaverse Feeds first
 *   fetched an entry.
 * - If an entry is substantially revised, however (new title or noticeably
 *   changed text – detected through a small fingerprint), it moves back to the
 *   top as "revised"; at most once per hour.
 */

const KEY = 'amf.rss-dates';
/** Do not treat small server clock deviations as "future" */
const TOLERANCE_MS = 2 * 60_000;
const KEEP_MS = 90 * 86_400_000;
const MAX_ENTRIES = 8_000;
/** A revised entry moves back to the top at most this often */
const UPDATE_COOLDOWN_MS = 60 * 60_000;

/** Content fingerprint: [title hash, word count, MinHash signature of the text] */
export type Fingerprint = [string, number, string];

/**
 * s = first seen (ms), d = date reported at that time (ms; null = none, -1 = unknown),
 * f = fingerprint when discovered or at the last reported revision,
 * u = time of the last reported revision
 */
interface Rec {
  s: number;
  d: number | null;
  f?: Fingerprint;
  u?: number;
}
type Store = Record<string, Rec>;

let memo: Store | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Short, stable hash so long GUIDs/URLs do not fill up the storage */
export function hashKey(key: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function load(): Store {
  if (memo) return memo;
  memo = {};
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, [number, number | null, Fingerprint?, number?]>;
    for (const [k, [s, d, f, u]] of Object.entries(raw)) memo[k] = { s, d, ...(f ? { f } : {}), ...(u ? { u } : {}) };
  } catch {
    /* corrupt or unavailable – start over */
  }
  return memo;
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flush();
  }, 500);
}

function flush() {
  const s = load();
  const now = Date.now();
  let entries = Object.entries(s).filter(([, r]) => now - r.s < KEEP_MS);
  if (entries.length > MAX_ENTRIES) {
    entries.sort((a, b) => b[1].s - a[1].s);
    entries = entries.slice(0, MAX_ENTRIES);
  }
  if (entries.length !== Object.keys(s).length) memo = Object.fromEntries(entries);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries.map(([k, r]) => [k, r.u ? [r.s, r.d, r.f ?? null, r.u] : r.f ? [r.s, r.d, r.f] : [r.s, r.d]]))));
  } catch {
    /* storage full or unavailable – then only for this session */
  }
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
const SIG = 24;

/** Fingerprint from the title and text of an entry */
export function fingerprint(title: string | undefined, text: string | undefined): Fingerprint {
  const w = words(text ?? '');
  // MinHash over word pairs (1 byte each): estimates how much of the text stayed the same
  const grams = w.length > 1 ? w.slice(1).map((x, i) => `${w[i]} ${x}`) : w;
  const mins = new Array<number>(SIG).fill(0xffffffff);
  for (const g of grams) {
    let h = 2166136261;
    for (let i = 0; i < g.length; i++) h = Math.imul(h ^ g.charCodeAt(i), 16777619);
    for (let j = 0; j < SIG; j++) {
      let x = Math.imul(h ^ Math.imul(j + 1, 0x9e3779b1), 0x85ebca6b);
      x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
      x = (x ^ (x >>> 16)) >>> 0;
      if (x < mins[j]) mins[j] = x;
    }
  }
  const sig = grams.length ? mins.map((m) => (m & 0xff).toString(16).padStart(2, '0')).join('') : '';
  return [hashKey(words(title ?? '').join(' ')), w.length, sig];
}

/** Share of identical word pairs (estimated, 0…1) */
export function textSimilarity(a: Fingerprint, b: Fingerprint): number {
  if (!a[2] || !b[2] || a[2].length !== b[2].length) return a[2] === b[2] ? 1 : 0;
  let same = 0;
  for (let j = 0; j < a[2].length; j += 2) if (a[2].slice(j, j + 2) === b[2].slice(j, j + 2)) same++;
  return same / (a[2].length / 2);
}

/** Substantial revision: different title or noticeably different text */
export function isSignificantChange(a: Fingerprint, b: Fingerprint): boolean {
  if (a[0] !== b[0]) return true;
  const n = Math.max(a[1], b[1]);
  if (Math.abs(a[1] - b[1]) > Math.max(25, n * 0.15)) return true;
  if (n < 20) return false; // very short texts: only title and length count
  return textSimilarity(a, b) < 0.75;
}

export function isFutureDated(iso: string | undefined, now = Date.now()): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t > now + TOLERANCE_MS;
}

/**
 * Position of an RSS entry in the feed (by date only, without revisions).
 * @param createdAt date reported for the entry (undefined = none)
 */
function datePosition(rec: Rec, t: number | null, createdAt: string | undefined, now: number): string {
  const iso = (ms: number) => new Date(ms).toISOString();
  // Without a date: position of discovery
  if (t === null) return iso(rec.s);
  // Pre-dated: position of discovery until the date is reached
  if (t > now + TOLERANCE_MS) return iso(Math.min(rec.s, t));
  // Previously without a date: only adopt a date supplied later if it lies before the first sighting
  if (rec.d === null) {
    if (t > rec.s + TOLERANCE_MS) return iso(rec.s);
    rec.d = t;
    scheduleSave();
    return createdAt!;
  }
  // Same date as when first seen (also: pre-dated and since reached)
  // or corrected to an earlier date by the feed
  if (t <= rec.d) {
    if (t < rec.d) {
      rec.d = t;
      scheduleSave();
    }
    return createdAt!;
  }
  // Date later than when first seen: the feed moved it afterwards.
  // If the entry was pre-dated when discovered, the new date counts as the correct one.
  if (rec.d > rec.s + TOLERANCE_MS) {
    rec.d = t;
    scheduleSave();
    // (t is no longer in the future here, so its date position applies)
    return createdAt!;
  }
  // Otherwise the entry keeps its old position
  return iso(rec.d);
}

export interface RssPosition {
  /** Position in the feed */
  sortAt: string;
  /** Date to display for the entry (the original date if it was moved) */
  shownAt: string | undefined;
  /** Time of the most recently reported substantial revision */
  revisedAt?: string;
}

/** Settings per RSS account */
export interface RssPositionOptions {
  /** 'date' (default): by the entry's date; 'received': by the time AUTEVICO Mediaverse Feeds first fetched it */
  sortBy?: 'date' | 'received';
  /** Bring substantially revised entries back to the top (default: yes) */
  reportRevisions?: boolean;
  /**
   * First fetch of this feed: new entries then count as received at their (past) date –
   * otherwise, when sorting by time received, the whole backlog of a freshly
   * subscribed feed would land at the very top at once.
   */
  initial?: boolean;
}

/**
 * Position of an RSS entry in the feed including revisions.
 * @param createdAt date reported for the entry (undefined = none)
 * @param fp content fingerprint (without one: no revision detection)
 */
export function rssPosition(key: string, createdAt: string | undefined, fp?: Fingerprint, now = Date.now(), opts: RssPositionOptions = {}): RssPosition {
  const s = load();
  const k = hashKey(key);
  const parsed = createdAt ? Date.parse(createdAt) : NaN;
  const t = Number.isNaN(parsed) ? null : parsed;
  const reportRevisions = opts.reportRevisions !== false;
  let rec = s[k];
  if (!rec) {
    // On the first fetch of a feed a plausible (past) date counts as the time received
    const seen = opts.initial && t !== null && t <= now ? t : now;
    rec = s[k] = { s: seen, d: t, ...(fp ? { f: fp } : {}) };
    scheduleSave();
  } else if (rec.d === -1) {
    // Entry known without a received date: record it now
    rec.d = t;
    scheduleSave();
  }
  const base = datePosition(rec, t, createdAt, now);
  const future = t !== null && t > now + TOLERANCE_MS;
  const moved = t !== null && !future && Date.parse(base) < t - 60_000;
  const shownAt = t === null || moved ? base : createdAt;
  // Position without revisions: by date or by time received
  const position = opts.sortBy === 'received' ? new Date(rec.s).toISOString() : base;
  if (!fp || future) return { sortAt: position, shownAt };
  if (!rec.f) {
    // Entry known without a fingerprint: compare from now on
    rec.f = fp;
    scheduleSave();
  } else if (isSignificantChange(rec.f, fp)) {
    if (!reportRevisions) {
      // Disabled: silently adopt the new state as the basis for comparison
      rec.f = fp;
      scheduleSave();
    } else if (now - (rec.u ?? rec.s) >= UPDATE_COOLDOWN_MS) {
      // Substantially revised: back to the top – at the time named by the feed, if plausible
      rec.u = t !== null && t > (rec.u ?? rec.s) && t <= now + TOLERANCE_MS ? Math.min(t, now) : now;
      rec.f = fp;
      scheduleSave();
    }
  }
  if (reportRevisions && rec.u && rec.u > Date.parse(position)) {
    const revisedAt = new Date(rec.u).toISOString();
    return { sortAt: revisedAt, shownAt: rec.d !== null && rec.d > 0 && rec.d < rec.u ? new Date(rec.d).toISOString() : shownAt, revisedAt };
  }
  return { sortAt: position, shownAt };
}

/** Has this feed been fetched before? (for `initial`) */
export function isFeedKnown(feedId: string): boolean {
  return !!load()[hashKey(`feed|${feedId}`)];
}

/** Records a fetch of a feed (keeps the marker fresh) */
export function markFeedFetched(feedId: string, now = Date.now()) {
  load()[hashKey(`feed|${feedId}`)] = { s: now, d: null };
  scheduleSave();
}

/** Only the position in the feed (without revision detection) */
export function effectiveSortAt(key: string, createdAt: string | undefined, now = Date.now()): string {
  return rssPosition(key, createdAt, undefined, now).sortAt;
}

/** For tests only */
export function resetFutureItems() {
  memo = null;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* never mind */
  }
}

/** For tests only: save immediately or reload */
export function flushFutureItems() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  flush();
  memo = null;
}
