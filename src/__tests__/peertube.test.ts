/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeerTubeClient, tagsFromText } from '../api/peertube';
import type { Account } from '../api/types';

const INSTANCE = 'https://tube.example';
const account: Account = {
  id: 'pt1',
  protocol: 'activitypub',
  software: 'peertube',
  server: 'tube.example',
  userId: '1',
  handle: 'ich@tube.example',
  displayName: 'Ich',
  color: '#000',
  addedAt: '',
  activitypub: { instance: INSTANCE, accessToken: 't' },
};

const VIDEO = {
  id: 55,
  uuid: 'uuid-55',
  shortUUID: 's55',
  name: 'Bergtour',
  description: 'Ein Ausflug #berge',
  duration: 600,
  views: 10,
  likes: 2,
  dislikes: 0,
  privacy: { id: 1 },
  publishedAt: '2026-12-01T10:00:00Z',
  account: { name: 'ich', host: 'tube.example' },
  channel: { name: 'ich_kanal', displayName: 'Mein Kanal', host: 'tube.example' },
  files: [{ resolution: { id: 720 }, fileUrl: 'https://tube.example/static/web-videos/55-720.mp4' }],
  userHistory: { currentTime: 125 },
};

type Call = { method: string; path: string; query: URLSearchParams; headers: Record<string, string>; body: any };

/** A simulated PeerTube server: routes are matched by "METHOD /path". */
function server(routes: Record<string, (call: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    let body: any = init.body;
    if (typeof body === 'string' && headers['content-type']?.includes('json')) body = JSON.parse(body);
    const call: Call = { method, path: url.pathname.replace('/api/v1', ''), query: url.searchParams, headers, body };
    calls.push(call);
    const key = `${method} ${call.path}`;
    const handler = routes[key] ?? Object.entries(routes).find(([k]) => k.endsWith('*') && key.startsWith(k.slice(0, -1)))?.[1];
    if (!handler) return new Response(JSON.stringify({ error: `no route ${key}` }), { status: 404 });
    return handler(call);
  });
  return calls;
}
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

const detailRoutes = {
  'GET /videos/uuid-55': () => json(VIDEO),
  'GET /videos/uuid-55/captions': () => json({ data: [{ language: { id: 'de', label: 'Deutsch' }, fileUrl: 'https://tube.example/lazy-static/video-captions/de.vtt' }] }),
  'GET /users/me/videos/55/rating': () => json({ rating: 'none' }),
  'GET /users/me/video-playlists/videos-exist': () => json({ 55: [] }),
  'GET /accounts/ich/video-playlists': () => json({ data: [{ id: 9, type: { id: 2 }, displayName: 'Watch later', videosLength: 0 }] }),
};

afterEach(() => vi.unstubAllGlobals());

describe('PeerTube: Hochladen, Bearbeiten, Planen', () => {
  it('übernimmt bis zu fünf Hashtags als Tags', () => {
    expect(tagsFromText('Urlaub #Berge #berge #x #Alpen2026 #a-b #c_d #sechs')).toEqual(['Berge', 'Alpen2026', 'a-b', 'c_d', 'sechs']);
  });

  it('lädt fortsetzbar in Stücken hoch, mit Kanal, Tags und geplanter Veröffentlichung', async () => {
    const chunks: string[] = [];
    const calls = server({
      ...detailRoutes,
      'POST /videos/upload-resumable': () => new Response(null, { status: 201, headers: { location: '/api/v1/videos/upload-resumable?upload_id=abc' } }),
      'PUT /videos/upload-resumable': (c) => {
        chunks.push(c.headers['content-range']);
        return chunks.length === 1 ? new Response(null, { status: 308, headers: { range: 'bytes=0-9' } }) : json({ video: { id: 55, uuid: 'uuid-55' } });
      },
    });
    const c = new PeerTubeClient(account);
    const file = new File([new Uint8Array(20)], 'tour.mp4', { type: 'video/mp4' });
    const post = await c.publish({
      text: 'Ein Ausflug #berge',
      title: 'Bergtour',
      media: [{ type: 'video', file, alt: '' } as any],
      visibility: 'public',
      scheduledAt: '2027-01-05T08:00:00.000Z',
      communities: { pt1: '7' },
    });
    const init = calls.find((x) => x.method === 'POST' && x.path === '/videos/upload-resumable')!;
    expect(init.headers['x-upload-content-length']).toBe('20');
    expect(init.body).toMatchObject({
      channelId: 7,
      name: 'Bergtour',
      privacy: 3,
      tags: ['berge'],
      scheduleUpdate: { updateAt: '2027-01-05T08:00:00.000Z', privacy: 1 },
      filename: 'tour.mp4',
    });
    // The first piece contains the whole (small) file; the server confirms
    // bytes 0–9, so the rest is sent again from byte 10.
    expect(chunks).toEqual(['bytes 0-19/20', 'bytes 10-19/20']);
    expect(post?.title).toBe('Bergtour');
  });

  it('weicht auf das einfache Hochladen aus, wenn der Server kein fortsetzbares kennt', async () => {
    const calls = server({
      ...detailRoutes,
      'GET /users/me': () => json({ videoChannels: [{ id: 3, name: 'kanal' }] }),
      'POST /videos/upload': () => json({ video: { id: 55, uuid: 'uuid-55' } }),
    });
    const c = new PeerTubeClient(account);
    const file = new File([new Uint8Array(4)], 'clip.mp4', { type: 'video/mp4' });
    await c.publish({ text: '', title: 'Clip', media: [{ type: 'video', file, alt: '' } as any], visibility: 'unlisted' });
    const up = calls.find((x) => x.path === '/videos/upload')!;
    const form = up.body as FormData;
    expect(form.get('channelId')).toBe('3');
    expect(form.get('privacy')).toBe('2');
    expect(form.get('videofile')).toBeInstanceOf(File);
  });

  it('bearbeitet Titel, Beschreibung und Sichtbarkeit eines Videos', async () => {
    const calls = server({ ...detailRoutes, 'PUT /videos/uuid-55': () => new Response(null, { status: 204 }) });
    const c = new PeerTubeClient(account);
    const post = c.video(VIDEO, true);
    await c.publish({ text: 'Neue Beschreibung #wandern', title: 'Neue Bergtour', media: [], visibility: 'unlisted', editOf: post });
    const form = calls.find((x) => x.method === 'PUT')!.body as FormData;
    expect(form.get('name')).toBe('Neue Bergtour');
    expect(form.get('description')).toBe('Neue Beschreibung #wandern');
    expect(form.get('privacy')).toBe('2');
    expect(form.getAll('tags[]')).toEqual(['wandern']);
    expect(c.features.edit).toBe(true);
    expect(c.comment({ id: 1, text: 'x', account: { name: 'ich' }, createdAt: '' }, 'uuid-55').disabledActions).toContain('edit');
  });

  it('listet geplante Videos und verschiebt sie', async () => {
    const calls = server({
      'GET /users/me/videos': () => json({ data: [VIDEO, { ...VIDEO, uuid: 'uuid-56', name: 'Später', scheduledUpdate: { updateAt: '2027-02-01T09:00:00Z', privacy: 2 } }] }),
      'GET /videos/uuid-56': () => json({ scheduledUpdate: { updateAt: '2027-02-01T09:00:00Z', privacy: 2 } }),
      'PUT /videos/uuid-56': () => new Response(null, { status: 204 }),
    });
    const c = new PeerTubeClient(account);
    const list = await c.getScheduledPosts();
    expect(list).toEqual([{ id: 'uuid-56', sourceId: 'pt1', scheduledAt: '2027-02-01T09:00:00Z', text: 'Später', visibility: 'unlisted', mediaCount: 1 }]);
    await c.reschedulePost('uuid-56', '2027-03-01T09:00:00.000Z');
    const form = calls.at(-1)!.body as FormData;
    expect(form.get('scheduleUpdate[updateAt]')).toBe('2027-03-01T09:00:00.000Z');
    expect(form.get('scheduleUpdate[privacy]')).toBe('2');
  });
});

describe('PeerTube: Wiedergabe, Playlists, Mitteilungen', () => {
  it('liefert Untertitel und die Stelle zum Weiterschauen und meldet den Fortschritt', async () => {
    const calls = server({ ...detailRoutes, 'POST /videos/uuid-55/views': () => new Response(null, { status: 204 }) });
    const c = new PeerTubeClient(account);
    const post = await c.getPost('v:uuid-55');
    const m = post.media[0];
    expect(m.captions).toEqual([{ lang: 'de', label: 'Deutsch', url: 'https://tube.example/lazy-static/video-captions/de.vtt' }]);
    expect(m.watch).toEqual({ sourceId: 'pt1', videoId: 'uuid-55', startAt: 125 });
    await c.reportWatching('uuid-55', 130.7, true);
    expect(calls.at(-1)!.body).toEqual({ currentTime: 130, viewEvent: 'seek' });
  });

  it('zeigt Playlists als Listen und fügt Videos hinzu oder entfernt sie', async () => {
    const calls = server({
      ...detailRoutes,
      'GET /accounts/ich/video-playlists': () => json({ data: [{ id: 9, type: { id: 2 }, displayName: 'Watch later', videosLength: 1 }, { id: 12, type: { id: 1 }, displayName: 'Touren', videosLength: 3 }] }),
      'GET /users/me/video-playlists/videos-exist': () => json({ 55: [{ playlistId: 12, playlistElementId: 77 }] }),
      'DELETE /video-playlists/12/videos/77': () => new Response(null, { status: 204 }),
      'POST /video-playlists/9/videos': () => json({ videoPlaylistElement: { id: 78 } }),
    });
    const c = new PeerTubeClient(account);
    const lists = await c.getLists();
    expect(lists.map((l) => [l.name, l.purpose, l.memberCount])).toEqual([
      ['Später ansehen', 'playlist', 1],
      ['Touren', 'playlist', 3],
    ]);
    const post = c.video(VIDEO);
    expect(await c.getPlaylistsOf(post)).toEqual(['12']);
    await c.setInPlaylist('12', post, false);
    expect(calls.some((x) => x.method === 'DELETE' && x.path === '/video-playlists/12/videos/77')).toBe(true);
    await c.setInPlaylist('9', post, true);
    expect(calls.at(-1)!.body).toEqual({ videoId: 55 });
  });

  it('zeigt weitere Mitteilungen mit Text und Follower des eigenen Kontos', async () => {
    server({
      'GET /users/me/notifications': () =>
        json({ total: 2, data: [{ id: 1, type: 6, createdAt: '2026-12-01T10:00:00Z', video: { uuid: 'uuid-55', name: 'Bergtour <neu>' } }, { id: 2, type: 21, createdAt: '2026-12-01T11:00:00Z', video: { ...VIDEO, isLive: true } }] }),
      'GET /accounts/ich/followers': () => json({ total: 1, data: [{ follower: { name: 'fan', host: 'other.example', displayName: 'Fan' } }] }),
    });
    const c = new PeerTubeClient(account);
    const { items } = await c.getNotifications();
    expect(items[0].type).toBe('other');
    expect(items[0].fallback).toEqual({ title: 'Dein Video ist veröffentlicht', summary: 'Bergtour &lt;neu&gt;' });
    expect(items[1].type).toBe('status');
    const followers = await c.getFollowers('ich@tube.example');
    expect(followers.items.map((p) => p.handle)).toEqual(['fan@other.example']);
  });
});
