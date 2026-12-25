import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'icons');
fs.mkdirSync(outDir, { recursive: true });

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function roundedBoxSdf(x, y, cx, cy, halfW, halfH, radius) {
  const qx = Math.abs(x - cx) - (halfW - radius);
  const qy = Math.abs(y - cy) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function samplePixel(x, y) {
  const radius = 0.235;
  const dist = roundedBoxSdf(x, y, 0.5, 0.5, 0.5, 0.5, radius);
  if (dist > 0) return [0, 0, 0, 0];

  const t = clamp01((x + y) * 0.5);
  let r = Math.round(47 + (107 - 47) * t);
  let g = Math.round(107 + (140 - 107) * t);
  let b = Math.round(255 + (255 - 255) * t);

  const stem = Math.abs(x - 0.5) <= 0.052 && y >= 0.215 && y <= 0.585;
  const headTop = 0.49;
  const headTip = 0.785;
  const head = y >= headTop && y <= headTip
    && Math.abs(x - 0.5) <= 0.205 * ((headTip - y) / (headTip - headTop));
  const tray = roundedBoxSdf(x, y, 0.5, 0.86, 0.245, 0.043, 0.043) <= 0;

  if (stem || head || tray) {
    r = 255;
    g = 255;
    b = 255;
  }
  return [r, g, b, 255];
}

function renderIcon(size) {
  const scale = 4;
  const big = size * scale;
  const pixels = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < scale; sy += 1) {
        for (let sx = 0; sx < scale; sx += 1) {
          const nx = (x * scale + sx + 0.5) / big;
          const ny = (y * scale + sy + 0.5) / big;
          const [pr, pg, pb, pa] = samplePixel(nx, ny);
          const alpha = pa / 255;
          r += pr * alpha;
          g += pg * alpha;
          b += pb * alpha;
          a += pa;
        }
      }
      const count = scale * scale;
      const outAlpha = a / count;
      const alphaFactor = outAlpha > 0 ? (a / 255) : 1;
      const offset = (y * size + x) * 4;
      pixels[offset] = Math.round(r / alphaFactor);
      pixels[offset + 1] = Math.round(g / alphaFactor);
      pixels[offset + 2] = Math.round(b / alphaFactor);
      pixels[offset + 3] = Math.round(outAlpha);
    }
  }
  return pixels;
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  crcTable[n] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * (stride + 1);
    raw[rowOffset] = 0;
    rgba.copy(raw, rowOffset + 1, y * stride, (y + 1) * stride);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

for (const size of [16, 48, 128]) {
  const rgba = renderIcon(size);
  const png = encodePng(size, size, rgba);
  const output = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(output, png);
  console.log(`${output} (${png.length} bytes)`);
}
