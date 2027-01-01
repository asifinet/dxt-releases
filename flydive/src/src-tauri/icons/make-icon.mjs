// Generates a minimal valid 16x16 32bpp icon.ico + icon.png (indigo square)
// for tauri-build and the bundle config.
import { writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const W = 16, H = 16;
const xorSize = W * H * 4;
const andSize = (W * H) / 8;
const bmpSize = 40 + xorSize + andSize;
const ico = Buffer.alloc(22 + bmpSize);

// ICONDIR
ico.writeUInt16LE(0, 0);      // reserved
ico.writeUInt16LE(1, 2);      // type: icon
ico.writeUInt16LE(1, 4);      // count
// ICONDIRENTRY
ico[6] = W; ico[7] = H;       // width/height (0 would mean 256)
ico.writeUInt16LE(1, 10);     // planes
ico.writeUInt16LE(32, 12);    // bitCount
ico.writeUInt32LE(bmpSize, 14);
ico.writeUInt32LE(22, 18);    // offset

// BITMAPINFOHEADER (height doubled: XOR + AND mask)
let p = 22;
ico.writeUInt32LE(40, p); p += 4;
ico.writeInt32LE(W, p); p += 4;
ico.writeInt32LE(H * 2, p); p += 4;
ico.writeUInt16LE(1, p); p += 2;
ico.writeUInt16LE(32, p); p += 2;
ico.writeUInt32LE(0, p); p += 4;          // BI_RGB
ico.writeUInt32LE(xorSize, p); p += 4;    // image size (XOR only)

// XOR pixels: indigo #4F46E5 -> BGRA
for (let i = 0; i < W * H; i++) {
  ico[p++] = 0xe5; // B
  ico[p++] = 0x46; // G
  ico[p++] = 0x4f; // R
  ico[p++] = 0xff; // A
}
// AND mask stays zero (all opaque via alpha)

const dir = dirname(fileURLToPath(import.meta.url));
const out = join(dir, "icon.ico");
writeFileSync(out, ico);
console.log("wrote", out, ico.length, "bytes");

// ── icon.png (16x16 RGBA, same indigo) ─────────────────────────────
function crc32(buf) {
  let c, table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;  // bit depth
ihdr[9] = 6;  // color type: RGBA
// compression/filter/interlace stay 0

const raw = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  const row = y * (1 + W * 4);
  raw[row] = 0; // filter: none
  for (let x = 0; x < W; x++) {
    const o = row + 1 + x * 4;
    raw[o] = 0x4f; raw[o + 1] = 0x46; raw[o + 2] = 0xe5; raw[o + 3] = 0xff;
  }
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0)),
]);
const pngOut = join(dir, "icon.png");
writeFileSync(pngOut, png);
console.log("wrote", pngOut, png.length, "bytes");