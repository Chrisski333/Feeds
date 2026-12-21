/**
 * Reading position per feed: time of the newest post one has seen.
 * Stored locally (and on Mastodon additionally as a "marker" on the server).
 */
const KEY = 'amf.readpos';

type Store = Record<string, { sortAt: string; at: number }>;

function load(): Store {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Store;
  } catch {
    return {};
  }
}

export function getReadPos(signature: string): string | undefined {
  return load()[signature]?.sortAt;
}

/** Forward only: an older state never overwrites a newer one */
export function setReadPos(signature: string, sortAt: string) {
  const s = load();
  const prev = s[signature]?.sortAt;
  if (prev && Date.parse(prev) >= Date.parse(sortAt)) return;
  s[signature] = { sortAt, at: Date.now() };
  // Remember at most 200 feeds
  const entries = Object.entries(s).sort((a, b) => b[1].at - a[1].at).slice(0, 200);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* storage full – the reading position is not critical */
  }
}
