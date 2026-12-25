import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {readZip,makeZip,crc32,ZIP_LIMITS} from '../src/core/zip.mjs';
const utf8=new TextEncoder();
async function archive(){return new Uint8Array(await makeZip([{name:'资源/a.txt',data:utf8.encode('original')},{name:'b.txt',data:utf8.encode('second')}]).arrayBuffer());}
function positions(bytes){const dv=new DataView(bytes.buffer),cd=[];for(let i=0;i<bytes.length-4;i++)if(dv.getUint32(i,true)===0x02014b50)cd.push(i);return {dv,cd,eocd:bytes.length-22};}

test('ZIP round trip retains UTF-8 paths and exact bytes',async()=>{
  const entries=await readZip(new Blob([await archive()]));
  assert.deepEqual(entries.map(e=>[e.name,new TextDecoder().decode(e.data)]),[['资源/a.txt','original'],['b.txt','second']]);
});
for(const [name,mutate] of [
  ['unsupported compression', (b,{dv,cd})=>dv.setUint16(cd[1]+10,12,true)],
  ['broken central entry',(b,{cd})=>b[cd[1]]=0],
  ['truncated payload',(b,{dv,cd})=>dv.setUint32(cd[0]+20,100000,true)],
  ['CRC corruption',(b,{dv})=>b[30+dv.getUint16(26,true)]^=1],
  ['encrypted flag',(b,{dv,cd})=>dv.setUint16(cd[0]+8,0x801,true)],
  ['local name mismatch',(b)=>b[30]^=1],
  ['local method mismatch',(b,{dv})=>dv.setUint16(8,8,true)],
  ['declared huge size',(b,{dv,cd})=>dv.setUint32(cd[0]+24,ZIP_LIMITS.entryBytes+1,true)],
  ['multi volume',(b,{dv,eocd})=>dv.setUint16(eocd+4,1,true)],
  ['ZIP64 sentinel',(b,{dv,eocd})=>dv.setUint16(eocd+10,65535,true)],
  ['central directory size mismatch',(b,{dv,eocd})=>dv.setUint32(eocd+12,3,true)]
])test(`ZIP rejects entire archive: ${name}`,async()=>{
  const bytes=await archive();mutate(bytes,positions(bytes));await assert.rejects(readZip(new Blob([bytes])));
});

test('ZIP supports bounded deflate with descriptors and verifies the decompressed CRC',async()=>{
  const data=utf8.encode('compressed content '.repeat(100)),raw=new Uint8Array(deflateRawSync(data)),name=utf8.encode('a.txt');
  const local=new Uint8Array(30+name.length),lv=new DataView(local.buffer);lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,8,true);lv.setUint16(8,8,true);lv.setUint16(26,name.length,true);local.set(name,30);
  const desc=new Uint8Array(16),dd=new DataView(desc.buffer);dd.setUint32(0,0x08074b50,true);dd.setUint32(4,crc32(data),true);dd.setUint32(8,raw.length,true);dd.setUint32(12,data.length,true);
  const central=new Uint8Array(46+name.length),cv=new DataView(central.buffer);cv.setUint32(0,0x02014b50,true);cv.setUint16(8,8,true);cv.setUint16(10,8,true);cv.setUint32(16,crc32(data),true);cv.setUint32(20,raw.length,true);cv.setUint32(24,data.length,true);cv.setUint16(28,name.length,true);central.set(name,46);
  const end=new Uint8Array(22),ev=new DataView(end.buffer);ev.setUint32(0,0x06054b50,true);ev.setUint16(8,1,true);ev.setUint16(10,1,true);ev.setUint32(12,central.length,true);ev.setUint32(16,local.length+raw.length+desc.length,true);
  const file=new Blob([local,raw,desc,central,end]);assert.deepEqual((await readZip(file))[0].data,data);
  cv.setUint32(24,1,true);await assert.rejects(readZip(new Blob([local,raw,desc,central,end])),/解压大小/);
});

test('ZIP rejects duplicate and unsafe paths on write and read',async()=>{
  for(const path of ['../a.txt','/a.txt','C:/a.txt','a//b.txt','a/./b.txt'])assert.throws(()=>makeZip([{name:path,data:utf8.encode('a')}]));
  assert.throws(()=>makeZip([{name:'a',data:new Uint8Array()},{name:'a',data:new Uint8Array()}]),/重复/);
  const bytes=new Uint8Array(await makeZip([{name:'safe.txt',data:utf8.encode('a')}]).arrayBuffer());const {cd}=positions(bytes);
  bytes.set(utf8.encode('../a.txt'),30);bytes.set(utf8.encode('../a.txt'),cd[0]+46);
  await assert.rejects(readZip(new Blob([bytes])),/上级目录/);
});

test('ZIP limits and cancellation fail explicitly',async()=>{
  const controller=new AbortController();controller.abort();await assert.rejects(readZip(new Blob([await archive()]),controller.signal),{name:'AbortError'});
  await assert.rejects(readZip({size:ZIP_LIMITS.archiveBytes+1}),/128 MiB/);
  assert.throws(()=>makeZip(Array.from({length:65535},()=>({name:'a',data:new Uint8Array()}))),/数量/);
});
