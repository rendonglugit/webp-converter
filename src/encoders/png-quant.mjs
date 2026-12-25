import * as iq from '../../vendor/image-q/image-q.mjs';
import { PNG_MAX_PIXELS, PNG_MAX_DIMENSION } from '../core/file-policy.mjs';
import { analyzeQuality } from '../core/quality-analysis.mjs';

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function chunk(name, data) {
  const out = new Uint8Array(data.length + 12), view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < out.length - 4; i++) crc = crcTable[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  view.setUint32(out.length - 4, (crc ^ 0xffffffff) >>> 0);
  return out;
}

export async function encodePng8({rgba, width, height, colors = 256, dither = true}) {
  if (![64, 128, 256].includes(colors)) throw new Error('PNG-8 颜色数量无效');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > PNG_MAX_DIMENSION || height > PNG_MAX_DIMENSION || width * height > PNG_MAX_PIXELS || rgba.length !== width * height * 4) {
    throw new Error('PNG-8 支持最多 419 万像素，尺寸或像素数据无效');
  }
  if (typeof CompressionStream !== 'function') throw new Error('浏览器不支持 PNG 压缩，请更新浏览器');
  const source = new Uint8Array(rgba);
  // Invisible RGB does not affect appearance; canonicalize it before quantization.
  for (let i = 0; i < source.length; i += 4) if (!source[i + 3]) source.fill(0, i, i + 3);
  const unique = new Map();
  for (let i = 0; i < source.length; i += 4) {
    const key = (source[i] | source[i+1] << 8 | source[i+2] << 16 | source[i+3] << 24) >>> 0;
    if (!unique.has(key)) unique.set(key, [source[i], source[i+1], source[i+2], source[i+3]]);
    if (unique.size > colors) break;
  }
  let palette, mapped;
  if (unique.size <= colors) {
    palette = [...unique.values()];
    mapped = source;
  } else {
    // Bounded palette sample and a 4-bit Wu histogram keep memory independent
    // of image area. Pixel mapping below uses typed row buffers, never Point objects.
    const count = Math.min(width * height, 32768), sample = new Uint8Array(count * 4);
    let sampleSeed = 0x9e3779b9;
    for (let i = 0; i < count; i++) {
      // Stratified jitter avoids aliasing periodic rows or alternating colors.
      sampleSeed ^= sampleSeed << 13; sampleSeed ^= sampleSeed >>> 17; sampleSeed ^= sampleSeed << 5;
      const pixel = Math.floor((i + (sampleSeed >>> 0) / 4294967296) * width * height / count) * 4;
      sample.set(source.subarray(pixel, pixel+4), i*4);
    }
    const quantizer = new iq.palette.WuQuant(new iq.distance.PNGQuant(), colors, 4);
    quantizer.sample(iq.utils.PointContainer.fromUint8Array(sample, count, 1));
    const pal = quantizer.quantizeSync();
    palette = pal.getPointContainer().getPointArray().map(p => [p.r,p.g,p.b,p.a]);
    for (const color of palette) if (!color[3]) color.fill(0,0,3);
    let transparent = false;
    for (let i = 3; i < source.length; i += 4) if (!source[i]) { transparent = true; break; }
    if (transparent && !palette.some(p => p[3] === 0)) {
      if (palette.length === colors) palette.pop();
      palette.push([0,0,0,0]);
    }
    mapped = mapPalette(source, width, height, palette, dither);
  }
  const index = new Map(palette.map((p, i) => [p.join(','), i]));
  const scanlines = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = (y * width + x) * 4;
    const key = [mapped[p], mapped[p+1], mapped[p+2], mapped[p+3]].join(',');
    const value = index.get(key);
    if (value === undefined) throw new Error('PNG 调色板索引错误');
    scanlines[y * (width + 1) + x + 1] = value;
  }
  const stream = new Blob([scanlines]).stream().pipeThrough(new CompressionStream('deflate'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  const ihdr = new Uint8Array(13), header = new DataView(ihdr.buffer);
  header.setUint32(0, width); header.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 3; // Actual 8-bit indexed PNG, not RGBA Canvas output.
  const plte = Uint8Array.from(palette.flatMap(p => p.slice(0, 3)));
  const trns = Uint8Array.from(palette.map(p => p[3]));
  const parts = [new Uint8Array([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('PLTE', plte)];
  if (trns.some(a => a !== 255)) parts.push(chunk('tRNS', trns));
  parts.push(chunk('IDAT', compressed), chunk('IEND', new Uint8Array()));
  const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
  return {bytes, colors: palette.length, quality: analyzeQuality(rgba, mapped)};
}

// Floyd–Steinberg in premultiplied RGBA, with errors carried across every row.
// Nearest-color distance compares compositing on both black and white.
function mapPalette(source, width, height, palette, dither) {
  const values = palette.map(p => [p[0]*p[3]/255,p[1]*p[3]/255,p[2]*p[3]/255,p[3]]);
  const result = new Uint8Array(source.length), cache = new Map();
  let current = new Float32Array((width+2)*4), next = new Float32Array((width+2)*4);
  for (let y = 0; y < height; y++) {
    const step = y%2 ? -1 : 1;
    for (let x = step === 1 ? 0 : width-1; x >= 0 && x < width; x += step) {
      const off = (y*width+x)*4, err = (x+1)*4;
      // Error arriving from neighbors must never make a fully clear pixel visible.
      if (!source[off+3]) {result.fill(0,off,off+4);continue;}
      const a = Math.max(0,Math.min(255,source[off+3]+(dither?current[err+3]:0)));
      const r = Math.max(0,Math.min(a,source[off]*source[off+3]/255+(dither?current[err]:0)));
      const g = Math.max(0,Math.min(a,source[off+1]*source[off+3]/255+(dither?current[err+1]:0)));
      const b = Math.max(0,Math.min(a,source[off+2]*source[off+3]/255+(dither?current[err+2]:0)));
      // Cache only exact (undithered) input colors. Rounding dithered values can
      // change which palette entry is truly nearest.
      const key = (source[off] | source[off+1]<<8 | source[off+2]<<16 | source[off+3]<<24) >>> 0;
      let best = dither ? undefined : cache.get(key);
      if (best === undefined) {
        let min = Infinity; best = 0;
        for (let i = 0; i < values.length; i++) {
          const p=values[i], da=a-p[3], dr=r-p[0], dg=g-p[1], db=b-p[2];
          const distance = dr*dr+dg*dg+db*db+(dr-da)**2+(dg-da)**2+(db-da)**2;
          if (distance < min) {min=distance;best=i;}
        }
        if (!dither) {if(cache.size>=65536) cache.clear();cache.set(key,best);}
      }
      result.set(palette[best],off);
      if (dither && source[off+3] !== 0) {
        const p=values[best], errors=[r-p[0],g-p[1],b-p[2],a-p[3]];
        for (let c=0;c<4;c++) {
          current[err+step*4+c] += errors[c]*7/16;
          next[err-step*4+c] += errors[c]*3/16;
          next[err+c] += errors[c]*5/16;
          next[err+step*4+c] += errors[c]/16;
        }
      }
    }
    [current,next]=[next,current];next.fill(0);
  }
  return result;
}
