#!/usr/bin/env node
/**
 * Video test: a Mastodon video (MP4) and a Bluesky video (HLS) must really
 * play in the interface (playback time advances, no error).
 *
 *   npm run build && node e2e/video.mjs [output-folder]
 *   BROWSER=webkit node e2e/video.mjs   (the engine of the app on macOS/iOS/Linux)
 *   VIDEO_REAL=1 node e2e/video.mjs     (real media servers instead of fixtures)
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeShell, launchBrowser, serveDist } from './harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] ?? 'test-results/video';
mkdirSync(OUT, { recursive: true });

const REAL = process.env.VIDEO_REAL === '1';
const MP4 = REAL ? 'https://files.mastodon.social/media_attachments/files/116/839/714/054/675/941/original/3ae728d2fb7bb7f8.mp4' : 'https://media.test/test.mp4';
const HLS = REAL
  ? 'https://video.bsky.app/watch/did%3Aplc%3Az72i7hdynmk6r22z27h6tvur/bafkreiapzmyzxc72yow7zhko4fgykat7ppbcvnz4wv7okwcwnesbasy5um/playlist.m3u8'
  : 'https://video.test/master.m3u8';
const fx = (f) => readFileSync(join(here, 'fixtures', f));
const now = Date.now();
const ago = (m) => new Date(now - m * 60_000).toISOString();

const acct = { id: '9', username: 'vera', acct: 'vera', display_name: 'Vera Video', avatar: '', url: 'https://masto.test/@vera', emojis: [] };
const status = {
  id: '500',
  uri: 'https://masto.test/users/vera/statuses/500',
  url: 'https://masto.test/@vera/500',
  created_at: ago(3),
  account: acct,
  content: '<p>Mastodon-Video</p>',
  visibility: 'public',
  media_attachments: [{ id: 'v1', type: 'video', url: MP4, preview_url: '', description: 'Testbild', meta: { original: { width: 320, height: 240 } } }],
  emojis: [], tags: [], mentions: [], replies_count: 0, reblogs_count: 0, favourites_count: 0,
};
const bAuthor = { did: 'did:plc:vid', handle: 'vid.bsky.social', displayName: 'Bluesky-Video' };
const bPost = {
  uri: 'at://did:plc:vid/app.bsky.feed.post/v1',
  cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm',
  author: bAuthor,
  record: { $type: 'app.bsky.feed.post', text: 'Bluesky-Video', createdAt: ago(5) },
  embed: { $type: 'app.bsky.embed.video#view', cid: 'bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm', playlist: HLS, thumbnail: 'https://video.test/thumb.jpg', aspectRatio: { width: 320, height: 240 } },
  indexedAt: ago(5), replyCount: 0, repostCount: 0, likeCount: 0, quoteCount: 0, viewer: {}, labels: [],
};

const J = (b) => ({ type: 'application/json', body: JSON.stringify(b) });
const routes = {
  'masto.test/api/v1/timelines/home': { ...J([status]), paged: true },
  'masto.test/api/v1/notifications/unread_count': J({ count: 0 }),
  'bsky.test/xrpc/com.atproto.server.refreshSession': J({ did: 'did:plc:me', handle: 'ich.bsky.social', accessJwt: 'a2', refreshJwt: 'r2', active: true }),
  'bsky.test/xrpc/com.atproto.server.getSession': J({ did: 'did:plc:me', handle: 'ich.bsky.social', active: true }),
  'bsky.test/xrpc/app.bsky.actor.getPreferences': J({ preferences: [] }),
  'bsky.test/xrpc/app.bsky.feed.getTimeline': J({ feed: [{ post: bPost }] }),
  'bsky.test/xrpc/app.bsky.notification.getUnreadCount': J({ count: 0 }),
  // As with the real services: files with matching content types, HLS with CORS
  'media.test/test.mp4': { type: 'video/mp4', file: fx('test.mp4') },
  'video.test/master.m3u8': { type: 'application/vnd.apple.mpegurl', file: fx('master.m3u8'), cors: true },
  'video.test/playlist.m3u8': { type: 'application/vnd.apple.mpegurl', file: fx('playlist.m3u8'), cors: true },
  'video.test/seg0.ts': { type: 'video/mp2t', file: fx('seg0.ts'), cors: true },
};

const seed = {
  'amf.accounts': {
    state: {
      accounts: [
        { id: 'acc_b', protocol: 'atproto', software: 'bluesky', server: 'bsky.test', userId: 'did:plc:me', handle: 'ich.bsky.social', displayName: 'Ich', color: '#3b82f6', addedAt: ago(100), atproto: { service: 'https://bsky.test', session: { did: 'did:plc:me', handle: 'ich.bsky.social', accessJwt: 'a', refreshJwt: 'r', active: true } } },
        { id: 'acc_m', protocol: 'activitypub', software: 'mastodon', server: 'masto.test', userId: '1', handle: 'ich@masto.test', displayName: 'Ich', color: '#8b5cf6', addedAt: ago(100), activitypub: { instance: 'https://masto.test', accessToken: 't' }, limits: { maxChars: 500, maxMedia: 4 } },
      ],
    },
    version: 1,
  },
};

const { origin, close } = await serveDist();
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'de-DE', serviceWorkers: 'block' });
const problems = [];
try {
  await context.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.origin === origin) return route.continue();
    const hit = routes[u.host + u.pathname];
    // Pass requests to real media servers through (VIDEO_REAL=1)
    if (!hit && !u.host.endsWith('.test')) return route.continue();
    const cors = { 'access-control-allow-origin': '*' };
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': (await req.headerValue('access-control-request-headers')) ?? '*' } });
    }
    if (!hit) return route.fulfill({ status: 404, headers: { ...cors, 'content-type': 'application/json' }, body: '{}' });
    const body = hit.file ?? (hit.paged && u.searchParams.has('max_id') ? '[]' : hit.body);
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': hit.type }, body });
  });
  await context.addInitScript(fakeShell);
  await context.addInitScript((s) => {
    if (sessionStorage.getItem('amf-e2e-seeded')) return;
    sessionStorage.setItem('amf-e2e-seeded', '1');
    localStorage.clear();
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, JSON.stringify(v));
    localStorage.setItem('amf.settings', JSON.stringify({ state: { autoplayVideos: false }, version: 1 }));
  }, seed);
  const page = await context.newPage();
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push(`Konsole: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`Seitenfehler: ${e.message}`));
  await page.goto(origin + '/');

  for (const label of ['Mastodon-Video', 'Bluesky-Video']) {
    const post = page.locator('.post', { hasText: label }).first();
    await post.waitFor({ timeout: 15_000 });
    // Like a person: click the preview image, then 'play'
    const poster = post.locator('.video-poster-btn');
    if (await poster.count()) await poster.click();
    const video = post.locator('video').first();
    await video.waitFor({ state: 'attached', timeout: 10_000 });
    await page.waitForTimeout(800);
    const afterPoster = await video.evaluate((v) => ({ paused: v.paused, muted: v.muted, time: v.currentTime }));
    console.log(label, 'nach Klick aufs Vorschaubild:', JSON.stringify(afterPoster));
    if (afterPoster.paused) problems.push(`${label}: Klick auf „Abspielen“ startet das Video nicht`);
    if (afterPoster.muted) problems.push(`${label}: per Klick gestartetes Video läuft stumm`);
    if (afterPoster.paused) {
      // Like a person: click into the video
      await video.click();
      await page.waitForTimeout(800);
      const afterClick = await video.evaluate((v) => ({ paused: v.paused, time: v.currentTime }));
      console.log(label, 'nach Klick ins Video:', JSON.stringify(afterClick), 'URL:', page.url());
    }
    const result = await video.evaluate(
      (v) =>
        new Promise((resolve) => {
          const t0 = Date.now();
          const check = () => {
            if (v.currentTime > 0.5 || v.error || Date.now() - t0 > 8000)
              resolve({ time: v.currentTime, ready: v.readyState, error: v.error ? `${v.error.code} ${v.error.message}` : v.dataset.playError, src: v.currentSrc, paused: v.paused });
            else setTimeout(check, 200);
          };
          check();
        }),
    );
    console.log(label, JSON.stringify(result));
    if (!(result.time > 0.5)) problems.push(`${label} spielt nicht ab: ${JSON.stringify(result)}`);
    await page.screenshot({ path: `${OUT}/${label}.png` });
  }
} finally {
  await browser.close();
  close();
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`✓ Videos spielen (${process.env.BROWSER ?? 'chromium'})`);
