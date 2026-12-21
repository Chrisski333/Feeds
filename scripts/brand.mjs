/**
 * The AUTEVICO Mediaverse Feeds program icon as SVG, in all the variants the
 * different platforms expect. Used by `scripts/build-icons.mjs`.
 *
 * Source: the designer's master file (CorelDRAW, 10 000 × 10 000 units): a
 * purple gradient square with 25 % rounded corners, a white "feed" symbol of
 * four quarter-arc shapes on the left and a white letter F on the right. The
 * artwork occupies the box x 1000–9000, y 2500–7500 (80 % × 50 %), centred.
 */

/** Brand gradient (top left → bottom right). */
export const GRADIENT = { from: '#660066', to: '#990099' };

/** White artwork (feed symbol + F) in master coordinates (0–10 000). */
export const MARK = `
  <path d="M4500 3000c-1656.86,0 -3000,2014.72 -3000,4500l-500 0c0,-2761.42 1567,-5000 3500,-5000l0 500z"/>
  <path d="M4500 4000c-1104.57,0 -2000,1567.01 -2000,3500l-500 0c0,-2209.14 1119.29,-4000 2500,-4000l0 500z"/>
  <path d="M4500 5000c-552.29,0 -1000,1119.29 -1000,2500l-500 0c0,-1656.85 671.57,-3000 1500,-3000l0 500z"/>
  <path d="M4500 7500l-500 0c0,-1104.57 223.86,-2000 500,-2000l0 2000z"/>
  <polygon points="5500,2500 9000,2500 9000,3300 6300,3300 6300,4600 8000,4600 8000,5400 6300,5400 6300,7500 5500,7500"/>`;

/** Bounding box of {@link MARK} in master coordinates. */
export const MARK_BOX = { x: 1000, y: 2500, width: 8000, height: 5000 };

/** Linear gradient definition across a square of the given size. */
function gradient(id, size, { from, to } = GRADIENT) {
  // Same direction as the master file: from 14.6 % to 85.4 % along the diagonal.
  const a = size * 0.1464;
  const b = size * 0.8536;
  return `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${a}" y1="${a}" x2="${b}" y2="${b}">
      <stop offset="0" stop-color="${from}"/>
      <stop offset="1" stop-color="${to}"/>
    </linearGradient>`;
}

/**
 * Places the mark so that its box is `width` wide and centred on (cx, cy).
 * @param {string} fill – fill colour (or `url(#…)`)
 */
function placedMark(cx, cy, width, fill = '#fff') {
  const s = width / MARK_BOX.width;
  const tx = cx - (MARK_BOX.x + MARK_BOX.width / 2) * s;
  const ty = cy - (MARK_BOX.y + MARK_BOX.height / 2) * s;
  return `<g fill="${fill}" transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${s.toFixed(6)})">${MARK}</g>`;
}

const svg = (size, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">\n  ${body}\n</svg>\n`;

/**
 * The icon exactly as designed: rounded square (25 % radius), gradient,
 * white artwork. Used for Windows, Linux, the favicon and inside the app.
 */
export function standardIcon(size = 1024) {
  return svg(
    size,
    `<defs>${gradient('bg', size)}</defs>
  <rect width="${size}" height="${size}" rx="${size / 4}" fill="url(#bg)"/>
  ${placedMark(size / 2, size / 2, size * 0.8)}`,
  );
}

/**
 * Full-bleed square without rounding: iOS/iPadOS and web "maskable" icons are
 * cut into shape by the system. `markScale` is the artwork width relative to
 * the canvas (iOS: as designed; maskable web icons: inside the 80 % safe zone).
 */
export function squareIcon(size = 1024, markScale = 0.8) {
  return svg(
    size,
    `<defs>${gradient('bg', size)}</defs>
  <rect width="${size}" height="${size}" fill="url(#bg)"/>
  ${placedMark(size / 2, size / 2, size * markScale)}`,
  );
}

/**
 * Superellipse ("squircle") path approximating Apple's continuous-corner
 * icon shape, for a square of `size` at (x, y).
 */
function squirclePath(x, y, size, n = 5, steps = 360) {
  const r = size / 2;
  const cx = x + r;
  const cy = y + r;
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    pts.push(`${(cx + r * Math.sign(c) * Math.abs(c) ** (2 / n)).toFixed(2)},${(cy + r * Math.sign(s) * Math.abs(s) ** (2 / n)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}

/**
 * macOS icon following Apple's icon grid: on a 1024 canvas the body is a
 * 824 × 824 squircle, centred (100 px margin), with a soft drop shadow. The
 * artwork keeps its designed proportion relative to the body.
 */
export function macIcon(size = 1024) {
  const k = size / 1024;
  const body = 824 * k;
  const off = 100 * k;
  return svg(
    size,
    `<defs>
    ${gradient('bg', size)}
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="${10 * k}" stdDeviation="${10 * k}" flood-color="#000" flood-opacity="0.3"/>
    </filter>
  </defs>
  <path d="${squirclePath(off, off, body)}" fill="url(#bg)" filter="url(#shadow)"/>
  ${placedMark(size / 2, size / 2, body * 0.8)}`,
  );
}

/**
 * iOS/iPadOS dark appearance: transparent background (the system draws its
 * dark backdrop) and the artwork in a light tint of the brand colour.
 */
export function iosDarkIcon(size = 1024) {
  return svg(
    size,
    `<defs>${gradient('fg', size, { from: '#f0a8f0', to: '#d867d8' })}</defs>
  ${placedMark(size / 2, size / 2, size * 0.8, 'url(#fg)')}`,
  );
}

/**
 * iOS/iPadOS tinted appearance: grayscale artwork on transparent background;
 * the system colours it with the user's chosen tint.
 */
export function iosTintedIcon(size = 1024) {
  return svg(size, placedMark(size / 2, size / 2, size * 0.8, '#fff'));
}

/**
 * Android adaptive icon layers (108 × 108 dp canvas, of which only the
 * central 66 dp circle is guaranteed visible). The artwork's diagonal must
 * fit inside that circle, so it is 52 dp wide.
 */
export const ANDROID = {
  canvas: 108,
  markWidth: 52,
  /** Vector drawable for the gradient background layer. */
  background() {
    return `<?xml version="1.0" encoding="utf-8"?>
<!-- Adaptive icon background: the brand gradient, generated by scripts/build-icons.mjs -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path android:pathData="M0,0h108v108h-108z">
        <aapt:attr name="android:fillColor">
            <gradient
                android:type="linear"
                android:startX="15.8"
                android:startY="15.8"
                android:endX="92.2"
                android:endY="92.2">
                <item android:offset="0" android:color="#FF660066" />
                <item android:offset="1" android:color="#FF990099" />
            </gradient>
        </aapt:attr>
    </path>
</vector>
`;
  },
  /** Vector drawable with the white artwork (also used as monochrome layer). */
  foreground() {
    const s = this.markWidth / MARK_BOX.width;
    const tx = this.canvas / 2 - (MARK_BOX.x + MARK_BOX.width / 2) * s;
    const ty = this.canvas / 2 - (MARK_BOX.y + MARK_BOX.height / 2) * s;
    // Vector drawables only know <path>; turn the F polygon into a path.
    const paths = [...MARK.matchAll(/d="([^"]+)"/g)].map((m) => m[1]);
    const polygon = MARK.match(/points="([^"]+)"/)[1].trim().split(/\s+/);
    paths.push(`M${polygon.join('L')}Z`);
    return `<?xml version="1.0" encoding="utf-8"?>
<!-- Adaptive icon foreground: feed symbol and F, generated by scripts/build-icons.mjs -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:scaleX="${s.toFixed(6)}"
        android:scaleY="${s.toFixed(6)}"
        android:translateX="${tx.toFixed(4)}"
        android:translateY="${ty.toFixed(4)}">
${paths.map((d) => `        <path android:fillColor="#FFFFFFFF" android:pathData="${d.replace(/\s*([a-zA-Z])\s*/g, '$1').replace(/\s+/g, ' ')}" />`).join('\n')}
    </group>
</vector>
`;
  },
  /** The adaptive icon itself (`mipmap-anydpi/ic_launcher.xml`). */
  adaptive() {
    return `<?xml version="1.0" encoding="utf-8"?>
<!-- Launcher icon: gradient background, white artwork, monochrome layer for themed icons (Android 13+) -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;
  },
};

/**
 * Wide banner with icon and name, e.g. for the Windows installer.
 * @param {number} width
 * @param {number} height
 * @param {'header'|'sidebar'} layout
 */
export function installerArt(width, height, layout) {
  if (layout === 'header') {
    // 150 × 57: white strip, icon on the right as Windows installers do.
    const s = height - 14;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#fff"/>
  <g transform="translate(${width - s - 7} 7)">${standardIcon(s).replace(/<\/?svg[^>]*>/g, '')}</g>
</svg>
`;
  }
  // 164 × 314: gradient panel with large icon and name.
  const icon = 96;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs><linearGradient id="side" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${GRADIENT.from}"/><stop offset="1" stop-color="${GRADIENT.to}"/></linearGradient></defs>
  <rect width="${width}" height="${height}" fill="url(#side)"/>
  ${placedMark(width / 2, 96, icon * 1.2)}
  <g fill="#fff" font-family="Segoe UI, Arial, sans-serif" text-anchor="middle">
    <text x="${width / 2}" y="176" font-size="13" font-weight="700" letter-spacing="2">AUTEVICO</text>
    <text x="${width / 2}" y="200" font-size="17" font-weight="600">Mediaverse Feeds</text>
  </g>
</svg>
`;
}
