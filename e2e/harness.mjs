/**
 * Shared harness of the end-to-end tests (`smoke.mjs`, `video.mjs`).
 *
 * The tests run the production build from `dist/` in a real browser engine
 * instead of the packaged app: Playwright cannot drive the system web views
 * Tauri uses (WebView2, WKWebView, WebKitGTK) on every platform. A stand-in
 * for the native shell (`fakeShell`) makes the interface behave exactly as
 * inside the app; the real shell is covered by `scripts/launch-check.mjs`.
 *
 * Environment:
 *   BROWSER=chromium|webkit  engine to use (default chromium; WebKit is the
 *                            engine behind the app on macOS, iOS and Linux)
 *   CHROMIUM_PATH            a specific Chromium binary
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium, webkit } from 'playwright-core';

const DIST = join(process.cwd(), 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

/**
 * Serves `dist/` on a free local port, falling back to index.html for
 * client-side routes. Resolves with the origin and a function to stop it.
 */
export async function serveDist() {
  if (!existsSync(join(DIST, 'index.html'))) throw new Error('dist/ is missing – run "npm run build" first');
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
    let file = join(DIST, path);
    if (!file.startsWith(DIST) || !existsSync(file) || !extname(file)) file = join(DIST, 'index.html');
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/** Starts the browser engine selected by `BROWSER`. */
export function launchBrowser() {
  if (process.env.BROWSER === 'webkit') return webkit.launch();
  return chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
}

/**
 * Stand-in for the native shell (src-tauri), injected before the app loads.
 *
 * It implements the small part of Tauri's IPC contract the interface uses
 * (`window.__TAURI_INTERNALS__.invoke`/`transformCallback` and the event
 * plugin), so `src/lib/native.ts` runs exactly as in the real app: requests
 * to foreign servers go through `net_fetch` with the same binary framing as
 * `src-tauri/src/net.rs`, the desktop settings are shown and menu commands
 * can be sent with `window.__amfShell.emit('menu', …)`.
 */
export function fakeShell() {
  const originalFetch = window.fetch.bind(window);
  const handlers = new Map();
  const listeners = [];
  let nextId = 1;
  const shell = {
    calls: [],
    emit(event, payload) {
      for (const l of listeners) if (l.event === event) handlers.get(l.handler)?.({ event, id: l.id, payload });
    },
  };
  window.__amfShell = shell;

  /** Same framing as net.rs: [u32 BE length][JSON metadata][body]. */
  const frame = (meta, body) => {
    const json = new TextEncoder().encode(JSON.stringify(meta));
    const out = new Uint8Array(4 + json.length + body.length);
    new DataView(out.buffer).setUint32(0, json.length, false);
    out.set(json, 4);
    out.set(body, 4 + json.length);
    return out.buffer;
  };

  async function netFetch(raw) {
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const len = view.getUint32(0, false);
    const meta = JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + len)));
    const body = raw.subarray(4 + len);
    const res = await originalFetch(meta.url, { method: meta.method, headers: meta.headers, body: ['GET', 'HEAD'].includes(meta.method) ? undefined : body });
    const bytes = new Uint8Array(await res.arrayBuffer());
    return frame({ status: res.status, statusText: res.statusText, url: res.url, headers: [...res.headers.entries()] }, bytes);
  }

  const commands = {
    net_fetch: netFetch,
    app_info: () => ({ version: '3.0.2', platform: 'linux', arch: 'x86_64', tauri: '2.13.1', webview: 'Chromium', mobile: false }),
    update_status: () => ({ state: 'idle' }),
    update_check: () => ({ state: 'none' }),
    save_file: () => true,
    'plugin:event|listen': (args) => {
      const id = nextId++;
      listeners.push({ id, event: args.event, handler: args.handler });
      return id;
    },
    'plugin:event|unlisten': (args) => {
      const i = listeners.findIndex((l) => l.id === args.eventId);
      if (i >= 0) listeners.splice(i, 1);
    },
  };

  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
    transformCallback(cb) {
      const id = nextId++;
      handlers.set(id, cb);
      return id;
    },
    unregisterCallback(id) {
      handlers.delete(id);
    },
    async invoke(cmd, args, options) {
      shell.calls.push(cmd);
      const fn = commands[cmd];
      return fn ? fn(args, options) : null;
    },
  };
}

