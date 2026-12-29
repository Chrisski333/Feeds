/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * PeerTube – the video platform of the Fediverse (REST API /api/v1, OAuth with password grant).
 * Videos appear as posts with a title and an embedded player, comments as replies.
 *
 * Also covered: uploads (resumable, with channel choice, tags from hashtags and
 * scheduled publication), editing videos, playlists (shown as lists), watch
 * history with resume position, subtitles, followers of one's own account and
 * channels, muted accounts and servers, and livestreams.
 */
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
  UNotificationType,
  UPost,
  UProfile,
  UScheduledPost,
  UThread,
  UThreadNode,
  UTrend,
} from './types';
import { HttpError, hostOf } from '../lib/http';
import { markdownToHtml } from '../lib/markup';
import { escapeHtml, htmlToText, sanitizeHtml } from '../lib/html';
import { formatDuration, compactNumber } from '../lib/time';
import { useAccounts } from '../state/accounts';

async function tokenRequest(instance: string, params: Record<string, string>) {
  const res = await fetch(`${instance}/api/v1/users/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.code === 'invalid_grant' ? 'Benutzername oder Passwort ist falsch.' : (data?.detail ?? data?.error ?? `HTTP ${res.status}`);
    throw new HttpError(res.status, msg, data);
  }
  return data as { access_token: string; refresh_token: string; expires_in: number };
}

export interface PeerTubeLiveConfig {
  enabled: boolean;
  allowReplay: boolean;
  /** maximum duration in milliseconds */
  maxDuration?: number;
  maxUserLives?: number;
}

export interface PeerTubeLive {
  id: string;
  name: string;
  /** e.g. "Waiting for livestream", "Published", "Livestream ended" */
  state: string;
  stateId?: number;
  watchUrl: string;
  rtmpUrl?: string;
  rtmpsUrl?: string;
  streamKey?: string;
  permanentLive: boolean;
  saveReplay: boolean;
  thumbnail?: string;
  postId: string;
}

export async function loginPeerTube(instance: string, username: string, password: string, otp?: string): Promise<Omit<Account, 'id' | 'color' | 'addedAt'>> {
  const client = await fetch(`${instance}/api/v1/oauth-clients/local`).then((r) => {
    if (!r.ok) throw new Error('Dieser Server erlaubt keine Anmeldung von Apps.');
    return r.json();
  });
  const headers: Record<string, string> = {};
  if (otp) headers['x-peertube-otp'] = otp;
  const res = await fetch(`${instance}/api/v1/users/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams({ client_id: client.client_id, client_secret: client.client_secret, grant_type: 'password', username, password }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && /otp/i.test(JSON.stringify(tok))) throw new Error('Bitte den Zwei-Faktor-Code eingeben.');
    throw new Error(tok?.code === 'invalid_grant' ? 'Benutzername oder Passwort ist falsch.' : (tok?.detail ?? tok?.error ?? `HTTP ${res.status}`));
  }
  const me = await fetch(`${instance}/api/v1/users/me`, { headers: { Authorization: `Bearer ${tok.access_token}` } }).then((r) => r.json());
  const host = new URL(instance).host;
  const avatar = me.account?.avatars?.[0]?.path ?? me.account?.avatar?.path;
  return {
    protocol: 'activitypub',
    software: 'peertube',
    server: host,
    userId: String(me.account?.id ?? me.id),
    handle: `${me.username}@${host}`,
    displayName: me.account?.displayName || me.username,
    avatar: avatar ? `${instance}${avatar}` : undefined,
    activitypub: {
      instance,
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token,
      clientId: client.client_id,
      clientSecret: client.client_secret,
      expiresAt: Date.now() + tok.expires_in * 1000,
    },
    limits: { maxChars: 10000, maxMedia: 1 },
  };
}

const NOTIF_TYPES: Record<number, UNotificationType> = {
  1: 'status', // new video in a subscription
  2: 'reply', // new comment below one of the user's videos
  10: 'follow', // new follower
  11: 'mention', // mention in a comment
  21: 'status', // new livestream in a subscription
};

/** Texts for the other notification types concerning the user's own videos and channels. */
const NOTIF_TEXTS: Record<number, string> = {
  4: 'Dein Video wurde von der Moderation gesperrt',
  5: 'Dein Video wurde wieder freigegeben',
  6: 'Dein Video ist veröffentlicht',
  7: 'Dein Video-Import ist abgeschlossen',
  8: 'Dein Video-Import ist fehlgeschlagen',
  15: 'Der Status deiner Meldung hat sich geändert',
  16: 'Neue Nachricht zu deiner Meldung',
  19: 'Die Bearbeitung deines Videos ist abgeschlossen',
  22: 'Untertitel für dein Video wurden erzeugt',
  23: 'Du wurdest eingeladen, an einem Kanal mitzuarbeiten',
  24: 'Deine Einladung zur Mitarbeit wurde angenommen',
  25: 'Deine Einladung zur Mitarbeit wurde abgelehnt',
  26: 'Dir soll ein Video übertragen werden',
  27: 'Die Übertragung eines Videos wurde angenommen',
};

/** PeerTube privacy IDs. */
const PRIVACY = { public: 1, unlisted: 2, private: 3, internal: 4, password: 5 } as const;

function privacyOf(visibility?: string): number {
  return visibility === 'unlisted' ? PRIVACY.unlisted : visibility === 'private' || visibility === 'direct' ? PRIVACY.private : PRIVACY.public;
}

/**
 * Tags for a video from the hashtags in its description: PeerTube accepts up
 * to five tags of 2–30 characters.
 */
export function tagsFromText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_-]*)/gu)) {
    const tag = m[1].slice(0, 30);
    if (tag.length >= 2 && !out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
    if (out.length === 5) break;
  }
  return out;
}

/** Size of the pieces of a resumable upload (PeerTube's own web client uses ~10 MB too). */
const CHUNK_SIZE = 10 * 1024 * 1024;

/** Adds fields to a multipart request the way PeerTube expects (tags[]=…, scheduleUpdate[updateAt]=…). */
function appendFields(form: FormData, fields: Record<string, unknown>) {
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) value.forEach((v) => form.append(`${key}[]`, String(v)));
    else if (typeof value === 'object') for (const [k, v] of Object.entries(value)) form.append(`${key}[${k}]`, String(v));
    else form.append(key, String(value));
  }
}

export class PeerTubeClient implements NetworkClient {
  readonly features: ClientFeatures = {
    visibility: true,
    contentWarning: false,
    selfLabels: false,
    polls: false,
    quotes: false,
    edit: true,
    bookmarks: true,
    threadgate: false,
    customFeeds: false,
    hashtagsFollow: false,
    translation: false,
    scheduled: true,
    directMessages: 'none',
    likesTab: false,
    mediaGrid: true,
    video: true,
    reposts: false,
    votes: true,
    titleRequired: true,
    communityRequired: false,
    mediaRequired: 'video',
    followUsers: true,
    maxChars: 10000,
    maxMedia: 1,
  };
  private instance: string;
  private host: string;
  private refreshing: Promise<void> | null = null;

  constructor(public readonly account: Account) {
    this.instance = account.activitypub!.instance;
    this.host = new URL(this.instance).host;
  }

  private get creds() {
    return useAccounts.getState().accounts.find((a) => a.id === this.account.id)?.activitypub ?? this.account.activitypub!;
  }

  /** Refreshes the access token when needed (PeerTube tokens are short-lived). */
  private async refresh() {
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const c = this.creds;
        if (!c.refreshToken || !c.clientId || !c.clientSecret) throw new Error('Zugang abgelaufen – bitte erneut anmelden.');
        const tok = await tokenRequest(this.instance, { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'refresh_token', refresh_token: c.refreshToken });
        useAccounts.getState().update(this.account.id, {
          activitypub: { ...c, accessToken: tok.access_token, refreshToken: tok.refresh_token, expiresAt: Date.now() + tok.expires_in * 1000 },
        });
      })().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async req<T = any>(method: string, path: string, opts: { query?: Record<string, unknown>; json?: unknown; form?: FormData; retry?: boolean } = {}): Promise<T> {
    if (this.creds.expiresAt && this.creds.expiresAt < Date.now() + 30_000) await this.refresh().catch(() => undefined);
    const u = new URL(`${this.instance}/api/v1${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, String(x)));
      else u.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${this.creds.accessToken}`, Accept: 'application/json' };
    let body: BodyInit | undefined;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) body = opts.form;
    const res = await fetch(u, { method, headers, body });
    if (res.status === 401 && opts.retry !== false) {
      await this.refresh();
      return this.req(method, path, { ...opts, retry: false });
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let data: any;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = text;
    }
    if (!res.ok) throw new HttpError(res.status, data?.detail ?? data?.error ?? `HTTP ${res.status}`, data);
    return data;
  }

  private abs(path?: string | null): string | undefined {
    if (!path) return undefined;
    return /^https?:\/\//.test(path) ? path : `${this.instance}${path}`;
  }

  // ---------------- Conversion ----------------

  private actor(a: any): UAuthor {
    const host = a.host ?? this.host;
    const avatar = a.avatars?.[a.avatars.length - 1]?.path ?? a.avatars?.[0]?.path ?? a.avatar?.path;
    return {
      id: `${a.name}@${host}`,
      handle: `${a.name}@${host}`,
      displayName: a.displayName || a.name,
      avatar: this.abs(avatar),
      url: a.url,
    };
  }

  video(v: any, detail = false, captions?: { lang: string; label: string; url: string }[]): UPost {
    const channel = v.channel ?? v.account;
    const author = this.actor(channel);
    const id = `v:${v.uuid ?? v.shortUUID ?? v.id}`;
    const html = markdownToHtml(v.description ?? v.truncatedDescription ?? '', v.url);
    const hls = v.streamingPlaylists?.[0]?.playlistUrl as string | undefined;
    const file = [...(v.files ?? []), ...(v.streamingPlaylists?.[0]?.files ?? [])].sort((a: any, b: any) => (b.resolution?.id ?? 0) - (a.resolution?.id ?? 0))[0];
    const watchUrl = v.url ?? `${this.instance}/w/${v.shortUUID ?? v.uuid}`;
    const thumb = this.abs(v.previewPath ?? v.thumbnailPath);
    const playable = detail && (hls || file?.fileUrl);
    const views = `${compactNumber(v.views)} Aufrufe${v.duration ? ` · ${formatDuration(v.duration)}` : ''}${v.isLive ? ' · LIVE' : ''}`;
    return {
      key: `${this.account.id}|${id}`,
      sourceId: this.account.id,
      protocol: 'activitypub',
      id,
      canonical: watchUrl,
      url: watchUrl,
      author,
      createdAt: v.publishedAt ?? v.createdAt,
      sortAt: v.publishedAt ?? v.createdAt,
      title: v.name,
      content: { html, text: htmlToText(html) },
      sensitive: !!v.nsfw,
      contentWarning: v.nsfw ? 'Sensibler Inhalt' : undefined,
      media: playable
        ? [
            {
              type: 'video',
              url: hls ?? file.fileUrl,
              hls: !!hls,
              previewUrl: thumb,
              width: 16,
              height: 9,
              durationSec: v.duration,
              alt: v.name,
              captions: captions?.length ? captions : undefined,
              // Livestreams have no position to resume.
              watch: v.isLive ? undefined : { sourceId: this.account.id, videoId: String(v.uuid ?? v.id), startAt: v.userHistory?.currentTime || undefined },
            },
          ]
        : [],
      card: playable
        ? undefined
        : { url: watchUrl, image: thumb, providerName: `PeerTube · ${views}`, embedUrl: `${this.instance}/videos/embed/${v.uuid}?autoplay=1` },
      isReply: false,
      live: !!v.isLive && v.state?.id === 1,
      counts: { replies: v.comments ?? 0, reposts: 0, likes: v.likes ?? 0, dislikes: v.dislikes ?? 0, views: v.views },
      viewer: {},
      visibility: v.privacy?.id === PRIVACY.unlisted ? 'unlisted' : v.privacy?.id >= PRIVACY.private ? 'private' : 'public',
      reason: v.isLive
        ? v.state?.id === 1
          ? 'Live-Übertragung'
          : 'Livestream'
        : v.scheduledUpdate?.updateAt
          ? `Geplant für ${new Date(v.scheduledUpdate.updateAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`
          : undefined,
      isOwn: !!v.account?.name && `${v.account.name}@${v.account.host ?? this.host}` === this.account.handle,
      disabledActions: ['repost', 'quote'],
    };
  }

  comment(c: any, videoId: string): UPost {
    const id = `c:${videoId}:${c.id}`;
    const html = c.isDeleted ? '<p><em>gelöscht</em></p>' : sanitizeHtml(c.text ?? '');
    return {
      key: `${this.account.id}|${id}`,
      sourceId: this.account.id,
      protocol: 'activitypub',
      id,
      canonical: c.url ?? id,
      url: c.url,
      author: c.account ? this.actor(c.account) : { id: '?', handle: '?', displayName: 'Gelöscht' },
      createdAt: c.createdAt,
      sortAt: c.createdAt,
      content: { html, text: htmlToText(html) },
      media: [],
      isReply: true,
      replyTo: { id: c.inReplyToCommentId ? `c:${videoId}:${c.inReplyToCommentId}` : `v:${videoId}` },
      replyRoot: { id: `v:${videoId}` },
      counts: { replies: c.totalReplies ?? 0, reposts: 0, likes: 0 },
      viewer: {},
      isOwn: !!c.account && `${c.account.name}@${c.account.host ?? this.host}` === this.account.handle,
      // PeerTube cannot edit comments.
      disabledActions: ['like', 'repost', 'quote', 'bookmark', 'edit'],
    };
  }

  private async videoPage(path: string, query: Record<string, unknown>, cursor?: string): Promise<Page<UPost>> {
    const start = Number(cursor ?? 0);
    const r = await this.req('GET', path, { query: { start, count: 20, sort: '-publishedAt', ...query } });
    const data: any[] = r.data ?? [];
    return { items: data.map((v) => this.video(v)), cursor: start + data.length < (r.total ?? 0) && data.length ? String(start + data.length) : undefined };
  }

  private parse(id: string) {
    const [kind, a, b] = id.split(':');
    return { kind, videoId: a, commentId: b };
  }

  // ---------------- Feeds ----------------

  async listFeeds(): Promise<FeedDescriptor[]> {
    return [
      { id: 'home', name: 'Abonnements', kind: 'home', pinned: true },
      { id: 'local', name: 'Lokal', kind: 'local', pinned: true },
      { id: 'federated', name: 'Alle Videos', kind: 'federated', pinned: true },
      { id: 'trending', name: 'Im Trend', kind: 'trending' },
      { id: 'live', name: 'Live', kind: 'trending', description: 'Laufende Livestreams' },
      { id: 'popular', name: 'Beliebt', kind: 'discover' },
      { id: 'bookmarks', name: 'Später ansehen', kind: 'bookmarks' },
      { id: 'history', name: 'Verlauf', kind: 'author' },
    ];
  }

  async getFeed(feedId: string, cursor?: string): Promise<Page<UPost>> {
    switch (feedId) {
      case 'home':
        return this.videoPage('/users/me/subscriptions/videos', {}, cursor);
      case 'local':
        return this.videoPage('/videos', { isLocal: true }, cursor);
      case 'federated':
        return this.videoPage('/videos', {}, cursor);
      case 'trending':
        return this.videoPage('/videos', { sort: '-trending' }, cursor);
      case 'popular':
        return this.videoPage('/videos', { sort: '-likes' }, cursor);
      case 'live':
        return this.videoPage('/videos', { isLive: true }, cursor);
      case 'history': {
        const start = Number(cursor ?? 0);
        const r = await this.req('GET', '/users/me/history/videos', { query: { start, count: 20 } });
        const data: any[] = r.data ?? [];
        return { items: data.map((v) => this.video(v)), cursor: data.length === 20 ? String(start + 20) : undefined };
      }
      case 'bookmarks': {
        const pl = await this.watchLater();
        const start = Number(cursor ?? 0);
        const r = await this.req('GET', `/video-playlists/${pl}/videos`, { query: { start, count: 20 } });
        const data: any[] = (r.data ?? []).filter((e: any) => e.video);
        return { items: data.map((e) => this.video(e.video)), cursor: data.length === 20 ? String(start + 20) : undefined };
      }
      default:
        if (feedId.startsWith('tag:')) return this.getHashtagFeed(feedId.slice(4), cursor);
        throw new Error(`Unbekannter Feed: ${feedId}`);
    }
  }

  private watchLaterId: number | undefined;
  private async watchLater(): Promise<number> {
    if (this.watchLaterId) return this.watchLaterId;
    const name = this.account.handle.split('@')[0];
    const r = await this.req('GET', `/accounts/${name}/video-playlists`, { query: { playlistType: 2, count: 5 } });
    const pl = (r.data ?? [])[0];
    if (!pl) throw new Error('Die Liste „Später ansehen“ wurde nicht gefunden.');
    this.watchLaterId = pl.id;
    return pl.id;
  }

  async getAuthorFeed(actor: string, filter: AuthorFeedFilter, cursor?: string): Promise<Page<UPost>> {
    if (filter === 'replies' || filter === 'likes' || filter === 'pinned') return { items: [] };
    const handle = actor.replace(/^@/, '');
    try {
      return await this.videoPage(`/video-channels/${encodeURIComponent(handle)}/videos`, {}, cursor);
    } catch {
      return this.videoPage(`/accounts/${encodeURIComponent(handle)}/videos`, {}, cursor);
    }
  }

  getHashtagFeed(tag: string, cursor?: string): Promise<Page<UPost>> {
    return this.videoPage('/search/videos', { tagsOneOf: tag.replace(/^#/, ''), sort: '-publishedAt' }, cursor);
  }

  private async localVideoId(post: UPost | string): Promise<string> {
    const id = typeof post === 'string' ? post : post.sourceId === this.account.id ? post.id : post.url ?? post.canonical;
    if (/^https?:\/\//.test(id)) {
      const r = await this.resolveUrl(id);
      if (r?.type === 'post') return r.id;
      throw new Error('Video konnte auf diesem Server nicht gefunden werden.');
    }
    return id;
  }

  async getThread(postId: string): Promise<UThread> {
    const id = await this.localVideoId(postId);
    const { kind, videoId } = this.parse(id);
    if (kind !== 'v' && kind !== 'c') throw new Error('Unbekannter Beitrag.');
    const [video, threads] = await Promise.all([
      this.req('GET', `/videos/${videoId}`),
      this.req('GET', `/videos/${videoId}/comment-threads`, { query: { count: 50, sort: '-createdAt' } }).catch(() => ({ data: [] })),
    ]);
    const focus = this.video(video, true, await this.captions(videoId));
    await this.applyRating(focus, video.id);
    const nodes: UThreadNode[] = await Promise.all(
      (threads.data ?? []).map(async (t: any) => {
        if (!t.totalReplies) return { post: this.comment(t, videoId), replies: [] };
        const tree = await this.req('GET', `/videos/${videoId}/comment-threads/${t.id}`).catch(() => null);
        const build = (n: any): UThreadNode => ({ post: this.comment(n.comment, videoId), replies: (n.children ?? []).map(build) });
        return tree ? build(tree) : { post: this.comment(t, videoId), replies: [] };
      }),
    );
    return { focus, ancestors: [], replies: nodes };
  }

  private async applyRating(post: UPost, numericId: number) {
    const r = await this.req('GET', `/users/me/videos/${numericId}/rating`).catch(() => null);
    post.viewer.liked = r?.rating === 'like';
    post.viewer.disliked = r?.rating === 'dislike';
    const exist = await this.req('GET', '/users/me/video-playlists/videos-exist', { query: { videoIds: numericId } }).catch(() => null);
    const wl = this.watchLaterId ?? (await this.watchLater().catch(() => undefined));
    post.viewer.bookmarked = !!exist?.[numericId]?.some((e: any) => e.playlistId === wl);
  }

  async getPost(postId: string): Promise<UPost> {
    const { kind, videoId } = this.parse(await this.localVideoId(postId));
    const video = await this.req('GET', `/videos/${videoId}`);
    if (kind === 'c') throw new NotSupportedError('Einzelne Kommentare abrufen');
    const p = this.video(video, true, await this.captions(videoId));
    await this.applyRating(p, video.id);
    return p;
  }

  /** Subtitles of a video (WebVTT files). */
  private async captions(videoId: string): Promise<{ lang: string; label: string; url: string }[]> {
    const r = await this.req('GET', `/videos/${videoId}/captions`).catch(() => null);
    return (r?.data ?? [])
      .map((c: any) => ({
        lang: String(c.language?.id ?? ''),
        label: `${c.language?.label ?? c.language?.id ?? '?'}${c.automaticallyGenerated ? ' (automatisch)' : ''}`,
        url: this.abs(c.fileUrl ?? c.captionPath) ?? '',
      }))
      .filter((c: { url: string }) => c.url);
  }

  /** Reports the playback position (every few seconds while playing). */
  async reportWatching(videoId: string, seconds: number, seek?: boolean) {
    await this.req('POST', `/videos/${videoId}/views`, { json: { currentTime: Math.max(0, Math.floor(seconds)), ...(seek ? { viewEvent: 'seek' } : {}) } });
  }

  getLikedBy(): Promise<Page<UProfile>> {
    return Promise.resolve({ items: [] });
  }
  getRepostedBy(): Promise<Page<UProfile>> {
    return Promise.resolve({ items: [] });
  }

  // ---------------- Interactions ----------------

  private async rate(post: UPost, rating: 'like' | 'dislike' | 'none') {
    const { kind, videoId } = this.parse(await this.localVideoId(post));
    if (kind !== 'v') throw new NotSupportedError('Kommentare bewerten');
    await this.req('PUT', `/videos/${videoId}/rate`, { json: { rating } });
  }
  async like(post: UPost) {
    await this.rate(post, 'like');
    return undefined;
  }
  async unlike(post: UPost) {
    await this.rate(post, 'none');
  }
  async dislike(post: UPost, on: boolean) {
    await this.rate(post, on ? 'dislike' : 'none');
  }
  repost(): Promise<string | undefined> {
    throw new NotSupportedError('Teilen');
  }
  unrepost(): Promise<void> {
    throw new NotSupportedError('Teilen');
  }
  async bookmark(post: UPost) {
    const { videoId } = this.parse(await this.localVideoId(post));
    const video = await this.req('GET', `/videos/${videoId}`);
    await this.req('POST', `/video-playlists/${await this.watchLater()}/videos`, { json: { videoId: video.id } });
  }
  async unbookmark(post: UPost) {
    const { videoId } = this.parse(await this.localVideoId(post));
    const video = await this.req('GET', `/videos/${videoId}`);
    const wl = await this.watchLater();
    const exist = await this.req('GET', '/users/me/video-playlists/videos-exist', { query: { videoIds: video.id } });
    const el = exist?.[video.id]?.find((e: any) => e.playlistId === wl);
    if (el) await this.req('DELETE', `/video-playlists/${wl}/videos/${el.playlistElementId}`);
  }
  async deletePost(post: UPost) {
    const { kind, videoId, commentId } = this.parse(post.id);
    if (kind === 'c') await this.req('DELETE', `/videos/${videoId}/comments/${commentId}`);
    else await this.req('DELETE', `/videos/${videoId}`);
  }
  async report(target: { post?: UPost; profile?: UProfile }, reason: ReportReason, comment: string) {
    const text = [reason, comment].filter(Boolean).join(': ') || 'Gemeldet über AUTEVICO Mediaverse Feeds';
    if (target.post) {
      const { kind, videoId, commentId } = this.parse(await this.localVideoId(target.post));
      const video = await this.req('GET', `/videos/${videoId}`);
      await this.req('POST', '/abuses', { json: kind === 'c' ? { reason: text, comment: { id: Number(commentId) } } : { reason: text, video: { id: video.id } } });
    } else {
      const acc = await this.req('GET', `/accounts/${encodeURIComponent(target.profile!.handle)}`);
      await this.req('POST', '/abuses', { json: { reason: text, account: { id: acc.id } } });
    }
  }

  // ---------------- Composing ----------------

  async publish(draft: ComposeDraft): Promise<UPost | undefined> {
    if (draft.editOf) return this.updateVideo(draft.editOf, draft);
    if (draft.replyTo) {
      const { kind, videoId, commentId } = this.parse(await this.localVideoId(draft.replyTo));
      const r =
        kind === 'c'
          ? await this.req('POST', `/videos/${videoId}/comments/${commentId}`, { json: { text: draft.text } })
          : await this.req('POST', `/videos/${videoId}/comment-threads`, { json: { text: draft.text } });
      return this.comment(r.comment, videoId);
    }
    const video = draft.media.find((m) => m.type === 'video');
    if (!video) throw new Error('Für PeerTube wird ein Video benötigt.');
    const chosen = draft.communities?.[this.account.id];
    const channelId = chosen ? Number(chosen) : (await this.getMyChannels())[0]?.id;
    if (!channelId) throw new Error('Kein Kanal zum Hochladen gefunden.');
    const privacy = privacyOf(draft.visibility);
    const fields: Record<string, unknown> = {
      channelId,
      name: (draft.title || draft.text.split('\n')[0] || video.file.name).slice(0, 120),
      // Scheduled videos stay private until the server publishes them.
      privacy: draft.scheduledAt ? PRIVACY.private : privacy,
      waitTranscoding: true,
    };
    if (draft.text) fields.description = draft.text;
    if (draft.language) fields.language = draft.language;
    if (draft.sensitive) fields.nsfw = true;
    const tags = tagsFromText(draft.text);
    if (tags.length) fields.tags = tags;
    if (draft.scheduledAt) fields.scheduleUpdate = { updateAt: draft.scheduledAt, privacy };
    const uploaded = await this.uploadResumable(video.file, fields).catch((e) => {
      // Servers or web views that do not offer resumable uploads: one request.
      if (e instanceof HttpError && e.status !== 404 && e.status !== 405) throw e;
      return this.uploadSingle(video.file, fields);
    });
    return this.getPost(`v:${uploaded.uuid}`).catch(() => undefined);
  }

  /** Classic upload in a single request (POST /videos/upload). */
  private async uploadSingle(file: File, fields: Record<string, unknown>): Promise<{ uuid: string }> {
    const form = new FormData();
    form.append('videofile', file);
    appendFields(form, fields);
    const r = await this.req('POST', '/videos/upload', { form });
    return r.video;
  }

  /**
   * Resumable upload (POST/PUT /videos/upload-resumable): the file goes up in
   * pieces, so large videos and unstable connections work, and a piece that
   * fails is sent again.
   */
  private async uploadResumable(file: File, fields: Record<string, unknown>): Promise<{ uuid: string }> {
    if (this.creds.expiresAt && this.creds.expiresAt < Date.now() + 30_000) await this.refresh().catch(() => undefined);
    const auth = () => ({ Authorization: `Bearer ${this.creds.accessToken}` });
    const init = await fetch(`${this.instance}/api/v1/videos/upload-resumable`, {
      method: 'POST',
      headers: {
        ...auth(),
        'Content-Type': 'application/json',
        'X-Upload-Content-Length': String(file.size),
        'X-Upload-Content-Type': file.type || 'video/mp4',
      },
      body: JSON.stringify({ ...fields, filename: file.name }),
    });
    const location = init.headers.get('location');
    if (!init.ok || !location) {
      const data = await init.json().catch(() => undefined);
      // No upload address (e.g. hidden by CORS): fall back to the classic upload.
      throw new HttpError(init.ok ? 404 : init.status, data?.detail ?? data?.error ?? `HTTP ${init.status}`, data);
    }
    const url = new URL(location, this.instance).toString();
    let offset = 0;
    let failures = 0;
    for (;;) {
      const end = Math.min(offset + CHUNK_SIZE, file.size);
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'PUT',
          headers: { ...auth(), 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${offset}-${end - 1}/${file.size}` },
          body: file.slice(offset, end),
        });
      } catch (e) {
        if (++failures > 3) throw e;
        await new Promise((r) => setTimeout(r, 2000 * failures));
        continue;
      }
      if (res.status === 200 || res.status === 201) return (await res.json()).video;
      if (res.status === 308) {
        // "Range: bytes=0-<last byte received>"
        const range = /bytes=\d+-(\d+)/.exec(res.headers.get('range') ?? '');
        offset = range ? Number(range[1]) + 1 : end;
        failures = 0;
        continue;
      }
      if (res.status >= 500 && ++failures <= 3) {
        await new Promise((r) => setTimeout(r, 2000 * failures));
        continue;
      }
      const data = await res.json().catch(() => undefined);
      throw new HttpError(res.status, data?.detail ?? data?.error ?? `HTTP ${res.status}`, data);
    }
  }

  /** Edits title, description, visibility and sensitivity of an own video. */
  private async updateVideo(post: UPost, draft: ComposeDraft): Promise<UPost | undefined> {
    const { kind, videoId } = this.parse(post.id);
    if (kind !== 'v') throw new NotSupportedError('Kommentare bearbeiten');
    const fields: Record<string, unknown> = {
      name: (draft.title || post.title || draft.text.split('\n')[0] || 'Video').slice(0, 120),
      description: draft.text,
      nsfw: !!draft.sensitive,
      tags: tagsFromText(draft.text),
    };
    if (draft.language) fields.language = draft.language;
    const current = await this.req('GET', `/videos/${videoId}`);
    // Keep a pending publication date; otherwise apply the chosen visibility
    // (password-protected and internal videos keep theirs).
    if (current.scheduledUpdate?.updateAt) fields.scheduleUpdate = { updateAt: current.scheduledUpdate.updateAt, privacy: privacyOf(draft.visibility) };
    else if (current.privacy?.id !== PRIVACY.password && current.privacy?.id !== PRIVACY.internal) fields.privacy = privacyOf(draft.visibility);
    const form = new FormData();
    appendFields(form, fields);
    await this.req('PUT', `/videos/${videoId}`, { form });
    return this.getPost(post.id).catch(() => undefined);
  }

  /** The user's channels, for the channel choice when uploading. */
  async getCommunities(): Promise<{ id: string; name: string; title: string; icon?: string }[]> {
    const me = await this.req('GET', '/users/me');
    return (me.videoChannels ?? []).map((c: any) => ({
      id: String(c.id),
      name: c.name,
      title: c.displayName || c.name,
      icon: this.abs(c.avatars?.[0]?.path),
    }));
  }

  // ---------------- Scheduled publication ----------------

  /** Own videos that the server will publish later. */
  async getScheduledPosts(): Promise<UScheduledPost[]> {
    const r = await this.req('GET', '/users/me/videos', { query: { count: 100, sort: '-createdAt' } });
    return (r.data ?? [])
      .filter((v: any) => v.scheduledUpdate?.updateAt)
      .map((v: any) => ({
        id: String(v.uuid),
        sourceId: this.account.id,
        scheduledAt: v.scheduledUpdate.updateAt,
        text: v.name,
        visibility: v.scheduledUpdate.privacy === PRIVACY.unlisted ? 'unlisted' : v.scheduledUpdate.privacy === PRIVACY.private ? 'private' : 'public',
        mediaCount: 1,
      }));
  }
  async reschedulePost(id: string, scheduledAt: string) {
    const v = await this.req('GET', `/videos/${id}`);
    const form = new FormData();
    appendFields(form, { scheduleUpdate: { updateAt: scheduledAt, privacy: v.scheduledUpdate?.privacy ?? PRIVACY.public } });
    await this.req('PUT', `/videos/${id}`, { form });
  }
  /** A scheduled video that is no longer wanted is deleted (it was never published). */
  async cancelScheduledPost(id: string) {
    await this.req('DELETE', `/videos/${id}`);
  }

  // ---------------- Livestreams ----------------

  /** Live settings of the server (GET /config). */
  async getLiveConfig(): Promise<PeerTubeLiveConfig> {
    const c = await this.req('GET', '/config');
    const l = c?.live ?? {};
    return {
      enabled: !!l.enabled,
      allowReplay: !!l.allowReplay,
      maxDuration: typeof l.maxDuration === 'number' && l.maxDuration > 0 ? l.maxDuration : undefined,
      maxUserLives: typeof l.maxUserLives === 'number' && l.maxUserLives >= 0 ? l.maxUserLives : undefined,
    };
  }

  /** The user's own channels (for uploads and livestreams). */
  async getMyChannels(): Promise<{ id: number; name: string; displayName: string }[]> {
    const me = await this.req('GET', '/users/me');
    return (me.videoChannels ?? []).map((c: any) => ({ id: c.id, name: c.name, displayName: c.displayName || c.name }));
  }

  /** Creates a livestream (POST /videos/live) and fetches the credentials for the streaming software. */
  async createLive(input: {
    channelId: number;
    name: string;
    description?: string;
    privacy: 'public' | 'unlisted' | 'private';
    permanentLive: boolean;
    saveReplay: boolean;
  }): Promise<PeerTubeLive> {
    const form = new FormData();
    form.append('channelId', String(input.channelId));
    form.append('name', input.name.slice(0, 120));
    if (input.description) form.append('description', input.description);
    form.append('privacy', input.privacy === 'unlisted' ? '2' : input.privacy === 'private' ? '3' : '1');
    form.append('permanentLive', String(input.permanentLive));
    // Some servers reject "permanent" combined with "save replay"
    form.append('saveReplay', String(input.saveReplay));
    const r = await this.req('POST', '/videos/live', { form });
    return this.getLive(r.video.uuid ?? String(r.video.id));
  }

  /** Credentials and state of a livestream. */
  async getLive(id: string): Promise<PeerTubeLive> {
    const [live, video] = await Promise.all([this.req('GET', `/videos/live/${id}`), this.req('GET', `/videos/${id}`)]);
    return {
      id: String(video.uuid ?? id),
      name: video.name,
      state: video.state?.label ?? '',
      stateId: video.state?.id,
      watchUrl: video.url ?? `${this.instance}/w/${video.shortUUID ?? video.uuid}`,
      rtmpUrl: live.rtmpUrl,
      rtmpsUrl: live.rtmpsUrl,
      streamKey: live.streamKey,
      permanentLive: !!live.permanentLive,
      saveReplay: !!live.saveReplay,
      thumbnail: this.abs(video.thumbnailPath ?? video.previewPath),
      postId: `v:${video.uuid}`,
    };
  }

  /** The user's own livestreams (GET /users/me/videos?isLive=true). */
  async listMyLives(): Promise<PeerTubeLive[]> {
    const r = await this.req('GET', '/users/me/videos', { query: { isLive: true, count: 20, sort: '-createdAt' } });
    const vids: any[] = r.data ?? [];
    return Promise.all(vids.map((v) => this.getLive(v.uuid).catch(() => null))).then((l) => l.filter(Boolean) as PeerTubeLive[]);
  }

  async deleteLive(id: string): Promise<void> {
    await this.req('DELETE', `/videos/${id}`);
  }

  // ---------------- Profiles (channels and accounts) ----------------

  async getProfile(actor: string): Promise<UProfile> {
    const handle = actor.replace(/^@/, '');
    let data: any;
    let isChannel = true;
    try {
      data = await this.req('GET', `/video-channels/${encodeURIComponent(handle)}`);
    } catch {
      data = await this.req('GET', `/accounts/${encodeURIComponent(handle)}`);
      isChannel = false;
    }
    const a = this.actor(data);
    const html = markdownToHtml(data.description ?? '', data.url);
    const sub = await this.req('GET', '/users/me/subscriptions/exist', { query: { uris: a.handle } }).catch(() => ({}));
    const banner = data.banners?.[data.banners.length - 1]?.path;
    return {
      id: a.handle,
      sourceId: this.account.id,
      handle: a.handle,
      displayName: a.displayName,
      avatar: a.avatar,
      banner: this.abs(banner),
      description: { html, text: htmlToText(html) },
      url: data.url,
      followersCount: data.followersCount,
      followingCount: data.followingCount,
      createdAt: data.createdAt,
      isSelf: !isChannel && a.handle === this.account.handle,
      relationship: { following: !!sub?.[a.handle], followedBy: false, muting: false, blocking: false },
    };
  }
  /**
   * Followers of the user's own account or one of their channels (PeerTube
   * shows followers only to the owner).
   */
  async getFollowers(actor: string, cursor?: string): Promise<Page<UProfile>> {
    const handle = actor.replace(/^@/, '');
    const name = handle.split('@')[0];
    const local = !handle.includes('@') || handle.endsWith(`@${this.host}`);
    if (!local) return { items: [] };
    const own = handle === this.account.handle || (await this.getMyChannels().catch(() => [])).some((c) => c.name === name);
    if (!own) return { items: [] };
    const start = Number(cursor ?? 0);
    const path = handle === this.account.handle ? `/accounts/${encodeURIComponent(name)}/followers` : `/video-channels/${encodeURIComponent(name)}/followers`;
    const r = await this.req('GET', path, { query: { start, count: 30, sort: '-createdAt' } });
    const items: UProfile[] = (r.data ?? [])
      .filter((f: any) => f.follower)
      .map((f: any) => {
        const a = this.actor(f.follower);
        return { id: a.handle, sourceId: this.account.id, handle: a.handle, displayName: a.displayName, avatar: a.avatar, description: { text: '' }, isSelf: false };
      });
    return { items, cursor: start + items.length < (r.total ?? 0) && items.length ? String(start + items.length) : undefined };
  }
  async getFollowing(actor: string, cursor?: string): Promise<Page<UProfile>> {
    if (actor.replace(/^@/, '') !== this.account.handle) return { items: [] };
    const start = Number(cursor ?? 0);
    const r = await this.req('GET', '/users/me/subscriptions', { query: { start, count: 30 } });
    const items = (r.data ?? []).map((c: any) => {
      const a = this.actor(c);
      return { id: a.handle, sourceId: this.account.id, handle: a.handle, displayName: a.displayName, avatar: a.avatar, description: { text: c.description ?? '' }, isSelf: false };
    });
    return { items, cursor: items.length === 30 ? String(start + 30) : undefined };
  }
  async follow(p: UProfile) {
    await this.req('POST', '/users/me/subscriptions', { json: { uri: p.handle } });
  }
  async unfollow(p: UProfile) {
    await this.req('DELETE', `/users/me/subscriptions/${encodeURIComponent(p.handle)}`);
  }
  async mute(p: UProfile, mute: boolean) {
    if (mute) await this.req('POST', '/users/me/blocklist/accounts', { json: { accountName: p.handle } });
    else await this.req('DELETE', `/users/me/blocklist/accounts/${encodeURIComponent(p.handle)}`);
  }
  block(p: UProfile, block: boolean) {
    return this.mute(p, block);
  }
  /** Muted accounts (PeerTube has one list for muting and blocking). */
  async getMutes(cursor?: string): Promise<Page<UProfile>> {
    const start = Number(cursor ?? 0);
    const r = await this.req('GET', '/users/me/blocklist/accounts', { query: { start, count: 30, sort: '-createdAt' } });
    const items: UProfile[] = (r.data ?? []).map((b: any) => {
      const a = this.actor(b.blockedAccount);
      return {
        id: a.handle,
        sourceId: this.account.id,
        handle: a.handle,
        displayName: a.displayName,
        avatar: a.avatar,
        description: { text: '' },
        isSelf: false,
        relationship: { following: false, followedBy: false, muting: true, blocking: true },
      };
    });
    return { items, cursor: start + items.length < (r.total ?? 0) && items.length ? String(start + items.length) : undefined };
  }
  getBlocks(cursor?: string) {
    return this.getMutes(cursor);
  }
  /** Muted servers: nothing from their accounts is shown. */
  async getBlockedDomains(): Promise<string[]> {
    const r = await this.req('GET', '/users/me/blocklist/servers', { query: { count: 100 } });
    return (r.data ?? []).map((b: any) => b.blockedServer?.host).filter(Boolean);
  }
  async blockDomain(domain: string, block: boolean) {
    if (block) await this.req('POST', '/users/me/blocklist/servers', { json: { host: domain } });
    else await this.req('DELETE', `/users/me/blocklist/servers/${encodeURIComponent(domain)}`);
  }
  async updateProfile(input: { displayName?: string; description?: string; avatar?: File }) {
    const body: Record<string, unknown> = {};
    if (input.displayName !== undefined) body.displayName = input.displayName;
    if (input.description !== undefined) body.description = input.description;
    await this.req('PUT', '/users/me', { json: body });
    if (input.avatar) {
      const form = new FormData();
      form.append('avatarfile', input.avatar);
      await this.req('POST', '/users/me/avatar/pick', { form });
    }
    if (input.displayName) useAccounts.getState().update(this.account.id, { displayName: input.displayName });
  }

  // ---------------- Notifications ----------------

  async getNotifications(cursor?: string): Promise<Page<UNotification>> {
    const start = Number(cursor ?? 0);
    const r = await this.req('GET', '/users/me/notifications', { query: { start, count: 30, sort: '-createdAt' } });
    const data: any[] = r.data ?? [];
    return {
      items: data.map((n) => {
        const type = NOTIF_TYPES[n.type] ?? 'other';
        const v = n.video ?? n.comment?.video;
        const actor = n.comment?.account ?? n.actorFollow?.follower ?? n.video?.channel ?? n.videoOwnership?.initiatorAccount;
        const vid = v?.uuid;
        return {
          key: `${this.account.id}|${n.id}`,
          sourceId: this.account.id,
          id: String(n.id),
          type,
          actors: actor ? [this.actor(actor)] : [],
          createdAt: n.createdAt,
          isRead: !!n.read,
          post:
            type === 'status' && v
              ? this.video({ ...v, channel: v.channel ?? n.video?.channel ?? {} })
              : n.comment && vid
                ? this.comment({ ...n.comment, text: n.comment.text ?? '', createdAt: n.createdAt }, vid)
                : undefined,
          subject: v && type !== 'status' ? this.video({ ...v, channel: v.channel ?? {} }) : undefined,
          fallback: type === 'other' && NOTIF_TEXTS[n.type] ? { title: NOTIF_TEXTS[n.type], summary: v?.name ? escapeHtml(v.name) : undefined } : undefined,
        } satisfies UNotification;
      }),
      cursor: start + data.length < (r.total ?? 0) ? String(start + data.length) : undefined,
    };
  }
  async getUnreadCount() {
    const r = await this.req('GET', '/users/me/notifications', { query: { unread: true, count: 0 } });
    return r.total ?? 0;
  }
  async markNotificationsRead() {
    await this.req('POST', '/users/me/notifications/read-all');
  }

  // ---------------- Search & explore ----------------

  async search(query: string, kind: SearchKind, cursor?: string): Promise<SearchResults> {
    const empty: SearchResults = { posts: [], profiles: [], tags: [] };
    const start = Number(cursor ?? 0);
    if (kind === 'people' || kind === 'feeds') {
      const r = await this.req('GET', '/search/video-channels', { query: { search: query, start, count: 20 } });
      const profiles = (r.data ?? []).map((c: any) => {
        const a = this.actor(c);
        return { id: a.handle, sourceId: this.account.id, handle: a.handle, displayName: a.displayName, avatar: a.avatar, description: { text: c.description ?? '' }, followersCount: c.followersCount, isSelf: false } as UProfile;
      });
      return { ...empty, profiles, cursor: profiles.length === 20 ? String(start + 20) : undefined };
    }
    if (kind === 'tags') {
      const p = await this.getHashtagFeed(query, cursor);
      return { ...empty, posts: p.items, cursor: p.cursor };
    }
    const p = await this.videoPage('/search/videos', { search: query, sort: kind === 'latest' ? '-publishedAt' : '-match' }, cursor);
    return { ...empty, posts: p.items, cursor: p.cursor };
  }

  async getTrends(): Promise<UTrend[]> {
    const r = await this.req('GET', '/videos', { query: { sort: '-trending', count: 8 } }).catch(() => ({ data: [] }));
    return (r.data ?? []).map((v: any) => ({ kind: 'link' as const, name: v.name, url: v.url, description: `${compactNumber(v.views)} Aufrufe`, image: this.abs(v.thumbnailPath) }));
  }

  // ---------------- Playlists (shown as lists) ----------------

  /** The user's playlists, "Watch later" included. */
  async getLists(): Promise<UList[]> {
    const name = this.account.handle.split('@')[0];
    const r = await this.req('GET', `/accounts/${encodeURIComponent(name)}/video-playlists`, { query: { count: 100, sort: '-updatedAt' } });
    return (r.data ?? []).map((pl: any) => ({
      id: String(pl.id),
      name: pl.type?.id === 2 ? 'Später ansehen' : pl.displayName,
      description: pl.description || undefined,
      avatar: this.abs(pl.thumbnailPath),
      memberCount: pl.videosLength,
      purpose: 'playlist' as const,
    }));
  }
  async getListFeed(listId: string, cursor?: string): Promise<Page<UPost>> {
    const start = Number(cursor ?? 0);
    const r = await this.req('GET', `/video-playlists/${listId}/videos`, { query: { start, count: 20 } });
    const data: any[] = r.data ?? [];
    return {
      items: data.filter((e) => e.video).map((e) => this.video(e.video)),
      cursor: start + data.length < (r.total ?? 0) && data.length ? String(start + data.length) : undefined,
    };
  }
  getListMembers(): Promise<Page<UProfile>> {
    return Promise.resolve({ items: [] });
  }
  /** New playlists are private: public ones would need a channel. */
  async createList(input: { name: string; description?: string }): Promise<UList> {
    const form = new FormData();
    form.append('displayName', input.name.slice(0, 120));
    if (input.description) form.append('description', input.description);
    form.append('privacy', String(PRIVACY.private));
    const r = await this.req('POST', '/video-playlists', { form });
    return { id: String(r.videoPlaylist.id), name: input.name, description: input.description, purpose: 'playlist' };
  }
  async deleteList(listId: string): Promise<void> {
    await this.req('DELETE', `/video-playlists/${listId}`);
  }
  addToList(): Promise<void> {
    throw new NotSupportedError('Personen zu Playlists hinzufügen');
  }
  removeFromList(): Promise<void> {
    throw new NotSupportedError('Personen aus Playlists entfernen');
  }
  /** IDs of the user's playlists that contain the video. */
  async getPlaylistsOf(post: UPost): Promise<string[]> {
    const { videoId } = this.parse(await this.localVideoId(post));
    const video = await this.req('GET', `/videos/${videoId}`);
    const exist = await this.req('GET', '/users/me/video-playlists/videos-exist', { query: { videoIds: video.id } });
    return (exist?.[video.id] ?? []).map((e: any) => String(e.playlistId));
  }
  async setInPlaylist(listId: string, post: UPost, inList: boolean): Promise<void> {
    const { videoId } = this.parse(await this.localVideoId(post));
    const video = await this.req('GET', `/videos/${videoId}`);
    if (inList) {
      await this.req('POST', `/video-playlists/${listId}/videos`, { json: { videoId: video.id } });
      return;
    }
    const exist = await this.req('GET', '/users/me/video-playlists/videos-exist', { query: { videoIds: video.id } });
    const el = (exist?.[video.id] ?? []).find((e: any) => String(e.playlistId) === listId);
    if (el) await this.req('DELETE', `/video-playlists/${listId}/videos/${el.playlistElementId}`);
  }

  // ---------------- Not available ----------------

  listConversations(): Promise<Page<UConversation>> {
    return Promise.resolve({ items: [] });
  }
  getMessages(): Promise<Page<UMessage>> {
    return Promise.resolve({ items: [] });
  }
  sendMessage(): Promise<UMessage | undefined> {
    throw new NotSupportedError('Direktnachrichten');
  }

  async typeahead(): Promise<UProfile[]> {
    return [];
  }

  async resolveUrl(url: string) {
    const r = await this.req('GET', '/search/videos', { query: { search: url, searchTarget: 'local', count: 1 } }).catch(() => null);
    const v = r?.data?.[0];
    if (v) return { type: 'post' as const, id: `v:${v.uuid}` };
    const c = await this.req('GET', '/search/video-channels', { query: { search: url, count: 1 } }).catch(() => null);
    const ch = c?.data?.[0];
    if (ch) return { type: 'profile' as const, id: `${ch.name}@${ch.host ?? hostOf(this.instance)}` };
    return undefined;
  }
}
