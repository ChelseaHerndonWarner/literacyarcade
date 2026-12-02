// Minimal PNG reader for the owner scripts (no dependencies). Reads 8-bit, non-interlaced grey, RGB and RGBA images,
// which is what make-previews.js writes. Used to check that a preview really carries (or lacks) the watermark.
const fs = require('fs');
const zlib = require('zlib');

function decode(file) {
  const b = fs.readFileSync(file);
  if (b.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`${file} is not a PNG image`);
  let o = 8; let ihdr = null; const idat = [];
  while (o + 12 <= b.length) {
    const len = b.readUInt32BE(o); const type = b.toString('latin1', o + 4, o + 8); const data = b.subarray(o + 8, o + 8 + len);
    if (type === 'IHDR') ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], ct: data[9], interlace: data[12] };
    if (type === 'IDAT') idat.push(data);
    o += 12 + len;
  }
  if (!ihdr) throw new Error(`${file} has no image header`);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[ihdr.ct];
  if (!channels || ihdr.depth !== 8 || ihdr.interlace !== 0) throw new Error(`${file} uses a PNG format this check cannot read; re-make it with make-previews.js`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = ihdr.w * channels; const px = Buffer.alloc(stride * ihdr.h); let p = 0;
  for (let y = 0; y < ihdr.h; y += 1) {
    const filter = raw[p]; p += 1;
    for (let x = 0; x < stride; x += 1) {
      const v = raw[p]; p += 1;
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const up = y ? px[(y - 1) * stride + x] : 0;
      const ul = x >= channels && y ? px[(y - 1) * stride + x - channels] : 0;
      let r;
      if (filter === 0) r = v; else if (filter === 1) r = v + a; else if (filter === 2) r = v + up; else if (filter === 3) r = v + ((a + up) >> 1);
      else { const pa = Math.abs(up - ul); const pb = Math.abs(a - ul); const pc = Math.abs(a + up - 2 * ul); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? up : ul); }
      px[y * stride + x] = r & 255;
    }
  }
  return { ...ihdr, channels, px };
}

// Share of non-white pixels in the left and right margin strips (outer 3% of the width, 5% to 95% of the height).
// Worksheets built from the template keep at least 0.4 inch (4.7%) of clean margin, so a complete Free page scores about 0.
// The repeated "Literacy Arcade - Preview" watermark crosses the margins, so a Plus preview scores 0.06 to 0.08.
function marginShare(image) {
  const { w, h, channels, px, ct } = image; const strip = Math.round(w * 0.03); let marked = 0; let total = 0;
  for (let y = Math.round(h * 0.05); y < Math.round(h * 0.95); y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (x >= strip && x < w - strip) { x = w - strip - 1; continue; }
      const i = (y * w + x) * channels;
      const g = ct === 0 || ct === 4 ? px[i] : (px[i] + px[i + 1] + px[i + 2]) / 3;
      total += 1; if (g < 245) marked += 1;
    }
  }
  return marked / total;
}

module.exports = { decode, marginShare };
