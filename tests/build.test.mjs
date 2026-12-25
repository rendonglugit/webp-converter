import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

test('standalone output embeds a working worker and valid app script', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const worker = html.match(/<script type="text\/plain" id="pngQuantWorker">([\s\S]*?)<\/script>/)[1];
  const app = html.match(/<script>\n([\s\S]*?)\n<\/script>/)[1];
  new vm.Script(app);
  let response;
  const self = {postMessage(data) { response = data; }};
  vm.runInNewContext(worker, {self, Blob, Response, CompressionStream, setTimeout, Uint8Array, Uint32Array, DataView});
  await self.onmessage({data:{rgba:new Uint8Array([20,30,40,128]),width:1,height:1,colors:64}});
  assert.equal(response.error, undefined);
  assert.equal(response.result.quality, 100);
  assert.equal(response.result.bytes[25], 3);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+stylesheet[^>]+href=/i);
  assert.doesNotMatch(html, /<!-- (APP|libwebpGlue|libwebpWasm) -->/);
});
