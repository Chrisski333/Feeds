/**
 * End-to-end test of the Nostr integration against a simulated relay.
 *
 * Every `wss://` connection of the page is answered by an in-process relay
 * that speaks NIP-01 (REQ/EVENT/CLOSE, EOSE, OK) and NIP-50 search. The test
 * signs in with a secret key through the interface, reads the timeline,
 * publishes a note, likes a post, votes in a poll (NIP-88), sees a picture
 * post (NIP-68), mutes a word (NIP-51), opens a thread and the notifications,
 * and checks the signed events that reach the relay. Finally it signs in a
 * second time through a simulated signer app (NIP-46, bunker) that is
 * reached over the same relay, and publishes a note signed by that app.
 *
 * Usage: node e2e/nostr.mjs [output folder]   (after `npm run build`)
 */
import { mkdirSync } from 'node:fs';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { matchFilter } from 'nostr-tools/filter';
import * as nip19 from 'nostr-tools/nip19';
import * as nip44 from 'nostr-tools/nip44';
import { fakeShell, launchBrowser, serveDist } from './harness.mjs';

const OUT = process.argv[2] ?? 'test-results/nostr';
mkdirSync(OUT, { recursive: true });

const RELAY = 'wss://relay.test';
const now = Math.floor(Date.now() / 1000);
const me = generateSecretKey();
const bob = generateSecretKey();
const ME = getPublicKey(me);
const BOB = getPublicKey(bob);
const sign = (sk, kind, content, tags = [], ago = 0) => finalizeEvent({ kind, content, tags, created_at: now - ago }, sk);
const OTHER_VOTER = () => generateSecretKey();
/** The simulated signer app's own key; it signs with `me`. */
const bunker = generateSecretKey();
const BUNKER = getPublicKey(bunker);
const bunkerRequests = [];

// ---------------- Relay contents ----------------
const myNote = sign(me, 1, 'Mein erster Beitrag im Relay-Netz', [], 3600);
const bobNote = sign(bob, 1, 'Hallo aus dem Relay-Netz #nostr https://img.test/berge-800x500.jpg', [['t', 'nostr']], 600);
const poll = sign(bob, 1068, 'Welches Relay nutzt ihr?', [['option', 'a', 'Eigenes Relay'], ['option', 'b', 'Öffentliches Relay'], ['polltype', 'singlechoice'], ['endsAt', String(now + 86400)]], 500);
const picture = sign(bob, 20, 'Abendlicht am See', [['imeta', 'url https://img.test/see-800x600.jpg', 'm image/jpeg', 'dim 800x600', 'alt See im Abendlicht']], 400);
const store = [
  poll,
  picture,
  sign(OTHER_VOTER(), 1018, '', [['e', poll.id], ['response', 'a']], 100),
  sign(me, 0, JSON.stringify({ name: 'ich', display_name: 'Ich Testperson', about: 'Teste Nostr' }), [], 7200),
  sign(bob, 0, JSON.stringify({ name: 'bob', display_name: 'Bob Relay', about: 'Betreibt Relays', picture: 'https://img.test/bob-100x100.svg' }), [], 7200),
  sign(me, 3, '', [['p', BOB]], 7000),
  sign(me, 10002, '', [['r', RELAY]], 7000),
  myNote,
  bobNote,
  sign(bob, 1, `Schön, dass du da bist nostr:${nip19.npubEncode(ME)}!`, [['e', myNote.id, '', 'root'], ['p', ME]], 300),
  sign(bob, 7, '+', [['e', myNote.id], ['p', ME]], 200),
];
const received = [];

function matches(filter, ev) {
  if (filter.search && !ev.content.toLowerCase().includes(filter.search.toLowerCase())) return false;
  const { search: _search, ...rest } = filter;
  return matchFilter(rest, ev);
}

/** Open subscriptions of all connections, for events that arrive later. */
const live = new Set();
function broadcast(ev) {
  for (const s of live) if (s.filters.some((f) => matches(f, ev))) s.ws.send(JSON.stringify(['EVENT', s.sub, ev]));
}

/** The signer app (NIP-46): answers requests addressed to it. */
function answerSigner(ev) {
  const key = nip44.v2.utils.getConversationKey(bunker, ev.pubkey);
  const { id, method, params } = JSON.parse(nip44.v2.decrypt(ev.content, key));
  bunkerRequests.push(method);
  const results = {
    connect: () => 'ack',
    get_public_key: () => ME,
    sign_event: () => JSON.stringify(finalizeEvent(JSON.parse(params[0]), me)),
    nip44_encrypt: () => nip44.v2.encrypt(params[1], nip44.v2.utils.getConversationKey(me, params[0])),
    nip44_decrypt: () => nip44.v2.decrypt(params[1], nip44.v2.utils.getConversationKey(me, params[0])),
  };
  const result = results[method]?.();
  const reply = finalizeEvent(
    { kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', ev.pubkey]], content: nip44.v2.encrypt(JSON.stringify(result === undefined ? { id, result: '', error: 'nicht unterstützt' } : { id, result }), key) },
    bunker,
  );
  setTimeout(() => broadcast(reply), 20);
}

function serveRelay(ws) {
  const mine = new Map();
  ws.onClose(() => mine.forEach((s) => live.delete(s)));
  ws.onMessage((raw) => {
    const msg = JSON.parse(raw);
    if (msg[0] === 'CLOSE') {
      live.delete(mine.get(msg[1]));
      mine.delete(msg[1]);
    } else if (msg[0] === 'REQ') {
      const [, sub, ...filters] = msg;
      live.delete(mine.get(sub));
      const entry = { ws, sub, filters };
      mine.set(sub, entry);
      live.add(entry);
      const hits = new Map();
      for (const f of filters) {
        const list = store.filter((ev) => matches(f, ev)).sort((a, b) => b.created_at - a.created_at);
        for (const ev of list.slice(0, f.limit ?? 500)) hits.set(ev.id, ev);
      }
      for (const ev of hits.values()) ws.send(JSON.stringify(['EVENT', sub, ev]));
      ws.send(JSON.stringify(['EOSE', sub]));
    } else if (msg[0] === 'EVENT') {
      const ev = msg[1];
      const ok = verifyEvent(ev);
      ws.send(JSON.stringify(['OK', ev.id, ok, ok ? '' : 'invalid: bad signature']));
      if (!ok) return;
      if (ev.kind === 24133) {
        if (ev.tags.some((t) => t[0] === 'p' && t[1] === BUNKER)) answerSigner(ev);
        return;
      }
      store.push(ev);
      received.push(ev);
    }
  });
}

// ---------------- Test ----------------
const { origin: ORIGIN, close: closeServer } = await serveDist();
const browser = await launchBrowser();
const errors = [];
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100%" height="100%" fill="#7c3aed"/></svg>';

const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE', serviceWorkers: 'block' });
const page = await context.newPage();
const shot = (file) => page.screenshot({ path: `${OUT}/${file}.png` });
const step = async (name, fn) => {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    await shot(`FEHLER-${name.replace(/\W+/g, '-')}`).catch(() => undefined);
    throw new Error(`${name}: ${e.message}`);
  }
};

try {
  await context.routeWebSocket(/^wss?:\/\//, serveRelay);
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(ORIGIN)) return route.continue();
    if (new URL(url).hostname === 'img.test') return route.fulfill({ status: 200, headers: { 'content-type': 'image/svg+xml', 'access-control-allow-origin': '*' }, body: svg });
    return route.fulfill({ status: 404, body: '' });
  });
  await context.addInitScript(fakeShell);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::ERR|WebSocket/.test(m.text()) && errors.push(m.text()));

  await step('Anmeldung mit nsec', async () => {
    await page.goto(`${ORIGIN}/accounts/add?network=nostr`);
    await page.getByLabel('Schlüssel').fill(nip19.nsecEncode(me));
    await page.getByLabel('Relays').fill(RELAY);
    await shot('01-anmeldung');
    await page.getByRole('button', { name: 'Anmelden' }).click();
    await page.getByText('Angemeldet als Ich Testperson').waitFor();
  });

  await step('Timeline mit Bild und Hashtag', async () => {
    await page.getByText('Hallo aus dem Relay-Netz').first().waitFor();
    await page.getByText('Bob Relay').first().waitFor();
    await page.locator('img[src="https://img.test/berge-800x500.jpg"]').first().waitFor();
    await page.getByRole('link', { name: '#nostr' }).first().waitFor();
    await shot('02-timeline');
  });

  await step('Beitrag veröffentlichen', async () => {
    await page.evaluate(() => window.__amfShell.emit('menu', { type: 'compose' }));
    await page.getByPlaceholder('Was gibt’s Neues?').fill('Gesendet aus AUTEVICO Mediaverse Feeds #nostr');
    await page.getByRole('button', { name: 'Posten', exact: true }).click();
    await page.waitForFunction(() => true);
    for (let i = 0; i < 50 && !received.some((e) => e.kind === 1); i++) await page.waitForTimeout(100);
    const note = received.find((e) => e.kind === 1);
    if (!note) throw new Error('no note reached the relay');
    if (note.pubkey !== ME) throw new Error('note signed with the wrong key');
    if (!note.tags.some((t) => t[0] === 't' && t[1] === 'nostr')) throw new Error(`hashtag tag missing: ${JSON.stringify(note.tags)}`);
  });

  await step('Bild-Beitrag (NIP-68)', async () => {
    await page.getByText('Abendlicht am See').first().waitFor();
    await page.locator('img[src="https://img.test/see-800x600.jpg"]').first().waitFor();
  });

  await step('Umfrage abstimmen (NIP-88)', async () => {
    const card = page.locator('article', { hasText: 'Welches Relay nutzt ihr?' }).first();
    await card.getByRole('button', { name: /Öffentliches Relay/ }).click();
    await card.getByRole('button', { name: 'Abstimmen', exact: true }).click();
    for (let i = 0; i < 50 && !received.some((e) => e.kind === 1018); i++) await page.waitForTimeout(100);
    const vote = received.find((e) => e.kind === 1018);
    if (!vote?.tags.some((t) => t[0] === 'e' && t[1] === poll.id) || !vote.tags.some((t) => t[0] === 'response' && t[1] === 'b')) {
      throw new Error(`vote is wrong: ${JSON.stringify(vote?.tags)}`);
    }
    await card.getByText('2 Stimmen').waitFor();
    await shot('02b-umfrage');
  });

  await step('Zap im Beitragsmenü', async () => {
    const card = page.locator('article', { hasText: 'Hallo aus dem Relay-Netz' }).first();
    await card.getByRole('button', { name: /^(Mehr|Weitere Optionen)$/ }).first().click();
    await page.getByRole('menuitem', { name: 'Zap senden …' }).waitFor();
    await page.keyboard.press('Escape');
  });

  await step('Gefällt mir', async () => {
    const card = page.locator('article', { hasText: 'Hallo aus dem Relay-Netz' }).first();
    await card.getByRole('button', { name: 'Gefällt mir' }).click();
    for (let i = 0; i < 50 && !received.some((e) => e.kind === 7); i++) await page.waitForTimeout(100);
    const like = received.find((e) => e.kind === 7);
    if (!like?.tags.some((t) => t[0] === 'e' && t[1] === bobNote.id)) throw new Error('reaction does not reference the note');
  });

  await step('Thread mit Antwort', async () => {
    await page.goto(`${ORIGIN}/`);
    await page.getByText('Mein erster Beitrag im Relay-Netz').first().click();
    await page.getByText('Schön, dass du da bist').first().waitFor();
    await page.getByRole('link', { name: '@ich' }).first().waitFor();
    await shot('03-thread');
  });

  await step('Mitteilungen', async () => {
    await page.goto(`${ORIGIN}/notifications`);
    await page.getByText('gefällt dein Beitrag').first().waitFor();
    await page.getByText('Schön, dass du da bist').first().waitFor();
    await shot('04-mitteilungen');
  });

  await step('Wort stummschalten (NIP-51)', async () => {
    const acc = await page.evaluate(() => JSON.parse(localStorage.getItem('amf.accounts')).state.accounts[0].id);
    await page.goto(`${ORIGIN}/moderation/${acc}`);
    await page.getByRole('tab', { name: 'Wörter' }).click();
    await page.getByLabel('Wort stummschalten').fill('Abendlicht');
    await page.getByRole('button', { name: 'Hinzufügen' }).click();
    for (let i = 0; i < 50 && !received.some((e) => e.kind === 10000); i++) await page.waitForTimeout(100);
    const mutes = received.filter((e) => e.kind === 10000).pop();
    if (!mutes?.tags.some((t) => t[0] === 'word' && t[1] === 'abendlicht')) throw new Error(`mute list is wrong: ${JSON.stringify(mutes?.tags)}`);
    await page.getByText('abendlicht').first().waitFor();
    await shot('04b-woerter');
  });

  await step('Profil', async () => {
    await page.goto(`${ORIGIN}/`);
    const acc = await page.evaluate(() => JSON.parse(localStorage.getItem('amf.accounts')).state.accounts[0].id);
    await page.goto(`${ORIGIN}/profile/${acc}/${BOB}`);
    await page.getByText('Betreibt Relays').first().waitFor();
    await shot('05-profil');
  });

  await step('Anmeldung mit Signier-App (NIP-46)', async () => {
    // A fresh profile, as on a second device.
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${ORIGIN}/accounts/add?network=nostr`);
    await page.getByRole('tab', { name: /Signier-App/ }).click();
    await page.getByRole('button', { name: /Verbindungscode/ }).click();
    await page.getByRole('img', { name: /QR-Code/ }).waitFor();
    if (!(await page.getByText(/^nostrconnect:\/\//).isVisible())) throw new Error('nostrconnect link missing');
    await shot('06-signier-app');
    await page.getByLabel('Bunker-Link oder Adresse').fill(`bunker://${BUNKER}?relay=${encodeURIComponent(RELAY)}&secret=e2e`);
    await page.getByRole('button', { name: 'Mit Signier-App verbinden' }).click();
    await page.getByText(/Angemeldet als Ich Testperson \(über Signier-App\)/).waitFor({ timeout: 15000 });
    const stored = await page.evaluate(() => localStorage.getItem('amf.accounts'));
    const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    if (stored.includes(toHex(me)) || stored.includes(nip19.nsecEncode(me))) throw new Error('the secret key was stored');
    if (!stored.includes(BUNKER)) throw new Error('signer connection not stored');

    const before = received.length;
    await page.evaluate(() => window.__amfShell.emit('menu', { type: 'compose' }));
    await page.getByPlaceholder('Was gibt’s Neues?').fill('Signiert von der Signier-App');
    await page.getByRole('button', { name: 'Posten', exact: true }).click();
    for (let i = 0; i < 100 && !received.slice(before).some((e) => e.kind === 1); i++) await page.waitForTimeout(100);
    const note = received.slice(before).find((e) => e.kind === 1);
    if (!note) throw new Error('no note reached the relay');
    if (note.pubkey !== ME || note.content !== 'Signiert von der Signier-App') throw new Error('wrong note');
    if (!bunkerRequests.includes('connect') || !bunkerRequests.includes('sign_event')) throw new Error(`signer requests: ${bunkerRequests.join(', ')}`);
  });

  if (errors.length) throw new Error(`Errors in the page:\n${errors.join('\n')}`);
  console.log('Nostr test passed.');
} finally {
  await context.close();
  await browser.close();
  closeServer();
}
