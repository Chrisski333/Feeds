/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import * as nip19 from 'nostr-tools/nip19';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
import * as nip49 from 'nostr-tools/nip49';
import { parseContent, tagsForText, imetaOf, shortNpub } from '../api/nostr-content';
import { NostrClient, bytesToHex, hexToBytes, newKeyPair, normalizeRelay, parseKey } from '../api/nostr';
import { apiFamily, networkLabel } from '../api/registry';
import { networkOf } from '../lib/sources';
import type { Account } from '../api/types';

const SK = hexToBytes('7f7ff03d123792d6ac594bfa67bf6d0c0ab55b6b1fdb6249303fe861f1ccba9a');
const PK = getPublicKey(SK);
const OTHER = 'a'.repeat(64);

const account: Account = {
  id: 'nostr1',
  protocol: 'nostr',
  software: 'nostr',
  server: 'Nostr',
  userId: PK,
  handle: shortNpub(PK),
  displayName: 'Ich',
  color: '#000',
  addedAt: '',
  nostr: { pubkey: PK, secretKey: bytesToHex(SK), relays: ['wss://relay.example'] },
};

const sign = (content: string, tags: string[][] = [], kind = 1, created_at = 1_760_000_000) => finalizeEvent({ kind, content, tags, created_at }, SK);

describe('Nostr: Schlüssel und Relays', () => {
  it('liest nsec, Hex und npub', () => {
    const nsec = nip19.nsecEncode(SK);
    expect(parseKey(nsec)).toEqual({ pubkey: PK, secretKey: bytesToHex(SK) });
    expect(parseKey(bytesToHex(SK).toUpperCase()).pubkey).toBe(PK);
    expect(parseKey(`nostr:${nip19.npubEncode(PK)}`)).toEqual({ pubkey: PK });
    expect(() => parseKey('hallo')).toThrow(/gültiger Nostr-Schlüssel/);
  });

  it('liest passwortgeschützte Schlüssel (NIP-49)', () => {
    const ncryptsec = nip49.encrypt(SK, 'geheim', 8);
    expect(parseKey(ncryptsec, 'geheim')).toEqual({ pubkey: PK, secretKey: bytesToHex(SK) });
    expect(() => parseKey(ncryptsec)).toThrow(/Passwort geschützt/);
    expect(() => parseKey(ncryptsec, 'falsch')).toThrow(/Passwort .* falsch/);
  });

  it('erzeugt gültige neue Schlüssel', () => {
    const k = newKeyPair();
    expect(parseKey(k.nsec).pubkey).toBe(k.pubkey);
    expect(k.npub.startsWith('npub1')).toBe(true);
  });

  it('normalisiert Relay-Adressen', () => {
    expect(normalizeRelay('relay.damus.io')).toBe('wss://relay.damus.io');
    expect(normalizeRelay('wss://nos.lol/')).toBe('wss://nos.lol');
    expect(normalizeRelay('  ')).toBeUndefined();
  });

  it('ist eine eigene API-Familie', () => {
    expect(apiFamily(account)).toBe('nostr');
    expect(networkLabel(account)).toBe('Nostr');
    expect(networkOf(account)).toBe('nostr');
  });
});

describe('Nostr: Inhalte', () => {
  it('erkennt Links, Hashtags, Erwähnungen, Medien und Zitate', () => {
    const npub = nip19.npubEncode(OTHER);
    const note = nip19.noteEncode('b'.repeat(64));
    const p = parseContent(
      {
        content: `Hallo nostr:${npub} #Nostr\nhttps://example.org/artikel\nhttps://img.example/a.jpg\nnostr:${note}`,
        tags: [['imeta', 'url https://img.example/a.jpg', 'm image/jpeg', 'alt Ein Bild', 'dim 800x600']],
      },
      () => 'alice',
    );
    expect(p.segments).toContainEqual({ kind: 'mention', text: '@alice', actor: OTHER });
    expect(p.segments).toContainEqual({ kind: 'tag', text: '#Nostr', tag: 'Nostr' });
    expect(p.segments).toContainEqual({ kind: 'link', text: 'https://example.org/artikel', href: 'https://example.org/artikel' });
    expect(p.media).toEqual([expect.objectContaining({ type: 'image', url: 'https://img.example/a.jpg', alt: 'Ein Bild', width: 800, height: 600 })]);
    expect(p.quotes).toEqual(['b'.repeat(64)]);
    expect(p.firstLink).toBe('https://example.org/artikel');
    expect(p.text).not.toContain('a.jpg');
    expect(p.text.endsWith('\n')).toBe(false);
  });

  it('liest imeta-Tags', () => {
    expect(imetaOf([['imeta', 'url https://x/v.mp4', 'm video/mp4']]).get('https://x/v.mp4')).toEqual({ url: 'https://x/v.mp4', m: 'video/mp4' });
  });

  it('erzeugt Tags für neue Beiträge', () => {
    const npub = nip19.npubEncode(OTHER);
    const r = tagsForText(`Hallo ${npub} und #Fediverse #nostr`);
    expect(r.content).toBe(`Hallo nostr:${npub} und #Fediverse #nostr`);
    expect(r.tags).toEqual([['p', OTHER], ['t', 'fediverse'], ['t', 'nostr']]);
  });
});

describe('Nostr: Beiträge', () => {
  const c = new NostrClient(account) as any;

  it('wandelt Notizen mit Antwort-Bezug um (NIP-10)', () => {
    const root = sign('Wurzel');
    const reply = sign('Antwort', [['e', root.id, '', 'root'], ['p', OTHER], ['content-warning', 'Spoiler']], 1, 1_760_000_100);
    c.events.set(root.id, root);
    const post = c.toPost(reply, { replies: 2, reposts: 1, likes: 5, liked: 'x' });
    expect(post).toMatchObject({
      protocol: 'nostr',
      id: reply.id,
      canonical: `nostr:${reply.id}`,
      isReply: true,
      replyTo: { id: root.id, authorId: PK },
      replyRoot: { id: root.id },
      contentWarning: 'Spoiler',
      counts: { replies: 2, reposts: 1, likes: 5 },
      viewer: { liked: true, likeRef: 'x' },
      isOwn: true,
    });
    expect(post.parent?.id).toBe(root.id);
    expect(post.url).toMatch(/^https:\/\/njump\.me\/nevent1/);
  });

  it('liest eingebettete Reposts (NIP-18)', () => {
    const original = sign('Original');
    const repost = sign(JSON.stringify(original), [['e', original.id], ['p', PK]], 6);
    expect(c.repostTarget(repost)).toBe(original.id);
  });

  it('liest Zap-Beträge (NIP-57)', () => {
    const zap = { tags: [['description', JSON.stringify({ pubkey: OTHER, tags: [['amount', '21000']] })]] };
    expect(c.zapAmount(zap)).toBe(21);
    expect(c.zapSender(zap)).toBe(OTHER);
    expect(c.zapAmount({ tags: [['bolt11', 'lnbc2500u1p…']] })).toBe(250000);
  });

  it('Nur-Lesen-Konten können nicht signieren', () => {
    const ro = new NostrClient({ ...account, nostr: { pubkey: PK, relays: [] } });
    expect(ro.features.directMessages).toBe('none');
    expect(() => (ro as any).signer).toThrow(/nur zum Lesen/);
  });

  it('zeigt Bilder (NIP-68), Videos (NIP-71) und Artikel (NIP-23)', () => {
    const picture = sign('Sonnenuntergang', [['imeta', 'url https://img.example/a.jpg', 'm image/jpeg', 'dim 800x600', 'alt Abendhimmel']], 20);
    const p = c.toPost(picture);
    expect(p.media).toEqual([expect.objectContaining({ type: 'image', url: 'https://img.example/a.jpg', alt: 'Abendhimmel', width: 800 })]);
    const video = sign('', [['title', 'Mein Film'], ['imeta', 'url https://v.example/film', 'm video/mp4']], 21);
    expect(c.toPost(video)).toMatchObject({ title: 'Mein Film', media: [expect.objectContaining({ type: 'video' })] });
    const article = sign('# Überschrift\n\nEin **langer** [Text](https://x.example).', [['d', 'artikel'], ['title', 'Mein Artikel'], ['image', 'https://img.example/b.jpg']], 30023);
    const a = c.toPost(article);
    expect(a.title).toBe('Mein Artikel');
    expect(a.content.text).toBe('Überschrift Ein langer Text.');
    expect(a.card).toMatchObject({ title: 'Mein Artikel', image: 'https://img.example/b.jpg' });
    expect(a.card.url).toMatch(/^https:\/\/njump\.me\/naddr1/);
  });

  it('zählt Umfrage-Stimmen (NIP-88)', () => {
    const poll = sign('Lieblingsfarbe?', [['option', 'r', 'Rot'], ['option', 'b', 'Blau'], ['polltype', 'singlechoice'], ['endsAt', '1760001000']], 1068);
    const vote = (pk: string, choice: string, at: number) => ({ pubkey: pk, created_at: at, kind: 1018, tags: [['e', poll.id], ['response', choice]] });
    // The newest vote per person counts; only the first answer of a single-choice poll.
    const result = c.pollOf(poll, [vote(OTHER, 'b', 1760000500), { ...vote(PK, 'r', 1760000600), tags: [['e', poll.id], ['response', 'r'], ['response', 'b']] }]);
    expect(result).toMatchObject({ multiple: false, votesCount: 2, votersCount: 2, voted: true, ownVotes: [0], expired: true });
    expect(result.options).toEqual([
      { title: 'Rot', votes: 1 },
      { title: 'Blau', votes: 1 },
    ]);
  });

  it('blendet Beiträge mit stummgeschalteten Wörtern aus (NIP-51)', () => {
    c.viewer = { bookmarks: new Set(), pins: new Set(), mutes: { people: new Set(), words: [{ value: 'spoiler', targets: ['content', 'tag'] }], threads: new Set() } };
    const other = finalizeEvent({ kind: 1, content: 'Großer Spoiler zur Serie', tags: [], created_at: 1_760_000_000 }, hexToBytes('1'.repeat(64)));
    expect(c.toPost(other).hideReason).toBe('Stummgeschaltetes Wort: „spoiler“');
    // Own posts are never hidden.
    expect(c.toPost(sign('Mein Spoiler')).hideReason).toBeUndefined();
    c.viewer = { bookmarks: new Set([other.id]), pins: new Set(), mutes: { people: new Set(), words: [], threads: new Set([other.id]) } };
    expect(c.toPost(other).viewer).toMatchObject({ bookmarked: true, threadMuted: true });
  });

  it('legt stummgeschaltete Wörter und Hashtags als Tags an', () => {
    expect(c.mutedWordTag({ value: 'Spoiler', targets: ['content', 'tag'] })).toEqual(['word', 'spoiler']);
    expect(c.mutedWordTag({ value: '#Politik', targets: ['content', 'tag'] })).toEqual(['t', 'politik']);
    expect(c.mutedWordTag({ value: 'Sport', targets: ['tag'] })).toEqual(['t', 'sport']);
  });
});
