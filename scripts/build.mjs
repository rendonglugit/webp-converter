import { readFile, writeFile, mkdir } from 'node:fs/promises';
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const plain = code => code.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const iq = (await read('vendor/image-q/image-q.mjs')).replace(/^\/\/# sourceMappingURL=.*$/gm, '').replace(/export \{[\s\S]*?\};/, 'const iq = {buildPaletteSync, applyPaletteSync, utils: utils_exports, palette: palette_exports, distance: distance_exports};');
const policy = plain(await read('src/core/file-policy.mjs'));
const zip = plain(await read('src/core/zip.mjs'));
const worker = policy + '\n' + iq + '\n' + plain(await read('src/core/quality-analysis.mjs')) + '\n' + plain(await read('src/encoders/png-quant.mjs')) + `
self.onmessage = async ({data}) => {
  try {
    const result = await encodePng8(data);
    self.postMessage({result}, [result.bytes.buffer]);
  } catch (error) { self.postMessage({error: error.message}); }
};`;
let html = await read('src/template.html');
const script = (code, attrs = '') => '<script' + attrs + '>\n' + code.replace(/<\/script/gi, '<\\/script') + '\n</script>';
for (const [id, file] of [['libwebpGlue', 'webp-glue.js'], ['libwebpWasm', 'webp.wasm.base64']]) {
  const code = await read('src/encoders/' + file);
  html = html.replace('<!-- ' + id + ' -->', () => script(code, ' type="text/plain" id="' + id + '"'));
}
const webp = await read('src/encoders/webp.js');
const app = policy + '\n' + plain(await read('src/core/export-plan.mjs')) + '\n' + (await read('src/app.js')).replace('/* WEBP_ENCODER */', () => webp).replace('/* ZIP_MODULE */', () => zip);
html = html.replace('<!-- APP -->', () => script(worker, ' type="text/plain" id="pngQuantWorker"') + '\n' + script(app));
await mkdir(new URL('../dist/', import.meta.url), {recursive: true});
await Promise.all(['index.html', 'dist/index.html'].map(path => writeFile(new URL('../' + path, import.meta.url), html)));
console.log('Built index.html and dist/index.html (' + Buffer.byteLength(html) + ' bytes)');
