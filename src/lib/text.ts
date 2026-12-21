const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('de', { granularity: 'grapheme' }) : null;

export function graphemeLength(s: string): number {
  if (!segmenter) return [...s].length;
  let n = 0;
  for (const _ of segmenter.segment(s)) n++;
  return n;
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

/** Character count as on Mastodon: URLs count as a flat amount (default 23 characters), @user@domain only as @user */
export function mastodonLength(s: string, charsPerUrl = 23): number {
  const replaced = s
    .replace(URL_RE, 'x'.repeat(charsPerUrl))
    .replace(/(^|[^\w])@(\w+)@[\w.-]+\w/g, (_m, pre, user) => `${pre}@${user}`);
  return [...replaced].length;
}

/**
 * Splits a long text into several posts (a thread) – e.g. when a Mastodon
 * text is published on Bluesky (300 characters) at the same time.
 */
export function splitIntoThread(text: string, max: number): string[] {
  if (graphemeLength(text) <= max) return [text];
  const reserve = 6; // Room for " (1/9)"
  const limit = max - reserve;
  const words = text.split(/(\s+)/);
  const parts: string[] = [];
  let cur = '';
  for (const w of words) {
    if (graphemeLength(cur + w) > limit) {
      if (cur.trim()) parts.push(cur.trim());
      cur = w.trimStart();
      // hard-wrap a single overlong word
      while (graphemeLength(cur) > limit) {
        parts.push(cur.slice(0, limit));
        cur = cur.slice(limit);
      }
    } else {
      cur += w;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  if (parts.length === 1) return parts;
  return parts.map((p, i) => `${p} (${i + 1}/${parts.length})`);
}

export function extractFirstUrl(text: string): string | undefined {
  const m = text.match(URL_RE);
  return m?.[0];
}

/** Detects the @handle or #tag currently being typed at the cursor (auto-completion). */
export function tokenAtCursor(text: string, pos: number): { kind: '@' | '#'; query: string; start: number } | null {
  const before = text.slice(0, pos);
  const m = before.match(/(^|\s)([@#])([\w.\-@]*)$/);
  if (!m) return null;
  return { kind: m[2] as '@' | '#', query: m[3], start: pos - m[3].length - 1 };
}
