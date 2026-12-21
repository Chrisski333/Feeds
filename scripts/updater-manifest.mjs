#!/usr/bin/env node
/**
 * Writes `latest.json`, the manifest the Tauri updater plugin downloads from
 * the latest GitHub release (see `plugins.updater.endpoints` in
 * `src-tauri/tauri.conf.json`).
 *
 * It looks at the signed release files collected by
 * `scripts/collect-artifacts.mjs` and lists one entry per platform and
 * installer type, e.g. `windows-x86_64-nsis` or `linux-x86_64-deb`. The
 * updater picks the entry that matches how the running copy was installed,
 * so a .deb installation is updated with the .deb, an AppImage with the
 * AppImage and so on.
 *
 *   node scripts/updater-manifest.mjs <version> <folder> <owner/repo>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [version, folder, repo] = process.argv.slice(2);
if (!version || !folder || !repo) throw new Error('usage: updater-manifest.mjs <version> <folder> <owner/repo>');

const NAME = 'AUTEVICO-Mediaverse-Feeds';
const base = `https://github.com/${repo}/releases/download/v${version}`;

/** Updater platform keys → release file. The universal macOS app serves both architectures. */
const entries = {
  'windows-x86_64-nsis': `${NAME}-${version}-Windows-x64-Setup.exe`,
  'windows-aarch64-nsis': `${NAME}-${version}-Windows-arm64-Setup.exe`,
  'darwin-aarch64-app': `${NAME}-${version}-macOS.app.tar.gz`,
  'darwin-x86_64-app': `${NAME}-${version}-macOS.app.tar.gz`,
  'linux-x86_64-appimage': `${NAME}-${version}-Linux-x86_64.AppImage`,
  'linux-x86_64-deb': `${NAME}-${version}-Linux-amd64.deb`,
  'linux-x86_64-rpm': `${NAME}-${version}-Linux-x86_64.rpm`,
  'linux-aarch64-appimage': `${NAME}-${version}-Linux-aarch64.AppImage`,
  'linux-aarch64-deb': `${NAME}-${version}-Linux-arm64.deb`,
  'linux-aarch64-rpm': `${NAME}-${version}-Linux-aarch64.rpm`,
};

const platforms = {};
for (const [key, file] of Object.entries(entries)) {
  const sig = join(folder, `${file}.sig`);
  if (!existsSync(join(folder, file)) || !existsSync(sig)) {
    console.warn(`skipping ${key}: ${file} or its signature is missing`);
    continue;
  }
  platforms[key] = { signature: readFileSync(sig, 'utf8').trim(), url: `${base}/${encodeURIComponent(file)}` };
}
if (!Object.keys(platforms).length) {
  console.warn('No signed files – latest.json is not written (TAURI_SIGNING_PRIVATE_KEY not set?)');
  process.exit(0);
}

const notes = `Alle Änderungen: https://github.com/${repo}/releases/tag/v${version}`;
writeFileSync(join(folder, 'latest.json'), JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2));
// The signatures are embedded above, so the .sig files need not be published separately.
console.log(`latest.json: ${Object.keys(platforms).join(', ')}`);
