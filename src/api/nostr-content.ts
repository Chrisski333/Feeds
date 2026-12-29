/**
 * Turning the plain-text content of Nostr notes into the app's rich-text
 * segments and media list, and back (tags for new notes).
 *
 * Nostr content is plain text. Links, hashtags and references to people and
 * notes (NIP-27 `nostr:npub1…`, `nostr:nevent1…`) are recognised in the text;
 * media are plain URLs, optionally described by NIP-92 `imeta` tags.
 */
import { parse as parseBlocks } from 'nostr-tools/nip27';
import * as nip19 from 'nostr-tools/nip19';
import type { RichSegment, UMedia } from './types';

/** The parts of an event this module needs. */
export interface NoteLike {
  content: string;
  tags: string[][];
}

export interface ParsedContent {
  /** Plain text without the media URLs */
  text: string;
  segments: RichSegment[];
  media: UMedia[];
  /** IDs of notes referenced in the text (shown as quotes) */
  quotes: string[];
  /** Public keys mentioned in the text */
  mentions: string[];
  /** First link that is not a media file (link preview) */
  firstLink?: string;
}

const IMAGE = /\.(jpe?g|png|gif|webp|avif|heic|svg)(\?.*)?$/i;
const VIDEO = /\.(mp4|webm|mov|m4v|ogv|m3u8)(\?.*)?$/i;
const AUDIO = /\.(mp3|m4a|ogg|oga|wav|flac|opus|aac)(\?.*)?$/i;

/** Media type of a URL, judged by the `imeta` MIME type or the file extension. */
export function mediaType(url: string, mime?: string): UMedia['type'] | undefined {
  if (mime?.startsWith('image/')) return 'image';
  if (mime?.startsWith('video/') || mime === 'application/x-mpegurl') return 'video';
  if (mime?.startsWith('audio/')) return 'audio';
  if (IMAGE.test(url)) return 'image';
  if (VIDEO.test(url)) return 'video';
  if (AUDIO.test(url)) return 'audio';
  return undefined;
}

/** NIP-92 media descriptions: url → fields (m, alt, dim, blurhash, thumb …). */
export function imetaOf(tags: string[][]): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const t of tags) {
    if (t[0] !== 'imeta') continue;
    const fields: Record<string, string> = {};
    for (const entry of t.slice(1)) {
      const i = entry.indexOf(' ');
      if (i > 0) fields[entry.slice(0, i)] = entry.slice(i + 1);
    }
    if (fields.url) out.set(fields.url, fields);
  }
  return out;
}

export function mediaFrom(url: string, meta: Record<string, string> | undefined, type: UMedia['type']): UMedia {
  const [w, h] = (meta?.dim ?? '').split('x').map(Number);
  return {
    type,
    url,
    previewUrl: meta?.thumb ?? meta?.image,
    alt: meta?.alt,
    width: w || undefined,
    height: h || undefined,
    blurhash: meta?.blurhash,
    mime: meta?.m,
    hls: /\.m3u8(\?|$)/i.test(url) || undefined,
  };
}

/** Short form of a public key for display: npub1abcd…wxyz */
export function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return `${npub.slice(0, 10)}…${npub.slice(-4)}`;
  } catch {
    return pubkey.slice(0, 12);
  }
}

/**
 * Parses the content of a note.
 * @param nameOf display name for a mentioned public key (without "@")
 */
export function parseContent(note: NoteLike, nameOf: (pubkey: string) => string = shortNpub): ParsedContent {
  const imeta = imetaOf(note.tags);
  const segments: RichSegment[] = [];
  const media: UMedia[] = [];
  const quotes: string[] = [];
  const mentions: string[] = [];
  let firstLink: string | undefined;

  const pushText = (text: string) => {
    if (!text) return;
    const last = segments[segments.length - 1];
    if (last?.kind === 'text') last.text += text;
    else segments.push({ kind: 'text', text });
  };

  for (const b of parseBlocks({ content: note.content, tags: note.tags, kind: 1, created_at: 0, pubkey: '', id: '', sig: '' })) {
    switch (b.type) {
      case 'text':
        pushText(b.text);
        break;
      case 'image':
      case 'video':
      case 'audio': {
        const meta = imeta.get(b.url);
        media.push(mediaFrom(b.url, meta, mediaType(b.url, meta?.m) ?? b.type));
        break;
      }
      case 'url': {
        const meta = imeta.get(b.url);
        const type = mediaType(b.url, meta?.m);
        if (type) {
          media.push(mediaFrom(b.url, meta, type));
        } else {
          firstLink ??= b.url;
          segments.push({ kind: 'link', text: b.url, href: b.url });
        }
        break;
      }
      case 'relay':
        pushText(b.url);
        break;
      case 'hashtag':
        segments.push({ kind: 'tag', text: `#${b.value}`, tag: b.value });
        break;
      case 'emoji':
        pushText(`:${b.shortcode}:`);
        break;
      case 'reference': {
        const p = b.pointer;
        if ('identifier' in p) {
          // Long-form article or other addressable event: link to a web viewer.
          const href = `https://njump.me/${nip19.naddrEncode(p)}`;
          segments.push({ kind: 'link', text: href, href });
        } else if ('id' in p) {
          if (!quotes.includes(p.id)) quotes.push(p.id);
        } else {
          mentions.push(p.pubkey);
          segments.push({ kind: 'mention', text: `@${nameOf(p.pubkey)}`, actor: p.pubkey });
        }
        break;
      }
    }
  }

  // Remove whitespace left behind by media URLs and quote references.
  const first = segments[0];
  if (first?.kind === 'text') first.text = first.text.replace(/^\s+/, '');
  const last = segments[segments.length - 1];
  if (last?.kind === 'text') last.text = last.text.replace(/\s+$/, '');
  if (last?.kind === 'text' && !last.text) segments.pop();
  for (const s of segments) if (s.kind === 'text') s.text = s.text.replace(/\n{3,}/g, '\n\n');

  const text = segments.map((s) => s.text).join('');
  return { text, segments, media, quotes, mentions, firstLink };
}

/**
 * Tags for a new note: hashtags (`t`), mentioned people (`p`) and quoted
 * notes (`q`) found in the text. Accepts both `nostr:npub1…` and bare
 * `npub1…` references and rewrites bare ones into `nostr:` URIs.
 */
export function tagsForText(text: string): { content: string; tags: string[][] } {
  const tags: string[][] = [];
  const seen = new Set<string>();
  const add = (tag: string[]) => {
    const key = tag.join('\u0000');
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  };
  const content = text.replace(/(nostr:)?\b((npub|nprofile|note|nevent|naddr)1[02-9ac-hj-np-z]{20,})\b/g, (_m, _prefix, code: string) => {
    try {
      const d = nip19.decode(code);
      if (d.type === 'npub') add(['p', d.data]);
      else if (d.type === 'nprofile') add(['p', d.data.pubkey]);
      else if (d.type === 'note') add(['q', d.data]);
      else if (d.type === 'nevent') add(['q', d.data.id, d.data.relays?.[0] ?? '', d.data.author ?? '']);
      else if (d.type === 'naddr') add(['a', `${d.data.kind}:${d.data.pubkey}:${d.data.identifier}`]);
    } catch {
      return code;
    }
    return `nostr:${code}`;
  });
  for (const m of content.matchAll(/(^|[\s(])#([\p{L}\p{N}_]+)/gu)) add(['t', m[2].toLowerCase()]);
  return { content, tags };
}
