// 生成应用图标：深色圆角底 + 薄荷绿层叠方块（呼应 N++ 视觉）
// 纯 Node 实现：手写 PNG 编码 + ICO 打包，无第三方依赖
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

/* ---------------- PNG 编码 ---------------- */
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

/* ---------------- 绘制 ---------------- */
const SS = 4; // 超采样倍数

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mix(c1, c2, t) {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

/** 圆角矩形内部判定 */
function inRoundRect(x, y, left, top, right, bottom, r) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const cx = Math.min(Math.max(x, left + r), right - r);
  const cy = Math.min(Math.max(y, top + r), bottom - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/** 圆角多边形（用于层叠菱形），通过 4 点菱形 + 圆角近似 */
function inDiamond(x, y, cx, cy, hw, hh, rad) {
  // 菱形：|dx|/hw + |dy|/hh <= 1
  const dx = Math.abs(x - cx) / hw;
  const dy = Math.abs(y - cy) / hh;
  const v = dx + dy;
  if (v <= 1 - rad) return true;
  if (v > 1 + rad) return false;
  // 边缘按距离做柔性过渡
  return v <= 1;
}

function render(size) {
  const W = size * SS;
  const H = size * SS;
  const buf = Buffer.alloc(W * H * 4);

  const BG1 = [18, 21, 27]; // #12151b
  const BG2 = [11, 13, 18]; // #0b0d12
  const ACC = [69, 214, 160]; // #45d6a0
  const ACC_BRIGHT = [54, 245, 186]; // #36f5ba
  const ACC_DEEP = [57, 201, 128]; // #39c980

  const pad = W * 0.055;
  const r = W * 0.225;

  // 三层扁菱形，层间留空隙（清晰的「图层」意象）
  const cx = W / 2;
  const layerDefs = [
    { cy: H * 0.735, hw: W * 0.300, hh: H * 0.098, c: ACC_DEEP },
    { cy: H * 0.500, hw: W * 0.300, hh: H * 0.098, c: ACC },
    { cy: H * 0.265, hw: W * 0.300, hh: H * 0.098, c: ACC_BRIGHT }
  ];

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      let outA = 0;
      let col = [0, 0, 0];

      // 底板
      if (inRoundRect(x, y, pad, pad, W - pad, H - pad, r)) {
        // 斜向渐变
        const t = Math.min(1, Math.max(0, (x / W) * 0.55 + (y / H) * 0.45));
        col = mix(BG1, BG2, t);
        outA = 1;

        // 顶部微光
        const glow = Math.max(0, 1 - y / (H * 0.42));
        if (glow > 0) {
          col = mix(col, [26, 42, 36], glow * 0.55);
        }
      }

      // 层叠菱形（后画的在上，完全覆盖）
      for (let li = 0; li < layerDefs.length; li++) {
        const L = layerDefs[li];
        if (inDiamond(x, y, cx, L.cy, L.hw, L.hh, 0.02)) {
          // 竖向渐变：顶部略亮，底部略暗
          const t2 = Math.min(1, Math.max(0, (y - (L.cy - L.hh)) / (L.hh * 2)));
          let shade = mix(mix(L.c, [255, 255, 255], 0.16), mix(L.c, [0, 0, 0], 0.12), t2);
          // 顶部边缘高光带
          const topBand = 1 - Math.min(1, Math.abs(y - (L.cy - L.hh * 0.55)) / (L.hh * 0.22));
          if (topBand > 0 && t2 < 0.5) {
            shade = mix(shade, [255, 255, 255], topBand * 0.18);
          }
          col = shade;
          outA = 1;
        }
      }

      buf[i] = Math.round(col[0]);
      buf[i + 1] = Math.round(col[1]);
      buf[i + 2] = Math.round(col[2]);
      buf[i + 3] = Math.round(outA * 255);
    }
  }

  // 降采样
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r0 = 0, g0 = 0, b0 = 0, a0 = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const si = ((y * SS + sy) * W + (x * SS + sx)) * 4;
          const a = buf[si + 3] / 255;
          r0 += buf[si] * a;
          g0 += buf[si + 1] * a;
          b0 += buf[si + 2] * a;
          a0 += a;
        }
      }
      const n = SS * SS;
      const oi = (y * size + x) * 4;
      if (a0 > 0) {
        out[oi] = Math.round(r0 / a0);
        out[oi + 1] = Math.round(g0 / a0);
        out[oi + 2] = Math.round(b0 / a0);
      }
      out[oi + 3] = Math.round((a0 / n) * 255);
    }
  }
  return encodePng(size, size, out);
}

/* ---------------- ICO 打包 ---------------- */
function buildIco(images) {
  // images: [{ size, png }]
  const count = images.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type = icon
  header.writeUInt16LE(count, 4);

  const entries = [];
  let offset = 6 + count * 16;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size;
    e[1] = img.size >= 256 ? 0 : img.size;
    e[2] = 0;
    e[3] = 0;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(img.png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

/* ---------------- 主流程 ---------------- */
const OUT_DIR = path.join(__dirname, "..", "build");
fs.mkdirSync(OUT_DIR, { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map((s) => ({ size: s, png: render(s) }));

// 256 PNG 单独存一份（窗口图标 / 文档用）
fs.writeFileSync(path.join(OUT_DIR, "icon.png"), images[images.length - 1].png);
fs.writeFileSync(path.join(OUT_DIR, "icon.ico"), buildIco(images));

console.log("生成完成：");
console.log("  build/icon.ico  ", fs.statSync(path.join(OUT_DIR, "icon.ico")).size, "bytes");
console.log("  build/icon.png  ", fs.statSync(path.join(OUT_DIR, "icon.png")).size, "bytes");
console.log("  尺寸：", sizes.join(", "));
