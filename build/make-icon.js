// Tegner programikonet (samme motiv som public/icon.svg) som PNG uden eksterne værktøjer.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 256, SS = 4;                    // størrelse og supersampling (kantudglatning)
const u = S / 32;                         // ikonet er tegnet på et 32×32-gitter
const inPoly = (x, y, pts) => {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
const inRound = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), 32 - r), cy = Math.min(Math.max(y, r), 32 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const head = [[9, 7], [23, 7], [20, 16], [12, 16]];
const beam = [[12, 16], [20, 16], [25, 26], [7, 26]];

function sample(x, y) {           // x,y i 32-gitter → [r,g,b,a]
  if (!inRound(x, y, 7)) return [0, 0, 0, 0];
  let c = [27, 31, 39];
  if (inPoly(x, y, beam)) c = c.map((v, i) => Math.round(v * 0.65 + [245, 185, 66][i] * 0.35));
  if (inPoly(x, y, head)) c = [245, 185, 66];
  if ((x - 16) ** 2 + (y - 11) ** 2 <= 2.2 ** 2) c = [27, 31, 39];
  return [...c, 255];
}

const raw = Buffer.alloc((S * 4 + 1) * S);
for (let py = 0; py < S; py++) {
  raw[py * (S * 4 + 1)] = 0;
  for (let px = 0; px < S; px++) {
    const acc = [0, 0, 0, 0];
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const s = sample((px + (sx + 0.5) / SS) / u, (py + (sy + 0.5) / SS) / u);
      acc[0] += s[0] * s[3]; acc[1] += s[1] * s[3]; acc[2] += s[2] * s[3]; acc[3] += s[3];
    }
    const a = acc[3] / (SS * SS);
    const o = py * (S * 4 + 1) + 1 + px * 4;
    raw[o] = a ? Math.round(acc[0] / acc[3]) : 0; raw[o + 1] = a ? Math.round(acc[1] / acc[3]) : 0;
    raw[o + 2] = a ? Math.round(acc[2] / acc[3]) : 0; raw[o + 3] = Math.round(a);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(path.join(__dirname, 'icon.png'), png);
console.log('build/icon.png', png.length, 'bytes');
