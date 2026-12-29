/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure';
import * as nip04 from 'nostr-tools/nip04';
import * as nip44 from 'nostr-tools/nip44';
import * as nip17 from 'nostr-tools/nip17';
import { connectBunker, giftWrapMessage, LocalSigner, RemoteSigner, unwrapMessage, type Rumor } from '../api/nostr-signer';
import { NostrClient, bytesToHex } from '../api/nostr';
import type { Account } from '../api/types';

/** The user's key, held only by the simulated signer app. */
const USER = generateSecretKey();
const USER_PK = getPublicKey(USER);
/** The signer app's own key (different from the user's, as with nsec.app). */
const BUNKER = generateSecretKey();
const BUNKER_PK = getPublicKey(BUNKER);
const RELAY = 'wss://bunker.example';

type Listener = { filter: any; onevent: (ev: Event) => void };

/**
 * A stand-in for the relay pool with a NIP-46 signer app attached: requests
 * the app publishes are answered by the signer, answers are delivered to the
 * matching subscriptions.
 */
function fakeBunkerPool(opts: { secret?: string; refuse?: string[] } = {}) {
  const listeners: Listener[] = [];
  const seen: string[] = [];
  const deliver = (ev: Event) => {
    for (const l of listeners) {
      const f = l.filter;
      if (f.kinds && !f.kinds.includes(ev.kind)) continue;
      if (f.authors && !f.authors.includes(ev.pubkey)) continue;
      if (f['#p'] && !ev.tags.some((t) => t[0] === 'p' && f['#p'].includes(t[1]))) continue;
      l.onevent(ev);
    }
  };
  const answer = (ev: Event) => {
    const key = nip44.v2.utils.getConversationKey(BUNKER, ev.pubkey);
    const { id, method, params } = JSON.parse(nip44.v2.decrypt(ev.content, key));
    seen.push(method);
    let result: string | undefined;
    let error: string | undefined;
    if (opts.refuse?.includes(method)) error = 'abgelehnt';
    else if (method === 'connect') result = !opts.secret || params[1] === opts.secret ? 'ack' : undefined;
    else if (method === 'get_public_key') result = USER_PK;
    else if (method === 'sign_event') result = JSON.stringify(finalizeEvent(JSON.parse(params[0]), USER));
    else if (method === 'nip44_encrypt') result = nip44.v2.encrypt(params[1], nip44.v2.utils.getConversationKey(USER, params[0]));
    else if (method === 'nip44_decrypt') result = nip44.v2.decrypt(params[1], nip44.v2.utils.getConversationKey(USER, params[0]));
    else if (method === 'nip04_encrypt') result = nip04.encrypt(USER, params[0], params[1]);
    else if (method === 'nip04_decrypt') result = nip04.decrypt(USER, params[0], params[1]);
    else if (method === 'switch_relays') result = 'null';
    if (result === undefined && !error) error = 'unbekannt';
    const reply = finalizeEvent(
      {
        kind: 24133,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', ev.pubkey]],
        content: nip44.v2.encrypt(JSON.stringify({ id, result: result ?? '', error }), key),
      },
      BUNKER,
    );
    setTimeout(() => deliver(reply), 1);
  };
  const pool = {
    subscribe(_relays: string[], filter: any, params: any) {
      const l: Listener = { filter, onevent: params.onevent };
      listeners.push(l);
      return { close: () => listeners.splice(listeners.indexOf(l), 1) };
    },
    publish(_relays: string[], ev: Event) {
      if (ev.kind === 24133 && ev.tags.some((t) => t[0] === 'p' && t[1] === BUNKER_PK)) answer(ev);
      return [Promise.resolve('ok')];
    },
  };
  return { pool: pool as any, seen, listeners };
}

describe('Nostr: Anmeldung mit Signier-App (NIP-46)', () => {
  it('verbindet sich über einen bunker://-Link und speichert nur den App-Schlüssel', async () => {
    const { pool, seen } = fakeBunkerPool({ secret: 'geheim' });
    const res = await connectBunker(`bunker://${BUNKER_PK}?relay=${encodeURIComponent(RELAY)}&secret=geheim`, pool, () => undefined);
    expect(res.pubkey).toBe(USER_PK);
    expect(res.bunker.pubkey).toBe(BUNKER_PK);
    expect(res.bunker.relays).toEqual([RELAY]);
    expect(res.bunker.clientSecretKey).toMatch(/^[0-9a-f]{64}$/);
    expect(res.bunker.clientSecretKey).not.toBe(bytesToHex(USER));
    expect(seen).toEqual(['connect', 'get_public_key']);
  });

  it('lehnt ungültige Links ab', async () => {
    const { pool } = fakeBunkerPool();
    await expect(connectBunker('bunker://kaputt', pool, () => undefined)).rejects.toThrow(/kein gültiger Bunker-Link/);
  });

  it('lässt Beiträge von der Signier-App signieren', async () => {
    const { pool, seen } = fakeBunkerPool();
    const { bunker } = await connectBunker(`bunker://${BUNKER_PK}?relay=${encodeURIComponent(RELAY)}`, pool, () => undefined);
    const signer = new RemoteSigner(bunker, pool, () => undefined);
    const ev = await signer.signEvent({ kind: 1, content: 'Hallo über den Bunker', tags: [], created_at: 1_760_000_000 });
    expect(ev.pubkey).toBe(USER_PK);
    expect(verifyEvent(ev)).toBe(true);
    expect(seen.at(-1)).toBe('sign_event');
  });

  it('meldet eine Ablehnung der Signier-App verständlich', async () => {
    const { pool } = fakeBunkerPool({ refuse: ['sign_event'] });
    const signer = new RemoteSigner({ pubkey: BUNKER_PK, relays: [RELAY], clientSecretKey: bytesToHex(generateSecretKey()) }, pool, () => undefined);
    await expect(signer.signEvent({ kind: 1, content: 'x', tags: [], created_at: 1 })).rejects.toThrow(/Signier-App hat nicht geantwortet \(Signieren\): abgelehnt/);
  });

  it('verschickt und öffnet private Nachrichten (NIP-17) über die Signier-App', async () => {
    const { pool } = fakeBunkerPool();
    const signer = new RemoteSigner({ pubkey: BUNKER_PK, relays: [RELAY], clientSecretKey: bytesToHex(generateSecretKey()) }, pool, () => undefined);
    const friend = generateSecretKey();
    const friendPk = getPublicKey(friend);

    const wraps = await giftWrapMessage(signer, USER_PK, [friendPk], 'Geheime Grüße', 1_760_000_000);
    expect(wraps).toHaveLength(2);
    // The recipient opens it with any NIP-17 app (here: nostr-tools).
    const forFriend = wraps.find((w) => w.tags.some((t) => t[1] === friendPk))!;
    const rumor = nip17.unwrapEvent(forFriend, friend) as Rumor;
    expect(rumor.content).toBe('Geheime Grüße');
    expect(rumor.pubkey).toBe(USER_PK);
    // The own copy is opened through the signer app.
    const own = wraps.find((w) => w.tags.some((t) => t[1] === USER_PK))!;
    expect((await unwrapMessage(signer, own))?.content).toBe('Geheime Grüße');

    // An answer from the friend, opened through the signer app.
    const [reply] = nip17.wrapManyEvents(friend, [{ publicKey: USER_PK }], 'Danke!').filter((w) => w.tags.some((t) => t[1] === USER_PK));
    const opened = await unwrapMessage(signer, reply);
    expect(opened?.content).toBe('Danke!');
    expect(opened?.pubkey).toBe(friendPk);
  });

  it('verwirft Nachrichten mit gefälschtem Absender', async () => {
    const local = new LocalSigner(USER);
    const mallory = generateSecretKey();
    const rumor = { kind: 14, pubkey: getPublicKey(generateSecretKey()), created_at: 1, tags: [['p', USER_PK]], content: 'Ich bin jemand anderes' };
    const seal = finalizeEvent({ kind: 13, created_at: 1, tags: [], content: nip44.v2.encrypt(JSON.stringify({ ...rumor, id: 'x' }), nip44.v2.utils.getConversationKey(mallory, USER_PK)) }, mallory);
    const wrapKey = generateSecretKey();
    const wrap = finalizeEvent({ kind: 1059, created_at: 1, tags: [['p', USER_PK]], content: nip44.v2.encrypt(JSON.stringify(seal), nip44.v2.utils.getConversationKey(wrapKey, USER_PK)) }, wrapKey);
    expect(await unwrapMessage(local, wrap)).toBeUndefined();
  });

  it('Konten mit Signier-App können schreiben und Direktnachrichten nutzen', () => {
    const account: Account = {
      id: 'nostr-bunker',
      protocol: 'nostr',
      software: 'nostr',
      server: 'Nostr',
      userId: USER_PK,
      handle: 'ich',
      displayName: 'Ich',
      color: '#000',
      addedAt: '',
      nostr: { pubkey: USER_PK, bunker: { pubkey: BUNKER_PK, relays: [RELAY], clientSecretKey: bytesToHex(generateSecretKey()) }, relays: ['wss://relay.example'] },
    };
    const client = new NostrClient(account);
    expect(client.features.directMessages).toBe('chat');
    expect(client.features.polls).toBe(true);
    expect(JSON.stringify(account)).not.toContain(bytesToHex(USER));
  });
});
