// Dibuja los iconos PNG de la PWA (los mismos rectángulos que web/public/icon.svg), sin dependencias.
//   node scripts/icons.mjs
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const shapes = (rx) => [
  [0, 0, 512, 512, rx, "#1e5c63"],
  [128, 150, 24, 60, 6, "#e8788a"], [164, 150, 220, 60, 10, "#fbfcfa"],
  [128, 226, 24, 60, 6, "#7dbf86"], [164, 226, 176, 60, 10, "#fbfcfa"],
  [128, 302, 24, 60, 6, "#8e9cf0"], [164, 302, 136, 60, 10, "#fbfcfa"],
];

function inside(x, y, [rx0, ry0, w, h, r]) {
  if (x < rx0 || y < ry0 || x > rx0 + w || y > ry0 + h) return false;
  const cx = Math.min(Math.max(x, rx0 + r), rx0 + w - r);
  const cy = Math.min(Math.max(y, ry0 + r), ry0 + h - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function render(size, rx) {
  const list = shapes(rx);
  const s = 512 / size, ss = 4;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let px = 0; px < size; px++) {
      let [r, g, b, a] = [0, 0, 0, 0];
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) * s, y = (py + (sy + 0.5) / ss) * s;
          let c = null;
          for (const sh of list) if (inside(x, y, sh)) c = hex(sh[5]);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 255; }
        }
      const n = ss * ss, cov = a / 255;
      const o = 1 + px * 4;
      row[o] = cov ? r / cov : 0; row[o + 1] = cov ? g / cov : 0; row[o + 2] = cov ? b / cov : 0; row[o + 3] = a / n;
    }
    rows.push(row);
  }
  return png(size, Buffer.concat(rows));
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const out = new URL("../web/public/", import.meta.url);
writeFileSync(new URL("icon-192.png", out), render(192, 112));
writeFileSync(new URL("icon-512.png", out), render(512, 112));
writeFileSync(new URL("icon-maskable-512.png", out), render(512, 0));
console.log("Iconos escritos en web/public/");
