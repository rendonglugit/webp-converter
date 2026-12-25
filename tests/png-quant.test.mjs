import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { encodePng8 } from '../src/encoders/png-quant.mjs';
import { analyzeQuality } from '../src/core/quality-analysis.mjs';
import { planExport } from '../src/core/export-plan.mjs';

function parse(bytes) {
  assert.deepEqual([...bytes.slice(0, 8)], [137,80,78,71,13,10,26,10]);
  const chunks = {};
  for (let p = 8; p < bytes.length;) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + p);
    const size = view.getUint32(0), type = String.fromCharCode(...bytes.slice(p+4, p+8));
    let crc = 0xffffffff;
    for (const b of bytes.slice(p+4, p+8+size)) {
      crc ^= b;
      for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    assert.equal((crc ^ 0xffffffff) >>> 0, view.getUint32(size+8), type + ' CRC');
    chunks[type] = bytes.slice(p+8, p+8+size);
    p += size + 12;
  }
  const header = new DataView(chunks.IHDR.buffer);
  assert.equal(chunks.IHDR[8], 8, 'eight bit depth');
  assert.equal(chunks.IHDR[9], 3, 'indexed color type');
  const width = header.getUint32(0), height = header.getUint32(4);
  const rows = inflateSync(chunks.IDAT), pixels = new Uint8Array(width * height * 4);
  assert.equal(rows.length, (width + 1) * height);
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * (width + 1)], 0);
    for (let x = 0; x < width; x++) {
      const idx = rows[y * (width+1) + x+1], p = (y*width+x)*4;
      assert.ok(idx < chunks.PLTE.length / 3);
      pixels.set(chunks.PLTE.slice(idx*3, idx*3+3), p);
      pixels[p+3] = chunks.tRNS?.[idx] ?? 255;
    }
  }
  return {chunks, width, height, pixels};
}

test('vendored source matches pinned distribution hash', async () => {
  // The vendored source is pinned independently of a network or package manager.
  const source = await readFile(new URL('../vendor/image-q/image-q.mjs', import.meta.url));
  assert.equal(createHash('sha256').update(source).digest('hex'), '04cde43633a6423ae6ab3742d4291fdaad0751459c808c543fe104e7a49a230c');
});

for (const colors of [64,128,256]) test(`PNG-${colors}: preserves flat RGBA palette and dimensions exactly`, async () => {
  const rgba = Uint8Array.from([255,0,0,255, 0,255,0,128, 0,0,0,0, 0,0,255,64]);
  const out = await encodePng8({rgba, width:2, height:2, colors});
  const png = parse(out.bytes);
  assert.deepEqual(png.pixels, rgba);
  assert.equal(out.quality, 100);
  assert.equal(png.chunks.PLTE.length, 12);
  assert.deepEqual([...png.chunks.tRNS], [255,128,0,64]);
});

for (const colors of [64,128,256]) for (const dither of [false,true]) test(`gradient and alpha: ${colors} colors, dither=${dither}`, async () => {
  const rgba = new Uint8Array(32*32*4);
  for (let i = 0; i < 32*32; i++) rgba.set([i%256, Math.floor(i/4)%256, (i*7)%256, i%255+1], i*4);
  const result = await encodePng8({rgba, width:32, height:32, colors, dither});
  const {pixels, chunks} = parse(result.bytes);
  assert.ok(chunks.PLTE.length <= colors*3);
  assert.ok(chunks.tRNS.some(a => a > 0 && a < 255));
  assert.ok(result.quality > 0 && result.quality < 100);
  assert.equal(result.quality, analyzeQuality(rgba, pixels));
});

test('invisible RGB is canonicalized and does not reduce visible quality', async () => {
  const result = await encodePng8({rgba: new Uint8Array([128,40,200,0]), width:1, height:1});
  assert.equal(result.quality, 100);
  assert.deepEqual([...parse(result.bytes).pixels], [0,0,0,0]);
});

test('transparency guard catches a damaged tiny edge on an opaque image', () => {
  const a = new Uint8Array(4000).fill(255), b = a.slice();
  a.set([255,255,255,128], 0);
  assert.ok(analyzeQuality(a,b) < 60);
  const invisibleA = new Uint8Array([0,255,0,0]);
  const invisibleB = new Uint8Array([255,0,255,0]);
  assert.equal(analyzeQuality(invisibleA,invisibleB),100);
  const transparent = new Uint8Array(4000), damaged = transparent.slice();
  transparent.set([255,255,255,128], 0);
  damaged.set([255,255,255,255], 0);
  assert.ok(analyzeQuality(transparent,damaged) < 60, 'empty transparent margins must not hide damaged edges');
});

test('PNG rejects bad dimensions and colors', async () => {
  for (const data of [
    {width:0,height:1,rgba:new Uint8Array()},
    {width:1,height:1,rgba:new Uint8Array(4),colors:512},
    {width:20_000,height:20_000,rgba:new Uint8Array(4)},
    {width:1,height:1,rgba:new Uint8Array(3)}
  ]) await assert.rejects(encodePng8(data));
});

test('ZIP planning reserves original paths regardless of import order', () => {
  const kept = {kind:'image', path:'icons/a.webp', file:new Blob(['original']), decision:'keep'};
  const png = {kind:'image', path:'icons/a.png', blob:new Blob(['converted']), decision:'accept', outputExt:'webp'};
  const jpg = {...png, path:'icons/a.jpg'};
  for (const items of [[png, jpg, kept],[kept, png, jpg]]) {
    const plan = planExport(items);
    assert.equal(plan.length, 3);
    assert.deepEqual(new Set(plan.map(x=>x.name)), new Set(['icons/a.webp','icons/a-1.webp','icons/a-2.webp']));
    assert.equal(plan.find(x=>x.name==='icons/a.webp').blob, kept.file);
  }
});

test('PNG export retains path, mixed extensions, and optional other files', () => {
  const items = [
    {kind:'image',path:'资源/a.png',decision:'accept',outputExt:'png',blob:new Blob()},
    {kind:'image',path:'资源/skip.9.png',decision:'keep',file:new Blob()},
    {kind:'other',path:'资源/a.xml',file:new Blob()}
  ];
  assert.deepEqual(planExport(items).map(x=>x.name),items.map(x=>x.path));
  assert.equal(planExport(items,false).length,2);
});

test('original target-format paths are preserved regardless of conversion order',async()=>{
  const a={kind:'image',path:'assets/logo.png',decision:'accept',outputExt:'webp',blob:new Blob(['PNG'])};
  const b={...a,path:'assets/logo.webp',blob:new Blob(['WEBP'])};
  for(const items of [[a,b],[b,a]]){
    const entries=planExport(items);
    assert.equal(await entries.find(e=>e.name==='assets/logo.webp').blob.text(),'WEBP');
    assert.equal(await entries.find(e=>e.name==='assets/logo-1.webp').blob.text(),'PNG');
  }
  const upper={...b,path:'assets/logo.WEBP'};
  assert.equal(planExport([upper])[0].name,upper.path);
});

test('generated names cannot steal another original suffix path',()=>{
  const items=[
    {kind:'image',path:'logo.png',decision:'accept',outputExt:'webp',blob:new Blob()},
    {kind:'image',path:'logo.webp',decision:'keep',file:new Blob()},
    {kind:'image',path:'logo-1.webp',decision:'accept',outputExt:'webp',blob:new Blob()}
  ];
  assert.deepEqual(planExport(items).map(e=>e.name),['logo-2.webp','logo.webp','logo-1.webp']);
});

test('dithering preserves fully transparent pixels even next to complex translucent gradients',async()=>{
  const rgba=new Uint8Array(32*32*4);
  for(let i=0;i<1024;i++)rgba.set([i%256,(i*13)%256,(i*37)%256,i%3?i%255+1:0],i*4);
  const decoded=parse((await encodePng8({rgba,width:32,height:32,colors:64,dither:true})).bytes).pixels;
  for(let i=3;i<rgba.length;i+=4)if(rgba[i]===0)assert.equal(decoded[i],0);
});

test('bounded palette sampling does not alias alternating image colors',async()=>{
  const rgba=new Uint8Array(256*256*4);
  for(let i=0;i<256*256;i++)rgba.set(i%2?[i%256,0,255,255]:[i%256,255,0,255],i*4);
  const result=await encodePng8({rgba,width:256,height:256,colors:64,dither:false});
  assert.ok(result.quality>95,'both interleaved color families must be represented');
  const palette=parse(result.bytes).chunks.PLTE;
  assert.ok(palette.some((v,i)=>i%3===1&&v>200));
  assert.ok(palette.some((v,i)=>i%3===2&&v>200));
});
