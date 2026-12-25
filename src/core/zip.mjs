import { normalizeAssetPath, throwIfAborted } from './file-policy.mjs';

export const ZIP_LIMITS = {archiveBytes:128*1024*1024, entryBytes:64*1024*1024, totalBytes:256*1024*1024, entries:10000};
function decodeZipName(bytes, flags) {
  try { return new TextDecoder('utf-8', {fatal:true}).decode(bytes); }
  catch (error) {
    if (flags & 0x800) throw new Error('ZIP UTF-8 文件名损坏');
    return new TextDecoder('gbk', {fatal:true}).decode(bytes);
  }
}
export async function readZip(file, signal) {
  throwIfAborted(signal);
  if (file.size > ZIP_LIMITS.archiveBytes) throw new Error('ZIP 超过 128 MiB，请拆分导入');
  const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer);
  const need = (condition, message = 'ZIP 数据损坏或不完整') => { if (!condition) throw new Error(message); };
  let eocd = -1;
  for (let i = buf.length-22; i >= Math.max(0,buf.length-65557); i--) {
    if (dv.getUint32(i,true) === 0x06054b50 && i+22+dv.getUint16(i+20,true) === buf.length) { eocd=i; break; }
  }
  need(eocd >= 0, '不是完整的 ZIP 文件');
  const total = dv.getUint16(eocd+10,true), cdSize = dv.getUint32(eocd+12,true), cdStart = dv.getUint32(eocd+16,true);
  need(total !== 65535 && cdStart !== 0xffffffff && cdSize !== 0xffffffff, '暂不支持 ZIP64，请解压后选择文件夹');
  need(!dv.getUint16(eocd+4,true) && !dv.getUint16(eocd+6,true) && dv.getUint16(eocd+8,true) === total, '暂不支持分卷 ZIP');
  need(total <= ZIP_LIMITS.entries, 'ZIP 文件数量超过 10000');
  need(cdStart+cdSize === eocd);
  const entries = [], paths = new Set();
  let off = cdStart, declaredTotal = 0;
  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);
    need(off+46 <= eocd && dv.getUint32(off,true) === 0x02014b50);
    const flags=dv.getUint16(off+8,true), method=dv.getUint16(off+10,true), crc=dv.getUint32(off+16,true);
    const csize=dv.getUint32(off+20,true), usize=dv.getUint32(off+24,true), lho=dv.getUint32(off+42,true);
    const nl=dv.getUint16(off+28,true), extra=dv.getUint16(off+30,true), comment=dv.getUint16(off+32,true);
    need(off+46+nl+extra+comment <= eocd);
    need(!(flags & 0x41), '不支持加密 ZIP，请先解密');
    need(dv.getUint16(off+34,true) === 0, '不支持分卷 ZIP');
    need(method === 0 || method === 8, 'ZIP 使用不支持的压缩方式 ' + method + '，本批未导入');
    need(csize !== 0xffffffff && usize !== 0xffffffff && lho !== 0xffffffff, '暂不支持 ZIP64 条目');
    need(usize <= ZIP_LIMITS.entryBytes, 'ZIP 单个文件超过 64 MiB');
    declaredTotal += usize;
    need(declaredTotal <= ZIP_LIMITS.totalBytes, 'ZIP 解压总大小超过 256 MiB');
    const nameBytes=buf.slice(off+46,off+46+nl), rawName=decodeZipName(nameBytes,flags);
    const directory=/[\\/]$/.test(rawName), name=normalizeAssetPath(directory ? rawName.slice(0,-1) : rawName);
    need(!paths.has(name), 'ZIP 包含重复路径：' + name);
    paths.add(name);
    need(lho+30 <= cdStart && dv.getUint32(lho,true) === 0x04034b50);
    const lnl=dv.getUint16(lho+26,true), lel=dv.getUint16(lho+28,true), start=lho+30+lnl+lel;
    need(start+csize <= cdStart && lnl === nl);
    need(dv.getUint16(lho+6,true) === flags && dv.getUint16(lho+8,true) === method);
    need(nameBytes.every((b,j) => b === buf[lho+30+j]), 'ZIP 本地文件名与目录不一致');
    if (!(flags & 8)) need(dv.getUint32(lho+14,true) === crc && dv.getUint32(lho+18,true) === csize && dv.getUint32(lho+22,true) === usize);
    entries.push({name, directory, method, crc, csize, usize, start});
    off += 46+nl+extra+comment;
  }
  need(off === cdStart+cdSize);
  const out = [];
  for (const e of entries) {
    throwIfAborted(signal);
    const raw=buf.subarray(e.start,e.start+e.csize);
    let data;
    if (e.method === 0) data=raw.slice();
    else {
      if (typeof DecompressionStream !== 'function') throw new Error('浏览器不支持解压 ZIP');
      const reader=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const onAbort=()=>{reader.cancel().catch(()=>{});};
      signal?.addEventListener('abort',onAbort,{once:true});
      try {
        const parts=[]; let length=0;
        while (true) {
          throwIfAborted(signal);
          const {value,done}=await reader.read();
          throwIfAborted(signal);
          if (done) break;
          length += value.length;
          if (length > e.usize || length > ZIP_LIMITS.entryBytes) { await reader.cancel(); throw new Error('ZIP 解压大小与声明不符'); }
          parts.push(value);
        }
        data=new Uint8Array(length); let position=0;
        for (const part of parts) {data.set(part,position);position+=part.length;}
      } finally {signal?.removeEventListener('abort',onAbort);reader.releaseLock();}
    }
    need(data.length === e.usize && crc32(data) === e.crc, 'ZIP 文件校验失败：' + e.name);
    if (!e.directory && !e.name.startsWith('__MACOSX/') && !e.name.split('/').some(p=>p.startsWith('._'))) out.push({name:e.name,data});
  }
  throwIfAborted(signal);
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
export function crc32(u8){
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export function makeZip(files){
  if (files.length >= 65535) throw new Error('ZIP 文件数量超过上限');
  const totalBytes = files.reduce((n, f) => n + f.data.length, 0);
  if (totalBytes > ZIP_LIMITS.totalBytes) throw new Error('导出总大小超过 256 MiB');
  const names = new Set();
  for (const f of files) {
    if (normalizeAssetPath(f.name) !== f.name || names.has(f.name)) throw new Error('ZIP 路径无效或重复：' + f.name);
    names.add(f.name);
  }
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    if (nameBytes.length > 65535) throw new Error('ZIP 文件名过长');
    const data = f.data;
    const crc = crc32(data);

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    chunks.push(lh, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cd.set(nameBytes, 46);
    cv.setUint32(42, offset, true);
    central.push(cd);

    offset += lh.length + data.length;
  }

  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...chunks, ...central, eocd], { type: 'application/zip' });
}
