/**
 * Signing and encryption for Nostr accounts.
 *
 * An account signs either with its secret key inside the app
 * ({@link LocalSigner}) or through a remote signer (NIP-46, "bunker",
 * {@link RemoteSigner}): a signer app such as Amber or nsec.app keeps the
 * secret key and answers signing and encryption requests that travel over
 * relays. The rest of the Nostr client only talks to {@link NostrSigner}.
 *
 * Private messages (NIP-17) are built and opened here as well, because the
 * seal inside a gift wrap has to be signed and encrypted with the user's key,
 * which a remote signer never hands out.
 */
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, verifyEvent, type Event, type EventTemplate } from 'nostr-tools/pure';
import * as nip04 from 'nostr-tools/nip04';
import * as nip44 from 'nostr-tools/nip44';
import * as nip59 from 'nostr-tools/nip59';
import { BunkerSigner, createNostrConnectURI, parseBunkerInput, type BunkerPointer } from 'nostr-tools/nip46';
import type { SimplePool } from 'nostr-tools/pool';

export interface NostrSigner {
  signEvent(template: EventTemplate): Promise<Event>;
  nip04Encrypt(pubkey: string, text: string): Promise<string>;
  nip04Decrypt(pubkey: string, data: string): Promise<string>;
  nip44Encrypt(pubkey: string, text: string): Promise<string>;
  nip44Decrypt(pubkey: string, data: string): Promise<string>;
  /** `true` when every request is a round trip to another device. */
  readonly remote: boolean;
}

/** Signs with a secret key held by the app. */
export class LocalSigner implements NostrSigner {
  readonly remote = false;
  constructor(private readonly secretKey: Uint8Array) {}

  async signEvent(template: EventTemplate) {
    return finalizeEvent(template, this.secretKey);
  }
  async nip04Encrypt(pubkey: string, text: string) {
    return nip04.encrypt(this.secretKey, pubkey, text);
  }
  async nip04Decrypt(pubkey: string, data: string) {
    return nip04.decrypt(this.secretKey, pubkey, data);
  }
  async nip44Encrypt(pubkey: string, text: string) {
    return nip44.v2.encrypt(text, nip44.v2.utils.getConversationKey(this.secretKey, pubkey));
  }
  async nip44Decrypt(pubkey: string, data: string) {
    return nip44.v2.decrypt(data, nip44.v2.utils.getConversationKey(this.secretKey, pubkey));
  }
}

/** Connection data of a remote signer as stored in the account. */
export interface BunkerCredentials {
  /** Public key of the remote signer (not necessarily the user's key) */
  pubkey: string;
  relays: string[];
  /** The app's own key for the conversation with the signer (hex) */
  clientSecretKey: string;
}

/** How long to wait for an answer; the user may have to confirm on the phone. */
const REMOTE_TIMEOUT = 90_000;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Signs through a remote signer (NIP-46). The connection is opened on first
 * use; after the first `connect` the signer recognises the app by its client
 * key, so later sessions need no new approval of the connection itself.
 */
export class RemoteSigner implements NostrSigner {
  readonly remote = true;
  private signer?: BunkerSigner;

  constructor(
    private readonly bunker: BunkerCredentials,
    private readonly pool: SimplePool,
    private readonly onAuth: (url: string) => void,
  ) {}

  private get conn(): BunkerSigner {
    this.signer ??= BunkerSigner.fromBunker(
      hexToBytes(this.bunker.clientSecretKey),
      { pubkey: this.bunker.pubkey, relays: this.bunker.relays, secret: null },
      { pool: this.pool, onauth: this.onAuth, timeout: REMOTE_TIMEOUT, skipSwitchRelays: true },
    );
    return this.signer;
  }

  private async call<T>(what: string, fn: (s: BunkerSigner) => Promise<T>): Promise<T> {
    try {
      return await fn(this.conn);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      throw new Error(`Die Signier-App hat nicht geantwortet (${what}): ${reason}. Ist sie geöffnet und mit dem Internet verbunden?`);
    }
  }

  signEvent(template: EventTemplate) {
    return this.call('Signieren', (s) => s.signEvent(template)) as Promise<Event>;
  }
  nip04Encrypt(pubkey: string, text: string) {
    return this.call('Verschlüsseln', (s) => s.nip04Encrypt(pubkey, text));
  }
  nip04Decrypt(pubkey: string, data: string) {
    return this.call('Entschlüsseln', (s) => s.nip04Decrypt(pubkey, data));
  }
  nip44Encrypt(pubkey: string, text: string) {
    return this.call('Verschlüsseln', (s) => s.nip44Encrypt(pubkey, text));
  }
  nip44Decrypt(pubkey: string, data: string) {
    return this.call('Entschlüsseln', (s) => s.nip44Decrypt(pubkey, data));
  }
}

/** Permissions the app asks the signer for when connecting. */
const PERMISSIONS = ['sign_event', 'nip04_encrypt', 'nip04_decrypt', 'nip44_encrypt', 'nip44_decrypt'];
const CLIENT = { name: 'AUTEVICO Mediaverse Feeds', url: 'https://github.com/Chrisski333/Feeds' };

/** Relays used for `nostrconnect://` links when the user gives none. */
export const CONNECT_RELAYS = ['wss://relay.nsec.app', 'wss://relay.damus.io', 'wss://nos.lol'];

/**
 * Connects to a signer with a `bunker://` link or a NIP-05 address that
 * publishes one. Returns the user's public key and the data to store.
 */
export async function connectBunker(
  input: string,
  pool: SimplePool,
  onAuth: (url: string) => void,
): Promise<{ pubkey: string; bunker: BunkerCredentials }> {
  const pointer: BunkerPointer | null = await parseBunkerInput(input.trim()).catch(() => null);
  if (!pointer || !pointer.relays.length) {
    throw new Error('Das ist kein gültiger Bunker-Link (bunker://…) und keine Adresse, unter der ein Signierdienst zu finden ist.');
  }
  const clientSecretKey = generateSecretKey();
  const signer = BunkerSigner.fromBunker(clientSecretKey, pointer, { pool, onauth: onAuth, timeout: REMOTE_TIMEOUT });
  try {
    await signer.connect(CLIENT);
    const pubkey = await signer.getPublicKey();
    return { pubkey, bunker: { pubkey: signer.bp.pubkey, relays: signer.bp.relays, clientSecretKey: bytesToHex(clientSecretKey) } };
  } catch (e) {
    throw new Error(`Die Verbindung zur Signier-App ist fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await signer.close().catch(() => undefined);
  }
}

/**
 * Starts a connection initiated by the app (`nostrconnect://`): the link is
 * shown to the user (as text and QR code) and opened in the signer app, which
 * then answers. `wait` resolves once the signer has accepted.
 */
export function startNostrConnect(
  pool: SimplePool,
  onAuth: (url: string) => void,
  relays: string[] = CONNECT_RELAYS,
): { uri: string; wait: (signal: AbortSignal) => Promise<{ pubkey: string; bunker: BunkerCredentials }> } {
  const clientSecretKey = generateSecretKey();
  const secret = bytesToHex(generateSecretKey()).slice(0, 16);
  const uri = createNostrConnectURI({ clientPubkey: getPublicKey(clientSecretKey), relays, secret, perms: PERMISSIONS, ...CLIENT });
  return {
    uri,
    async wait(signal) {
      const signer = await BunkerSigner.fromURI(clientSecretKey, uri, { pool, onauth: onAuth, timeout: REMOTE_TIMEOUT }, signal);
      try {
        const pubkey = await signer.getPublicKey();
        return { pubkey, bunker: { pubkey: signer.bp.pubkey, relays: signer.bp.relays, clientSecretKey: bytesToHex(clientSecretKey) } };
      } finally {
        await signer.close().catch(() => undefined);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Private messages (NIP-17 gift wraps, NIP-59)
// ---------------------------------------------------------------------------

export interface Rumor {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  content: string;
  tags: string[][];
}

/** A time up to two days in the past, so wraps do not reveal when they were sent. */
const randomPast = (now: number) => now - Math.floor(Math.random() * 2 * 86_400);

/**
 * Builds the gift wraps of a private message: one for every recipient and one
 * for the sender's own copy. The seal is signed and encrypted by the signer;
 * the outer wrap uses a throwaway key.
 */
export async function giftWrapMessage(signer: NostrSigner, sender: string, recipients: string[], text: string, createdAt: number): Promise<Event[]> {
  const rumor = { kind: 14, pubkey: sender, created_at: createdAt, tags: recipients.map((p) => ['p', p]), content: text } as Rumor;
  rumor.id = getEventHash(rumor);
  const wraps: Event[] = [];
  for (const target of [...new Set([...recipients, sender])]) {
    const seal = await signer.signEvent({ kind: 13, content: await signer.nip44Encrypt(target, JSON.stringify(rumor)), created_at: randomPast(createdAt), tags: [] });
    wraps.push(nip59.createWrap(seal, target));
  }
  return wraps;
}

/** Opens a gift wrap addressed to the user; `undefined` if it is damaged or forged. */
export async function unwrapMessage(signer: NostrSigner, wrap: Event): Promise<Rumor | undefined> {
  const seal = JSON.parse(await signer.nip44Decrypt(wrap.pubkey, wrap.content)) as Event;
  if (seal?.kind !== 13 || !verifyEvent(seal)) return undefined;
  const rumor = JSON.parse(await signer.nip44Decrypt(seal.pubkey, seal.content)) as Rumor;
  // The seal's signature proves the sender; the rumor must claim the same author.
  if (!rumor || rumor.pubkey !== seal.pubkey) return undefined;
  return rumor;
}
