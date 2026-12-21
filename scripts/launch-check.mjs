#!/usr/bin/env node
/**
 * Launch check for the packaged desktop app.
 *
 * Starts the release binary built by `tauri build` with `AMF_SMOKE_TEST=1`.
 * In that mode the frontend calls the `app_ready` command as soon as the first
 * screen has rendered, and the Rust side then exits with code 0. If the
 * interface never comes up, the shell gives up after 90 seconds and exits
 * with code 1 (see `arm_smoke_test_timeout` in `src-tauri/src/platform.rs`).
 *
 * The GitHub workflow runs this on real Windows, macOS and Linux machines:
 *
 *   npm run app && npm run launch-check
 *
 * Set `AMF_EXECUTABLE` to check a different binary, for example the copy
 * inside an app bundle installed to /Applications.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BINARY = process.platform === 'win32' ? 'autevico-mediaverse-feeds.exe' : 'autevico-mediaverse-feeds';
const target = join(process.cwd(), 'src-tauri', 'target');

/** Finds the release binary: `target/release` or `target/<triple>/release`. */
function findExecutable() {
  if (process.env.AMF_EXECUTABLE) return process.env.AMF_EXECUTABLE;
  const candidates = [join(target, 'release', BINARY)];
  if (existsSync(target)) {
    for (const dir of readdirSync(target)) candidates.push(join(target, dir, 'release', BINARY));
  }
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(`No release binary found (looked for ${candidates.join(', ')})`);
  return found;
}

const executable = findExecutable();
// A fresh, empty web view profile so earlier runs cannot influence the check.
const profile = mkdtempSync(join(tmpdir(), 'amf-check-'));
const started = Date.now();
console.log(`Starting ${executable}`);

const child = spawn(executable, [], {
  stdio: 'inherit',
  env: { ...process.env, AMF_SMOKE_TEST: '1', AMF_USER_DATA: profile, AMF_DEBUG: '1' },
});

// Last line of defence in case the binary hangs before its own timeout is armed.
const watchdog = setTimeout(() => {
  console.error('The app did not exit within 150 s');
  child.kill('SIGKILL');
}, 150_000);

child.on('exit', (code, signal) => {
  clearTimeout(watchdog);
  // On Windows the WebView2 helper processes keep the profile locked for a
  // moment after the app exits; the temporary folder is not worth failing for.
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (e) {
    console.warn(`Could not remove the test profile ${profile}: ${e.code ?? e}`);
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (code === 0) {
    console.log(`✓ AUTEVICO Mediaverse Feeds starts on ${process.platform}/${process.arch} in ${seconds} s`);
    process.exit(0);
  }
  console.error(`✗ The app exited with ${signal ?? `code ${code}`} after ${seconds} s`);
  process.exit(1);
});
