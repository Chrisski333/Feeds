/**
 * Applies muted words as in the Bluesky app:
 * - target "tag": hashtags only; target "content": text and hashtags
 * - single words only match as a whole word (case-insensitive),
 *   phrases and languages without spaces match as a substring
 * - expired entries do not count; "exclude-following" spares people one follows
 */
export interface MutedWordRule {
  value: string;
  targets: string[];
  actorTarget?: string;
  expiresAt?: string;
}

const CJK = /[぀-ヿ㐀-鿿가-힯]/;

const norm = (s: string) => s.toLocaleLowerCase().normalize('NFKC');

export function matchMutedWord(
  rules: readonly MutedWordRule[],
  input: { text: string; tags: string[]; authorFollowed?: boolean; isOwn?: boolean },
  now = Date.now(),
): string | undefined {
  if (input.isOwn || !rules.length) return undefined;
  const text = norm(input.text);
  const tags = input.tags.map((t) => norm(t.replace(/^#/, '')));
  for (const r of rules) {
    if (r.expiresAt && Date.parse(r.expiresAt) <= now) continue;
    if (r.actorTarget === 'exclude-following' && input.authorFollowed) continue;
    const word = norm(r.value.trim().replace(/^#/, ''));
    if (!word) continue;
    // Hashtags (both targets)
    if (tags.includes(word)) return r.value;
    if (!r.targets.includes('content')) continue;
    if (/\s/.test(word) || CJK.test(word)) {
      if (text.includes(word)) return r.value;
      continue;
    }
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^\\p{L}\\p{N}_])#?${escaped}($|[^\\p{L}\\p{N}_])`, 'u').test(text)) return r.value;
  }
  return undefined;
}
