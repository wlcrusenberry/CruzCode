#!/usr/bin/env node
// Draws the Cruz-Vibe icon (the same mark as app/public/cruz.svg: an orange "C" and dot on a dark rounded square)
// into src-tauri/icons, at every size the bundler wants, plus icon.icns. Pure JS + macOS sips/iconutil.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src-tauri', 'icons');

// drawing the icon sizes needs macOS's sips and iconutil; elsewhere (Windows CI) the committed icons are used
if (process.platform !== 'darwin') {
  console.log('icons: skipped (needs macOS); using the icons already in src-tauri/icons');
  process.exit(0);
}
const run = (c, a) => {
  const r = spawnSync(c, a, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${c} ${a.join(' ')}: ${r.stderr}`);
};
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function draw(size) {
  const k = size / 1024; // the SVG's coordinates are 1024 × 1024
  const S = 4;
  const px = Buffer.alloc(size * size * 4);
  const bgA = hex('#2a2421'), bgB = hex('#14110f'), orA = hex('#f59a5f'), orB = hex('#d9622b');
  const cx = 519.2, cy = 512, R = 224, half = 56; // arc centre and radius; stroke 112
  const ends = [[676, 352], [676, 672]];
  const gap = Math.atan2(160, 676 - cx); // the opening on the right
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let cover = 0, orange = 0;
      for (let sy = 0; sy < S; sy++)
        for (let sx = 0; sx < S; sx++) {
          const X = (x + (sx + 0.5) / S) / k, Y = (y + (sy + 0.5) / S) / k;
          const qx = Math.max(Math.abs(X - 512) - (448 - 200), 0), qy = Math.max(Math.abs(Y - 512) - (448 - 200), 0);
          if (Math.hypot(qx, qy) > 200) continue;
          cover++;
          const d = Math.hypot(X - cx, Y - cy), ang = Math.abs(Math.atan2(Y - cy, X - cx));
          const onArc = Math.abs(d - R) <= half && ang >= gap;
          const onCap = ends.some(([ex, ey]) => Math.hypot(X - ex, Y - ey) <= half);
          const onDot = Math.hypot(X - 700, Y - 512) <= 44;
          if (onArc || onCap || onDot) orange++;
        }
      const i = (y * size + x) * 4, t = (x + y) / (2 * size);
      const o = orange / Math.max(cover, 1);
      const c = mix(mix(bgA, bgB, t), mix(orA, orB, t), o);
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
      px[i + 3] = Math.round((255 * cover) / (S * S));
    }
  return png(size, px);
}

function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b) => {
    let c = 0xffffffff;
    for (const byte of b) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4), cr = Buffer.alloc(4), td = Buffer.concat([Buffer.from(type), data]);
    len.writeUInt32BE(data.length);
    cr.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, cr]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

fs.mkdirSync(OUT, { recursive: true });
const master = path.join(OUT, 'icon.png');
fs.writeFileSync(master, draw(1024));
const sized = (s, name) => run('sips', ['-z', String(s), String(s), master, '--out', path.join(OUT, name)]);
sized(32, '32x32.png');
sized(128, '128x128.png');
sized(256, '128x128@2x.png');
const set = path.join(ROOT, 'dist', '.icon', 'Cruz-Vibe.iconset');
fs.rmSync(set, { recursive: true, force: true });
fs.mkdirSync(set, { recursive: true });
for (const s of [16, 32, 128, 256, 512]) {
  run('sips', ['-z', String(s), String(s), master, '--out', path.join(set, `icon_${s}x${s}.png`)]);
  run('sips', ['-z', String(s * 2), String(s * 2), master, '--out', path.join(set, `icon_${s}x${s}@2x.png`)]);
}
run('iconutil', ['-c', 'icns', set, '-o', path.join(OUT, 'icon.icns')]);

// Windows: icon.ico holding PNG images at each size Explorer and the taskbar use
const ico = (sizes) => {
  const imgs = sizes.map((s) => draw(s));
  const head = Buffer.alloc(6 + 16 * imgs.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(imgs.length, 4);
  let off = head.length;
  imgs.forEach((img, i) => {
    const e = 6 + 16 * i, s = sizes[i];
    head[e] = s >= 256 ? 0 : s;
    head[e + 1] = s >= 256 ? 0 : s;
    head.writeUInt16LE(1, e + 4); // planes
    head.writeUInt16LE(32, e + 6); // bits per pixel
    head.writeUInt32LE(img.length, e + 8);
    head.writeUInt32LE(off, e + 12);
    off += img.length;
  });
  return Buffer.concat([head, ...imgs]);
};
fs.writeFileSync(path.join(OUT, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256]));
console.log(`• icons → ${path.relative(ROOT, OUT)}/`);
