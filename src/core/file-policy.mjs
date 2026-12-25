export const PNG_MAX_PIXELS = 4_194_304;
export const PNG_MAX_DIMENSION = 16384;
export function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException('操作已取消', 'AbortError');
}
export function normalizeAssetPath(input) {
  const path = String(input).replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || /[\x00-\x1f]/.test(path)) throw new Error('资源路径无效：' + input);
  const parts = path.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) throw new Error('资源路径包含空目录或上级目录：' + input);
  return path;
}

// Inspect container headers before browser decoding, so animation cannot silently
// become a same-name still image. Chunk payloads are skipped without copying them.
export async function inspectImage(file, signal) {
  throwIfAborted(signal);
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const text = (bytes, a, b) => String.fromCharCode(...bytes.slice(a,b));
  if (head.length >= 24 && head[0] === 137 && text(head,1,4) === 'PNG') {
    const view = new DataView(head.buffer);
    const info = {width:view.getUint32(16), height:view.getUint32(20), animated:false};
    for (let off = 8; off + 8 <= file.size;) {
      throwIfAborted(signal);
      const chunk = new Uint8Array(await file.slice(off,off+8).arrayBuffer());
      const length = new DataView(chunk.buffer).getUint32(0), type = text(chunk,4,8);
      if (off + 12 + length > file.size) throw new Error('PNG 数据不完整');
      if (type === 'acTL') { info.animated = true; break; }
      if (type === 'IDAT' || type === 'IEND') break;
      off += length + 12;
    }
    return info;
  }
  // Conservatively preserve GIF containers by default, including single-frame GIFs.
  if (text(head,0,3) === 'GIF') return {animated:true};
  if (text(head,0,4) === 'RIFF' && text(head,8,12) === 'WEBP') {
    for (let off = 12; off + 8 <= file.size;) {
      throwIfAborted(signal);
      const chunk = new Uint8Array(await file.slice(off,off+9).arrayBuffer());
      const length = new DataView(chunk.buffer).getUint32(4,true), type = text(chunk,0,4);
      if (off + 8 + length > file.size) throw new Error('WebP 数据不完整');
      if (type === 'ANIM' || type === 'ANMF' || (type === 'VP8X' && (chunk[8] & 2))) return {animated:true};
      off += 8 + length + (length & 1);
    }
  }
  return {animated:false};
}
