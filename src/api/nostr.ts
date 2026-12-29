/**
 * Nostr (Notes and Other Stuff Transmitted by Relays).
 *
 * There is no server account: a person is a key pair, and signed events are
 * stored on relays (WebSocket servers). The app signs events locally with the
 * secret key and talks to the account's relays directly. Supported:
 * - NIP-01 notes (kind 1), profiles (kind 0), NIP-02 follow lists (kind 3)
 * - NIP-10 replies and threads, NIP-18 reposts (kinds 6 and 16) and quotes
 * - NIP-25 reactions (kind 7) as likes, NIP-09 deletions (kind 5)
 * - NIP-27 references in the text, NIP-92 media descriptions (`imeta`)
 * - NIP-23 long-form articles (30023), NIP-68 pictures (20), NIP-71 videos (21, 22)
 * - NIP-88 polls (1068) with votes (1018)
 * - NIP-36 content warnings, NIP-56 reports (kind 1984)
 * - NIP-51 lists: mutes with people, words, hashtags and threads (10000),
 *   pins (10001), bookmarks (10003), followed hashtags (10015), follow sets (30000)
 * - NIP-57 zaps: received zaps in notifications, sending zaps to a Lightning wallet
 * - NIP-65 relay lists (10002) at sign-in, NIP-50 search on search relays
 * - NIP-17 private direct messages (gift-wrapped, NIP-44 encrypted) and
 *   reading and answering older NIP-04 messages (kind 4)
 * - NIP-05 addresses, NIP-49 password-protected keys (ncryptsec) at sign-in
 * - NIP-46 remote signers ("bunker"): the key stays in a signer app
 * - Blossom (BUD-02) media uploads
 * Accounts added with only a public key (npub) are read-only. Signing and
 * encryption go through `nostr-signer.ts` (key in the app or remote signer).
 */
import { SimplePool } from 'nostr-tools/pool';
import { getPublicKey, generateSecretKey, type Event, type EventTemplate } from 'nostr-tools/pure';
import type { Filter } from 'nostr-tools/filter';
import * as nip10 from 'nostr-tools/nip10';
import * as nip19 from 'nostr-tools/nip19';
import * as nip49 from 'nostr-tools/nip49';
import * as nip57 from 'nostr-tools/nip57';
import type { AuthorFeedFilter, ClientFeatures, NetworkClient, SearchKind } from './client';
import { NotSupportedError } from './client';
import type {
  Account,
  ComposeDraft,
  FeedDescriptor,
  Page,
  ReportReason,
  SearchResults,
  UAuthor,
  UConversation,
  UList,
  UMessage,
  UMutedWord,
  UNotification,
  UPoll,
  UPost,
  UProfile,
  UThread,
  UThreadNode,
  UTrend,
} from './types';
import { imetaOf, mediaFrom, mediaType, parseContent, shortNpub, tagsForText } from './nostr-content';
import { detectEmbed } from '../lib/embeds';
import { matchMutedWord, type MutedWordRule } from '../lib/mutedWords';
import { native } from '../lib/native';
import { connectBunker, giftWrapMessage, LocalSigner, RemoteSigner, unwrapMessage, type NostrSigner, type Rumor } from './nostr-signer';

/** Relays used when an account has none of its own. */
export const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.nostr.band'];
/** Relays that support full-text search (NIP-50). */
export const SEARCH_RELAYS = ['wss://relay.nostr.band', 'wss://search.nos.today'];
/** Media server for uploads (Blossom). */
export const DEFAULT_MEDIA_SERVER = 'https://blossom.primal.net';

/**
 * Event kinds shown as posts: notes, pictures (NIP-68), videos (NIP-71),
 * polls (NIP-88) and long-form articles (NIP-23).
 */
const POST_KINDS = [1, 20, 21, 22, 1068, 30023];
/** Posts plus reposts (kind 6 for notes, kind 16 for everything else). */
const FEED_KINDS = [...POST_KINDS, 6, 16];
const REPOST_KINDS = new Set([6, 16]);
const isPostKind = (kind: number) => POST_KINDS.includes(kind);

/** How long to wait for relays to answer a query. */
const MAX_WAIT = 4000;
const PAGE_SIZE = 40;

/** One pool (WebSocket connections) for all Nostr accounts. */
let sharedPool: SimplePool | undefined;
export function nostrPool(): SimplePool {
  sharedPool ??= new SimplePool({ enablePing: true, enableReconnect: true });
  return sharedPool;
}

// ---------------------------------------------------------------------------
// Keys and sign-in
// ---------------------------------------------------------------------------

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * Reads a key as typed by the user: `nsec1…` or a 64-digit hex secret key
 * (full access), or `npub1…` / `nprofile1…` (read only).
 */
export function parseKey(input: string, password?: string): { pubkey: string; secretKey?: string } {
  const value = input.trim().replace(/^nostr:/, '');
  if (value.startsWith('ncryptsec1')) {
    // NIP-49: secret key protected with a password.
    if (!password) throw new Error('Dieser Schlüssel ist mit einem Passwort geschützt. Bitte gib das Passwort ein.');
    let sk: Uint8Array;
    try {
      sk = nip49.decrypt(value, password);
    } catch {
      throw new Error('Das Passwort für den verschlüsselten Schlüssel ist falsch.');
    }
    return { pubkey: getPublicKey(sk), secretKey: bytesToHex(sk) };
  }
  if (HEX64.test(value)) {
    const secretKey = value.toLowerCase();
    return { pubkey: getPublicKey(hexToBytes(secretKey)), secretKey };
  }
  let decoded: nip19.DecodedResult;
  try {
    decoded = nip19.decode(value);
  } catch {
    throw new Error('Das ist kein gültiger Nostr-Schlüssel (nsec1…, ncryptsec1…, npub1… oder 64 Hex-Zeichen).');
  }
  if (decoded.type === 'nsec') return { pubkey: getPublicKey(decoded.data), secretKey: bytesToHex(decoded.data) };
  if (decoded.type === 'npub') return { pubkey: decoded.data };
  if (decoded.type === 'nprofile') return { pubkey: decoded.data.pubkey };
  throw new Error('Bitte einen privaten Schlüssel (nsec1…) oder öffentlichen Schlüssel (npub1…) eingeben.');
}

/** Creates a new key pair; returns the secret key as nsec and hex. */
export function newKeyPair(): { nsec: string; secretKey: string; pubkey: string; npub: string } {
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  return { nsec: nip19.nsecEncode(sk), secretKey: bytesToHex(sk), pubkey, npub: nip19.npubEncode(pubkey) };
}

export function normalizeRelay(url: string): string | undefined {
  let v = url.trim();
  if (!v) return undefined;
  if (!/^wss?:\/\//i.test(v)) v = `wss://${v}`;
  try {
    const u = new URL(v);
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return undefined;
  }
}

/** Profile metadata (kind 0). */
interface Meta {
  name?: string;
  display_name?: string;
  displayName?: string;
  picture?: string;
  banner?: string;
  about?: string;
  nip05?: string;
  website?: string;
  lud16?: string;
  lud06?: string;
  bot?: boolean;
}

/** Profile entries that can be edited besides name, description and images. */
export interface NostrProfileLinks {
  nip05: string;
  website: string;
  lud16: string;
}

function parseMeta(ev: Event | undefined): Meta {
  if (!ev) return {};
  try {
    const m = JSON.parse(ev.content);
    return m && typeof m === 'object' ? m : {};
  } catch {
    return {};
  }
}

function newest(events: Event[]): Event | undefined {
  return events.reduce<Event | undefined>((a, b) => (!a || b.created_at > a.created_at ? b : a), undefined);
}

/**
 * Signs in with a key. Adopts the person's own relay list (NIP-65) when it
 * can be found, so reading and publishing use the relays they normally use.
 */
export async function loginNostr(key: string, relayInput: string[], password?: string): Promise<Omit<Account, 'id' | 'color' | 'addedAt'>> {
  const { pubkey, secretKey } = parseKey(key, password);
  return nostrAccount(pubkey, relayInput, { secretKey });
}

/** Opens the page on which a remote signer asks the user to approve the app. */
export function openSignerAuth(url: string) {
  if (!/^https:\/\//.test(url)) return;
  if (native) native.openExternal(url).catch(() => undefined);
  else window.open(url, '_blank', 'noopener');
}

/** Signs in through a remote signer (NIP-46) with a `bunker://` link or NIP-05 address. */
export async function loginNostrBunker(input: string, relayInput: string[]): Promise<Omit<Account, 'id' | 'color' | 'addedAt'>> {
  const { pubkey, bunker } = await connectBunker(input, nostrPool(), openSignerAuth);
  return nostrAccount(pubkey, relayInput, { bunker });
}

/** Account data for a public key: profile and relay list are looked up on the relays. */
export async function nostrAccount(
  pubkey: string,
  relayInput: string[],
  signing: Pick<NonNullable<Account['nostr']>, 'secretKey' | 'bunker'>,
): Promise<Omit<Account, 'id' | 'color' | 'addedAt'>> {
  let relays = relayInput.map(normalizeRelay).filter((r): r is string => !!r);
  if (!relays.length) relays = [...DEFAULT_RELAYS];
  const lookup = [...new Set([...relays, ...DEFAULT_RELAYS])];
  const [metaEvents, relayEvents] = await Promise.all([
    nostrPool().querySync(lookup, { kinds: [0], authors: [pubkey], limit: 5 }, { maxWait: MAX_WAIT }),
    nostrPool().querySync(lookup, { kinds: [10002], authors: [pubkey], limit: 5 }, { maxWait: MAX_WAIT }),
  ]);
  const own = newest(relayEvents)
    ?.tags.filter((t) => t[0] === 'r' && t[1])
    .map((t) => normalizeRelay(t[1]))
    .filter((r): r is string => !!r);
  if (own?.length) relays = [...new Set([...own, ...relays])].slice(0, 8);
  const meta = parseMeta(newest(metaEvents));
  return {
    protocol: 'nostr',
    software: 'nostr',
    server: 'Nostr',
    userId: pubkey,
    handle: meta.nip05?.replace(/^_@/, '') || shortNpub(pubkey),
    displayName: meta.display_name || meta.displayName || meta.name || shortNpub(pubkey),
    avatar: meta.picture || undefined,
    nostr: { pubkey, ...signing, relays, mediaServer: DEFAULT_MEDIA_SERVER },
    limits: { maxChars: 10000, maxMedia: 8, maxPollOptions: 10, supportsQuotes: true, supportsEdit: false },
  };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

const REPORT_TYPES: Record<ReportReason, string> = {
  spam: 'spam',
  violation: 'illegal',
  misleading: 'impersonation',
  sexual: 'nudity',
  rude: 'profanity',
  other: 'other',
};

/** Parent and root of a reply (NIP-10, including old positional tags). */
function threadRefs(ev: Event): { parent?: string; root?: string } {
  const r = nip10.parse(ev);
  return { parent: (r.reply ?? r.root)?.id, root: r.root?.id };
}

function tagValues(ev: Event | undefined, name: string): string[] {
  return ev ? ev.tags.filter((t) => t[0] === name && t[1]).map((t) => t[1]) : [];
}

function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

/** Reads a post or profile ID in any notation (hex, note1, nevent1, npub1, nprofile1, nostr: URI, web link). */
function decodeId(input: string): { type: 'post' | 'profile'; id: string } | undefined {
  const value = decodeURIComponent(input.trim()).replace(/^nostr:/, '');
  if (HEX64.test(value)) return { type: 'post', id: value.toLowerCase() };
  const code = value.match(/(npub|nprofile|note|nevent)1[02-9ac-hj-np-z]+/)?.[0];
  if (!code) return undefined;
  try {
    const d = nip19.decode(code);
    if (d.type === 'note') return { type: 'post', id: d.data };
    if (d.type === 'nevent') return { type: 'post', id: d.data.id };
    if (d.type === 'npub') return { type: 'profile', id: d.data };
    if (d.type === 'nprofile') return { type: 'profile', id: d.data.pubkey };
  } catch {
    /* not a NIP-19 code */
  }
  return undefined;
}

interface Stats {
  replies: number;
  reposts: number;
  likes: number;
  liked?: string;
  reposted?: string;
}

/** The user's mute list (NIP-51 kind 10000), split by entry type. */
interface MuteState {
  people: Set<string>;
  words: MutedWordRule[];
  threads: Set<string>;
}

/** Per-hydration view of the user's own lists, used by `toPost`. */
interface ViewerState {
  bookmarks: Set<string>;
  pins: Set<string>;
  mutes: MuteState;
}

/** Strips Markdown syntax well enough for a short plain-text preview. */
function markdownPreview(md: string, max = 400): string {
  const text = md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function firstTag(ev: { tags: string[][] }, name: string): string | undefined {
  return ev.tags.find((t) => t[0] === name)?.[1];
}

export class NostrClient implements NetworkClient {
  readonly features: ClientFeatures;
  private readonly pubkey: string;
  /** Signs and encrypts; missing for read-only accounts. */
  private readonly signerImpl?: NostrSigner;
  /** Opened private messages by gift-wrap / event ID (null: not readable). */
  private opened = new Map<string, Rumor | null>();
  private readonly relays: string[];
  private readonly mediaServer: string;

  private events = new Map<string, Event>();
  private metas = new Map<string, Meta>();
  private lists = new Map<string, { event?: Event; at: number }>();
  private dms?: { rumors: Rumor[]; at: number };
  /** Own lists as of the last hydration (bookmarks, pins, mutes). */
  private viewer: ViewerState = { bookmarks: new Set(), pins: new Set(), mutes: { people: new Set(), words: [], threads: new Set() } };

  constructor(public readonly account: Account) {
    const cred = account.nostr!;
    this.pubkey = cred.pubkey;
    if (cred.secretKey) this.signerImpl = new LocalSigner(hexToBytes(cred.secretKey));
    else if (cred.bunker) this.signerImpl = new RemoteSigner(cred.bunker, nostrPool(), openSignerAuth);
    const canSign = !!this.signerImpl;
    this.relays = cred.relays.length ? cred.relays : DEFAULT_RELAYS;
    this.mediaServer = (cred.mediaServer || DEFAULT_MEDIA_SERVER).replace(/\/+$/, '');
    this.features = {
      visibility: false,
      contentWarning: true,
      selfLabels: false,
      polls: canSign,
      quotes: true,
      edit: false,
      bookmarks: true,
      threadgate: false,
      customFeeds: false,
      hashtagsFollow: canSign,
      translation: false,
      scheduled: false,
      directMessages: canSign ? 'chat' : 'none',
      reposts: true,
      votes: false,
      titleRequired: false,
      communityRequired: false,
      mediaRequired: false,
      followUsers: true,
      likesTab: true,
      mediaGrid: false,
      video: true,
      maxChars: account.limits?.maxChars ?? 10000,
      maxMedia: account.limits?.maxMedia ?? 8,
    };
  }

  /** Read-only accounts cannot sign. */
  private get signer(): NostrSigner {
    if (!this.signerImpl) {
      throw new Error('Dieses Nostr-Konto ist nur zum Lesen angemeldet (öffentlicher Schlüssel). Melde dich mit dem privaten Schlüssel (nsec) oder einer Signier-App an, um zu schreiben.');
    }
    return this.signerImpl;
  }

  private get canSign(): boolean {
    return !!this.signerImpl;
  }

  // ---------------- Relays ----------------

  private async query(filter: Filter, relays = this.relays, maxWait = MAX_WAIT): Promise<Event[]> {
    const list = await nostrPool().querySync(relays, filter, { maxWait });
    const seen = new Set<string>();
    const out: Event[] = [];
    for (const ev of list) {
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      this.events.set(ev.id, ev);
      out.push(ev);
    }
    return out.sort((a, b) => b.created_at - a.created_at);
  }

  private async fetchEvents(ids: string[]): Promise<Event[]> {
    const missing = [...new Set(ids)].filter((id) => !this.events.has(id));
    for (let i = 0; i < missing.length; i += 100) await this.query({ ids: missing.slice(i, i + 100) });
    return ids.map((id) => this.events.get(id)).filter((e): e is Event => !!e);
  }

  private async fetchEvent(id: string): Promise<Event> {
    const [ev] = await this.fetchEvents([id]);
    if (!ev) throw new Error('Beitrag nicht gefunden – keines der Relays kennt ihn.');
    return ev;
  }

  private async publishEvent(template: Omit<EventTemplate, 'created_at'>, relays = this.relays): Promise<Event> {
    const ev = await this.signer.signEvent({ ...template, created_at: now() });
    const results = await Promise.allSettled(nostrPool().publish(relays, ev, { maxWait: 8000 }));
    if (!results.some((r) => r.status === 'fulfilled')) {
      const reason = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason;
      throw new Error(`Kein Relay hat den Beitrag angenommen${reason ? `: ${reason}` : ''}.`);
    }
    this.events.set(ev.id, ev);
    return ev;
  }

  /** Newest version of one of the user's replaceable lists (kind 3, 10000, 10003 …). */
  private async ownList(kind: number, force = false): Promise<Event | undefined> {
    const cached = this.lists.get(String(kind));
    if (cached && !force && Date.now() - cached.at < 60_000) return cached.event;
    const event = newest(await this.query({ kinds: [kind], authors: [this.pubkey], limit: 5 }));
    this.lists.set(String(kind), { event, at: Date.now() });
    return event;
  }

  /** Adds or removes a tag in one of the user's lists and publishes the new version. */
  private async editList(kind: number, tag: string[], add: boolean): Promise<void> {
    // Always start from the newest version on the relays so nothing is lost.
    const current = await this.ownList(kind, true);
    const tags = (current?.tags ?? []).filter((t) => !(t[0] === tag[0] && t[1] === tag[1]));
    if (add) tags.push(tag);
    const ev = await this.publishEvent({ kind, tags, content: current?.content ?? '' });
    this.lists.set(String(kind), { event: ev, at: Date.now() });
  }

  private async following(pubkey = this.pubkey): Promise<string[]> {
    const ev = pubkey === this.pubkey ? await this.ownList(3) : newest(await this.query({ kinds: [3], authors: [pubkey], limit: 3 }));
    return [...new Set(tagValues(ev, 'p').filter((p) => HEX64.test(p)))];
  }

  private async muted(): Promise<Set<string>> {
    return (await this.muteState()).people;
  }

  /** People, words, hashtags and threads on the user's mute list. */
  private async muteState(): Promise<MuteState> {
    const ev = await this.ownList(10000).catch(() => undefined);
    return {
      people: new Set(tagValues(ev, 'p')),
      words: [
        ...tagValues(ev, 'word').map((value) => ({ value, targets: ['content', 'tag'] })),
        ...tagValues(ev, 't').map((value) => ({ value, targets: ['tag'] })),
      ],
      threads: new Set(tagValues(ev, 'e')),
    };
  }

  /** Loads the lists that decide how posts are shown (bookmarked, pinned, muted). */
  private async loadViewer(): Promise<ViewerState> {
    const [mutes, bookmarks, pins] = await Promise.all([
      this.muteState(),
      this.canSign ? this.ownList(10003).catch(() => undefined) : Promise.resolve(undefined),
      this.ownList(10001).catch(() => undefined),
    ]);
    this.viewer = { mutes, bookmarks: new Set(tagValues(bookmarks, 'e')), pins: new Set(tagValues(pins, 'e')) };
    return this.viewer;
  }

  // ---------------- Profiles ----------------

  private async loadMetas(pubkeys: string[]): Promise<void> {
    const missing = [...new Set(pubkeys)].filter((p) => HEX64.test(p) && !this.metas.has(p));
    for (let i = 0; i < missing.length; i += 150) {
      const chunk = missing.slice(i, i + 150);
      const events = await this.query({ kinds: [0], authors: chunk }, this.relays, 3000).catch(() => []);
      for (const pk of chunk) this.metas.set(pk, parseMeta(newest(events.filter((e) => e.pubkey === pk))));
    }
  }

  private nameOf = (pk: string): string => {
    const m = this.metas.get(pk);
    return m?.name || m?.display_name || shortNpub(pk);
  };

  private author(pk: string): UAuthor {
    const m = this.metas.get(pk) ?? {};
    return {
      id: pk,
      handle: m.nip05?.replace(/^_@/, '') || shortNpub(pk),
      displayName: m.display_name || m.displayName || m.name || shortNpub(pk),
      avatar: m.picture || undefined,
      url: `https://njump.me/${nip19.npubEncode(pk)}`,
      bot: !!m.bot,
    };
  }

  private async profileOf(pk: string, details = false): Promise<UProfile> {
    await this.loadMetas([pk]);
    const m = this.metas.get(pk) ?? {};
    const a = this.author(pk);
    const desc = parseContent({ content: m.about ?? '', tags: [] }, this.nameOf);
    const profile: UProfile = {
      id: pk,
      sourceId: this.account.id,
      handle: a.handle,
      displayName: a.displayName,
      avatar: a.avatar,
      banner: m.banner || undefined,
      description: { text: desc.text, segments: desc.segments },
      url: a.url,
      fields: [
        ...(m.website ? [{ name: 'Website', value: `<a href="${encodeURI(m.website)}">${m.website.replace(/[<>&"]/g, '')}</a>` }] : []),
        ...(m.lud16 ? [{ name: 'Lightning', value: m.lud16.replace(/[<>&"]/g, '') }] : []),
        { name: 'Schlüssel', value: nip19.npubEncode(pk) },
      ],
      bot: a.bot,
      isSelf: pk === this.pubkey,
    };
    if (details) {
      const [mine, theirs, muted] = await Promise.all([this.following(), this.following(pk).catch((): string[] => []), this.muted()]);
      profile.followingCount = theirs.length;
      profile.relationship = {
        following: mine.includes(pk),
        followedBy: theirs.includes(this.pubkey),
        muting: muted.has(pk),
        blocking: false,
      };
    }
    return profile;
  }

  private async profiles(pubkeys: string[]): Promise<UProfile[]> {
    await this.loadMetas(pubkeys);
    return Promise.all([...new Set(pubkeys)].map((pk) => this.profileOf(pk)));
  }

  private actorKey(actor: string): string {
    if (HEX64.test(actor)) return actor.toLowerCase();
    const d = decodeId(actor);
    if (d?.type === 'profile') return d.id;
    throw new Error('Unbekanntes Nostr-Profil.');
  }

  // ---------------- Posts ----------------

  /** Counts and the user's own reactions for a set of notes. */
  private async stats(ids: string[]): Promise<Map<string, Stats>> {
    const out = new Map<string, Stats>(ids.map((id) => [id, { replies: 0, reposts: 0, likes: 0 }]));
    if (!ids.length) return out;
    const related = await this.query({ kinds: [1, 6, 7, 16], '#e': ids, limit: 1500 }, this.relays, 2500).catch(() => []);
    for (const ev of related) {
      if (ev.kind === 1) {
        const parent = threadRefs(ev).parent;
        const s = parent && out.get(parent);
        if (s) s.replies++;
        continue;
      }
      const target = tagValues(ev, 'e').filter((id) => out.has(id)).pop();
      const s = target && out.get(target);
      if (!s) continue;
      if (REPOST_KINDS.has(ev.kind)) {
        s.reposts++;
        if (ev.pubkey === this.pubkey) s.reposted = ev.id;
      } else if (ev.content !== '-') {
        s.likes++;
        if (ev.pubkey === this.pubkey) s.liked = ev.id;
      }
    }
    return out;
  }

  /** Target of a repost: embedded JSON (NIP-18) or the referenced ID. */
  private repostTarget(ev: Event): string | undefined {
    try {
      const inner = JSON.parse(ev.content) as Event;
      if (inner?.id && isPostKind(inner.kind) && typeof inner.content === 'string') {
        if (!this.events.has(inner.id)) this.events.set(inner.id, inner);
        return inner.id;
      }
    } catch {
      /* no embedded copy */
    }
    return tagValues(ev, 'e').pop();
  }

  /**
   * Turns events (notes and reposts) into posts: loads the notes they repost,
   * reply to and quote, the authors' profiles and the counts.
   */
  private async hydrate(input: Event[], opts: { parents?: boolean } = {}): Promise<UPost[]> {
    const viewer = await this.loadViewer();
    const muted = viewer.mutes.people;
    const events = input.filter((e) => (isPostKind(e.kind) || REPOST_KINDS.has(e.kind)) && !muted.has(e.pubkey));
    const targetOf = (e: Event) => (REPOST_KINDS.has(e.kind) ? this.events.get(this.repostTarget(e) ?? '') : e);
    const targets = events.filter((e) => REPOST_KINDS.has(e.kind)).map((e) => this.repostTarget(e)).filter((id): id is string => !!id);
    await this.fetchEvents(targets);
    const notes = events.map(targetOf).filter((e): e is Event => !!e && isPostKind(e.kind));

    const parentIds = opts.parents === false ? [] : notes.map((n) => threadRefs(n).parent).filter((id): id is string => !!id);
    const quoteIds = notes.flatMap((n) => [...tagValues(n, 'q'), ...parseContent(n).quotes]).filter((id) => HEX64.test(id));
    await this.fetchEvents([...parentIds, ...quoteIds]);

    const extra = [...parentIds, ...quoteIds].map((id) => this.events.get(id)).filter((e): e is Event => !!e);
    const pubkeys = [...events, ...notes, ...extra].flatMap((e) => [e.pubkey, ...tagValues(e, 'p').slice(0, 5)]);
    await this.loadMetas(pubkeys);
    const noteIds = [...new Set(notes.map((n) => n.id))];
    const [stats, polls] = await Promise.all([this.stats(noteIds), this.pollVotes(notes.filter((n) => n.kind === 1068))]);

    const posts: UPost[] = [];
    for (const ev of events) {
      const note = targetOf(ev);
      if (!note || !isPostKind(note.kind)) continue;
      const post = this.toPost(note, stats.get(note.id), opts.parents !== false);
      if (note.kind === 1068) post.poll = this.pollOf(note, polls.get(note.id) ?? []);
      if (REPOST_KINDS.has(ev.kind)) {
        post.repostedBy = this.author(ev.pubkey);
        post.sortAt = iso(ev.created_at);
        post.key = `${this.account.id}|${ev.id}`;
      }
      posts.push(post);
    }
    return posts;
  }

  /** Converts a note whose related data is already loaded. */
  private toPost(ev: Event, s: Stats = { replies: 0, reposts: 0, likes: 0 }, withContext = true, depth = 0): UPost {
    const article = ev.kind === 30023;
    const parsed = parseContent(article ? { content: '', tags: [] } : ev, this.nameOf);
    // Pictures and videos (NIP-68/71) carry their files in imeta tags only.
    if (ev.kind === 20 || ev.kind === 21 || ev.kind === 22) {
      const known = new Set(parsed.media.map((m) => m.url));
      for (const [url, meta] of imetaOf(ev.tags)) {
        const type = mediaType(url, meta.m) ?? (ev.kind === 20 ? 'image' : 'video');
        if (!known.has(url)) parsed.media.push(mediaFrom(url, meta, type));
      }
    }
    const title = article || ev.kind === 21 || ev.kind === 22 ? firstTag(ev, 'title') : undefined;
    let card = undefined as UPost['card'];
    if (article) {
      const summary = firstTag(ev, 'summary') || markdownPreview(ev.content);
      const naddr = nip19.naddrEncode({ kind: 30023, pubkey: ev.pubkey, identifier: firstTag(ev, 'd') ?? '', relays: this.relays.slice(0, 2) });
      parsed.text = summary;
      parsed.segments = [{ kind: 'text', text: summary }];
      card = { url: `https://njump.me/${naddr}`, title: title || 'Artikel', description: summary, image: firstTag(ev, 'image'), providerName: 'Nostr-Artikel' };
    }
    const mutedWord = ev.pubkey === this.pubkey ? undefined : matchMutedWord(this.viewer.mutes.words, { text: `${title ?? ''} ${parsed.text}`, tags: tagValues(ev, 't') });
    const refs = threadRefs(ev);
    const quoteId = tagValues(ev, 'q')[0] ?? parsed.quotes[0];
    const quoted = quoteId ? this.events.get(quoteId) : undefined;
    const parentEv = refs.parent ? this.events.get(refs.parent) : undefined;
    const cw = ev.tags.find((t) => t[0] === 'content-warning');
    const embed = parsed.firstLink ? detectEmbed(parsed.firstLink) : undefined;
    if (!card && embed && parsed.firstLink) card = { url: parsed.firstLink, embedUrl: embed.embedUrl, providerName: embed.provider };
    const rootId = refs.root ?? ev.id;
    const parentAuthor = parentEv?.pubkey ?? ev.tags.filter((t) => t[0] === 'p').pop()?.[1];
    return {
      key: `${this.account.id}|${ev.id}`,
      sourceId: this.account.id,
      protocol: 'nostr',
      id: ev.id,
      canonical: `nostr:${ev.id}`,
      url: `https://njump.me/${nip19.neventEncode({ id: ev.id, author: ev.pubkey })}`,
      author: this.author(ev.pubkey),
      createdAt: iso(ev.created_at),
      sortAt: iso(ev.created_at),
      title,
      content: { text: parsed.text, segments: parsed.segments },
      contentWarning: mutedWord ? `Stummgeschaltetes Wort: „${mutedWord}“` : cw ? cw[1] || 'Inhaltswarnung' : undefined,
      sensitive: !!cw || !!mutedWord,
      hideReason: mutedWord ? `Stummgeschaltetes Wort: „${mutedWord}“` : undefined,
      media: parsed.media,
      card,
      quote:
        depth === 0 && quoteId
          ? quoted && isPostKind(quoted.kind)
            ? this.toPost(quoted, undefined, false, depth + 1)
            : { unavailable: true, reason: 'Zitierter Beitrag nicht gefunden' }
          : undefined,
      isReply: !!refs.parent,
      parent: withContext && depth === 0 && parentEv && isPostKind(parentEv.kind) ? this.toPost(parentEv, undefined, false, depth + 1) : undefined,
      replyTo: refs.parent ? { id: refs.parent, authorId: parentAuthor, handle: parentAuthor ? this.author(parentAuthor).handle : undefined } : undefined,
      replyRoot: refs.root ? { id: refs.root } : undefined,
      visibility: 'public',
      counts: { replies: s.replies, reposts: s.reposts, likes: s.likes },
      viewer: {
        liked: !!s.liked,
        likeRef: s.liked,
        reposted: !!s.reposted,
        repostRef: s.reposted,
        bookmarked: this.viewer.bookmarks.has(ev.id),
        pinned: ev.pubkey === this.pubkey && this.viewer.pins.has(ev.id),
        threadMuted: this.viewer.mutes.threads.has(rootId),
      },
      isOwn: ev.pubkey === this.pubkey,
    };
  }

  private async notePage(filter: Filter, cursor?: string, opts: { onlyMedia?: boolean; noReplies?: boolean } = {}): Promise<Page<UPost>> {
    const until = cursor ? Number(cursor) : undefined;
    let events = await this.query({ ...filter, limit: PAGE_SIZE, ...(until ? { until } : {}) });
    const oldest = events[events.length - 1]?.created_at;
    if (opts.noReplies) events = events.filter((e) => !isPostKind(e.kind) || !threadRefs(e).parent);
    let items = await this.hydrate(events);
    if (opts.onlyMedia) items = items.filter((p) => p.media.length && !p.repostedBy);
    return { items, cursor: oldest && events.length ? String(oldest - 1) : undefined };
  }

  // ---------------- Feeds ----------------

  async listFeeds(): Promise<FeedDescriptor[]> {
    const feeds: FeedDescriptor[] = [
      { id: 'home', name: 'Folge ich', kind: 'home', pinned: true },
      { id: 'global', name: 'Global', kind: 'federated', pinned: true, description: 'Alle Beiträge auf deinen Relays' },
    ];
    const lists = await this.getLists().catch(() => []);
    lists.forEach((l) => feeds.push({ id: `list:${l.id}`, name: l.name, kind: 'list', description: l.description }));
    if ((await this.getFollowedHashtags().catch(() => [])).length) {
      feeds.push({ id: 'tags', name: 'Gefolgte Hashtags', kind: 'hashtag', description: 'Beiträge mit den Hashtags, denen du folgst' });
    }
    feeds.push({ id: 'articles', name: 'Artikel', kind: 'discover', description: 'Lange Texte (NIP-23) der Personen, denen du folgst' });
    feeds.push({ id: 'bookmarks', name: 'Lesezeichen', kind: 'bookmarks' });
    return feeds;
  }

  async getFeed(feedId: string, cursor?: string): Promise<Page<UPost>> {
    if (feedId === 'home') {
      const authors = await this.following();
      if (!authors.length) return { items: [] };
      return this.notePage({ kinds: FEED_KINDS, authors: [...authors, this.pubkey].slice(0, 1000) }, cursor);
    }
    if (feedId === 'global') return this.notePage({ kinds: POST_KINDS }, cursor);
    if (feedId === 'tags') {
      const tags = await this.getFollowedHashtags();
      if (!tags.length) return { items: [] };
      return this.notePage({ kinds: POST_KINDS, '#t': tags.map((t) => t.toLowerCase()) }, cursor);
    }
    if (feedId === 'articles') {
      const authors = await this.following();
      if (!authors.length) return { items: [] };
      return this.notePage({ kinds: [30023], authors: authors.slice(0, 1000) }, cursor);
    }
    if (feedId === 'bookmarks') {
      if (cursor) return { items: [] };
      const ids = tagValues(await this.ownList(10003), 'e').reverse();
      await this.fetchEvents(ids);
      return { items: await this.hydrate(ids.map((id) => this.events.get(id)).filter((e): e is Event => !!e)) };
    }
    if (feedId.startsWith('list:')) return this.getListFeed(feedId.slice(5), cursor);
    if (feedId.startsWith('tag:')) return this.getHashtagFeed(feedId.slice(4), cursor);
    throw new Error(`Unbekannter Feed: ${feedId}`);
  }

  async getAuthorFeed(actor: string, filter: AuthorFeedFilter, cursor?: string): Promise<Page<UPost>> {
    const pk = this.actorKey(actor);
    if (filter === 'pinned') {
      if (cursor) return { items: [] };
      const pins = newest(await this.query({ kinds: [10001], authors: [pk], limit: 3 }));
      const ids = tagValues(pins, 'e');
      await this.fetchEvents(ids);
      const items = await this.hydrate(ids.map((id) => this.events.get(id)).filter((e): e is Event => !!e));
      return { items: items.map((p) => ({ ...p, pinned: true, reason: 'Angepinnt' })) };
    }
    if (filter === 'likes') {
      const until = cursor ? Number(cursor) : undefined;
      const reactions = await this.query({ kinds: [7], authors: [pk], limit: PAGE_SIZE, ...(until ? { until } : {}) });
      const ids = reactions.filter((r) => r.content !== '-').map((r) => tagValues(r, 'e').pop()).filter((id): id is string => !!id);
      await this.fetchEvents(ids);
      const items = await this.hydrate(ids.map((id) => this.events.get(id)).filter((e): e is Event => !!e));
      const oldest = reactions[reactions.length - 1]?.created_at;
      return { items, cursor: oldest ? String(oldest - 1) : undefined };
    }
    return this.notePage({ kinds: filter === 'media' ? [1, 20, 21, 22] : FEED_KINDS, authors: [pk] }, cursor, { onlyMedia: filter === 'media', noReplies: filter === 'posts' });
  }

  getHashtagFeed(tag: string, cursor?: string): Promise<Page<UPost>> {
    return this.notePage({ kinds: POST_KINDS, '#t': [tag.replace(/^#/, '').toLowerCase()] }, cursor);
  }

  private postId(postOrId: string | UPost): string {
    if (typeof postOrId !== 'string') {
      if (postOrId.protocol === 'nostr') return postOrId.id;
      throw new Error('Dieser Beitrag stammt nicht aus Nostr.');
    }
    const d = decodeId(postOrId);
    if (d?.type === 'post') return d.id;
    throw new Error('Unbekannte Beitrags-ID.');
  }

  async getThread(postId: string): Promise<UThread> {
    const id = this.postId(postId);
    const focusEv = await this.fetchEvent(id);
    const rootId = threadRefs(focusEv).root ?? id;
    const [inThread, direct] = await Promise.all([
      this.query({ kinds: [1], '#e': [rootId], limit: 500 }),
      rootId !== id ? this.query({ kinds: [1], '#e': [id], limit: 200 }) : Promise.resolve([]),
    ]);
    const all = new Map<string, Event>([...inThread, ...direct].map((e) => [e.id, e]));

    // Walk up the chain of parents.
    const chain: Event[] = [];
    let cursor = threadRefs(focusEv).parent;
    for (let i = 0; cursor && i < 30; i++) {
      const ev = this.events.get(cursor) ?? (await this.fetchEvents([cursor]))[0];
      if (!ev) break;
      chain.unshift(ev);
      cursor = threadRefs(ev).parent;
    }

    const children = new Map<string, Event[]>();
    for (const ev of all.values()) {
      const parent = threadRefs(ev).parent;
      if (!parent) continue;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent)!.push(ev);
    }
    const below: Event[] = [];
    const collect = (pid: string, depth: number) => {
      if (depth > 8) return;
      for (const c of children.get(pid) ?? []) {
        below.push(c);
        collect(c.id, depth + 1);
      }
    };
    collect(id, 0);

    const posts = await this.hydrate([focusEv, ...chain, ...below], { parents: false });
    const byId = new Map(posts.map((p) => [p.id, p]));
    const build = (pid: string, depth: number): UThreadNode[] =>
      depth > 8
        ? []
        : (children.get(pid) ?? [])
            .sort((a, b) => a.created_at - b.created_at)
            .map((c) => byId.get(c.id) && { post: byId.get(c.id)!, replies: build(c.id, depth + 1) })
            .filter((n): n is UThreadNode => !!n);
    return {
      focus: byId.get(id) ?? this.toPost(focusEv),
      ancestors: chain.map((e) => byId.get(e.id)).filter((p): p is UPost => !!p),
      replies: build(id, 0),
    };
  }

  async getPost(postId: string): Promise<UPost> {
    const ev = await this.fetchEvent(this.postId(postId));
    const [post] = await this.hydrate([ev]);
    if (!post) throw new Error('Beitrag nicht gefunden.');
    return post;
  }

  async getLikedBy(postId: string): Promise<Page<UProfile>> {
    const reactions = await this.query({ kinds: [7], '#e': [this.postId(postId)], limit: 200 });
    return { items: await this.profiles(reactions.filter((r) => r.content !== '-').map((r) => r.pubkey)) };
  }

  async getRepostedBy(postId: string): Promise<Page<UProfile>> {
    const reposts = await this.query({ kinds: [6, 16], '#e': [this.postId(postId)], limit: 200 });
    return { items: await this.profiles(reposts.map((r) => r.pubkey)) };
  }

  async getQuotes(postId: string): Promise<Page<UPost>> {
    const events = await this.query({ kinds: POST_KINDS, '#q': [this.postId(postId)], limit: PAGE_SIZE });
    return { items: await this.hydrate(events) };
  }

  // ---------------- Interactions ----------------

  async like(post: UPost) {
    const kind = this.events.get(post.id)?.kind ?? 1;
    const ev = await this.publishEvent({ kind: 7, content: '+', tags: [['e', post.id], ['p', post.author.id], ['k', String(kind)]] });
    return ev.id;
  }

  async unlike(post: UPost) {
    let ref = post.viewer.likeRef;
    if (!ref) ref = (await this.query({ kinds: [7], authors: [this.pubkey], '#e': [post.id], limit: 5 }))[0]?.id;
    if (ref) await this.deleteEvents([ref], 7);
  }

  async repost(post: UPost) {
    const original = this.events.get(post.id);
    // Notes are reposted with kind 6, every other kind with a generic repost (kind 16).
    const kind = !original || original.kind === 1 ? 6 : 16;
    const tags = [['e', post.id, this.relays[0]], ['p', post.author.id]];
    if (kind === 16) tags.push(['k', String(original!.kind)]);
    const ev = await this.publishEvent({ kind, content: original ? JSON.stringify(original) : '', tags });
    return ev.id;
  }

  async unrepost(post: UPost) {
    let ref = post.viewer.repostRef;
    if (!ref) ref = (await this.query({ kinds: [6, 16], authors: [this.pubkey], '#e': [post.id], limit: 5 }))[0]?.id;
    if (ref) await this.deleteEvents([ref], this.events.get(ref)?.kind ?? 6);
  }

  async bookmark(post: UPost) {
    await this.editList(10003, ['e', post.id], true);
  }

  async unbookmark(post: UPost) {
    await this.editList(10003, ['e', post.id], false);
  }

  private async deleteEvents(ids: string[], kind: number) {
    await this.publishEvent({ kind: 5, content: '', tags: [...ids.map((id) => ['e', id]), ['k', String(kind)]] });
    ids.forEach((id) => this.events.delete(id));
  }

  async deletePost(post: UPost) {
    await this.deleteEvents([post.id], this.events.get(post.id)?.kind ?? 1);
  }

  async pinPost(post: UPost, pin: boolean) {
    await this.editList(10001, ['e', post.id], pin);
  }

  async report(target: { post?: UPost; profile?: UProfile }, reason: ReportReason, comment: string) {
    const type = REPORT_TYPES[reason];
    const tags: string[][] = [];
    if (target.post) tags.push(['e', target.post.id, type], ['p', target.post.author.id]);
    else if (target.profile) tags.push(['p', target.profile.id, type]);
    await this.publishEvent({ kind: 1984, content: comment, tags });
  }

  // ---------------- Polls (NIP-88) ----------------

  /** Latest vote (kind 1018) per person for each poll. */
  private async pollVotes(polls: Event[]): Promise<Map<string, Event[]>> {
    const out = new Map<string, Event[]>(polls.map((p) => [p.id, []]));
    if (!polls.length) return out;
    const relays = [...new Set([...this.relays, ...polls.flatMap((p) => tagValues(p, 'relay').map(normalizeRelay).filter((r): r is string => !!r))])];
    const votes = await this.query({ kinds: [1018], '#e': polls.map((p) => p.id), limit: 2000 }, relays, 2500).catch(() => []);
    for (const poll of polls) {
      const ends = Number(firstTag(poll, 'endsAt')) || Infinity;
      const latest = new Map<string, Event>();
      for (const v of votes) {
        if (!tagValues(v, 'e').includes(poll.id) || v.created_at > ends) continue;
        const prev = latest.get(v.pubkey);
        if (!prev || v.created_at > prev.created_at) latest.set(v.pubkey, v);
      }
      out.set(poll.id, [...latest.values()]);
    }
    return out;
  }

  private pollOf(poll: Event, votes: Event[]): UPoll {
    const options = poll.tags.filter((t) => t[0] === 'option' && t[1]).map((t) => ({ id: t[1], title: t[2] ?? t[1] }));
    const multiple = firstTag(poll, 'polltype') === 'multiplechoice';
    const counts = new Map<string, number>();
    let own: string[] | undefined;
    for (const v of votes) {
      let chosen = [...new Set(tagValues(v, 'response'))].filter((id) => options.some((o) => o.id === id));
      if (!multiple) chosen = chosen.slice(0, 1);
      chosen.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1));
      if (v.pubkey === this.pubkey) own = chosen;
    }
    const ends = Number(firstTag(poll, 'endsAt'));
    return {
      id: poll.id,
      options: options.map((o) => ({ title: o.title, votes: counts.get(o.id) ?? 0 })),
      multiple,
      expiresAt: ends ? iso(ends) : undefined,
      expired: !!ends && ends <= now(),
      votesCount: [...counts.values()].reduce((a, b) => a + b, 0),
      votersCount: votes.length,
      voted: !!own?.length,
      ownVotes: own?.map((id) => options.findIndex((o) => o.id === id)).filter((i) => i >= 0),
    };
  }

  async votePoll(post: UPost, choices: number[]): Promise<UPost['poll']> {
    const poll = this.events.get(post.id) ?? (await this.fetchEvent(post.id));
    const options = poll.tags.filter((t) => t[0] === 'option' && t[1]).map((t) => t[1]);
    const chosen = choices.map((i) => options[i]).filter((id): id is string => !!id);
    if (!chosen.length) throw new Error('Bitte wähle eine Antwort aus.');
    const relays = [...new Set([...tagValues(poll, 'relay').map(normalizeRelay).filter((r): r is string => !!r), ...this.relays])];
    await this.publishEvent({ kind: 1018, content: '', tags: [['e', poll.id], ...chosen.map((id) => ['response', id])] }, relays);
    const votes = await this.pollVotes([poll]);
    return this.pollOf(poll, votes.get(poll.id) ?? []);
  }

  // ---------------- Muting: threads, words, hashtags ----------------

  async muteThread(post: UPost, mute: boolean) {
    await this.editList(10000, ['e', post.replyRoot?.id ?? post.id], mute);
  }

  async getMutedWords(): Promise<UMutedWord[]> {
    const ev = await this.ownList(10000, true);
    return [
      ...tagValues(ev, 'word').map((value): UMutedWord => ({ id: `word:${value}`, value, targets: ['content', 'tag'] })),
      ...tagValues(ev, 't').map((value): UMutedWord => ({ id: `t:${value}`, value: `#${value}`, targets: ['tag'] })),
    ];
  }

  /** Words go into `word` tags, hashtags (or "hashtags only" entries) into `t` tags. */
  private mutedWordTag(word: UMutedWord): string[] {
    const value = word.value.trim();
    if (value.startsWith('#') || !word.targets.includes('content')) return ['t', value.replace(/^#/, '').toLowerCase()];
    return ['word', value.toLowerCase()];
  }

  async addMutedWord(word: UMutedWord) {
    await this.editList(10000, this.mutedWordTag(word), true);
  }

  async removeMutedWord(word: UMutedWord) {
    const [type, value] = word.id?.split(/:(.*)/s) ?? [];
    await this.editList(10000, type && value !== undefined ? [type, value] : this.mutedWordTag(word), false);
  }

  // ---------------- Followed hashtags (NIP-51 interests) ----------------

  async getFollowedHashtags(): Promise<string[]> {
    return tagValues(await this.ownList(10015), 't');
  }

  async followHashtag(tag: string, follow: boolean) {
    await this.editList(10015, ['t', tag.replace(/^#/, '').toLowerCase()], follow);
  }

  // ---------------- Zaps (NIP-57) ----------------

  /**
   * Creates a Lightning invoice for a zap to the author of a post. The zap
   * request is signed here; paying the invoice is up to the user's wallet
   * (opened through a `lightning:` link).
   */
  async zap(post: UPost, sats: number, comment = ''): Promise<string> {
    const target = this.events.get(post.id) ?? (await this.fetchEvent(post.id));
    const metaEvent = newest(await this.query({ kinds: [0], authors: [target.pubkey], limit: 3 }));
    const meta = parseMeta(metaEvent);
    if (!metaEvent || (!meta.lud16 && !meta.lud06)) throw new Error('Diese Person hat keine Lightning-Adresse angegeben und kann keine Zaps empfangen.');
    // nostr-tools keeps its own fetch reference; hand it the app's (which can
    // make cross-origin requests in the desktop and mobile apps).
    nip57.useFetchImplementation(globalThis.fetch.bind(globalThis));
    const endpoint = await nip57.getZapEndpoint(metaEvent);
    if (!endpoint) throw new Error('Die Lightning-Adresse dieser Person nimmt keine Zaps an.');
    const msats = Math.round(sats * 1000);
    const request = await this.signer.signEvent(nip57.makeZapRequest({ event: target, amount: msats, comment, relays: this.relays.slice(0, 4) }));
    const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}amount=${msats}&nostr=${encodeURIComponent(JSON.stringify(request))}`;
    const res = await fetch(url);
    const data = (await res.json().catch(() => ({}))) as { pr?: string; reason?: string };
    if (!res.ok || !data.pr) throw new Error(`Die Rechnung konnte nicht erstellt werden${data.reason ? `: ${data.reason}` : ''}.`);
    return data.pr;
  }

  // ---------------- Composing ----------------

  /** Uploads a file to the Blossom media server (BUD-02) and returns its URL. */
  private async upload(file: File): Promise<{ url: string; sha256: string; type: string; size: number }> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    const auth = await this.signer.signEvent({
      kind: 24242,
      created_at: now(),
      content: `Upload ${file.name}`,
      tags: [
        ['t', 'upload'],
        ['x', hash],
        ['expiration', String(now() + 600)],
      ],
    });
    const res = await fetch(`${this.mediaServer}/upload`, {
      method: 'PUT',
      headers: { Authorization: `Nostr ${btoa(JSON.stringify(auth))}`, 'Content-Type': file.type || 'application/octet-stream' },
      body: bytes,
    });
    if (!res.ok) throw new Error(`Hochladen fehlgeschlagen (${res.headers.get('x-reason') ?? `HTTP ${res.status}`}).`);
    const blob = (await res.json()) as { url?: string; sha256?: string; type?: string; size?: number };
    if (!blob.url) throw new Error('Der Medienserver hat keine Adresse zurückgegeben.');
    return { url: blob.url, sha256: blob.sha256 ?? hash, type: blob.type ?? file.type, size: blob.size ?? file.size };
  }

  async publish(draft: ComposeDraft): Promise<UPost | undefined> {
    const { content: text, tags } = tagsForText(draft.text.trim());
    let content = text;
    for (const m of draft.media) {
      const up = await this.upload(m.file);
      content += `${content ? '\n' : ''}${up.url}`;
      const imeta = ['imeta', `url ${up.url}`, `m ${up.type}`, `x ${up.sha256}`, `size ${up.size}`];
      if (m.alt) imeta.push(`alt ${m.alt}`);
      if (m.width && m.height) imeta.push(`dim ${m.width}x${m.height}`);
      tags.push(imeta);
    }
    if (draft.quote && draft.quote.protocol !== 'nostr') {
      // Posts from other networks are attached as a link.
      const link = draft.quote.url ?? draft.quote.canonical;
      if (/^https?:\/\//.test(link)) content += `${content ? '\n\n' : ''}${link}`;
    } else if (draft.quote) {
      const nevent = nip19.neventEncode({ id: draft.quote.id, author: draft.quote.author.id });
      content += `${content ? '\n\n' : ''}nostr:${nevent}`;
      tags.push(['q', draft.quote.id, this.relays[0] ?? '', draft.quote.author.id], ['p', draft.quote.author.id]);
    }
    if (draft.replyTo) {
      const parent = draft.replyTo;
      const rootId = parent.replyRoot?.id ?? parent.id;
      // NIP-10 marked tags: root and the direct parent.
      tags.push(['e', rootId, this.relays[0] ?? '', 'root']);
      if (rootId !== parent.id) tags.push(['e', parent.id, this.relays[0] ?? '', 'reply', parent.author.id]);
      // Notify everybody in the conversation.
      const parentEv = this.events.get(parent.id);
      for (const p of new Set([parent.author.id, ...tagValues(parentEv, 'p')])) if (p !== this.pubkey) tags.push(['p', p]);
    }
    if (draft.contentWarning) tags.push(['content-warning', draft.contentWarning]);
    else if (draft.sensitive) tags.push(['content-warning', '']);
    let kind = 1;
    if (draft.poll && draft.poll.options.filter((o) => o.trim()).length >= 2) {
      // NIP-88 poll: the text is the question, options get short IDs.
      kind = 1068;
      draft.poll.options
        .map((o) => o.trim())
        .filter(Boolean)
        .forEach((label, i) => tags.push(['option', `o${i + 1}`, label]));
      tags.push(['polltype', draft.poll.multiple ? 'multiplechoice' : 'singlechoice']);
      if (draft.poll.expiresIn) tags.push(['endsAt', String(now() + draft.poll.expiresIn)]);
      this.relays.slice(0, 3).forEach((r) => tags.push(['relay', r]));
    }
    // Remove duplicate p tags.
    const seen = new Set<string>();
    const unique = tags.filter((t) => {
      const key = t[0] === 'p' ? `p${t[1]}` : JSON.stringify(t);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const ev = await this.publishEvent({ kind, content, tags: unique });
    const [post] = await this.hydrate([ev]).catch(() => [this.toPost(ev)]);
    return post;
  }

  // ---------------- Profiles & relationships ----------------

  getProfile(actor: string): Promise<UProfile> {
    return this.profileOf(this.actorKey(actor), true);
  }

  async getFollowers(actor: string): Promise<Page<UProfile>> {
    const lists = await this.query({ kinds: [3], '#p': [this.actorKey(actor)], limit: 200 });
    return { items: await this.profiles(lists.map((l) => l.pubkey)) };
  }

  async getFollowing(actor: string): Promise<Page<UProfile>> {
    return { items: await this.profiles((await this.following(this.actorKey(actor))).slice(0, 300)) };
  }

  async follow(p: UProfile) {
    await this.editList(3, ['p', p.id], true);
  }

  async unfollow(p: UProfile) {
    await this.editList(3, ['p', p.id], false);
  }

  async mute(p: UProfile, mute: boolean) {
    await this.editList(10000, ['p', p.id], mute);
  }

  /** Nostr has no blocking; the closest thing is muting. */
  async block(p: UProfile, block: boolean) {
    await this.mute(p, block);
  }

  async getMutes(): Promise<Page<UProfile>> {
    return { items: await this.profiles([...(await this.muted())]) };
  }

  /** NIP-05 address, website and Lightning address of the user's profile. */
  async getProfileLinks(): Promise<NostrProfileLinks> {
    const meta = parseMeta(newest(await this.query({ kinds: [0], authors: [this.pubkey], limit: 5 })));
    return { nip05: meta.nip05 ?? '', website: meta.website ?? '', lud16: meta.lud16 ?? '' };
  }

  async updateProfile(input: { displayName?: string; description?: string; avatar?: File; banner?: File; links?: Partial<NostrProfileLinks> }) {
    const current = newest(await this.query({ kinds: [0], authors: [this.pubkey], limit: 5 }));
    const meta: Meta & Record<string, unknown> = { ...parseMeta(current) };
    if (input.displayName !== undefined) {
      meta.display_name = input.displayName;
      meta.name ||= input.displayName;
    }
    if (input.description !== undefined) meta.about = input.description;
    if (input.avatar) meta.picture = (await this.upload(input.avatar)).url;
    if (input.banner) meta.banner = (await this.upload(input.banner)).url;
    for (const [k, v] of Object.entries(input.links ?? {})) {
      const value = v?.trim();
      if (value) meta[k] = value;
      else delete meta[k];
    }
    await this.publishEvent({ kind: 0, content: JSON.stringify(meta), tags: current?.tags ?? [] });
    this.metas.set(this.pubkey, meta);
  }

  // ---------------- Notifications ----------------

  private get seenKey() {
    return `amf.nostr-seen.${this.account.id}`;
  }

  private lastSeen(): number {
    try {
      return Number(localStorage.getItem(this.seenKey)) || 0;
    } catch {
      return 0;
    }
  }

  async getNotifications(cursor?: string, filter: 'all' | 'mentions' = 'all'): Promise<Page<UNotification>> {
    const until = cursor ? Number(cursor) : undefined;
    const kinds = filter === 'mentions' ? POST_KINDS : [...POST_KINDS, 6, 7, 16, 9735];
    const mutes = await this.muteState();
    const inMutedThread = (e: Event) => [...tagValues(e, 'e'), e.id].some((id) => mutes.threads.has(id));
    const events = (await this.query({ kinds, '#p': [this.pubkey], limit: 60, ...(until ? { until } : {}) })).filter(
      (e) => e.pubkey !== this.pubkey && !mutes.people.has(e.pubkey) && !inMutedThread(e),
    );
    const oldest = events[events.length - 1]?.created_at;
    const notes = events.filter((e) => isPostKind(e.kind));
    const subjects = events.filter((e) => !isPostKind(e.kind)).map((e) => tagValues(e, 'e').pop()).filter((id): id is string => !!id);
    await this.fetchEvents(subjects);
    const zapSenders = events.filter((e) => e.kind === 9735).map((e) => this.zapSender(e)).filter((p): p is string => !!p);
    await this.loadMetas([...events.map((e) => e.pubkey), ...zapSenders]);
    const posts = new Map((await this.hydrate(notes)).map((p) => [p.id, p]));
    const own = new Map(
      (await this.hydrate(subjects.map((id) => this.events.get(id)).filter((e): e is Event => !!e && isPostKind(e.kind)), { parents: false })).map((p) => [p.id, p]),
    );
    const seen = this.lastSeen();
    const items: UNotification[] = [];
    for (const ev of events) {
      const base = { key: `${this.account.id}|${ev.id}`, sourceId: this.account.id, id: ev.id, createdAt: iso(ev.created_at), isRead: ev.created_at <= seen };
      if (isPostKind(ev.kind)) {
        const post = posts.get(ev.id);
        if (!post) continue;
        const parent = threadRefs(ev).parent;
        const parentEv = parent ? this.events.get(parent) : undefined;
        const type = tagValues(ev, 'q').length ? 'quote' : parentEv?.pubkey === this.pubkey ? 'reply' : 'mention';
        items.push({ ...base, type, actors: [this.author(ev.pubkey)], post });
      } else if (ev.kind === 9735) {
        const sender = this.zapSender(ev);
        const sats = this.zapAmount(ev);
        items.push({
          ...base,
          type: 'other',
          actors: sender ? [this.author(sender)] : [],
          subject: own.get(tagValues(ev, 'e').pop() ?? ''),
          fallback: { title: 'Zap', summary: sats ? `${sats.toLocaleString('de-DE')} Sats` : undefined },
        });
      } else {
        const subject = own.get(tagValues(ev, 'e').pop() ?? '');
        // Reactions with "-" are dislikes, which the app does not show.
        if (!subject || (ev.kind === 7 && ev.content === '-')) continue;
        items.push({ ...base, type: REPOST_KINDS.has(ev.kind) ? 'repost' : 'like', actors: [this.author(ev.pubkey)], subject });
      }
    }
    return { items, cursor: oldest ? String(oldest - 1) : undefined };
  }

  /** Sender of a zap receipt (NIP-57): the pubkey of the embedded zap request. */
  private zapSender(ev: Event): string | undefined {
    try {
      const request = JSON.parse(ev.tags.find((t) => t[0] === 'description')?.[1] ?? '');
      return typeof request?.pubkey === 'string' ? request.pubkey : undefined;
    } catch {
      return undefined;
    }
  }

  /** Amount of a zap in sats, read from the zap request or the bolt11 invoice. */
  private zapAmount(ev: Event): number | undefined {
    try {
      const request = JSON.parse(ev.tags.find((t) => t[0] === 'description')?.[1] ?? '');
      const msats = Number(request?.tags?.find((t: string[]) => t[0] === 'amount')?.[1]);
      if (msats) return Math.round(msats / 1000);
    } catch {
      /* fall through */
    }
    const m = ev.tags.find((t) => t[0] === 'bolt11')?.[1]?.match(/^lnbc(\d+)([munp]?)/i);
    if (!m) return undefined;
    const unit: Record<string, number> = { '': 1e8, m: 1e5, u: 100, n: 0.1, p: 0.0001 };
    return Math.round(Number(m[1]) * unit[m[2].toLowerCase()]);
  }

  async getUnreadCount() {
    const since = this.lastSeen();
    if (!since) return 0;
    const events = await this.query({ kinds: [...POST_KINDS, 6, 7, 16, 9735], '#p': [this.pubkey], since: since + 1, limit: 100 }, this.relays, 2500);
    return events.filter((e) => e.pubkey !== this.pubkey).length;
  }

  async markNotificationsRead() {
    try {
      localStorage.setItem(this.seenKey, String(now()));
    } catch {
      /* storage not available */
    }
  }

  // ---------------- Search & explore ----------------

  async search(query: string, kind: SearchKind, cursor?: string): Promise<SearchResults> {
    const q = query.trim();
    const empty: SearchResults = { posts: [], profiles: [], tags: [] };
    // Keys, note IDs, links and NIP-05 addresses are looked up directly.
    const direct = decodeId(q);
    if (direct?.type === 'profile') return { ...empty, profiles: [await this.getProfile(direct.id)] };
    if (direct?.type === 'post') return { ...empty, posts: [await this.getPost(direct.id)] };
    if (/^[^\s@]*@[^\s@]+\.[^\s@]+$/.test(q) && (kind === 'people' || kind === 'top')) {
      const pk = await this.nip05(q).catch(() => undefined);
      if (pk) return { ...empty, profiles: [await this.getProfile(pk)] };
    }
    if (kind === 'tags') {
      const tag = q.replace(/^#/, '').toLowerCase();
      return { ...empty, tags: tag ? [{ kind: 'tag', name: tag }] : [] };
    }
    const relays = [...new Set([...SEARCH_RELAYS])];
    if (kind === 'people') {
      const metas = await this.query({ kinds: [0], search: q, limit: 30 }, relays);
      metas.forEach((m) => this.metas.set(m.pubkey, parseMeta(m)));
      return { ...empty, profiles: await this.profiles(metas.map((m) => m.pubkey)) };
    }
    if (q.startsWith('#') && !q.includes(' ')) {
      const page = await this.getHashtagFeed(q, cursor);
      return { ...empty, posts: page.items, cursor: page.cursor };
    }
    const until = cursor ? Number(cursor) : undefined;
    const events = await this.query({ kinds: POST_KINDS, search: q, limit: PAGE_SIZE, ...(until ? { until } : {}) }, relays);
    const oldest = events[events.length - 1]?.created_at;
    return { ...empty, posts: await this.hydrate(events), cursor: oldest ? String(oldest - 1) : undefined };
  }

  /** Resolves a NIP-05 address (name@domain) to a public key. */
  private async nip05(address: string): Promise<string | undefined> {
    const [name, domain] = address.replace(/^@/, '').split('@');
    const res = await fetch(`https://${domain}/.well-known/nostr.json?name=${encodeURIComponent(name || '_')}`);
    if (!res.ok) return undefined;
    const data = (await res.json()) as { names?: Record<string, string> };
    const pk = data.names?.[name || '_'] ?? data.names?.[(name || '_').toLowerCase()];
    return pk && HEX64.test(pk) ? pk : undefined;
  }

  /** Hashtags used by the most people on the account's relays in the last day. */
  async getTrends(): Promise<UTrend[]> {
    const events = await this.query({ kinds: POST_KINDS, since: now() - 86_400, limit: 500 }, this.relays, 3000).catch(() => []);
    const people = new Map<string, Set<string>>();
    for (const ev of events) {
      for (const tag of new Set(tagValues(ev, 't').map((t) => t.toLowerCase().replace(/^#/, '')))) {
        if (!tag || tag.length > 40) continue;
        if (!people.has(tag)) people.set(tag, new Set());
        people.get(tag)!.add(ev.pubkey);
      }
    }
    return [...people.entries()]
      .filter(([, who]) => who.size >= 2)
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, 15)
      .map(([name, who]) => ({ kind: 'tag', name, accounts: who.size, uses: events.filter((e) => tagValues(e, 't').some((t) => t.toLowerCase() === name)).length }));
  }

  /** People followed by many of the people the user follows. */
  async getSuggestedProfiles(): Promise<UProfile[]> {
    const mine = await this.following();
    if (!mine.length) return [];
    const exclude = new Set([...mine, this.pubkey, ...(await this.muted())]);
    const sample = [...mine].sort(() => Math.random() - 0.5).slice(0, 60);
    const lists = await this.query({ kinds: [3], authors: sample, limit: sample.length * 2 }, this.relays, 3000).catch(() => []);
    const latest = new Map<string, Event>();
    for (const l of lists) if (!latest.has(l.pubkey)) latest.set(l.pubkey, l);
    const score = new Map<string, number>();
    for (const l of latest.values()) for (const pk of new Set(tagValues(l, 'p'))) if (HEX64.test(pk) && !exclude.has(pk)) score.set(pk, (score.get(pk) ?? 0) + 1);
    const best = [...score.entries()]
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([pk]) => pk);
    return this.profiles(best);
  }

  // ---------------- Lists (NIP-51 follow sets) ----------------

  private async followSet(listId: string): Promise<Event | undefined> {
    const [pk, d] = [listId.slice(0, 64), listId.slice(65)];
    return newest(await this.query({ kinds: [30000], authors: [pk], '#d': [d], limit: 3 }));
  }

  async getLists(actor?: string): Promise<UList[]> {
    const pk = actor ? this.actorKey(actor) : this.pubkey;
    const events = await this.query({ kinds: [30000], authors: [pk], limit: 100 });
    const byD = new Map<string, Event>();
    for (const ev of events) {
      const d = ev.tags.find((t) => t[0] === 'd')?.[1];
      if (d === undefined || byD.has(d)) continue;
      byD.set(d, ev);
    }
    return [...byD.entries()]
      .filter(([, ev]) => tagValues(ev, 'p').length || ev.tags.some((t) => t[0] === 'title'))
      .map(([d, ev]) => ({
        id: `${pk}:${d}`,
        name: ev.tags.find((t) => t[0] === 'title' || t[0] === 'name')?.[1] || d,
        description: ev.tags.find((t) => t[0] === 'description')?.[1],
        avatar: ev.tags.find((t) => t[0] === 'image')?.[1],
        memberCount: tagValues(ev, 'p').length,
        purpose: 'curate' as const,
      }));
  }

  async getListFeed(listId: string, cursor?: string): Promise<Page<UPost>> {
    const authors = tagValues(await this.followSet(listId), 'p');
    if (!authors.length) return { items: [] };
    return this.notePage({ kinds: FEED_KINDS, authors }, cursor);
  }

  async getListMembers(listId: string): Promise<Page<UProfile>> {
    return { items: await this.profiles(tagValues(await this.followSet(listId), 'p')) };
  }

  async createList(input: { name: string; description?: string }): Promise<UList> {
    const d = crypto.randomUUID().slice(0, 8);
    const tags = [['d', d], ['title', input.name], ...(input.description ? [['description', input.description]] : [])];
    await this.publishEvent({ kind: 30000, content: '', tags });
    return { id: `${this.pubkey}:${d}`, name: input.name, description: input.description, memberCount: 0, purpose: 'curate' };
  }

  async deleteList(listId: string) {
    const d = listId.slice(65);
    const ev = await this.followSet(listId);
    await this.publishEvent({ kind: 5, content: '', tags: [['a', `30000:${this.pubkey}:${d}`], ...(ev ? [['e', ev.id]] : []), ['k', '30000']] });
    // Relays that ignore deletions get an empty list instead.
    await this.publishEvent({ kind: 30000, content: '', tags: [['d', d]] }).catch(() => undefined);
  }

  private async editFollowSet(listId: string, pk: string, add: boolean) {
    if (!listId.startsWith(`${this.pubkey}:`)) throw new Error('Nur eigene Listen können geändert werden.');
    const current = await this.followSet(listId);
    const tags = (current?.tags ?? [['d', listId.slice(65)]]).filter((t) => !(t[0] === 'p' && t[1] === pk));
    if (add) tags.push(['p', pk]);
    await this.publishEvent({ kind: 30000, content: current?.content ?? '', tags });
  }

  async addToList(listId: string, profile: UProfile) {
    await this.editFollowSet(listId, profile.id, true);
  }

  async removeFromList(listId: string, profile: UProfile) {
    await this.editFollowSet(listId, profile.id, false);
  }

  // ---------------- Direct messages (NIP-17) ----------------

  private async loadDms(force = false): Promise<Rumor[]> {
    if (!this.canSign) throw new NotSupportedError('Direktnachrichten mit einem Nur-Lesen-Konto');
    if (this.dms && !force && Date.now() - this.dms.at < 30_000) return this.dms.rumors;
    const signer = this.signer;
    // With a remote signer every message costs two round trips to the signer
    // app, so fewer older messages are loaded.
    const limit = signer.remote ? 150 : 500;
    const [wraps, legacyIn, legacyOut] = await Promise.all([
      this.query({ kinds: [1059], '#p': [this.pubkey], limit }),
      this.query({ kinds: [4], '#p': [this.pubkey], limit: limit / 2 }).catch(() => []),
      this.query({ kinds: [4], authors: [this.pubkey], limit: limit / 2 }).catch(() => []),
    ]);
    const open = async (ev: Event): Promise<Rumor | null> => {
      try {
        if (ev.kind === 1059) {
          const r = await unwrapMessage(signer, ev);
          return r && (r.kind === 14 || r.kind === 15) ? r : null;
        }
        // Older direct messages (NIP-04, kind 4), still sent by many apps.
        const other = ev.pubkey === this.pubkey ? tagValues(ev, 'p')[0] : ev.pubkey;
        if (!other || !HEX64.test(other)) return null;
        const content = await signer.nip04Decrypt(other, ev.content);
        return { id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, kind: 4, content, tags: [['p', ev.pubkey === this.pubkey ? other : this.pubkey]] };
      } catch {
        return null; // not for us, damaged, or the signer refused
      }
    };
    // Only messages not opened before; a few at a time.
    const todo = [...wraps, ...legacyIn, ...legacyOut].filter((ev) => !this.opened.has(ev.id));
    for (let i = 0; i < todo.length; i += 8) {
      const chunk = todo.slice(i, i + 8);
      const results = await Promise.all(chunk.map(open));
      chunk.forEach((ev, k) => this.opened.set(ev.id, results[k]));
    }
    const known = new Map<string, Rumor>();
    for (const r of this.opened.values()) if (r) known.set(r.id, r);
    const rumors = [...known.values()].sort((a, b) => b.created_at - a.created_at);
    this.dms = { rumors, at: Date.now() };
    return rumors;
  }

  private convoOf(r: Rumor): string {
    const people = new Set([r.pubkey, ...tagValues(r as Event, 'p')]);
    people.delete(this.pubkey);
    return people.size ? [...people].sort().join(',') : this.pubkey;
  }

  private readKey(convoId: string) {
    return `amf.nostr-read.${this.account.id}.${convoId}`;
  }

  private lastRead(convoId: string): number {
    try {
      return Number(localStorage.getItem(this.readKey(convoId))) || 0;
    } catch {
      return 0;
    }
  }

  private message(r: Rumor, convoId: string): UMessage {
    const parsed = parseContent(r, this.nameOf);
    return {
      id: r.id,
      convoId,
      sender: this.author(r.pubkey),
      fromSelf: r.pubkey === this.pubkey,
      text: parsed.text,
      segments: parsed.segments,
      createdAt: iso(r.created_at),
      media: parsed.media.length ? parsed.media : undefined,
    };
  }

  async listConversations(): Promise<Page<UConversation>> {
    const rumors = await this.loadDms();
    const convos = new Map<string, Rumor[]>();
    for (const r of rumors) {
      const id = this.convoOf(r);
      if (!convos.has(id)) convos.set(id, []);
      convos.get(id)!.push(r);
    }
    await this.loadMetas([...convos.keys()].flatMap((id) => id.split(',')));
    const follows = new Set(await this.following().catch(() => []));
    return {
      items: [...convos.entries()].map(([id, list]) => {
        const last = list[0];
        const read = this.lastRead(id);
        const members = id.split(',');
        const answered = list.some((r) => r.pubkey === this.pubkey);
        return {
          id,
          sourceId: this.account.id,
          members: members.map((pk) => this.author(pk)),
          lastMessage: { text: parseContent(last, this.nameOf).text || '📎', createdAt: iso(last.created_at), fromSelf: last.pubkey === this.pubkey },
          unread: list.filter((r) => r.pubkey !== this.pubkey && r.created_at > read).length,
          status: answered || members.some((m) => follows.has(m)) ? 'accepted' : 'request',
        } satisfies UConversation;
      }),
    };
  }

  async getMessages(convoId: string): Promise<Page<UMessage>> {
    const rumors = (await this.loadDms()).filter((r) => this.convoOf(r) === convoId);
    await this.loadMetas([...rumors.map((r) => r.pubkey), ...convoId.split(',')]);
    return { items: rumors.map((r) => this.message(r, convoId)) };
  }

  async sendMessage(convoId: string, text: string): Promise<UMessage | undefined> {
    const recipients = convoId.split(',').filter((pk) => pk !== this.pubkey);
    const createdAt = now();
    // Conversations that so far only used NIP-04 are answered the same way, so
    // that apps without NIP-17 support still receive the reply.
    const history = (this.dms?.rumors ?? []).filter((r) => this.convoOf(r) === convoId);
    if (recipients.length === 1 && history.length && history.every((r) => r.kind === 4)) {
      const ev = await this.publishEvent({ kind: 4, content: await this.signer.nip04Encrypt(recipients[0], text), tags: [['p', recipients[0]]] });
      this.dms = undefined;
      return { id: ev.id, convoId, sender: this.author(this.pubkey), fromSelf: true, text, createdAt: iso(ev.created_at) };
    }
    const wraps = await giftWrapMessage(this.signer, this.pubkey, recipients, text, createdAt);
    // Deliver to the recipients' preferred DM relays (kind 10050) and our own.
    const inbox = await this.query({ kinds: [10050], authors: recipients, limit: 20 }).catch(() => []);
    const dmRelays = inbox.flatMap((e) => tagValues(e, 'relay')).map(normalizeRelay).filter((r): r is string => !!r);
    const targets = [...new Set([...this.relays, ...dmRelays])];
    const results = await Promise.allSettled(wraps.flatMap((w) => nostrPool().publish(targets, w, { maxWait: 8000 })));
    if (!results.some((r) => r.status === 'fulfilled')) throw new Error('Die Nachricht konnte an kein Relay gesendet werden.');
    this.dms = undefined;
    return {
      id: `local-${createdAt}`,
      convoId,
      sender: this.author(this.pubkey),
      fromSelf: true,
      text,
      createdAt: iso(createdAt),
    };
  }

  async startConversation(p: UProfile) {
    if (!this.canSign) throw new NotSupportedError('Direktnachrichten mit einem Nur-Lesen-Konto');
    return p.id;
  }

  async markConversationRead(convoId: string) {
    try {
      localStorage.setItem(this.readKey(convoId), String(now()));
    } catch {
      /* storage not available */
    }
  }

  async getMessageUnreadCount() {
    if (!this.canSign) return 0;
    const p = await this.listConversations().catch(() => ({ items: [] as UConversation[] }));
    return p.items.reduce((n, c) => n + (c.status === 'request' ? 0 : c.unread), 0);
  }

  // ---------------- Misc ----------------

  async typeahead(query: string): Promise<UProfile[]> {
    const q = query.replace(/^@/, '').toLowerCase();
    if (!q) return [];
    // People the user follows first, then a search on the search relays.
    await this.loadMetas((await this.following().catch(() => [])).slice(0, 300));
    const local = [...this.metas.entries()]
      .filter(([, m]) => [m.name, m.display_name, m.nip05].some((v) => v?.toLowerCase().includes(q)))
      .slice(0, 6)
      .map(([pk]) => pk);
    if (local.length >= 6) return this.profiles(local);
    const found = await this.query({ kinds: [0], search: q, limit: 8 }, SEARCH_RELAYS, 2500).catch(() => []);
    found.forEach((m) => this.metas.set(m.pubkey, parseMeta(m)));
    return this.profiles([...new Set([...local, ...found.map((f) => f.pubkey)])].slice(0, 8));
  }

  async resolveUrl(url: string) {
    return decodeId(url);
  }
}
