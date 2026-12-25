(() => {
'use strict';

const $ = (s, r = document) => r.querySelector(s);

/* ============================================================
   0. 基础工具
   ============================================================ */
const IMAGE_EXT = new Set(['png','jpg','jpeg','jfif','bmp','gif','webp','avif']);
const ICON_IMG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#b6bcc6" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-5 3.5 3.5L16 12l4 4"/></svg>`;
const MIME = {
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', jfif:'image/jpeg',
  bmp:'image/bmp', gif:'image/gif', webp:'image/webp', avif:'image/avif',
  svg:'image/svg+xml', xml:'text/xml', json:'application/json', txt:'text/plain'
};

function extOf(name){
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return m ? m[1].toLowerCase() : '';
}
function fmtSize(n){
  if (n == null) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(2) + ' MB';
}
function replaceExt(p, ext){
  return p.replace(/\.[^./\\]+$/, '') + '.' + ext;
}
const yieldUI = () => new Promise(r => setTimeout(r, 0));

let toastTimer = null;
function toast(msg){
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ============================================================
   1. 设置（持久化）
   ============================================================ */
const DEFAULTS = {
  outputFormat: 'webp', pngColors: 256, pngDither: true, pngMinQuality: 95,
  lossy: true, quality: 75, previewBeforeSave: false, preferWasm: false,
  skipLarger: true, skipNinePatch: true, skipAlpha: false, keepOthers: true, flattenAnimation: false
};
const settings = (() => {
  try {
    const raw = localStorage.getItem('webp-conv-settings');
    return raw ? Object.assign({}, DEFAULTS, JSON.parse(raw)) : Object.assign({}, DEFAULTS);
  } catch (e) { return Object.assign({}, DEFAULTS); }
})();
// Normalize persisted values before they reach an encoder.
settings.outputFormat = settings.outputFormat === 'png8' ? 'png8' : 'webp';
settings.pngColors = [64,128,256].includes(+settings.pngColors) ? +settings.pngColors : 256;
settings.pngMinQuality = Number.isFinite(+settings.pngMinQuality) ? Math.max(0, Math.min(100, +settings.pngMinQuality)) : 95;
for (const key of ['lossy','previewBeforeSave','preferWasm','skipLarger','skipNinePatch','skipAlpha','keepOthers','pngDither','flattenAnimation']) {
  if (typeof settings[key] !== 'boolean') settings[key] = DEFAULTS[key];
}
settings.quality = Number.isFinite(+settings.quality) ? Math.max(0,Math.min(100,+settings.quality)) : 75;
function settingsKey(){
  return JSON.stringify([settings.outputFormat, settings.outputFormat === 'png8'
    ? [settings.pngColors,settings.pngDither,settings.pngMinQuality]
    : [settings.lossy,settings.quality,settings.preferWasm],
    settings.previewBeforeSave,settings.skipLarger,settings.skipNinePatch,settings.skipAlpha,settings.flattenAnimation]);
}
function markResultsDirty(){
  state.dirty = state.items.some(it => it.kind === 'image' && it.jobKey && it.jobKey !== settingsKey());
  if (state.dirty) closeReview();
  renderList(); renderSummary();
}
function saveSettings(){
  try { localStorage.setItem('webp-conv-settings', JSON.stringify(settings)); } catch (e) {}
  markResultsDirty();
}

/* ZIP_MODULE */

/* ============================================================
   4. 图片解码 / 编码
   ============================================================ */
function abortable(promise, signal, dispose){
  if (!signal) return promise;
  return new Promise((resolve,reject) => {
    let cancelled = false;
    const abort = () => {cancelled=true;reject(new DOMException('操作已取消','AbortError'));};
    signal.addEventListener('abort',abort,{once:true});
    if (signal.aborted) abort();
    promise.then(value => {
      signal.removeEventListener('abort',abort);
      if (cancelled) dispose?.(value); else resolve(value);
    },error => {signal.removeEventListener('abort',abort);if(!cancelled) reject(error);});
  });
}
async function decodeImage(file, signal){
  throwIfAborted(signal);
  if (typeof createImageBitmap === 'function') {
    try { return await abortable(createImageBitmap(file),signal,bmp=>bmp.close()); }
    catch (error) {if (error.name === 'AbortError') throw error;}
  }
  return await new Promise((resolve,reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    const cleanup = () => {URL.revokeObjectURL(url);signal?.removeEventListener('abort',abort);img.onload=null;img.onerror=null;};
    const abort = () => {cleanup();img.removeAttribute('src');reject(new DOMException('操作已取消','AbortError'));};
    img.onload = () => {cleanup();resolve(img);};
    img.onerror = () => {cleanup();reject(new Error('图片解码失败'));};
    signal?.addEventListener('abort',abort,{once:true});
    if (signal?.aborted) {abort();return;}
    img.src=url;
  });
}

function makeThumb(source, w, h){
  try {
    const size = 48;
    const scale = Math.min(size / w, size / h, 1);
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const c = document.createElement('canvas');
    c.width = tw; c.height = th;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, tw, th);
    return c.toDataURL('image/webp', 0.7);
  } catch (e) { return null; }
}

async function detectWebP(){
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const blob = await new Promise(res => c.toBlob(res, 'image/webp', 0.8));
    return !!blob && blob.type === 'image/webp';
  } catch (e) { return false; }
}

/* WEBP_ENCODER */

// Each job owns its worker and transferred copy; termination releases quantizer memory.
async function encodeToPng8(rgba, w, h, signal){
  throwIfAborted(signal);
  const code = $('#pngQuantWorker').textContent;
  const url = URL.createObjectURL(new Blob([code], {type:'text/javascript'}));
  let worker;
  try {
    worker=new Worker(url);
    return await new Promise((resolve,reject) => {
      let settled=false;
      const finish=(fn,value)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);fn(value);};
      const abort=()=>finish(reject,new DOMException('操作已取消','AbortError'));
      const timer=setTimeout(()=>finish(reject,new Error('PNG-8 量化超时，保留原图')),60000);
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted){abort();return;}
      worker.onmessage=({data})=>data.error?finish(reject,new Error(data.error)):finish(resolve,data.result);
      worker.onerror=()=>finish(reject,new Error('PNG-8 编码器无法运行，保留原图'));
      const copy=new Uint8Array(rgba);
      try {worker.postMessage({rgba:copy,width:w,height:h,colors:settings.pngColors,dither:settings.pngDither},[copy.buffer]);}
      catch(error){finish(reject,error);}
    });
  } finally {worker?.terminate();URL.revokeObjectURL(url);}
}

function outputLabel(it){ return it.outputExt === 'png' ? 'PNG-8' : 'WebP'; }

/* ============================================================
   5. 状态
   ============================================================ */
const state = {
  items: [],
  running: false, importing:false, exporting:false, queuedImports:0, cancelEpoch:0, controller:null, dirty:false, message:'',
  reviewList: [],
  reviewPos: 0,
  seq: 0
};
const rowRefs = new Map();
let thumbUrls = [];

function resetAll(){
  thumbUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (e) {} });
  thumbUrls = [];
  closeReview();
  state.dirty=false;state.message='';
  state.items = [];
  state.reviewList = [];
  state.reviewPos = 0;
  rowRefs.clear();
  $('#list').innerHTML = '';
  $('#resultPanel').hidden = true;
  $('#btnZip').disabled = true;
  $('#barFill').style.width = '0%';
  $('#barLabel').textContent = '';
  $('#drop').classList.remove('compact');
  renderSummary();
}

/* ============================================================
   6. 接收文件
   ============================================================ */
async function walkEntry(entry, prefix, out, signal){
  throwIfAborted(signal);
  if (!entry) return;
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    out.push({ file, path: prefix + entry.name });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const dirPath = prefix + entry.name + '/';
    while (true) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walkEntry(e, dirPath, out, signal);
    }
  }
}

async function collectFromDrop(dt, signal){
  const out = [];
  const items = dt.items;
  if (items && items.length && typeof items[0].webkitGetAsEntry === 'function') {
    const entries = [];
    for (let i = 0; i < items.length; i++) {
      const e = items[i].webkitGetAsEntry();
      if (e) entries.push(e);
    }
    for (const e of entries) await walkEntry(e, '', out, signal);
    if (out.length) return out;
  }
  for (const f of dt.files) out.push({ file: f, path: f.name });
  return out;
}

let importQueue=Promise.resolve();
function isBusy(){return state.running || state.importing || state.exporting || state.queuedImports>0;}
function pendingReviews(){return state.items.filter(it=>it.decision==='review');}
function openPendingReview(){
  const idxs=state.items.map((it,i)=>it.decision==='review'?i:-1).filter(i=>i>=0);
  if(idxs.length)openCompare(idxs,0,'review');
}
function syncNotice(){
  const el=$('#workspaceNotice'), count=pendingReviews().length;
  const message=state.dirty?'设置已更改，结果已过期。请重新处理后导出。'
    :count?`还有 ${count} 张图片待确认，请继续审查，或保留全部待审原图。`:state.message;
  el.textContent=message;el.hidden=!message;
  $('#btnKeepPending').hidden=!count;
  $('#btnKeepPending').disabled=isBusy() || state.dirty;
}
function setMessage(message){state.message=message;syncNotice();toast(message);}
function addSources(sources){
  if(state.exporting){setMessage('正在导出，请完成后再添加文件');return Promise.resolve();}
  const epoch=state.cancelEpoch;
  state.queuedImports++;setBusy();renderSummary();
  const task=importQueue.then(async()=>{
    if(epoch!==state.cancelEpoch){state.queuedImports--;setBusy();renderSummary();return;}
    const controller=new AbortController();state.controller=controller;state.importing=true;
    closeReview();setBusy();
    try {
      const resolved=typeof sources==='function'?await sources(controller.signal):sources;
      throwIfAborted(controller.signal);
      const added=await importSources(resolved,controller.signal);
      if(!added)return;
      state.importing=false;
      if(state.dirty){resetImageResults();}
      await convertAll();
    } catch(error){
      const message=error.name==='AbortError'?'已取消导入，本批未添加文件':'导入失败，本批未添加文件：'+error.message;
      $('#barLabel').textContent=message;setMessage(message);
    } finally {
      state.importing=false;state.queuedImports--;state.controller=null;setBusy();renderList();renderSummary();
      if(!controller.signal.aborted && !state.dirty && state.queuedImports===0 && pendingReviews().length)openPendingReview();
    }
  });
  importQueue=task.catch(error=>{setMessage('导入失败：'+error.message);});
  return importQueue;
}
async function importSources(sources,signal){
  if(!sources.length)return;
  const entries=[];
  for(const source of sources){
    throwIfAborted(signal);
    if(extOf(source.file.name)==='zip'){
      $('#barLabel').textContent='正在校验并解压 '+source.file.name;
      const list=await readZip(source.file,signal);
      for(const entry of list) entries.push({file:new File([entry.data],entry.name.split('/').pop(),{type:MIME[extOf(entry.name)]||'application/octet-stream'}),path:entry.name});
    }else entries.push(source);
  }
  throwIfAborted(signal);
  if(!entries.length){setMessage('没有找到可处理的文件');return;}
  if(state.items.length+entries.length>ZIP_LIMITS.entries)throw new Error('工作区最多 10000 个文件');
  const bytes=[...state.items.map(it=>it.file),...entries.map(it=>it.file)].reduce((n,f)=>n+f.size,0);
  if(bytes>ZIP_LIMITS.totalBytes)throw new Error('工作区文件总大小超过 256 MiB');
  const seen=new Set(state.items.map(it=>it.path));
  // Validate the whole import before mutating the workspace.
  for(const entry of entries){
    entry.path=normalizeAssetPath(entry.path);
    if(seen.has(entry.path))throw new Error('路径重复：'+entry.path+'，请分别导入或使用不同根目录');
    seen.add(entry.path);
  }
  let added=0;
  for(const e of entries){
    const path=e.path;
    const ext = extOf(path);
    const name = path.split('/').pop();
    let kind = 'other';
    if (IMAGE_EXT.has(ext)) kind = 'image';
    else if (ext === 'svg') kind = 'svg';

    state.items.push({
      id: ++state.seq,
      file: e.file,
      path,
      name,
      ext,
      kind,
      origSize: e.file.size,
      blob: null,
      outputSize: 0,
      w: 0, h: 0,
      thumb: null,
      status: kind === 'image' ? 'pending' : 'passthrough',
      reason: kind === 'svg' ? 'SVG 矢量图，跳过' : '',
      decision: 'keep',jobKey:null,qualityRejected:false,warning:''
    });
    added++;
  }

  if (!added) { toast('这些文件已经添加过了'); return; }

  renderList();
  $('#resultPanel').hidden = false;
  $('#drop').classList.add('compact');
  renderSummary();
  return true;
}


/* ============================================================
   7. 转换
   ============================================================ */
function setBusy(){
  const busy=isBusy();
  document.querySelectorAll('.side input, .side select').forEach(el=>{el.disabled=busy;});
  for(const id of ['btnReprocess','btnPickFolder','btnPickFiles','btnClear']) $('#'+id).disabled=busy;
  $('#btnZip').disabled=busy || state.dirty || !!pendingReviews().length || !state.items.some(it=>it.kind==='image'||settings.keepOthers);
  $('#btnCompare').disabled=busy || state.dirty || !state.items.some(it=>it.blob);
  $('#btnCancel').hidden=!busy || state.exporting;
  $('#btnCancel').disabled=state.controller?.signal.aborted || false;
}
function cancelWork(){
  state.cancelEpoch++;
  state.controller?.abort();
  setMessage('正在取消；尚未处理的图片会保留原图');
  setBusy();
}
function resetImageResults(){
  closeReview();
  for(const it of state.items)if(it.kind==='image')Object.assign(it,{status:'pending',reason:'',warning:'',blob:null,outputSize:0,qualityRejected:false,qualityScore:null,decision:'keep',jobKey:null});
  state.dirty=false;state.message='';renderList();renderSummary();
}
async function reprocessAll(){
  if(isBusy())return;
  resetImageResults();await convertAll();
}

async function convertOne(it, signal){
  it.jobKey=settingsKey();
  it.status = 'converting';
  updateRow(it);
  let bitmap;

  try {
    throwIfAborted(signal);
    if (settings.skipNinePatch && /\.9\.png$/i.test(it.name)) {
      it.status = 'skipped'; it.reason = '九宫格 .9.png'; it.decision = 'keep';
      return;
    }

    if (settings.outputFormat === 'png8' && it.ext !== 'png') {
      it.status = 'skipped'; it.reason = 'PNG-8 仅处理 PNG，保留原格式'; it.decision = 'keep';
      return;
    }
    it.outputExt = settings.outputFormat === 'png8' ? 'png' : 'webp';
    it.encodingDescription = settings.outputFormat === 'png8' ? `最多 ${settings.pngColors} 色${settings.pngDither ? ' · 抖动' : ''}` : (settings.lossy ? `质量 ${settings.quality}%` : '无损');
    const info=await inspectImage(it.file,signal);
    if(info.animated && !settings.flattenAnimation){
      it.status='skipped';it.reason='动画 / GIF 默认保留，避免丢失动画';it.decision='keep';return;
    }
    if(info.animated)it.warning='已按设置将动画转换为静态首帧';
    if(settings.outputFormat==='png8' && (info.width*info.height>PNG_MAX_PIXELS || info.width>PNG_MAX_DIMENSION || info.height>PNG_MAX_DIMENSION))throw new Error('PNG-8 最多 419 万像素、边长 16384，保留原图');
    const bmp = bitmap = await decodeImage(it.file,signal);
    const w = bmp.width || bmp.naturalWidth;
    const h = bmp.height || bmp.naturalHeight;
    if (!w || !h) throw new Error('无法获取图片尺寸');
    if (settings.outputFormat === 'png8' && (w * h > PNG_MAX_PIXELS || w > PNG_MAX_DIMENSION || h > PNG_MAX_DIMENSION)) {
      throw new Error('PNG-8 支持最多 419 万像素，保留原图');
    }
    throwIfAborted(signal);
    it.w = w; it.h = h;

    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    if (typeof bmp.close === 'function') bmp.close();
    bitmap = null;

    it.thumb = makeThumb(canvas, w, h);

    // 需要 RGBA 像素：透明检测 或 走 WASM 编码
    let rgba = null;
    if (settings.outputFormat === 'png8' || settings.skipAlpha || willUseWasm()) {
      rgba = ctx.getImageData(0, 0, w, h).data;
    }

    if (settings.skipAlpha) {
      let hasAlpha = false;
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] !== 255) { hasAlpha = true; break; }
      }
      if (hasAlpha) {
        it.status = 'skipped'; it.reason = '含透明通道'; it.decision = 'keep';
        return;
      }
    }

    let blob;
    if (settings.outputFormat === 'png8') {
      const result = await encodeToPng8(rgba, w, h, signal);
      blob = new Blob([result.bytes], {type: 'image/png'});
      it.qualityScore = result.quality;
      it.encodingDescription = `${result.colors} 色 · 保真分数 ${result.quality.toFixed(2)}${settings.pngDither ? ' · 抖动' : ''}`;
      if (result.quality < settings.pngMinQuality) {
        it.blob = blob; it.outputSize = blob.size;
        it.status = 'skipped'; it.decision = 'keep'; it.qualityRejected = true;
        it.reason = `保真分数 ${result.quality.toFixed(2)} 低于 ${settings.pngMinQuality}，保留原图`;
        return;
      }
    } else {
      blob = await encodeToWebp(canvas, ctx, w, h, rgba);
    }

    throwIfAborted(signal);
    it.blob = blob;
    it.outputSize = blob.size;

    if (settings.skipLarger && blob.size >= it.origSize) {
      it.status = 'skipped';
      it.reason = '结果更大，保留原图';
      it.decision = 'keep';
      return;
    }

    it.status = 'done';
    it.decision = settings.previewBeforeSave ? 'review' : 'accept';
    it.reason = '';
  } catch (err) {
    it.status = err.name === 'AbortError' ? 'skipped' : 'error';
    if(err.name === 'AbortError'){it.blob=null;it.outputSize=0;}
    it.reason = err && err.message ? err.message : '处理失败';
    it.decision = 'keep';
  } finally {
    if (typeof bitmap?.close === 'function') bitmap.close();
  }
}

async function convertAll(){
  if(state.running)return;
  const targets=state.items.filter(it=>it.kind==='image'&&it.status==='pending');
  if(!targets.length)return;
  const ownsController=!state.controller;
  if(ownsController)state.controller=new AbortController();
  const signal=state.controller.signal;
  state.running=true;setBusy();renderList();
  $('#barFill').classList.remove('done');
  const t0=performance.now();let done=0;
  try {
    if(willUseWasm()&&!ENC.wasm){
      $('#barLabel').textContent='正在加载内置 libwebp 编码器…';
      await abortable(loadWasmEncoder(),signal);updateEngineBadge();
    }
    for(const it of targets){
      throwIfAborted(signal);
      $('#barFill').style.width=(done/targets.length*100).toFixed(1)+'%';
      $('#barLabel').textContent=`正在处理 ${done+1} / ${targets.length} · ${it.name}`;
      await convertOne(it,signal);updateRow(it);done++;await yieldUI();
    }
    throwIfAborted(signal);
    $('#barFill').style.width='100%';$('#barFill').classList.add('done');
    $('#barLabel').textContent=`已完成 ${targets.length} 张，用时 ${((performance.now()-t0)/1000).toFixed(1)}s`;
  } catch(error){
    const reason=error.name==='AbortError'?'处理已取消，保留原图':'本批处理失败，保留原图：'+error.message;
    for(const it of targets)if(it.status==='pending'||it.status==='converting'){
      Object.assign(it,{status:'skipped',reason,decision:'keep',blob:null,outputSize:0,jobKey:settingsKey()});updateRow(it);
    }
    $('#barLabel').textContent=reason;setMessage(reason);
  } finally {
    state.running=false;if(ownsController)state.controller=null;
    setBusy();renderList();renderSummary();
  }
  if(!signal.aborted && pendingReviews().length && !state.queuedImports)openPendingReview();
}

/* ============================================================
   8. 渲染
   ============================================================ */
function statusCell(it){
  if (it.kind === 'other') return `<span class="tag" style="background:#f3f4f6;color:#6b7280">保留</span>`;
  if (it.kind === 'svg') return `<span class="tag keep">跳过</span>`;
  if (it.status === 'converting') return `<span class="tag run">转换中</span>`;
  if (it.status === 'pending') return `<span class="tag" style="background:#f3f4f6;color:#6b7280">等待</span>`;
  if (it.status === 'error') return `<span class="tag err">失败</span>`;
  if (it.status === 'skipped') return `<span class="tag keep">保留原图</span>`;
  if (it.decision === 'review') return `<span class="tag keep">待确认</span>`;
  if (it.decision === 'keep') return `<span class="tag keep">保留原图</span>`;
  return `<span class="tag done">${outputLabel(it)}</span>`;
}

function buildRow(it){
  const row = document.createElement('div');
  row.className = 'row';
  row.dataset.id = it.id;
  row.innerHTML = `
    <div class="thumb"><span class="ph">${ICON_IMG}</span></div>
    <div class="c-name"><div class="n"></div><div class="p"></div></div>
    <div class="num orig"></div>
    <div class="num new"></div>
    <div class="delta"></div>
    <div class="c-act"></div>
  `;
  row.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    if (isBusy() || state.dirty || it.kind !== 'image' || !it.blob) return;
    const idxs = state.items.map((x, i) => x.blob ? i : -1).filter(i => i >= 0);
    openCompare(idxs, idxs.indexOf(state.items.indexOf(it)), 'view');
  });
  rowRefs.set(it.id, row);
  return row;
}

function updateRow(it){
  const row = rowRefs.get(it.id);
  if (!row) return;

  const nameEl = row.querySelector('.c-name .n');
  const pathEl = row.querySelector('.c-name .p');
  nameEl.textContent = it.name;
  nameEl.title = it.name;
  const dir = it.path.includes('/') ? it.path.slice(0, it.path.lastIndexOf('/')) : '';
  pathEl.textContent = dir || (it.w ? `${it.w} × ${it.h}` : '');
  pathEl.title = it.path;

  const thumbBox = row.querySelector('.thumb');
  if (it.thumb) {
    thumbBox.innerHTML = `<img src="${it.thumb}" alt="">`;
  }

  row.querySelector('.orig').textContent = fmtSize(it.origSize);

  const newEl = row.querySelector('.new');
  const deltaEl = row.querySelector('.delta');
  const actEl = row.querySelector('.c-act');

  if (it.outputSize && it.status !== 'error') {
    newEl.textContent = fmtSize(it.outputSize);
    const pct = (1 - it.outputSize / it.origSize) * 100;
    deltaEl.textContent = (pct >= 0 ? '−' : '+') + Math.abs(pct).toFixed(0) + '%';
    deltaEl.className = 'delta ' + (pct > 0.5 ? 'down' : pct < -0.5 ? 'up' : 'flat');
  } else {
    newEl.textContent = '—';
    deltaEl.textContent = '';
    deltaEl.className = 'delta';
  }

  actEl.innerHTML = '';
  if (it.status === 'done' || (it.status === 'skipped' && it.blob)) {
    const b = document.createElement('button');
    b.className = 'icon-btn';
    b.title = '预览对比';
    b.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="2.6"/></svg>`;
    b.disabled=isBusy() || state.dirty;
    b.addEventListener('click', () => {
      if(isBusy() || state.dirty)return;
      const idxs = state.items.map((x, i) => x.blob ? i : -1).filter(i => i >= 0);
      openCompare(idxs, idxs.indexOf(state.items.indexOf(it)), 'view');
    });
    actEl.appendChild(b);
  }
  if (it.decision === 'accept' && it.blob && !state.dirty && !isBusy()) {
    const d = document.createElement('button');
    d.className = 'icon-btn';
    d.title = '单独下载 .' + it.outputExt;
    d.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m0 0-3.5-3.5M12 15l3.5-3.5"/><path d="M4 17v2a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2"/></svg>`;
    d.addEventListener('click', () => {
      if(isBusy() || state.dirty || it.decision!=='accept')return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(it.blob);
      a.download = replaceExt(it.name, it.outputExt);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    });
    actEl.appendChild(d);
  }

  const tagWrap = document.createElement('div');
  tagWrap.innerHTML = statusCell(it);
  const tagEl = tagWrap.firstElementChild;
  if (tagEl) {
    if (it.reason) { tagEl.title = it.reason; pathEl.textContent = (dir ? dir + ' · ' : '') + it.reason; }
    actEl.appendChild(tagEl);
  }

  row.classList.toggle('error', it.status === 'error');
  row.classList.toggle('reviewable', !!it.blob);
}

function renderList(){
  const list = $('#list');
  list.innerHTML = '';
  rowRefs.clear();
  for (const it of state.items) {
    const row = buildRow(it);
    list.appendChild(row);
    updateRow(it);
  }
}

function renderSummary(){
  const imgs = state.items.filter(it => it.kind === 'image');
  let orig = 0, out = 0, converted = 0;

  for (const it of imgs) {
    orig += it.origSize;
    if (it.decision === 'accept' && it.blob) { out += it.outputSize; converted++; }
    else out += it.origSize;
  }

  $('#sCount').textContent = `${converted}/${imgs.length}`;
  $('#sOrig').textContent = fmtSize(orig);
  $('#sNew').textContent = fmtSize(out);

  const saveEl = $('#sSave');
  if (orig > 0 && out > 0 && out !== orig) {
    const pct = (1 - out / orig) * 100;
    saveEl.textContent = (pct >= 0 ? '−' : '+') + Math.abs(pct).toFixed(1) + '%';
    saveEl.className = 'v ' + (pct >= 0 ? 'green' : '');
    saveEl.style.color = pct >= 0 ? '' : 'var(--danger)';
  } else {
    saveEl.textContent = '—';
  }

  setBusy();syncNotice();
}

/* ============================================================
   9. 预览 / 审查
   ============================================================ */
/* 对比查看器状态 */
const CMP = {
  mode: 'split',      // split | side | diff
  zoom: 'fit',        // 'fit' | 1 | 2 | 4
  scale: 1, tx: 0, ty: 0,
  iw: 0, ih: 0,
  pos: 0.5,           // 分割位置（占内容宽度的比例）
  diffId: null, diffStats: null,
  token: 0, urls: []
};

/* 并排间隔按图片宽度取比例，这样缩放后视觉间距仍稳定在 10px 左右 */
function cmpGap(){
  return Math.max(8, Math.min(120, Math.round(CMP.iw * 0.02)));
}

function cmpContentW(){
  return CMP.mode === 'side' ? CMP.iw * 2 + cmpGap() : CMP.iw;
}

/* mode: 'view' 只看对比；'review' 转换后逐张确认 */
function openCompare(idxs, pos, mode){
  if (!idxs || !idxs.length) return;
  state.reviewList = idxs;
  state.reviewPos = Math.max(0, Math.min(pos || 0, idxs.length - 1));
  state.compareMode = mode || 'view';
  CMP.diffId = null; CMP.diffStats = null;
  $('#modal').hidden = false;
  syncCompareChrome();
  paintCompare();
}
/* 兼容旧调用名 */
function openReview(idxs, pos){ openCompare(idxs, pos, 'review'); }

function syncCompareChrome(){
  const isReview = state.compareMode === 'review';
  $('#mTitle').textContent = isReview ? '预览 / 审查' : '对比预览';
  $('#mKeep').hidden = false;
  $('#mAccept').hidden = false;
  [...$('#segMode').children].forEach(b => b.classList.toggle('on', b.dataset.m === CMP.mode));
  [...$('#segZoom').children].forEach(b => b.classList.toggle('on', b.dataset.z === String(CMP.zoom)));
}

function releaseCmpUrls(){
  for (const u of CMP.urls) { try { URL.revokeObjectURL(u); } catch (e) {} }
  CMP.urls = [];
}

function setImgSrc(img, url){
  return new Promise(res => {
    if (img.getAttribute('src') === url && img.complete && img.naturalWidth) return res(true);
    img.onload = () => res(true);
    img.onerror = () => res(false);
    img.setAttribute('src', url);
  });
}

function loadImgFromUrl(url){
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('图片解码失败'));
    img.src = url;
  });
}

function currentItem(){
  return state.items[state.reviewList[state.reviewPos]];
}

function escHtml(s){
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}

async function paintCompare(){
  const it = currentItem();
  if (!it) return;
  const token = ++CMP.token;

  $('#mCount').textContent = `${state.reviewPos + 1} / ${state.reviewList.length}`;
  releaseCmpUrls();

  const origUrl = URL.createObjectURL(it.file);
  CMP.urls.push(origUrl);
  const webpUrl = it.blob ? URL.createObjectURL(it.blob) : origUrl;
  if (it.blob) CMP.urls.push(webpUrl);

  const a = $('#cmpA'), b = $('#cmpB');
  await Promise.all([setImgSrc(a, origUrl), setImgSrc(b, webpUrl)]);
  if (token !== CMP.token) return;

  CMP.iw = a.naturalWidth || it.w || 1;
  CMP.ih = a.naturalHeight || it.h || 1;
  CMP.pos = 0.5;
  CMP.tx = 0; CMP.ty = 0;

  syncModeLayers();
  if (CMP.mode === 'diff') {
    await ensureDiff(it, token);
    if (token !== CMP.token) return;
    syncModeLayers();
  }
  sizeLayers();
  layoutCompare();
  paintMeta(it);
}

function syncModeLayers(){
  const it = currentItem();
  const hasWebp = !!(it && it.blob);
  $('#cmp').dataset.mode = CMP.mode;
  $('#cmpA').hidden = CMP.mode === 'diff';
  $('#cmpB').hidden = CMP.mode === 'diff' || !hasWebp;
  $('#cmpDiff').hidden = CMP.mode !== 'diff';
  if (it) {
    $('#lblA').textContent = `原图 · ${(it.ext || '').toUpperCase()} · ${fmtSize(it.origSize)}`;
    $('#lblB').textContent = hasWebp ? `${outputLabel(it)} · ${fmtSize(it.outputSize)}` : '未转换';
  }
}

function sizeLayers(){
  const { iw, ih } = CMP;
  const a = $('#cmpA'), b = $('#cmpB'), d = $('#cmpDiff');
  for (const el of [a, b, d]) {
    el.style.width = iw + 'px';
    el.style.height = ih + 'px';
  }
  b.style.left = (CMP.mode === 'side' ? iw + cmpGap() : 0) + 'px';
  const inner = $('#cmpInner');
  inner.style.width = cmpContentW() + 'px';
  inner.style.height = ih + 'px';
}

function clampPan(t, viewSize, contentSize){
  if (contentSize <= viewSize) return Math.round((viewSize - contentSize) / 2);
  return Math.min(0, Math.max(viewSize - contentSize, t));
}

function layoutCompare(){
  const view = $('#cmpView');
  const vw = view.clientWidth, vh = view.clientHeight;
  const cw = cmpContentW(), ch = CMP.ih;
  if (!vw || !vh || !cw || !ch) return;

  const s = CMP.zoom === 'fit'
    ? Math.min(vw / cw, vh / ch, 1)   // 小图不放大，避免糊
    : CMP.zoom;
  CMP.scale = s;

  if (CMP.zoom === 'fit') {
    CMP.tx = Math.round((vw - cw * s) / 2);
    CMP.ty = Math.round((vh - ch * s) / 2);
  } else {
    CMP.tx = clampPan(CMP.tx, vw, cw * s);
    CMP.ty = clampPan(CMP.ty, vh, ch * s);
  }
  applyTransform();
}

function applyTransform(){
  const s = CMP.scale;
  $('#cmpInner').style.transform = `translate(${CMP.tx}px, ${CMP.ty}px) scale(${s})`;

  const b = $('#cmpB');
  if (CMP.mode === 'split') {
    const x = CMP.tx + CMP.pos * CMP.iw * s;
    $('#cmpLine').style.left = x + 'px';
    $('#cmpKnob').style.left = x + 'px';
    b.style.clipPath = `inset(0 ${(1 - CMP.pos) * 100}% 0 0)`;
  } else {
    b.style.clipPath = 'none';
  }
  placeLabels();
}

/* 让「原图 / WebP」标签贴着图片实际边缘，而不是容器边缘 */
function placeLabels(){
  const vw = $('#cmpView').clientWidth, vh = $('#cmpView').clientHeight;
  const s = CMP.scale;
  const y = Math.max(10, Math.min(CMP.ty + 10, vh - 38));

  const a = $('#lblA'), b = $('#lblB');
  const imgLeft = CMP.tx;
  const imgRight = CMP.tx + CMP.iw * s;
  const bLeft  = CMP.mode === 'side' ? imgRight + cmpGap() * s : imgLeft;
  const bRight = CMP.mode === 'side' ? CMP.tx + (CMP.iw * 2 + cmpGap()) * s : imgRight;

  const wa = a.offsetWidth || 90, wb = b.offsetWidth || 90;
  a.style.left = Math.max(6, Math.min(imgLeft + 10, vw - wa - 6)) + 'px';
  a.style.top = y + 'px';
  b.style.left = Math.max(6, Math.min(bRight - wb - 10, vw - wb - 6)) + 'px';
  b.style.top = y + 'px';
  b.style.right = 'auto';
}

function setZoom(z){
  CMP.zoom = z === 'fit' ? 'fit' : Number(z);
  CMP.tx = 0; CMP.ty = 0;
  [...$('#segZoom').children].forEach(b => b.classList.toggle('on', b.dataset.z === String(z)));
  layoutCompare();
}

/* 逐像素差异图：黑底 + 暖色高亮，顺带算出量化指标 */
async function ensureDiff(it, token){
  if (CMP.diffId === it.id && CMP.diffStats) return;
  if (!it.blob) { CMP.diffStats = null; return; }

  const cmpEl = $('#cmp');
  cmpEl.classList.add('computing');
  await yieldUI();

  const MAXPIX = 4000000;
  const urlA = URL.createObjectURL(it.file);
  const urlB = URL.createObjectURL(it.blob);
  try {
    const [ia, ib] = await Promise.all([loadImgFromUrl(urlA), loadImgFromUrl(urlB)]);
    if (token !== CMP.token) return;

    const W = ia.naturalWidth, H = ia.naturalHeight;
    let w = W, h = H;
    if (W * H > MAXPIX) {
      const k = Math.sqrt(MAXPIX / (W * H));
      w = Math.max(1, Math.round(W * k));
      h = Math.max(1, Math.round(H * k));
    }

    const c1 = document.createElement('canvas');
    c1.width = w; c1.height = h;
    const x1 = c1.getContext('2d', { willReadFrequently: true });
    x1.drawImage(ia, 0, 0, w, h);
    const d1 = x1.getImageData(0, 0, w, h).data;

    const c2 = document.createElement('canvas');
    c2.width = w; c2.height = h;
    const x2 = c2.getContext('2d', { willReadFrequently: true });
    x2.drawImage(ib, 0, 0, w, h);
    const d2 = x2.getImageData(0, 0, w, h).data;

    const out = new ImageData(w, h);
    const od = out.data;
    const n = w * h;
    let sum = 0, max = 0, changed = 0;

    for (let i = 0; i < od.length; i += 4) {
      const dr = Math.abs(d1[i]     - d2[i]);
      const dg = Math.abs(d1[i + 1] - d2[i + 1]);
      const db = Math.abs(d1[i + 2] - d2[i + 2]);
      const da = Math.abs(d1[i + 3] - d2[i + 3]);
      let m = dr > dg ? dr : dg;
      if (db > m) m = db;
      if (da > m) m = da;

      sum += m;
      if (m > max) max = m;
      if (m > 0) changed++;

      const v = Math.min(255, m * 7);
      od[i]     = v;
      od[i + 1] = (v * 0.74) | 0;
      od[i + 2] = (v * 0.32) | 0;
      od[i + 3] = 255;
    }

    const c3 = document.createElement('canvas');
    c3.width = w; c3.height = h;
    c3.getContext('2d').putImageData(out, 0, 0);

    const cv = $('#cmpDiff');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(c3, 0, 0);

    CMP.diffId = it.id;
    CMP.diffStats = {
      avg: sum / n,
      max,
      changedPct: (changed / n) * 100,
      down: W * H > MAXPIX
    };
  } catch (err) {
    CMP.diffStats = null;
  } finally {
    cmpEl.classList.remove('computing');
    URL.revokeObjectURL(urlA);
    URL.revokeObjectURL(urlB);
  }
}

function paintMeta(it){
  if (!it) return;
  const pct = it.blob ? (1 - it.outputSize / it.origSize) * 100 : 0;
  const st = CMP.diffStats;

  const cells = [
    ['文件名', `<div class="v" style="font-family:inherit;font-size:12.5px;word-break:break-all">${escHtml(it.name)}</div>`],
    ['尺寸', `<div class="v">${CMP.iw} × ${CMP.ih}</div>`],
    ['原始', `<div class="v">${fmtSize(it.origSize)}</div>`],
    [outputLabel(it), `<div class="v">${it.blob ? fmtSize(it.outputSize) : '—'}</div>`],
    ['体积变化', `<div class="v ${pct >= 0 ? 'green' : 'red'}">${it.blob ? ((pct >= 0 ? '−' : '+') + Math.abs(pct).toFixed(1) + '%') : '—'}</div>`]
  ];

  if (CMP.mode === 'diff' && st) {
    cells.push(['平均误差', `<div class="v">${st.avg.toFixed(2)}</div>`]);
    cells.push(['最大误差', `<div class="v">${st.max}</div>`]);
    cells.push(['差异像素', `<div class="v">${st.changedPct.toFixed(1)}%</div>`]);
  }

  $('#mMeta').innerHTML = cells.map(([k, v]) => `<div><div class="k">${k}</div>${v}</div>`).join('');
  $('#mMeta').classList.toggle('diff', CMP.mode === 'diff' && !!st);

  const note = $('#mNote');
  if (CMP.mode === 'diff') {
    note.hidden = false;
    note.className = 'note info';
    note.textContent = st
      ? `亮色为两图存在差异的像素，越亮偏差越大${st.down ? '（大图已降采样计算）' : ''}。`
      : '这张图没有可用的优化结果，无法生成差异图。';
  } else if (it.status === 'error') {
    note.hidden = false;
    note.className = 'note';
    note.textContent = '转换失败：' + it.reason + '（将保留原图）';
  } else if (it.decision === 'review') {
    note.hidden=false;note.className='note';note.textContent='此结果待确认，关闭窗口或跳过不会自动接受。'+(it.warning||'');
  } else if (it.decision === 'keep') {
    note.hidden=false;note.className='note';note.textContent=it.reason || '已选择保留原图';
  } else if (pct >= 0) {
    note.hidden = false;
    note.className = 'note ok';
    note.textContent = `体积减少 ${Math.abs(pct).toFixed(1)}%，画质参数 ${it.encodingDescription}。${it.warning||''}切到 200% / 400% 可以看细节损失。`;
  } else {
    note.hidden = false;
    note.className = 'note';
    note.textContent = '转换后体积反而变大，建议保留原图。';
  }

  const isReview = state.compareMode === 'review';
  const canAccept = !!it.blob && it.status !== 'error' && !it.qualityRejected && !state.dirty && !isBusy();
  $('#mAccept').textContent = '使用 ' + outputLabel(it);
  $('#mAccept').hidden = !canAccept;
  $('#mKeep').hidden = !it.blob || state.dirty || isBusy();
  $('#mHint').textContent = it.decision==='review'?'当前：待确认':it.decision==='accept'?'当前：使用 '+outputLabel(it):'当前：保留原图';

  $('#mPrev').disabled = state.reviewPos === 0;
  $('#mNext').disabled = state.reviewPos === state.reviewList.length - 1;
}

function closeReview(){
  CMP.token++;
  $('#modal').hidden = true;
  releaseCmpUrls();
  $('#cmpA').removeAttribute('src');
  $('#cmpB').removeAttribute('src');
  const cv = $('#cmpDiff');
  cv.width = 0; cv.height = 0;
  state.reviewList = [];
  CMP.diffId = null; CMP.diffStats = null;
}

function decide(kind){
  const it = state.items[state.reviewList[state.reviewPos]];
  if (!it || isBusy() || state.dirty) return;
  if (kind === 'accept' && it.blob && !it.qualityRejected) {
    it.decision = 'accept'; it.status = 'done'; it.reason = '';
  }
  if (kind === 'keep') {it.decision='keep';if(it.status==='done')it.reason='已选择保留原图';}
  updateRow(it);
  renderSummary();
  if(state.compareMode!=='review'){paintMeta(it);return;}
  if(state.reviewPos<state.reviewList.length-1){state.reviewPos++;paintCompare();}
  else{closeReview();toast(pendingReviews().length?'仍有图片待确认，请继续审查':'审查完成');}
}

/* ============================================================
   10. 打包下载
   ============================================================ */
async function downloadZip(){
  if (isBusy() || state.dirty || pendingReviews().length) {setMessage('请先完成处理和审查后再导出');return;}
  state.exporting=true;setBusy();
  const btn = $('#btnZip');
  const oldText = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = '打包中…';

  try {
    const files = [];
    for (const entry of planExport(state.items, settings.keepOthers)) {
      files.push({name: entry.name, data: new Uint8Array(await entry.blob.arrayBuffer())});
    }

    if (!files.length) { toast('没有可打包的内容'); return; }

    const zip = makeZip(files);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(zip);
    a.download = `assets-${stamp}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);

    const converted = state.items.filter(it => it.kind === 'image' && it.decision === 'accept' && it.blob).length;
    toast(`已导出 ${files.length} 个文件，其中 ${converted} 张已优化`);
  } catch (err) {
    toast('打包失败：' + err.message);
  } finally {
    state.exporting=false;
    btn.innerHTML = oldText;
    btn.disabled = false;
    renderSummary();
  }
}

/* ============================================================
   11. 设置绑定
   ============================================================ */
function syncQualityUI(){
  const pct = Math.min(100, Math.max(0, settings.quality));
  $('#qInput').value = pct;
  $('#qRange').value = pct;
  $('#qRange').style.setProperty('--fill', pct + '%');
  $('#qualityBox').classList.toggle('off', !settings.lossy);
}

function syncFormatUI(){
  const png = settings.outputFormat === 'png8';
  $('#pngSettings').hidden = !png;
  $('#webpSettings').hidden = png;
  $('#webpEngineSettings').hidden = png;
}
function bindSettings(){
  $('#outputFormat').value = settings.outputFormat;
  $('#pngColors').value = settings.pngColors;
  $('#pngDither').checked = settings.pngDither;
  $('#pngMinQuality').value = settings.pngMinQuality;
  syncFormatUI();
  $('#outputFormat').addEventListener('change', e => {
    settings.outputFormat = e.target.value; saveSettings(); syncFormatUI(); ensureEngine();
  });
  $('#pngColors').addEventListener('change', e => { settings.pngColors = +e.target.value; saveSettings(); });
  $('#pngDither').addEventListener('change', e => { settings.pngDither = e.target.checked; saveSettings(); });
  $('#pngMinQuality').addEventListener('change', e => {
    const n = parseInt(e.target.value, 10);
    settings.pngMinQuality = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 95;
    e.target.value = settings.pngMinQuality; saveSettings();
  });
  $('#encLossy').checked = settings.lossy;
  $('#encLossless').checked = !settings.lossy;
  $('#optPreview').checked = settings.previewBeforeSave;
  $('#optPreferWasm').checked = settings.preferWasm;
  $('#optSkipLarger').checked = settings.skipLarger;
  $('#optSkip9').checked = settings.skipNinePatch;
  $('#optSkipAlpha').checked = settings.skipAlpha;
  $('#optKeepOthers').checked = settings.keepOthers;
  $('#optFlattenAnimation').checked=settings.flattenAnimation;
  syncQualityUI();

  $('#encLossy').addEventListener('change', () => {
    settings.lossy = true; saveSettings(); syncQualityUI(); ensureEngine();
  });
  $('#encLossless').addEventListener('change', () => {
    settings.lossy = false; saveSettings(); syncQualityUI(); ensureEngine();
  });

  $('#qRange').addEventListener('input', (e) => {
    settings.quality = +e.target.value;
    saveSettings();
    syncQualityUI();
  });
  $('#qInput').addEventListener('change', (e) => {
    let v = parseInt(e.target.value, 10);
    if (isNaN(v)) v = 75;
    settings.quality = Math.min(100, Math.max(0, v));
    saveSettings();
    syncQualityUI();
  });

  const bind = (sel, key) => {
    $(sel).addEventListener('change', (e) => {
      settings[key] = e.target.checked;
      saveSettings();
    });
  };
  bind('#optPreview', 'previewBeforeSave');
  bind('#optSkipLarger', 'skipLarger');
  bind('#optSkip9', 'skipNinePatch');
  bind('#optSkipAlpha', 'skipAlpha');
  bind('#optKeepOthers', 'keepOthers');
  bind('#optFlattenAnimation','flattenAnimation');

  $('#optPreferWasm').addEventListener('change', (e) => {
    settings.preferWasm = e.target.checked;
    saveSettings();
    ensureEngine();
  });
}

/* ============================================================
   12. 交互绑定
   ============================================================ */
function bindUI(){
  const drop = $('#drop');

  $('#btnPickFolder').addEventListener('click', (e) => { e.stopPropagation(); $('#inpFolder').click(); });
  $('#btnPickFiles').addEventListener('click', (e) => { e.stopPropagation(); $('#inpFiles').click(); });

  $('#inpFolder').addEventListener('change', (e) => {
    const out = [];
    for (const f of e.target.files) out.push({ file: f, path: f.webkitRelativePath || f.name });
    addSources(out);
    e.target.value = '';
  });
  $('#inpFiles').addEventListener('change', (e) => {
    const out = [];
    for (const f of e.target.files) out.push({ file: f, path: f.name });
    addSources(out);
    e.target.value = '';
  });

  let dragDepth = 0;
  ['dragenter', 'dragover'].forEach(ev => {
    drop.addEventListener(ev, (e) => {
      e.preventDefault(); e.stopPropagation();
      if (ev === 'dragenter') dragDepth++;
      drop.classList.add('hover');
    });
  });
  drop.addEventListener('dragleave', (e) => {
    e.preventDefault(); e.stopPropagation();
    dragDepth--;
    if (dragDepth <= 0) { dragDepth = 0; drop.classList.remove('hover'); }
  });
  drop.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation();
    dragDepth = 0;
    drop.classList.remove('hover');
    // Capture entries while the DataTransfer is live; the queue owns traversal.
    const entries=Array.from(e.dataTransfer.items||[]).map(it=>it.webkitGetAsEntry?.()).filter(Boolean);
    const files=Array.from(e.dataTransfer.files||[]);
    addSources(async signal=>{
      if(!entries.length)return files.map(file=>({file,path:file.name}));
      const out=[];for(const entry of entries)await walkEntry(entry,'',out,signal);return out;
    });
  });

  // 阻止整页拖放打开文件
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());

  $('#btnReprocess').addEventListener('click',reprocessAll);
  $('#btnCancel').addEventListener('click',cancelWork);
  $('#btnKeepPending').addEventListener('click',()=>{
    if(isBusy()||state.dirty)return;
    for(const it of pendingReviews()){it.decision='keep';it.reason='已选择保留原图';}
    closeReview();renderList();renderSummary();
  });
  $('#btnClear').addEventListener('click', () => {
    if (isBusy()) { toast('正在处理，请先取消或等待完成'); return; }
    resetAll();
  });
  $('#btnZip').addEventListener('click', downloadZip);

  $('#btnCompare').addEventListener('click', () => {
    if(isBusy()||state.dirty)return;
    const review=!!pendingReviews().length;
    const idxs = state.items.map((x, i) => x.blob && (!review || x.decision==='review') ? i : -1).filter(i => i >= 0);
    if (!idxs.length) { toast('还没有可对比的转换结果'); return; }
    openCompare(idxs, 0, review?'review':'view');
  });

  // 弹窗
  $('#mClose').addEventListener('click', closeReview);
  $('#modal').addEventListener('click', (e) => { if (e.target === $('#modal')) closeReview(); });
  $('#mPrev').addEventListener('click', () => {
    if (state.reviewPos > 0) { state.reviewPos--; paintCompare(); }
  });
  $('#mNext').addEventListener('click', () => {
    if (state.reviewPos < state.reviewList.length - 1) { state.reviewPos++; paintCompare(); }
  });
  $('#mAccept').addEventListener('click', () => decide('accept'));
  $('#mKeep').addEventListener('click', () => decide('keep'));

  // 对比方式
  $('#segMode').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-m]');
    if (!btn || btn.classList.contains('on')) return;
    CMP.mode = btn.dataset.m;
    [...$('#segMode').children].forEach(x => x.classList.toggle('on', x === btn));
    CMP.tx = 0; CMP.ty = 0;

    if (CMP.mode === 'diff') {
      const it = currentItem();
      if (it) await ensureDiff(it, CMP.token);
    }
    syncModeLayers();
    sizeLayers();
    layoutCompare();
    paintMeta(currentItem());
  });

  // 缩放档位
  $('#segZoom').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-z]');
    if (btn) setZoom(btn.dataset.z);
  });

  // 滚轮缩放
  $('#cmp').addEventListener('wheel', (e) => {
    if ($('#modal').hidden) return;
    e.preventDefault();
    const order = ['fit', 1, 2, 4];
    let i = order.indexOf(CMP.zoom);
    if (i < 0) i = 0;
    i = Math.max(0, Math.min(order.length - 1, i + (e.deltaY < 0 ? 1 : -1)));
    setZoom(order[i]);
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    if ($('#modal').hidden) return;
    if (e.key === 'Escape') { closeReview(); return; }
    if (e.key === 'ArrowLeft') { $('#mPrev').click(); return; }
    if (e.key === 'ArrowRight') { $('#mNext').click(); return; }
    if (e.key === '0') { setZoom('fit'); }
  });

  window.addEventListener('resize', () => {
    if (!$('#modal').hidden) layoutCompare();
  });

  // 对比区：拖拽分割线 / 平移
  const cmp = $('#cmp');
  const view = $('#cmpView');
  let drag = null;

  const setSplitPos = (clientX) => {
    const r = view.getBoundingClientRect();
    const p = (clientX - r.left - CMP.tx) / (CMP.iw * CMP.scale);
    CMP.pos = Math.min(1, Math.max(0, p));
    applyTransform();
  };

  cmp.addEventListener('pointerdown', (e) => {
    if ($('#modal').hidden || e.button !== 0) return;

    const overflowX = CMP.iw * CMP.scale > view.clientWidth + 1;
    let panMode;
    if (CMP.mode === 'split') panMode = overflowX ? !e.shiftKey : e.shiftKey;
    else panMode = true;

    drag = panMode
      ? { type: 'pan', x: e.clientX, y: e.clientY, tx: CMP.tx, ty: CMP.ty }
      : { type: 'split' };

    cmp.setPointerCapture(e.pointerId);
    cmp.classList.add('panning');
    if (drag.type === 'split') setSplitPos(e.clientX);
  });

  cmp.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (drag.type === 'split') {
      setSplitPos(e.clientX);
    } else {
      const cw = cmpContentW() * CMP.scale, ch = CMP.ih * CMP.scale;
      CMP.tx = clampPan(drag.tx + (e.clientX - drag.x), view.clientWidth, cw);
      CMP.ty = clampPan(drag.ty + (e.clientY - drag.y), view.clientHeight, ch);
      applyTransform();
    }
  });

  const endDrag = () => { drag = null; cmp.classList.remove('panning'); };
  cmp.addEventListener('pointerup', endDrag);
  cmp.addEventListener('pointercancel', endDrag);
}

function updateEngineBadge(){
  const badge = $('#engineBadge');
  if (!badge) return;
  if (settings.outputFormat === 'png8') {
    const supported=typeof Worker==='function' && typeof CompressionStream==='function';
    badge.className = supported?'badge ok':'badge bad';
    badge.innerHTML = '<span class="dot"></span><span class="txt">'+(supported?'PNG-8 · image-q':'PNG-8 不可用，请更新浏览器')+'</span>';
    badge.title = '本地 Worker 量化，索引色 PNG，支持透明调色板';
    return;
  }
  const useWasm = willUseWasm();

  if (useWasm && ENC.wasm) {
    badge.className = 'badge ok';
    badge.innerHTML = '<span class="dot"></span><span class="txt">内置 libwebp（WASM）</span>';
    badge.title = '使用内嵌的 libwebp 编码器，压缩率略优于浏览器原生实现';
  } else if (useWasm) {
    badge.className = 'badge ok';
    badge.innerHTML = '<span class="dot"></span><span class="txt">内置 libwebp · 待加载</span>';
    badge.title = '首次转换时会加载内嵌编码器（约 50ms）';
  } else if (ENC.native) {
    badge.className = 'badge ok';
    badge.innerHTML = '<span class="dot"></span><span class="txt">浏览器原生 Canvas</span>';
    badge.title = '使用浏览器自带的 WebP 编码能力';
  } else {
    badge.className = 'badge bad';
    badge.innerHTML = '<span class="dot"></span><span class="txt">无可用 WebP 编码器</span>';
    badge.title = '当前环境既不支持原生 WebP 编码，也无法运行内置编码器';
  }
}

async function ensureEngine(){
  if (willUseWasm() && !ENC.wasm) {
    try { await loadWasmEncoder(); } catch (e) { /* 状态徽章会反映失败 */ }
  }
  updateEngineBadge();
}

/* ============================================================
   13. 启动
   ============================================================ */
(async function init(){
  bindSettings();
  bindUI();

  ENC.native = await detectWebP();

  // 原生不支持 → 立刻把内置引擎准备好，否则用户点转换才发现
  if (!ENC.native) {
    updateEngineBadge();
    try {
      await loadWasmEncoder();
    } catch (err) {
      console.warn('内置编码器加载失败', err);
    }
  }

  updateEngineBadge();

  if (!ENC.native && ENC.wasm) {
    toast('浏览器不支持原生 WebP 编码，已自动启用内置 libwebp 引擎');
  } else if (!ENC.native && !ENC.wasm) {
    toast('当前环境无法进行 WebP 编码，请换用 Chrome / Edge / 新版 Safari');
  }
})();

})();
