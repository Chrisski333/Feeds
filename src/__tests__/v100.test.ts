import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MastodonClient } from '../api/mastodon';
import type { Account, RssAccount, RssFeed } from '../api/types';
import { effectiveSortAt, fingerprint, flushFutureItems, isFeedKnown, isFutureDated, isSignificantChange, markFeedFetched, resetFutureItems, rssPosition } from '../lib/futureItems';
import { isRssRead } from '../state/rss';
import { toIso } from '../api/rss';
import { feedsOf } from '../state/rss';

const feed = (url: string, extra: Partial<RssFeed> = {}): RssFeed => ({ id: url, url, title: url, addedAt: '', ...extra }) as RssFeed;

describe('RSS-Konten', () => {
  it('ordnet Feeds ohne gültiges Konto dem ersten Konto zu', () => {
    const accounts: RssAccount[] = [
      { id: 'n', name: 'Nachrichten', color: '#000', addedAt: '' },
      { id: 's', name: 'Sport', color: '#111', addedAt: '' },
    ];
    const feeds = [feed('a', { accountId: 'n' }), feed('b', { accountId: 's' }), feed('c'), feed('d', { accountId: 'weg' })];
    expect(feedsOf(feeds, accounts, 'n').map((f) => f.url)).toEqual(['a', 'c', 'd']);
    expect(feedsOf(feeds, accounts, 's').map((f) => f.url)).toEqual(['b']);
  });
});

describe('Vordatierte RSS-Einträge', () => {
  beforeEach(() => resetFutureItems());

  it('erkennt Einträge aus der Zukunft (mit kleiner Toleranz)', () => {
    const now = Date.parse('2026-05-01T12:00:00Z');
    expect(isFutureDated('2026-05-01T12:01:00Z', now)).toBe(false);
    expect(isFutureDated('2026-05-02T12:00:00Z', now)).toBe(true);
    expect(isFutureDated('kein Datum', now)).toBe(false);
  });

  it('bleibt bis zum Erreichen des Datums an der Stelle der Entdeckung, danach am echten Datum', () => {
    const found = Date.parse('2026-05-01T12:00:00Z');
    const date = '2026-05-03T08:00:00Z';
    expect(effectiveSortAt('k', date, found)).toBe(new Date(found).toISOString());
    // loaded again later: still the time of discovery
    expect(effectiveSortAt('k', date, found + 86_400_000)).toBe(new Date(found).toISOString());
    // date reached: real position
    expect(effectiveSortAt('k', date, Date.parse(date) + 1000)).toBe(date);
  });

  it('lässt Einträge, deren Datum der Feed später neu setzt, an ihrer alten Stelle', () => {
    // relative to "now", because old entries (> 90 days) are discarded when saving
    const t0 = Date.now() - 7_200_000;
    const orig = new Date(t0 - 600_000).toISOString();
    expect(effectiveSortAt('bump', orig, t0)).toBe(orig);
    // one minute later the feed delivers the same entry with "now" as its date
    for (let i = 1; i <= 5; i++) {
      const now = t0 + i * 60_000;
      expect(effectiveSortAt('bump', new Date(now).toISOString(), now)).toBe(orig);
    }
    // also across a restart (persisted)
    flushFutureItems();
    expect(effectiveSortAt('bump', new Date(t0 + 3_600_000).toISOString(), t0 + 3_600_000)).toBe(orig);
  });

  it('setzt Einträge ohne Datum an die Stelle ihrer Entdeckung', () => {
    const t0 = Date.parse('2026-05-01T12:00:00Z');
    expect(effectiveSortAt('nodate', undefined, t0)).toBe(new Date(t0).toISOString());
    expect(effectiveSortAt('nodate', undefined, t0 + 600_000)).toBe(new Date(t0).toISOString());
  });

  it('springt bei immer weiter in die Zukunft verschobenem Datum nicht nach oben', () => {
    const t0 = Date.parse('2026-05-01T12:00:00Z');
    expect(effectiveSortAt('fwd', new Date(t0 + 3_600_000).toISOString(), t0)).toBe(new Date(t0).toISOString());
    expect(effectiveSortAt('fwd', new Date(t0 + 7_200_000).toISOString(), t0 + 3_600_001)).toBe(new Date(t0).toISOString());
  });

  it('liest auch deutsche Datumsangaben', () => {
    expect(toIso('Sa, 12 Dez 2026 10:00:00 +0100')).toBe('2026-12-12T09:00:00.000Z');
    expect(toIso('Mi, 04 Mär 2026 08:30:00 MEZ')).toBe('2026-03-04T07:30:00.000Z');
    expect(toIso('So, 03 Mai 2026 08:30:00 MESZ')).toBe('2026-05-03T06:30:00.000Z');
    expect(toIso('Tue, 10 Jun 2025 08:00:00 GMT')).toBe('2025-06-10T08:00:00.000Z');
    expect(toIso('Quatsch')).toBeUndefined();
  });

  it('ändert normale Einträge nicht', () => {
    expect(effectiveSortAt('x', '2020-01-01T00:00:00Z')).toBe('2020-01-01T00:00:00Z');
  });
});

const pf: Account = {
  id: 'p',
  protocol: 'activitypub',
  software: 'pixelfed',
  server: 'pixel.example',
  userId: '7',
  handle: 'me@pixel.example',
  displayName: 'Ich',
  color: '#000',
  addedAt: '',
  activitypub: { instance: 'https://pixel.example', accessToken: 't' },
  limits: { maxChars: 500, maxMedia: 4, apiVersion: 1 },
} as Account;

function mockFetch(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: string }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: u.pathname + u.search, body: typeof init?.body === 'string' ? init.body : undefined });
    const body = routes[u.pathname];
    if (body === undefined) return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe('Pixelfed: Stories und Sammlungen', () => {
  it('liest das Story-Karussell', async () => {
    mockFetch({
      '/api/v1.1/stories/carousel': {
        self: { user: { id: '7', username: 'me', is_author: true }, nodes: [] },
        nodes: [
          { id: 'pfs:1', user: { id: '9', username: 'anna', username_acct: 'anna', avatar: 'a.png' }, seen: false, nodes: [{ id: '11', type: 'photo', src: 's.jpg', duration: 6, seen: false, created_at: '2026-05-01T10:00:00Z' }] },
          { id: 'pfs:2', user: { id: '8', username_acct: 'bob@other.example' }, seen: true, nodes: [] },
        ],
      },
    });
    const r = await new MastodonClient(pf).getStories();
    expect(r.self).toBeUndefined();
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toMatchObject({ handle: 'anna@pixel.example', seen: false, items: [{ id: '11', type: 'photo', duration: 6 }] });
  });

  it('liest, legt an und füllt Sammlungen', async () => {
    const calls = mockFetch({
      '/api/v1.1/collections/self': [{ id: 3, pid: '7', title: 'Urlaub', visibility: 'draft', thumb: 'https://pixel.example/storage/no-preview.png', url: 'u' }],
      '/api/v1.2/collections': { id: 4, title: 'Neu', visibility: 'public', post_count: 0, account: { id: '7' } },
      '/api/v1.1/collections/add': {},
    });
    const c = new MastodonClient(pf);
    const list = await c.getPixelfedCollections('7');
    expect(list[0]).toMatchObject({ id: '3', ownerId: '7', title: 'Urlaub', visibility: 'draft', thumb: undefined, published: false });
    const created = await c.createPixelfedCollection({ title: 'Neu', visibility: 'public' });
    expect(created).toMatchObject({ id: '4', ownerId: '7', postCount: 0 });
    await c.addToPixelfedCollection('4', '123');
    expect(JSON.parse(calls.at(-1)!.body!)).toEqual({ collection_id: 4, post_id: 123 });
  });

  it('meldet verständlich, wenn der Server das Anlegen nicht kennt', async () => {
    mockFetch({});
    await expect(new MastodonClient(pf).createPixelfedCollection({ title: 'x', visibility: 'public' })).rejects.toThrow(/nur auf seiner Website/);
  });
});

const ARTICLE =
  'Der Stadtrat hat am Dienstagabend nach langer Debatte den Haushalt für das kommende Jahr beschlossen. ' +
  'Vorgesehen sind höhere Ausgaben für Schulen, Radwege und den öffentlichen Nahverkehr. Die Opposition kritisierte, ' +
  'dass die Rücklagen dafür weitgehend aufgebraucht würden und kündigte an, mehrere Posten erneut prüfen zu lassen. ' +
  'Der Oberbürgermeister verteidigte die Pläne als notwendige Investition in die Zukunft der Stadt. Insgesamt umfasst ' +
  'der Haushalt rund 850 Millionen Euro, etwa fünf Prozent mehr als im laufenden Jahr. Ein Großteil der Mehrausgaben ' +
  'entfällt auf die Sanierung von Schulgebäuden, die zum Teil seit Jahrzehnten nicht modernisiert wurden.';

describe('Überarbeitete RSS-Artikel', () => {
  beforeEach(() => resetFutureItems());

  it('unterscheidet kleine Korrekturen von deutlichen Überarbeitungen', () => {
    const base = fingerprint('Stadtrat beschließt Haushalt', ARTICLE);
    // typo fixed
    expect(isSignificantChange(base, fingerprint('Stadtrat beschließt Haushalt', ARTICLE.replace('Debatte', 'Debatten')))).toBe(false);
    // small corrections in several places stay unnoticed
    const ws = ARTICLE.split(' ');
    for (let i = 3; i < ws.length; i += 7) {
      const fixed = [...ws.slice(0, i), ws[i] + 'n', ...ws.slice(i + 1)].join(' ');
      expect(isSignificantChange(base, fingerprint('Stadtrat beschließt Haushalt', fixed))).toBe(false);
    }
    // only date/formatting changed
    expect(isSignificantChange(base, fingerprint('Stadtrat beschließt  Haushalt', ARTICLE + ' '))).toBe(false);
    // new title
    expect(isSignificantChange(base, fingerprint('Stadtrat beschließt Rekordhaushalt – Opposition klagt', ARTICLE))).toBe(true);
    // new paragraph
    const extra =
      ' Update: Inzwischen hat die Opposition angekündigt, gegen den Beschluss vor dem Verwaltungsgericht zu klagen. ' +
      'Nach Ansicht ihrer Juristen verstößt die Neuverschuldung gegen die Gemeindeordnung, weil die Stadt bereits im ' +
      'vergangenen Jahr die zulässige Grenze überschritten habe. Eine Entscheidung wird frühestens im Frühjahr erwartet.';
    expect(isSignificantChange(base, fingerprint('Stadtrat beschließt Haushalt', ARTICLE + extra))).toBe(true);
    // text largely rewritten
    const rewritten = ARTICLE.split('. ')
      .map((x, i) => (i % 2 ? x : 'Nach Angaben der Verwaltung sollen die Mittel schrittweise bis zum Jahr 2030 fließen und regelmäßig überprüft werden'))
      .join('. ');
    expect(isSignificantChange(base, fingerprint('Stadtrat beschließt Haushalt', rewritten))).toBe(true);
  });

  it('meldet deutliche Überarbeitungen und rückt den Artikel wieder nach oben', () => {
    const t0 = Date.now() - 5 * 3_600_000;
    const orig = new Date(t0 - 600_000).toISOString();
    const fp1 = fingerprint('Stadtrat beschließt Haushalt', ARTICLE);
    expect(rssPosition('a', orig, fp1, t0)).toEqual({ sortAt: orig, shownAt: orig });
    // date reset, same content → stays
    const t1 = t0 + 2 * 3_600_000;
    expect(rssPosition('a', new Date(t1).toISOString(), fp1, t1).sortAt).toBe(orig);
    // substantially revised → to the top, the original date stays visible
    const fp2 = fingerprint('Stadtrat beschließt Haushalt – Opposition will klagen', ARTICLE);
    const r = rssPosition('a', new Date(t1).toISOString(), fp2, t1 + 60_000);
    expect(r.revisedAt).toBe(new Date(t1).toISOString());
    expect(r.sortAt).toBe(new Date(t1).toISOString());
    expect(r.shownAt).toBe(orig);
    // further fetches: stays at the new position, does not jump again
    const t2 = t1 + 10 * 60_000;
    expect(rssPosition('a', new Date(t2).toISOString(), fp2, t2).sortAt).toBe(new Date(t1).toISOString());
    // a read article counts as unread again after a later revision
    expect(isRssRead({ a: t1 - 1 }, { key: 'a', revisedAt: r.revisedAt })).toBe(false);
    expect(isRssRead({ a: t1 + 1 }, { key: 'a', revisedAt: r.revisedAt })).toBe(true);
  });

  it('meldet einen Liveticker höchstens einmal pro Stunde', () => {
    const t0 = Date.now() - 5 * 3_600_000;
    rssPosition('live', new Date(t0).toISOString(), fingerprint('Ticker', ARTICLE), t0);
    // already substantially different after 10 minutes → still too early
    const t1 = t0 + 10 * 60_000;
    expect(rssPosition('live', new Date(t1).toISOString(), fingerprint('Ticker: neue Lage', ARTICLE), t1).revisedAt).toBeUndefined();
    // after more than an hour → reported
    const t2 = t0 + 61 * 60_000;
    expect(rssPosition('live', new Date(t2).toISOString(), fingerprint('Ticker: neue Lage', ARTICLE), t2).revisedAt).toBe(new Date(t2).toISOString());
  });
});

describe('Einstellungen je RSS-Konto', () => {
  beforeEach(() => resetFutureItems());
  const iso = (ms: number) => new Date(ms).toISOString();

  it('sortiert nach Empfangszeit: rückdatierte Artikel erscheinen oben, wenn sie entdeckt werden', () => {
    const t0 = Date.now() - 5 * 3_600_000;
    const old = iso(t0 - 3 * 86_400_000); // three days old, but only now in the feed
    expect(rssPosition('r1', old, undefined, t0, { sortBy: 'received' })).toEqual({ sortAt: iso(t0), shownAt: old });
    // by date it would be three days further down
    expect(rssPosition('r1', old, undefined, t0 + 60_000, { sortBy: 'date' }).sortAt).toBe(old);
    // Pre-dated and re-dated articles: the position stays the time received
    expect(rssPosition('r2', iso(t0 + 86_400_000), undefined, t0, { sortBy: 'received' }).sortAt).toBe(iso(t0));
    expect(rssPosition('r1', iso(t0 + 3_600_000), undefined, t0 + 3_600_000, { sortBy: 'received' }).sortAt).toBe(iso(t0));
  });

  it('ordnet beim ersten Abruf eines Feeds den Bestand nach Datum ein', () => {
    const t0 = Date.now() - 5 * 3_600_000;
    expect(isFeedKnown('feedX')).toBe(false);
    const a = iso(t0 - 86_400_000);
    const b = iso(t0 - 2 * 86_400_000);
    expect(rssPosition('feedX|a', a, undefined, t0, { sortBy: 'received', initial: true }).sortAt).toBe(a);
    expect(rssPosition('feedX|b', b, undefined, t0, { sortBy: 'received', initial: true }).sortAt).toBe(b);
    // pre-dated or without a date: the fetch time, even on the first fetch
    expect(rssPosition('feedX|c', iso(t0 + 86_400_000), undefined, t0, { sortBy: 'received', initial: true }).sortAt).toBe(iso(t0));
    markFeedFetched('feedX', t0);
    expect(isFeedKnown('feedX')).toBe(true);
    // afterwards: new entries count from their discovery
    const t1 = t0 + 600_000;
    expect(rssPosition('feedX|d', b, undefined, t1, { sortBy: 'received' }).sortAt).toBe(iso(t1));
  });

  it('meldet keine Überarbeitungen, wenn das abgeschaltet ist', () => {
    const t0 = Date.now() - 5 * 3_600_000;
    const orig = iso(t0 - 600_000);
    rssPosition('q', orig, fingerprint('Titel', ARTICLE), t0, { reportRevisions: false });
    const t1 = t0 + 2 * 3_600_000;
    const r = rssPosition('q', iso(t1), fingerprint('Ganz neuer Titel', ARTICLE), t1, { reportRevisions: false });
    expect(r).toEqual({ sortAt: orig, shownAt: orig });
    // enabled again: the change already adopted is not reported retroactively
    expect(rssPosition('q', iso(t1), fingerprint('Ganz neuer Titel', ARTICLE), t1 + 60_000).revisedAt).toBeUndefined();
  });

  it('meldet Überarbeitungen auch beim Sortieren nach Empfangszeit', () => {
    const t0 = Date.now() - 5 * 3_600_000;
    rssPosition('w', iso(t0 - 600_000), fingerprint('Titel', ARTICLE), t0, { sortBy: 'received' });
    const t1 = t0 + 2 * 3_600_000;
    const r = rssPosition('w', iso(t0 - 600_000), fingerprint('Neuer Titel', ARTICLE), t1, { sortBy: 'received' });
    expect(r.revisedAt).toBe(iso(t1));
    expect(r.sortAt).toBe(iso(t1));
  });
});

