// Generates the app icons (PNG) with no dependencies: an isometric cube on a dark background.
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'app', 'icons');
mkdirSync(out, { recursive: true });

const BG = [0x16, 0x1b, 0x22];
const TOP = [0x8c, 0xc4, 0xff];
const LEFT = [0x4c, 0x9a, 0xff];
const RIGHT = [0x2a, 0x6c, 0xd6];

// Cube faces in unit coordinates (centre 0,0; radius 1)
function cubeFaces() {
  const s = Math.sqrt(3) / 2;
  const c = [0, 0];
  const top = [[0, -1], [s, -0.5], [0, 0], [-s, -0.5]];
  const left = [[-s, -0.5], [0, 0], [0, 1], [-s, 0.5]];
  const right = [[0, 0], [s, -0.5], [s, 0.5], [0, 1]];
  void c;
  return [[top, TOP], [left, LEFT], [right, RIGHT]];
}

function inside(poly, x, y) {
  let inn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inn = !inn;
  }
  return inn;
}

function render(size, scale) {
  const px = new Uint8Array(size * size * 3);
  const faces = cubeFaces();
  const SS = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = ((x + (sx + 0.5) / SS) / size - 0.5) * 2 / scale;
          const v = ((y + (sy + 0.5) / SS) / size - 0.5) * 2 / scale;
          let col = BG;
          for (const [poly, c] of faces) if (inside(poly, u, v)) { col = c; break; }
          acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2];
        }
      }
      const o = (y * size + x) * 3;
      px[o] = acc[0] / (SS * SS); px[o + 1] = acc[1] / (SS * SS); px[o + 2] = acc[2] / (SS * SS);
    }
  }
  return png(size, size, px);
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const icons = [
  ['apple-touch-icon.png', 180, 0.62],
  ['icon-192.png', 192, 0.62],
  ['icon-512.png', 512, 0.62],
  ['icon-maskable-512.png', 512, 0.46], // content inside the 80% safe zone
];
for (const [name, size, scale] of icons) {
  writeFileSync(join(out, name), render(size, scale));
  console.log('icon:', name);
}
