/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import * as nip19 from 'nostr-tools/nip19';
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure';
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
    expect(() => (ro as any).key).toThrow(/nur zum Lesen/);
  });
});
