import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

function chunk(type, data) {
  const input = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), input, u32(crc32(input))]);
}

function roundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - (hw - r);
  const dy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function rot(px, py, cx, cy, deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const x = px - cx, y = py - cy;
  return [cx + x * c - y * s, cy + x * s + y * c];
}

function inHeart(x, y) {
  const sx = Math.abs(x);
  const hy = -y + 0.08;
  const lobe = Math.hypot(sx - 0.21, hy - 0.14) < 0.24;
  const body = hy > -0.44 && hy < 0.16 && sx < (hy + 0.44) * 0.80;
  return lobe || body;
}

function inSpade(x, y) {
  const sx = Math.abs(x);
  const hy = y + 0.04;
  const lobe = Math.hypot(sx - 0.20, hy - 0.09) < 0.24;
  const body = hy > -0.46 && hy < 0.14 && sx < (hy + 0.46) * 0.78;
  const stem = y > 0.18 && y < 0.46 && sx < 0.065 + (y - 0.18) * 0.50;
  return lobe || body || stem;
}

function renderPNG(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const bg = [0x2c, 0x4e, 0x41];       // Deep pine felt
  const bgDark = [0x1c, 0x35, 0x2c];   // Soft vignette
  const cardFront = [0xfb, 0xf9, 0xf4];// Ivory card
  const border = [0xc9, 0xc0, 0xae];
  const ink = [0x1f, 0x1e, 0x1c];
  const red = [0xb8, 0x32, 0x27];
  const gold = [0xc9, 0x97, 0x33];

  const ss = 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let rAcc = 0, gAcc = 0, bAcc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = (x + (sx + 0.5) / ss) / size;
          const v = (y + (sy + 0.5) / ss) / size;
          const rad = Math.hypot(u - 0.5, v - 0.5);
          const t = Math.min(1, rad / 0.72);
          let col = [
            bg[0] + (bgDark[0] - bg[0]) * t * 0.62,
            bg[1] + (bgDark[1] - bg[1]) * t * 0.62,
            bg[2] + (bgDark[2] - bg[2]) * t * 0.62
          ];

          // Subtle gold contract bridge arch behind cards
          const archR = Math.hypot(u - 0.5, v - 0.62);
          if (v < 0.66 && archR > 0.37 && archR < 0.40) {
            col = gold;
          }

          // Left tilted Heart Ace card
          const [hx, hy] = rot(u, v, 0.39, 0.51, -12);
          const dLeft = roundedRect(hx, hy, 0.39, 0.51, 0.20, 0.28, 0.038);
          if (dLeft < 0) {
            col = dLeft > -0.011 ? border : cardFront;
            if (inHeart((hx - 0.39) / 0.25, (hy - 0.50) / 0.25)) col = red;
          }

          // Right tilted Spade Ace card with soft drop shadow
          const [sx2, sy2] = rot(u, v, 0.60, 0.49, 10);
          const dShadow = roundedRect(sx2 - 0.016, sy2 - 0.02, 0.60, 0.49, 0.20, 0.28, 0.038);
          if (dShadow < 0 && roundedRect(sx2, sy2, 0.60, 0.49, 0.20, 0.28, 0.038) >= 0) {
            col = [col[0] * 0.58, col[1] * 0.58, col[2] * 0.58];
          }
          const dRight = roundedRect(sx2, sy2, 0.60, 0.49, 0.20, 0.28, 0.038);
          if (dRight < 0) {
            col = dRight > -0.011 ? border : cardFront;
            if (inSpade((sx2 - 0.60) / 0.26, (sy2 - 0.49) / 0.26)) col = ink;
            const dGold = Math.abs(sx2 - 0.60) + Math.abs(sy2 - 0.27);
            if (dGold < 0.036) col = gold;
          }

          rAcc += col[0]; gAcc += col[1]; bAcc += col[2];
        }
      }
      const off = y * (size * 3 + 1) + 1 + x * 3;
      raw[off] = Math.round(rAcc / (ss * ss));
      raw[off + 1] = Math.round(gAcc / (ss * ss));
      raw[off + 2] = Math.round(bAcc / (ss * ss));
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

mkdirSync('icons', { recursive: true });
for (const n of [180, 192, 512]) {
  writeFileSync(`icons/app-${n}.png`, renderPNG(n));
}
console.log('Generated bridge icons: 180, 192, 512');
