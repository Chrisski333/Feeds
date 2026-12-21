/**
 * Nostr (Notes and Other Stuff Transmitted by Relays).
 *
 * There is no server account: a person is a key pair, and signed events are
 * stored on relays (WebSocket servers). The app signs events locally with the
 * secret key and talks to the account's relays directly. Supported:
 * - NIP-01 notes (kind 1), profiles (kind 0), NIP-02 follow lists (kind 3)
 * - NIP-10 replies and threads, NIP-18 reposts (kind 6) and quotes (`q` tags)
 * - NIP-25 reactions (kind 7) as likes, NIP-09 deletions (kind 5)
 * - NIP-27 references in the text, NIP-92 media descriptions (`imeta`)
 * - NIP-36 content warnings, NIP-56 reports (kind 1984)
 * - NIP-51 lists: mutes (10000), bookmarks (10003), follow sets (30000)
 * - NIP-65 relay lists (10002) at sign-in, NIP-50 search on search relays
 * - NIP-17 private direct messages (gift-wrapped, NIP-44 encrypted)
 * - Blossom (BUD-02) media uploads
 * Accounts added with only a public key (npub) are read-only.
 */
import { SimplePool } from 'nostr-tools/pool';
import { finalizeEvent, getPublicKey, generateSecretKey, type Event, type EventTemplate } from 'nostr-tools/pure';
import type { Filter } from 'nostr-tools/filter';
import * as nip10 from 'nostr-tools/nip10';
import * as nip17 from 'nostr-tools/nip17';
import * as nip19 from 'nostr-tools/nip19';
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
  UNotification,
  UPost,
  UProfile,
  UThread,
  UThreadNode,
  UTrend,
} from './types';
import { parseContent, shortNpub, tagsForText } from './nostr-content';
import { detectEmbed } from '../lib/embeds';

/** Relays used when an account has none of its own. */
export const DEFAULT_RELAYS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.nostr.band'];
/** Relays that support full-text search (NIP-50). */
export const SEARCH_RELAYS = ['wss://relay.nostr.band', 'wss://search.nos.today'];
/** Media server for uploads (Blossom). */
export const DEFAULT_MEDIA_SERVER = 'https://blossom.primal.net';

/** How long to wait for relays to answer a query. */
const MAX_WAIT = 4000;
const PAGE_SIZE = 40;

/** One pool (WebSocket connections) for all Nostr accounts. */
let sharedPool: SimplePool | undefined;
function pool(): SimplePool {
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
export function parseKey(input: string): { pubkey: string; secretKey?: string } {
  const value = input.trim().replace(/^nostr:/, '');
  if (HEX64.test(value)) {
    const secretKey = value.toLowerCase();
    return { pubkey: getPublicKey(hexToBytes(secretKey)), secretKey };
  }
  let decoded: nip19.DecodedResult;
  try {
    decoded = nip19.decode(value);
  } catch {
    throw new Error('Das ist kein gültiger Nostr-Schlüssel (nsec1…, npub1… oder 64 Hex-Zeichen).');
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
  bot?: boolean;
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
export async function loginNostr(key: string, relayInput: string[]): Promise<Omit<Account, 'id' | 'color' | 'addedAt'>> {
  const { pubkey, secretKey } = parseKey(key);
  let relays = relayInput.map(normalizeRelay).filter((r): r is string => !!r);
  if (!relays.length) relays = [...DEFAULT_RELAYS];
  const lookup = [...new Set([...relays, ...DEFAULT_RELAYS])];
  const [metaEvents, relayEvents] = await Promise.all([
    pool().querySync(lookup, { kinds: [0], authors: [pubkey], limit: 5 }, { maxWait: MAX_WAIT }),
    pool().querySync(lookup, { kinds: [10002], authors: [pubkey], limit: 5 }, { maxWait: MAX_WAIT }),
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
    nostr: { pubkey, secretKey, relays, mediaServer: DEFAULT_MEDIA_SERVER },
    limits: { maxChars: 10000, maxMedia: 8, supportsQuotes: true, supportsEdit: false },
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

interface Rumor {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  content: string;
  tags: string[][];
}

export class NostrClient implements NetworkClient {
  readonly features: ClientFeatures;
  private readonly pubkey: string;
  private readonly secret?: Uint8Array;
  private readonly relays: string[];
  private readonly mediaServer: string;

  private events = new Map<string, Event>();
  private metas = new Map<string, Meta>();
  private lists = new Map<string, { event?: Event; at: number }>();
  private dms?: { rumors: Rumor[]; at: number };

  constructor(public readonly account: Account) {
    const cred = account.nostr!;
    this.pubkey = cred.pubkey;
    this.secret = cred.secretKey ? hexToBytes(cred.secretKey) : undefined;
    this.relays = cred.relays.length ? cred.relays : DEFAULT_RELAYS;
    this.mediaServer = (cred.mediaServer || DEFAULT_MEDIA_SERVER).replace(/\/+$/, '');
    this.features = {
      visibility: false,
      contentWarning: true,
      selfLabels: false,
      polls: false,
      quotes: true,
      edit: false,
      bookmarks: true,
      threadgate: false,
      customFeeds: false,
      hashtagsFollow: false,
      translation: false,
      scheduled: false,
      directMessages: this.secret ? 'chat' : 'none',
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
  private get key(): Uint8Array {
    if (!this.secret) throw new Error('Dieses Nostr-Konto ist nur zum Lesen angemeldet (öffentlicher Schlüssel). Melde dich mit dem privaten Schlüssel (nsec) an, um zu schreiben.');
    return this.secret;
  }

  // ---------------- Relays ----------------

  private async query(filter: Filter, relays = this.relays, maxWait = MAX_WAIT): Promise<Event[]> {
    const list = await pool().querySync(relays, filter, { maxWait });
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
    const ev = finalizeEvent({ ...template, created_at: now() }, this.key);
    const results = await Promise.allSettled(pool().publish(relays, ev, { maxWait: 8000 }));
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
    return new Set(tagValues(await this.ownList(10000).catch(() => undefined), 'p'));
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
    const related = await this.query({ kinds: [1, 6, 7], '#e': ids, limit: 1500 }, this.relays, 2500).catch(() => []);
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
      if (ev.kind === 6) {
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
      if (inner?.id && inner.kind === 1 && typeof inner.content === 'string') {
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
    const muted = await this.muted();
    const events = input.filter((e) => (e.kind === 1 || e.kind === 6) && !muted.has(e.pubkey));
    const targets = events.filter((e) => e.kind === 6).map((e) => this.repostTarget(e)).filter((id): id is string => !!id);
    await this.fetchEvents(targets);
    const notes = events.map((e) => (e.kind === 6 ? this.events.get(this.repostTarget(e) ?? '') : e)).filter((e): e is Event => !!e && e.kind === 1);

    const parentIds = opts.parents === false ? [] : notes.map((n) => threadRefs(n).parent).filter((id): id is string => !!id);
    const quoteIds = notes.flatMap((n) => [...tagValues(n, 'q'), ...parseContent(n).quotes]);
    await this.fetchEvents([...parentIds, ...quoteIds]);

    const extra = [...parentIds, ...quoteIds].map((id) => this.events.get(id)).filter((e): e is Event => !!e);
    const pubkeys = [...events, ...notes, ...extra].flatMap((e) => [e.pubkey, ...tagValues(e, 'p').slice(0, 5)]);
    await this.loadMetas(pubkeys);
    const stats = await this.stats([...new Set(notes.map((n) => n.id))]);

    const posts: UPost[] = [];
    for (const ev of events) {
      const note = ev.kind === 6 ? this.events.get(this.repostTarget(ev) ?? '') : ev;
      if (!note || note.kind !== 1) continue;
      const post = this.toPost(note, stats.get(note.id), opts.parents !== false);
      if (ev.kind === 6) {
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
    const parsed = parseContent(ev, this.nameOf);
    const refs = threadRefs(ev);
    const quoteId = tagValues(ev, 'q')[0] ?? parsed.quotes[0];
    const quoted = quoteId ? this.events.get(quoteId) : undefined;
    const parentEv = refs.parent ? this.events.get(refs.parent) : undefined;
    const cw = ev.tags.find((t) => t[0] === 'content-warning');
    const embed = parsed.firstLink ? detectEmbed(parsed.firstLink) : undefined;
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
      content: { text: parsed.text, segments: parsed.segments },
      contentWarning: cw ? cw[1] || 'Inhaltswarnung' : undefined,
      sensitive: !!cw,
      media: parsed.media,
      card: embed && parsed.firstLink ? { url: parsed.firstLink, embedUrl: embed.embedUrl, providerName: embed.provider } : undefined,
      quote: depth === 0 && quoteId ? (quoted && quoted.kind === 1 ? this.toPost(quoted, undefined, false, depth + 1) : { unavailable: true, reason: 'Zitierter Beitrag nicht gefunden' }) : undefined,
      isReply: !!refs.parent,
      parent: withContext && depth === 0 && parentEv?.kind === 1 ? this.toPost(parentEv, undefined, false, depth + 1) : undefined,
      replyTo: refs.parent ? { id: refs.parent, authorId: parentAuthor, handle: parentAuthor ? this.author(parentAuthor).handle : undefined } : undefined,
      replyRoot: refs.root ? { id: refs.root } : undefined,
      visibility: 'public',
      counts: { replies: s.replies, reposts: s.reposts, likes: s.likes },
      viewer: { liked: !!s.liked, likeRef: s.liked, reposted: !!s.reposted, repostRef: s.reposted },
      isOwn: ev.pubkey === this.pubkey,
    };
  }

  private async notePage(filter: Filter, cursor?: string, opts: { onlyMedia?: boolean; noReplies?: boolean } = {}): Promise<Page<UPost>> {
    const until = cursor ? Number(cursor) : undefined;
    let events = await this.query({ ...filter, limit: PAGE_SIZE, ...(until ? { until } : {}) });
    const oldest = events[events.length - 1]?.created_at;
    if (opts.noReplies) events = events.filter((e) => e.kind !== 1 || !threadRefs(e).parent);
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
    feeds.push({ id: 'bookmarks', name: 'Lesezeichen', kind: 'bookmarks' });
    return feeds;
  }

  async getFeed(feedId: string, cursor?: string): Promise<Page<UPost>> {
    if (feedId === 'home') {
      const authors = await this.following();
      if (!authors.length) return { items: [] };
      return this.notePage({ kinds: [1, 6], authors: [...authors, this.pubkey].slice(0, 1000) }, cursor);
    }
    if (feedId === 'global') return this.notePage({ kinds: [1] }, cursor);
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
    return this.notePage({ kinds: filter === 'media' ? [1] : [1, 6], authors: [pk] }, cursor, { onlyMedia: filter === 'media', noReplies: filter === 'posts' });
  }

  getHashtagFeed(tag: string, cursor?: string): Promise<Page<UPost>> {
    return this.notePage({ kinds: [1], '#t': [tag.replace(/^#/, '').toLowerCase()] }, cursor);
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
    const reposts = await this.query({ kinds: [6], '#e': [this.postId(postId)], limit: 200 });
    return { items: await this.profiles(reposts.map((r) => r.pubkey)) };
  }

  async getQuotes(postId: string): Promise<Page<UPost>> {
    const events = await this.query({ kinds: [1], '#q': [this.postId(postId)], limit: PAGE_SIZE });
    return { items: await this.hydrate(events) };
  }

  // ---------------- Interactions ----------------

  async like(post: UPost) {
    const ev = await this.publishEvent({ kind: 7, content: '+', tags: [['e', post.id], ['p', post.author.id], ['k', '1']] });
    return ev.id;
  }

  async unlike(post: UPost) {
    let ref = post.viewer.likeRef;
    if (!ref) ref = (await this.query({ kinds: [7], authors: [this.pubkey], '#e': [post.id], limit: 5 }))[0]?.id;
    if (ref) await this.deleteEvents([ref], 7);
  }

  async repost(post: UPost) {
    const original = this.events.get(post.id);
    const ev = await this.publishEvent({ kind: 6, content: original ? JSON.stringify(original) : '', tags: [['e', post.id, this.relays[0]], ['p', post.author.id]] });
    return ev.id;
  }

  async unrepost(post: UPost) {
    let ref = post.viewer.repostRef;
    if (!ref) ref = (await this.query({ kinds: [6], authors: [this.pubkey], '#e': [post.id], limit: 5 }))[0]?.id;
    if (ref) await this.deleteEvents([ref], 6);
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
    await this.deleteEvents([post.id], 1);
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

  // ---------------- Composing ----------------

  /** Uploads a file to the Blossom media server (BUD-02) and returns its URL. */
  private async upload(file: File): Promise<{ url: string; sha256: string; type: string; size: number }> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    const auth = finalizeEvent(
      {
        kind: 24242,
        created_at: now(),
        content: `Upload ${file.name}`,
        tags: [
          ['t', 'upload'],
          ['x', hash],
          ['expiration', String(now() + 600)],
        ],
      },
      this.key,
    );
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
    // Remove duplicate p tags.
    const seen = new Set<string>();
    const unique = tags.filter((t) => {
      const key = t[0] === 'p' ? `p${t[1]}` : JSON.stringify(t);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const ev = await this.publishEvent({ kind: 1, content, tags: unique });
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

  async updateProfile(input: { displayName?: string; description?: string; avatar?: File; banner?: File }) {
    const current = newest(await this.query({ kinds: [0], authors: [this.pubkey], limit: 5 }));
    const meta: Meta & Record<string, unknown> = { ...parseMeta(current) };
    if (input.displayName !== undefined) {
      meta.display_name = input.displayName;
      meta.name ||= input.displayName;
    }
    if (input.description !== undefined) meta.about = input.description;
    if (input.avatar) meta.picture = (await this.upload(input.avatar)).url;
    if (input.banner) meta.banner = (await this.upload(input.banner)).url;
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
    const kinds = filter === 'mentions' ? [1] : [1, 6, 7, 9735];
    const muted = await this.muted();
    const events = (await this.query({ kinds, '#p': [this.pubkey], limit: 60, ...(until ? { until } : {}) })).filter((e) => e.pubkey !== this.pubkey && !muted.has(e.pubkey));
    const oldest = events[events.length - 1]?.created_at;
    const notes = events.filter((e) => e.kind === 1);
    const subjects = events.filter((e) => e.kind !== 1).map((e) => tagValues(e, 'e').pop()).filter((id): id is string => !!id);
    await this.fetchEvents(subjects);
    const zapSenders = events.filter((e) => e.kind === 9735).map((e) => this.zapSender(e)).filter((p): p is string => !!p);
    await this.loadMetas([...events.map((e) => e.pubkey), ...zapSenders]);
    const posts = new Map((await this.hydrate(notes)).map((p) => [p.id, p]));
    const own = new Map(
      (await this.hydrate(subjects.map((id) => this.events.get(id)).filter((e): e is Event => !!e && e.kind === 1), { parents: false })).map((p) => [p.id, p]),
    );
    const seen = this.lastSeen();
    const items: UNotification[] = [];
    for (const ev of events) {
      const base = { key: `${this.account.id}|${ev.id}`, sourceId: this.account.id, id: ev.id, createdAt: iso(ev.created_at), isRead: ev.created_at <= seen };
      if (ev.kind === 1) {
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
        if (!subject) continue;
        items.push({ ...base, type: ev.kind === 6 ? 'repost' : 'like', actors: [this.author(ev.pubkey)], subject });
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
    const events = await this.query({ kinds: [1, 6, 7, 9735], '#p': [this.pubkey], since: since + 1, limit: 100 }, this.relays, 2500);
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
    const events = await this.query({ kinds: [1], search: q, limit: PAGE_SIZE, ...(until ? { until } : {}) }, relays);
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

  async getTrends(): Promise<UTrend[]> {
    return [];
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
    return this.notePage({ kinds: [1, 6], authors }, cursor);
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
    if (!this.secret) throw new NotSupportedError('Direktnachrichten mit einem Nur-Lesen-Konto');
    if (this.dms && !force && Date.now() - this.dms.at < 30_000) return this.dms.rumors;
    const wraps = await this.query({ kinds: [1059], '#p': [this.pubkey], limit: 500 });
    const known = new Map((this.dms?.rumors ?? []).map((r) => [r.id, r]));
    for (const w of wraps) {
      try {
        const r = nip17.unwrapEvent(w, this.secret) as Rumor;
        if (r.kind === 14 || r.kind === 15) known.set(r.id, r);
      } catch {
        /* not for us or damaged */
      }
    }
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
    const wraps = nip17.wrapManyEvents(this.key, recipients.map((publicKey) => ({ publicKey })), text, undefined, undefined, createdAt);
    // Deliver to the recipients' preferred DM relays (kind 10050) and our own.
    const inbox = await this.query({ kinds: [10050], authors: recipients, limit: 20 }).catch(() => []);
    const dmRelays = inbox.flatMap((e) => tagValues(e, 'relay')).map(normalizeRelay).filter((r): r is string => !!r);
    const targets = [...new Set([...this.relays, ...dmRelays])];
    const results = await Promise.allSettled(wraps.flatMap((w) => pool().publish(targets, w, { maxWait: 8000 })));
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
    if (!this.secret) throw new NotSupportedError('Direktnachrichten mit einem Nur-Lesen-Konto');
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
    if (!this.secret) return 0;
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
