import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectImage,normalizeAssetPath} from '../src/core/file-policy.mjs';
const text=s=>new TextEncoder().encode(s);
function chunk(type,payload){const bytes=new Uint8Array(payload.length+12),view=new DataView(bytes.buffer);view.setUint32(0,payload.length);bytes.set(text(type),4);bytes.set(payload,8);return bytes;}
function png(animated){const header=new Uint8Array(13),dv=new DataView(header.buffer);dv.setUint32(0,5000);dv.setUint32(4,3000);header[8]=8;header[9]=6;return new Blob([new Uint8Array([137,80,78,71,13,10,26,10]),chunk('IHDR',header),...(animated?[chunk('acTL',new Uint8Array(8))]:[]),chunk('IDAT',new Uint8Array())]);}

test('PNG header inspection reports dimensions and detects APNG before decoding',async()=>{
  assert.deepEqual(await inspectImage(png(false)),{width:5000,height:3000,animated:false});
  assert.equal((await inspectImage(png(true))).animated,true);
});

test('GIF and WebP animation containers are detected',async()=>{
  assert.equal((await inspectImage(new Blob([text('GIF89a')]))).animated,true);
  for(const animated of [false,true]){
    const bytes=new Uint8Array(30);bytes.set(text('RIFF'));new DataView(bytes.buffer).setUint32(4,22,true);bytes.set(text('WEBPVP8X'),8);new DataView(bytes.buffer).setUint32(16,10,true);bytes[20]=animated?2:0;
    assert.equal((await inspectImage(new Blob([bytes]))).animated,animated);
  }
});

test('image inspection is cancellable and fails on truncated chunks',async()=>{
  const controller=new AbortController();controller.abort();await assert.rejects(inspectImage(png(true),controller.signal),{name:'AbortError'});
  const valid=png(false);await assert.rejects(inspectImage(valid.slice(0,valid.size-1)),/不完整/);
});

test('resource paths are normalized without permitting traversal',()=>{
  assert.equal(normalizeAssetPath('./assets\\图标.png'),'assets/图标.png');
  for(const path of ['', '../a','a/../b','/a','a//b','a/./b','C:\\a','a\0b'])assert.throws(()=>normalizeAssetPath(path));
});
