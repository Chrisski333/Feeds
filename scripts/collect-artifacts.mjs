#!/usr/bin/env node
/**
 * Collects the bundles produced by `tauri build` into `out/` under uniform,
 * descriptive release file names, e.g.
 *
 *   AUTEVICO-Mediaverse-Feeds-2.0.0-Windows-x64-Setup.exe
 *   AUTEVICO-Mediaverse-Feeds-2.0.0-macOS.dmg
 *   AUTEVICO-Mediaverse-Feeds-2.0.0-Linux-x86_64.AppImage
 *
 * Updater signatures (`*.sig`, only present when the build was signed with
 * TAURI_SIGNING_PRIVATE_KEY) are copied next to their file with the same new
 * name plus `.sig`, so `scripts/updater-manifest.mjs` can pair them later.
 *
 *   node scripts/collect-artifacts.mjs <version> <rust-target-triple>
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [version, triple] = process.argv.slice(2);
if (!version || !triple) throw new Error('usage: collect-artifacts.mjs <version> <target-triple>');

const NAME = 'AUTEVICO-Mediaverse-Feeds';
const bundle = join('src-tauri', 'target', triple, 'release', 'bundle');
const out = 'out';
mkdirSync(out, { recursive: true });

/** Architecture names as users know them from other downloads. */
const arch = triple.startsWith('aarch64') ? 'arm64' : triple.startsWith('universal') ? 'universal' : 'x64';
const linuxArch = { x64: 'x86_64', arm64: 'aarch64' }[arch];
const debArch = { x64: 'amd64', arm64: 'arm64' }[arch];

/** [bundle sub-folder, file suffix, new file name] for every format we publish. */
const rules = [
  ['nsis', '-setup.exe', `${NAME}-${version}-Windows-${arch}-Setup.exe`],
  ['dmg', '.dmg', `${NAME}-${version}-macOS.dmg`],
  ['macos', '.app.tar.gz', `${NAME}-${version}-macOS.app.tar.gz`],
  ['appimage', '.AppImage', `${NAME}-${version}-Linux-${linuxArch}.AppImage`],
  ['deb', '.deb', `${NAME}-${version}-Linux-${debArch}.deb`],
  ['rpm', '.rpm', `${NAME}-${version}-Linux-${linuxArch}.rpm`],
];

let count = 0;
for (const [dir, suffix, target] of rules) {
  const folder = join(bundle, dir);
  if (!existsSync(folder)) continue;
  const file = readdirSync(folder).find((f) => f.endsWith(suffix));
  if (!file) continue;
  copyFileSync(join(folder, file), join(out, target));
  console.log(`${dir}/${file} → ${target}`);
  count++;
  if (existsSync(join(folder, `${file}.sig`))) copyFileSync(join(folder, `${file}.sig`), join(out, `${target}.sig`));
}
if (!count) throw new Error(`No bundles found in ${bundle}`);
