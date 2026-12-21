/**
 * Bridge to the native app shell (Tauri, see `src-tauri/`).
 *
 * The interface is an ordinary web app. When it runs inside the native shell
 * on Windows, macOS, Linux, Android or iOS/iPadOS, this module exposes the
 * extra capabilities the shell provides:
 *
 * - `fetch` for foreign servers without CORS restrictions, so RSS feeds, link
 *   previews and every Fediverse server work directly – no proxy, no server;
 * - OAuth sign-in (separate window on desktop, system browser + deep link on
 *   phones and tablets);
 * - update checks, unread badge, opening links, saving files, menu commands.
 *
 * Outside the shell (plain browser, unit tests) `native` is `undefined` and
 * the app falls back to standard web APIs.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** Update state reported by `src-tauri/src/updates.rs`. */
export interface UpdateStatus {
  state: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'downloaded' | 'error';
  version?: string;
  notes?: string;
  /** `true`: the app installs the update itself; otherwise `url` is a download link. */
  canInstall?: boolean;
  url?: string;
  percent?: number;
  message?: string;
}

/** Commands sent by the native menu bar (desktop only). */
export type MenuCommand = { type: 'navigate'; path: string } | { type: 'compose' } | { type: 'refresh' };

/** Installation details shown on the "Über" page. */
export interface AppInfo {
  version: string;
  platform: 'windows' | 'macos' | 'linux' | 'android' | 'ios' | string;
  arch: string;
  tauri: string;
  webview: string;
  mobile: boolean;
}

/** Response metadata of the network bridge (see `src-tauri/src/net.rs`). */
interface FetchMeta {
  status: number;
  statusText: string;
  url: string;
  headers: [string, string][];
}

// ---------------------------------------------------------------------------
// Binary framing shared with src-tauri/src/net.rs:
//   [u32 big-endian length n][n bytes JSON metadata][body bytes]
// ---------------------------------------------------------------------------

function frame(meta: unknown, body?: Uint8Array): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + json.length + (body?.length ?? 0));
  new DataView(out.buffer).setUint32(0, json.length, false);
  out.set(json, 4);
  if (body) out.set(body, 4 + json.length);
  return out;
}

function unframe(buffer: ArrayBuffer): { meta: FetchMeta; body: Uint8Array } {
  const len = new DataView(buffer).getUint32(0, false);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, len))) as FetchMeta;
  return { meta, body: new Uint8Array(buffer, 4 + len) };
}

/**
 * Converts any fetch body to raw bytes plus a content type. FormData is
 * serialized to multipart by the browser engine itself (`new Response()`),
 * which also produces the matching boundary in the content type.
 */
async function bodyToBytes(body: BodyInit | null | undefined): Promise<{ bytes?: Uint8Array; type?: string }> {
  if (body == null) return {};
  if (typeof body === 'string') return { bytes: new TextEncoder().encode(body), type: 'text/plain;charset=UTF-8' };
  if (body instanceof ArrayBuffer) return { bytes: new Uint8Array(body) };
  if (ArrayBuffer.isView(body)) return { bytes: new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)) };
  const response = new Response(body);
  return { bytes: new Uint8Array(await response.arrayBuffer()), type: response.headers.get('content-type') ?? undefined };
}

/** The native capabilities available inside the app shell. */
/** Outcome of a taskbar pin request. */
export type TaskbarPinResult = 'pinned' | 'declined' | 'unavailable';

export interface NativeBridge {
  /** `true` on Android and iOS/iPadOS. */
  mobile: boolean;
  /** Operating system: windows | macos | linux | android | ios. */
  platform: string;
  /** Performs a request through the shell (no CORS); returns a normal `Response`. */
  fetch(url: string, init: { method: string; headers: [string, string][]; body?: BodyInit | null; signal?: AbortSignal | null }): Promise<Response>;
  /** Opens the sign-in page and resolves with the final redirect URL. */
  authorize(authUrl: string, redirectUri: string): Promise<string>;
  info(): Promise<AppInfo>;
  setBadge(count: number): Promise<void>;
  openExternal(url: string): Promise<void>;
  /** Asks for a location and saves `data`; `false` if cancelled. */
  saveFile(name: string, data: Uint8Array | ArrayBuffer): Promise<boolean>;
  focus(): Promise<void>;
  /** Tells the shell that the first screen has rendered (start-up self test). */
  ready(): Promise<void>;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  /** Windows taskbar pinning (see `src-tauri/src/taskbar.rs`). */
  taskbar: {
    /** The setup program asked for pinning and this user was not asked yet. */
    pending(): Promise<boolean>;
    /** Asks Windows to pin the app; Windows shows its own confirmation. */
    pin(): Promise<TaskbarPinResult>;
  };
  updates: {
    check(manual?: boolean): Promise<UpdateStatus>;
    status(): Promise<UpdateStatus>;
    download(): Promise<UpdateStatus>;
    install(): Promise<void>;
    onStatus(cb: (s: UpdateStatus) => void): () => void;
  };
  onMenu(cb: (cmd: MenuCommand) => void): () => void;
}

/** Subscribes to a Tauri event and returns a synchronous unsubscribe function. */
function subscribe<T>(event: string, cb: (payload: T) => void): () => void {
  let stop: (() => void) | undefined;
  let cancelled = false;
  listen<T>(event, (e) => cb(e.payload)).then((unlisten) => {
    if (cancelled) unlisten();
    else stop = unlisten;
  });
  return () => {
    cancelled = true;
    stop?.();
  };
}

/** Operating system guessed from the user agent (exact value via `info()`). */
function guessPlatform(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos';
  return 'linux';
}

function createBridge(): NativeBridge {
  const platform = guessPlatform();
  return {
    mobile: platform === 'android' || platform === 'ios',
    platform,

    async fetch(url, init) {
      const { bytes, type } = await bodyToBytes(init.body);
      const headers = [...init.headers];
      if (type && !headers.some(([k]) => k.toLowerCase() === 'content-type')) headers.push(['content-type', type]);
      const call = invoke<ArrayBuffer>('net_fetch', frame({ url, method: init.method, headers }, bytes));
      const signal = init.signal;
      // The native request cannot be cancelled mid-flight; an abort simply
      // stops waiting for it, which is what callers observe with fetch().
      const raw = await (signal
        ? Promise.race([
            call,
            new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Abgebrochen', 'AbortError')), { once: true })),
          ])
        : call);
      const { meta, body } = unframe(raw);
      const noBody = [101, 204, 205, 304].includes(meta.status) || init.method === 'HEAD';
      // Copy the body: the Response must not keep the whole frame alive.
      const response = new Response(noBody ? null : body.slice(), { status: meta.status, statusText: meta.statusText, headers: meta.headers });
      Object.defineProperty(response, 'url', { value: meta.url });
      return response;
    },

    authorize: (authUrl, redirectUri) => invoke<string>('oauth_authorize', { authUrl, redirectUri }),
    info: () => invoke<AppInfo>('app_info'),
    setBadge: (count) => invoke('set_badge', { count: Math.max(0, Math.floor(count) || 0) }),
    openExternal: (url) => invoke('open_external', { url }),
    saveFile: (name, data) =>
      invoke<boolean>('save_file', data instanceof Uint8Array ? data : new Uint8Array(data), { headers: { 'x-file-name': encodeURIComponent(name) } }),
    focus: () => invoke('focus_window'),
    ready: () => invoke('app_ready'),
    log(level, message) {
      invoke('log_message', { level, message }).catch(() => undefined);
    },

    taskbar: {
      pending: () => invoke<boolean>('taskbar_pin_pending'),
      pin: () => invoke<TaskbarPinResult>('taskbar_pin'),
    },

    updates: {
      check: (manual) => invoke<UpdateStatus>('update_check', { manual: !!manual }),
      status: () => invoke<UpdateStatus>('update_status'),
      download: () => invoke<UpdateStatus>('update_download'),
      install: () => invoke('update_install'),
      onStatus: (cb) => subscribe<UpdateStatus>('update-status', cb),
    },
    onMenu: (cb) => subscribe<MenuCommand>('menu', cb),
  };
}

/** The bridge, or `undefined` when running in a plain browser or in tests. */
export const native: NativeBridge | undefined = typeof window !== 'undefined' && isTauri() ? createBridge() : undefined;
/** Running inside the native app shell? */
export const isNative = !!native;
/** Running on a phone or tablet? */
export const isMobile = !!native?.mobile;

/**
 * Base of the OAuth/MiAuth redirect URIs inside the app shell; append
 * `/oauth/callback` or `/miauth/callback`. Must match the constants in
 * `src-tauri/src/oauth.rs`:
 * - desktop: an address that is never loaded – the sign-in window intercepts it;
 * - phones and tablets: the app's own URL scheme, opened by the system browser.
 */
export const NATIVE_REDIRECT_BASE = isMobile ? 'autevico-mediaverse-feeds://auth' : 'http://localhost/autevico-mediaverse-feeds';

/** Requests to these hosts belong to the shell itself and are never rerouted. */
function isShellHost(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost');
}

/**
 * Replaces `window.fetch` so that requests to foreign servers go through the
 * native network bridge. Requests to the app itself (assets, Tauri IPC) keep
 * using the original implementation. Must run before any other module issues
 * requests – see `native-init.ts`.
 */
export function installNativeFetch() {
  if (!native) return;
  const original = window.fetch.bind(window);
  const bridge = native;
  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request ? request.url : input.toString(), location.href);
    if (!/^https?:$/.test(url.protocol) || url.origin === location.origin || isShellHost(url.hostname)) return original(input, init);
    const signal = init.signal ?? request?.signal;
    if (signal?.aborted) throw new DOMException('Abgebrochen', 'AbortError');
    const headers = new Headers(request?.headers);
    new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    const method = (init.method ?? request?.method ?? 'GET').toUpperCase();
    let body = init.body;
    if (body == null && request && !['GET', 'HEAD'].includes(method)) body = await request.arrayBuffer();
    return bridge.fetch(url.toString(), { method, headers: [...headers.entries()], body, signal });
  };
}

/**
 * Opens links with `target="_blank"` and `window.open()` calls in the
 * system browser. Desktop web views already route these through the shell;
 * Android's and iOS's web views would otherwise silently ignore them.
 */
export function installExternalLinks() {
  if (!native) return;
  const bridge = native;
  const isExternal = (href: string) => /^(https?|mailto):/i.test(href) && !isShellHost(new URL(href, location.href).hostname);
  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || !isExternal(a.href)) return;
      if (a.target === '_blank' || bridge.mobile) {
        e.preventDefault();
        bridge.openExternal(a.href);
      }
    },
    true,
  );
  const originalOpen = window.open.bind(window);
  window.open = (url?: string | URL, target?: string, features?: string) => {
    const href = url?.toString() ?? '';
    if (href && isExternal(href)) {
      bridge.openExternal(new URL(href, location.href).toString());
      return null;
    }
    return originalOpen(url, target, features);
  };
}

/**
 * Mirrors uncaught errors into the shell's log file (`main.log`) so that
 * problems on users' machines can be diagnosed.
 */
export function installErrorLogging() {
  if (!native) return;
  const bridge = native;
  window.addEventListener('error', (e) => bridge.log('error', `${e.message} (${e.filename}:${e.lineno})`));
  window.addEventListener('unhandledrejection', (e) => bridge.log('error', `Unhandled rejection: ${String(e.reason?.stack ?? e.reason)}`));
}

/** Shows a system notification while the app is in the background. */
export function notify(title: string, body: string, onClick?: () => void) {
  if (typeof Notification === 'undefined' || document.hasFocus()) return;
  const show = () => {
    const n = new Notification(title, { body, icon: '/icons/icon-192.png', silent: false });
    n.onclick = () => {
      native?.focus();
      onClick?.();
    };
  };
  if (Notification.permission === 'granted') show();
  else if (Notification.permission !== 'denied') Notification.requestPermission().then((p) => p === 'granted' && show());
}
