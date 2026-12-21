#!/usr/bin/env node
/**
 * Generates every icon asset of AUTEVICO Mediaverse Feeds.
 *
 * In-app icon set (src/icons/iconset.ts):
 *  - public/icons/set/<name>.svg      one SVG file per icon
 *  - public/icons/set/index.html      overview sheet
 *
 * Program icon (artwork in scripts/brand.mjs), adapted to each platform:
 *  - public/icon.svg, favicon.svg     as designed (rounded square)
 *  - public/icon-maskable.svg         full bleed, artwork inside the safe zone
 *  - public/icons/*.png               PNG sizes for the web manifest/notifications
 *  - src-tauri/icons/                 Windows .ico, macOS .icns (Apple icon grid),
 *                                     Linux PNGs, Windows installer artwork (.bmp)
 *  - src-tauri/mobile/android/res/    adaptive launcher icon + monochrome layer
 *  - src-tauri/mobile/ios/AppIcon.appiconset/   default, dark and tinted variants
 *
 * Needs Playwright with Chromium (rasterising), the Tauri CLI (.ico/.icns)
 * and ImageMagick (`magick` or `convert`, for .bmp and removing alpha).
 *
 * Usage: npm run icons
 */
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID, installerArt, iosDarkIcon, iosTintedIcon, macIcon, squareIcon, standardIcon } from './brand.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { ICONS } = await import(join(root, 'src/icons/iconset.ts'));

// ---------------------------------------------------------------------------
// In-app icon set
// ---------------------------------------------------------------------------

const setDir = join(root, 'public/icons/set');
await mkdir(setDir, { recursive: true });

/** Wraps an icon's inner SVG markup in the shared 24 × 24 line-icon frame. */
const wrap = (inner, size = 24) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>\n`;

const names = Object.keys(ICONS).sort();
// Remove files of icons that no longer exist, then write the current ones.
for (const file of await readdir(setDir)) if (file.endsWith('.svg') && !names.includes(file.slice(0, -4))) await rm(join(setDir, file));
for (const name of names) await writeFile(join(setDir, `${name}.svg`), wrap(ICONS[name]));

const cells = names.map((n) => `<figure><div class="ic">${wrap(ICONS[n], 28)}</div><figcaption>${n}</figcaption></figure>`).join('\n');
await writeFile(
  join(setDir, 'index.html'),
  `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AUTEVICO Mediaverse Feeds – Iconset</title>
<style>
  :root { --fg:#0b1530; --bg:#fff; --muted:#5b6785; --line:#e3e8f4; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e8edfb; --bg:#0b1020; --muted:#8a96b8; --line:#1e2742; } }
  body { margin:0; font: 14px/1.4 system-ui, sans-serif; background:var(--bg); color:var(--fg); }
  header { display:flex; gap:16px; align-items:center; padding:24px; border-bottom:1px solid var(--line); }
  header img { width:64px; height:64px; }
  h1 { margin:0; font-size:22px; } p { margin:4px 0 0; color:var(--muted); }
  main { display:grid; grid-template-columns:repeat(auto-fill,minmax(112px,1fr)); gap:8px; padding:16px; }
  figure { margin:0; padding:16px 8px 10px; border:1px solid var(--line); border-radius:12px; text-align:center; }
  .ic { color:var(--fg); } .ic svg { display:block; margin:0 auto 8px; }
  figcaption { font-size:11px; color:var(--muted); word-break:break-all; }
</style></head>
<body><header><img src="../../icon.svg" alt=""><div><h1>AUTEVICO Mediaverse Feeds – Iconset</h1><p>${names.length} Icons · 24-px-Raster · 1,9 px Linie · runde Enden</p></div></header>
<main>${cells}</main></body></html>
`,
);

// ---------------------------------------------------------------------------
// Program icon – vector files
// ---------------------------------------------------------------------------

await writeFile(join(root, 'public/icon.svg'), standardIcon(512));
await writeFile(join(root, 'public/favicon.svg'), standardIcon(512));
// Maskable web icons may be cut to a circle of 80 % diameter: the artwork's
// diagonal must stay inside it.
await writeFile(join(root, 'public/icon-maskable.svg'), squareIcon(512, 0.64));

const androidRes = join(root, 'src-tauri/mobile/android/res');
await mkdir(join(androidRes, 'drawable'), { recursive: true });
await mkdir(join(androidRes, 'mipmap-anydpi'), { recursive: true });
await writeFile(join(androidRes, 'drawable/ic_launcher_background.xml'), ANDROID.background());
await writeFile(join(androidRes, 'drawable/ic_launcher_foreground.xml'), ANDROID.foreground());
await writeFile(join(androidRes, 'mipmap-anydpi/ic_launcher.xml'), ANDROID.adaptive());
await writeFile(join(androidRes, 'mipmap-anydpi/ic_launcher_round.xml'), ANDROID.adaptive());

// ---------------------------------------------------------------------------
// Program icon – raster files
// ---------------------------------------------------------------------------

/** Loads Playwright (project dependency or a globally installed copy). */
async function loadChromium() {
  for (const mod of ['playwright', 'playwright-core']) {
    try {
      const { chromium } = await import(mod);
      return chromium;
    } catch {
      /* try the next one */
    }
  }
  const { createRequire } = await import('node:module');
  return createRequire(import.meta.url)('playwright').chromium;
}

/** ImageMagick 7 is called `magick`, version 6 `convert`. */
function magick(args) {
  try {
    execFileSync('magick', args, { stdio: 'pipe' });
  } catch {
    execFileSync('convert', args, { stdio: 'pipe' });
  }
}

const chromium = await loadChromium();
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage({ deviceScaleFactor: 1 });

/** Renders an SVG string to a PNG file of the given pixel size. */
async function render(svg, width, out, height = width, { opaque = false } = {}) {
  await page.setViewportSize({ width, height });
  const sized = svg.replace(/width="[\d.]+" height="[\d.]+"/, `width="${width}" height="${height}"`);
  await page.setContent(`<html><body style="margin:0;background:transparent">${sized}</body></html>`);
  await mkdir(dirname(out), { recursive: true });
  await page.screenshot({ path: out, omitBackground: !opaque, clip: { x: 0, y: 0, width, height } });
  // The App Store and some launchers reject icons with an alpha channel.
  if (opaque) magick([out, '-background', 'white', '-alpha', 'remove', '-alpha', 'off', out]);
}

// Web app / notifications
const pub = (f) => join(root, 'public/icons', f);
await render(standardIcon(), 512, pub('icon-512.png'));
await render(standardIcon(), 192, pub('icon-192.png'));
await render(standardIcon(), 32, pub('favicon-32.png'));
await render(squareIcon(1024, 0.64), 512, pub('maskable-512.png'), 512, { opaque: true });
await render(squareIcon(1024, 0.64), 192, pub('maskable-192.png'), 192, { opaque: true });
// Home-screen bookmarks on iPhone/iPad: square, the system rounds the corners.
await render(squareIcon(), 180, pub('apple-touch-icon.png'), 180, { opaque: true });

// Desktop: .ico/.png from the designed icon, .icns from the Apple grid version.
const tmp = await mkdtemp(join(tmpdir(), 'amf-icons-'));
const icons = join(root, 'src-tauri/icons');
await mkdir(icons, { recursive: true });
await render(standardIcon(), 1024, join(tmp, 'standard.png'));
await render(macIcon(), 1024, join(tmp, 'mac.png'));
const tauri = (src, out) => execFileSync('npx', ['tauri', 'icon', src, '-o', out], { cwd: root, stdio: 'pipe' });
tauri(join(tmp, 'standard.png'), join(tmp, 'std'));
tauri(join(tmp, 'mac.png'), join(tmp, 'mac'));
for (const f of ['32x32.png', '64x64.png', '128x128.png', '128x128@2x.png', 'icon.ico', 'icon.png']) await copyFile(join(tmp, 'std', f), join(icons, f));
await copyFile(join(tmp, 'mac', 'icon.icns'), join(icons, 'icon.icns'));

// Windows installer artwork (NSIS wants 24-bit BMP files).
await render(installerArt(150, 57, 'header'), 150, join(tmp, 'header.png'), 57, { opaque: true });
await render(installerArt(164, 314, 'sidebar'), 164, join(tmp, 'sidebar.png'), 314, { opaque: true });
magick([join(tmp, 'header.png'), '-type', 'TrueColor', `BMP3:${join(icons, 'nsis-header.bmp')}`]);
magick([join(tmp, 'sidebar.png'), '-type', 'TrueColor', `BMP3:${join(icons, 'nsis-sidebar.bmp')}`]);

// iOS / iPadOS: one 1024 px image per appearance; Xcode derives all sizes.
const ios = join(root, 'src-tauri/mobile/ios/AppIcon.appiconset');
await render(squareIcon(), 1024, join(ios, 'icon-1024.png'), 1024, { opaque: true });
await render(iosDarkIcon(), 1024, join(ios, 'icon-1024-dark.png'));
await render(iosTintedIcon(), 1024, join(ios, 'icon-1024-tinted.png'));
const variant = (file, appearance) => ({
  ...(appearance ? { appearances: [{ appearance: 'luminosity', value: appearance }] } : {}),
  filename: file,
  idiom: 'universal',
  platform: 'ios',
  size: '1024x1024',
});
await writeFile(
  join(ios, 'Contents.json'),
  JSON.stringify(
    { images: [variant('icon-1024.png'), variant('icon-1024-dark.png', 'dark'), variant('icon-1024-tinted.png', 'tinted')], info: { author: 'xcode', version: 1 } },
    null,
    2,
  ) + '\n',
);

await browser.close();
await rm(tmp, { recursive: true, force: true });

console.log(`✓ ${names.length} in-app icons exported, program icon generated for all platforms.`);
