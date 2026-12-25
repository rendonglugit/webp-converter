/* ------------------------------------------------------------
   4b. 内置 libwebp 编码器（Emscripten WASM，按需加载）
   —— 浏览器原生不支持 WebP 编码、或选择无损编码时启用
   ------------------------------------------------------------ */
const ENC = { native: false, wasm: null };
let wasmLoading = null;

// 参数取自 libwebp 的 WebPConfig 结构体
const LIBWEBP_DEFAULTS = {
  quality: 75, target_size: 0, target_PSNR: 0, method: 4, sns_strength: 50,
  filter_strength: 60, filter_sharpness: 0, filter_type: 1, partitions: 0,
  segments: 4, pass: 1, show_compressed: 0, preprocessing: 0, autofilter: 0,
  partition_limit: 0, alpha_compression: 1, alpha_filtering: 1, alpha_quality: 100,
  lossless: 0, exact: 0, image_hint: 0, emulate_jpeg_size: 0, thread_level: 0,
  low_memory: 0, near_lossless: 100, use_delta_palette: 0, use_sharp_yuv: 0
};

function willUseWasm(){
  if (settings.outputFormat === 'png8') return false;
  if (!settings.lossy) return true;   // 真无损只能走 libwebp
  if (settings.preferWasm) return true;
  return !ENC.native;                 // 原生不支持时的兜底
}

function loadWasmEncoder(){
  if (wasmLoading) return wasmLoading;

  wasmLoading = (async () => {
    if (typeof WebAssembly === 'undefined') throw new Error('浏览器不支持 WebAssembly');

    const glueEl = document.getElementById('libwebpGlue');
    const wasmEl = document.getElementById('libwebpWasm');
    if (!glueEl || !wasmEl) throw new Error('内置编码器数据缺失');

    // 1) 执行 Emscripten glue，得到模块工厂
    if (typeof window.__webpEncFactory !== 'function') {
      new Function(glueEl.textContent)();
    }
    const factory = window.__webpEncFactory;
    if (typeof factory !== 'function') throw new Error('内置编码器初始化失败');

    // 2) 解码内嵌的 wasm 字节
    const b64 = wasmEl.textContent.replace(/\s+/g, '');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
      throw new Error('内置编码器数据损坏');
    }

    // 3) 编译并手动实例化（避免任何网络请求）
    const mod = await WebAssembly.compile(bytes);
    const inst = await factory({
      noInitialRun: true,
      instantiateWasm(imports, callback){
        const i = new WebAssembly.Instance(mod, imports);
        callback(i);
        return i.exports;
      }
    });
    if (!inst || typeof inst.encode !== 'function') throw new Error('内置编码器加载失败');

    ENC.wasm = inst;
    return inst;
  })();

  // 失败后允许重试
  wasmLoading = wasmLoading.catch(err => { wasmLoading = null; throw err; });
  return wasmLoading;
}

/* 统一编码入口：返回 WebP Blob */
async function encodeToWebp(canvas, ctx, w, h, rgba){
  if (willUseWasm()) {
    const enc = await loadWasmEncoder();
    if (!rgba) rgba = ctx.getImageData(0, 0, w, h).data;

    const opts = Object.assign({}, LIBWEBP_DEFAULTS, {
      lossless: settings.lossy ? 0 : 1,
      quality: settings.lossy ? Math.min(100, Math.max(0, settings.quality)) : 100
    });

    const out = enc.encode(rgba, w, h, opts);
    if (!out || !out.length) throw new Error('libwebp 编码失败');
    return new Blob([out], { type: 'image/webp' });
  }

  const blob = await new Promise(res => canvas.toBlob(res, 'image/webp', settings.quality / 100));
  if (!blob) throw new Error('WebP 编码失败');
  if (blob.type !== 'image/webp') throw new Error('浏览器不支持 WebP 编码');
  return blob;
}
