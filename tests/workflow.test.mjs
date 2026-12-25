import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appHarness,source,deferred,tick} from './helpers/app-harness.mjs';
import {planExport} from '../src/core/export-plan.mjs';

test('concurrent ZIP imports are serialized through conversion and leave no waiting items',async()=>{
  const app=await appHarness(),gate=deferred(),calls=[];app.settings.skipLarger=false;
  app.setReadZip(async file=>{calls.push(file.name);if(file.name==='first.zip')await gate.promise;return [{name:file.name+'.png',data:new Uint8Array([1])}];});
  const first=app.addSources([source('first.zip')]),second=app.addSources([source('second.zip')]);
  await tick();assert.deepEqual(calls,['first.zip']);assert.equal(app.isBusy(),true);
  gate.resolve();await Promise.all([first,second]);
  assert.deepEqual(calls,['first.zip','second.zip']);
  assert.ok(app.state.items.every(it=>it.status==='done'));
  assert.equal(app.isBusy(),false);assert.equal(app.state.items.length,2);
});

test('failed ZIP rejects entire mixed import without removing existing items',async()=>{
  const app=await appHarness();await app.addSources([source('existing.png')]);
  app.setReadZip(async()=>{throw new Error('CRC mismatch');});
  await app.addSources([source('new.png'),source('broken.zip')]);
  assert.deepEqual(Array.from(app.state.items,it=>it.name),['existing.png']);
  assert.match(app.state.message,/CRC mismatch/);assert.equal(app.isBusy(),false);
  assert.match(app.element('#barLabel').textContent,/导入失败/);
});

test('duplicate import paths produce a visible error and no partial append',async()=>{
  const app=await appHarness();await app.addSources([source()]);
  await app.addSources([source('new.png'),source()]);
  assert.equal(app.state.items.length,1);assert.match(app.state.message,/路径重复/);
});

test('cancel during directory traversal invalidates queued imports and adds no files',async()=>{
  const app=await appHarness(),gate=deferred();
  const first=app.addSources(async()=>{await gate.promise;return [source()];});
  const second=app.addSources([source('b.png')]);await tick();app.cancelWork();gate.resolve();
  await Promise.all([first,second]);assert.equal(app.state.items.length,0);assert.equal(app.isBusy(),false);
});

test('review closure does not approve a result; normal preview can keep and accept it',async()=>{
  const app=await appHarness();app.settings.previewBeforeSave=true;await app.addSources([source()]);
  const it=app.state.items[0];assert.equal(it.decision,'review');app.closeReview();
  assert.equal(app.element('#btnZip').disabled,true);
  assert.throws(()=>planExport(app.state.items),/待确认/);
  app.state.reviewList=[0];app.state.reviewPos=0;app.state.compareMode='view';app.paintMeta(it);
  assert.equal(app.element('#mKeep').hidden,false);assert.equal(app.element('#mAccept').hidden,false);
  app.decide('keep');assert.equal(planExport(app.state.items)[0].blob,it.file);
  app.decide('accept');assert.equal(planExport(app.state.items)[0].blob,it.blob);
});

test('direct export cannot bypass pending review or changed settings',async()=>{
  const app=await appHarness();app.settings.previewBeforeSave=true;await app.addSources([source()]);
  await app.downloadZip();assert.equal(app.downloads.length,0);
  app.state.items[0].decision='accept';app.bindSettings();
  app.element('#outputFormat').value='png8';await app.element('#outputFormat').dispatch('change');
  assert.equal(app.state.dirty,true);await app.downloadZip();assert.equal(app.downloads.length,0);
  assert.equal(app.element('#btnZip').disabled,true);
});

test('quality threshold changes invalidate old candidates, and reprocess applies new threshold',async()=>{
  const app=await appHarness();app.settings.outputFormat='png8';app.settings.skipLarger=false;
  app.setPngEncode(async()=>({bytes:new Uint8Array([1]),quality:96,colors:64}));
  await app.addSources([source()]);assert.equal(app.state.items[0].decision,'accept');app.bindSettings();
  app.element('#pngMinQuality').value='99';await app.element('#pngMinQuality').dispatch('change');
  assert.equal(app.state.dirty,true);await app.reprocessAll();
  const it=app.state.items[0];assert.equal(app.state.dirty,false);assert.equal(it.qualityRejected,true);assert.equal(it.decision,'keep');
  assert.equal(planExport(app.state.items)[0].blob,it.file);
  app.state.reviewList=[0];app.state.reviewPos=0;app.state.compareMode='view';app.decide('accept');
  assert.equal(it.decision,'keep');
});

test('cancel conversion preserves completed work and originals for all unfinished images',async()=>{
  const app=await appHarness(),gate=deferred();let calls=0;
  app.setDecode(async(file,signal)=>{if(++calls===1)await gate.promise;if(signal.aborted)throw new DOMException('cancel','AbortError');return {width:1,height:1,close(){}};});
  const task=app.addSources([source(),source('b.png')]);await tick();app.cancelWork();gate.resolve();await task;
  assert.ok(app.state.items.every(it=>it.decision==='keep'&&it.status==='skipped'));
  assert.ok(app.state.items.every(it=>!it.blob));assert.equal(app.isBusy(),false);
  assert.ok(planExport(app.state.items).every((entry,i)=>entry.blob===app.state.items[i].file));
});

test('GIF is preserved by default; explicit static conversion is clearly labeled',async()=>{
  const app=await appHarness();const input={file:new File(['GIF89a123456'],'a.gif'),path:'a.gif'};
  await app.addSources([input]);assert.equal(app.state.items[0].decision,'keep');assert.equal(app.state.items[0].blob,null);
  app.settings.flattenAnimation=true;app.markResultsDirty();await app.reprocessAll();
  const it=app.state.items[0];assert.equal(it.decision,'accept');assert.match(it.warning,/静态首帧/);
  app.paintMeta(it);assert.doesNotMatch(app.element('#mNote').textContent,/将保留原图/);
  assert.match(app.element('#mNote').textContent,/静态首帧/);
});

test('all pending reviews can be kept without accepting conversions',async()=>{
  const app=await appHarness();app.bindUI();app.settings.previewBeforeSave=true;
  await app.addSources([source(),source('b.png')]);app.closeReview();await app.element('#btnKeepPending').click();
  assert.ok(app.state.items.every(it=>it.decision==='keep'));
  assert.equal(app.element('#btnZip').disabled,false);
});

test('cancel immediately terminates an active PNG worker and clears the workspace lock',async()=>{
  const app=await appHarness(),started=deferred(),workers=[];app.settings.outputFormat='png8';
  app.context.Worker=class {constructor(){workers.push(this);}postMessage(){started.resolve();}terminate(){this.terminated=true;}};
  const task=app.addSources([source()]);await started.promise;app.cancelWork();await task;
  assert.equal(workers.length,1);assert.equal(workers[0].terminated,true);assert.equal(app.isBusy(),false);
  assert.equal(app.state.items[0].decision,'keep');
});

test('failed worker postMessage releases worker, timeout and UI lock',async()=>{
  const app=await appHarness(),workers=[];app.settings.outputFormat='png8';
  app.context.Worker=class{constructor(){workers.push(this);}postMessage(){throw new Error('cannot transfer');}terminate(){this.terminated=true;}};
  await app.addSources([source()]);assert.equal(app.isBusy(),false);assert.equal(workers[0].terminated,true);
  assert.equal(app.state.items[0].decision,'keep');assert.match(app.state.items[0].reason,/cannot transfer/);
});

test('empty ZIP cannot reset dirty results or silently reprocess existing images',async()=>{
  const app=await appHarness();await app.addSources([source()]);const blob=app.state.items[0].blob;
  app.settings.outputFormat='png8';app.markResultsDirty();app.setReadZip(async()=>[]);
  await app.addSources([source('empty.zip')]);assert.equal(app.state.dirty,true);assert.equal(app.state.items[0].blob,blob);
});

test('changing settings back to their processed values restores valid results',async()=>{
  const app=await appHarness();await app.addSources([source()]);const old=app.settings.quality;
  app.settings.quality=10;app.markResultsDirty();assert.equal(app.state.dirty,true);
  app.settings.quality=old;app.markResultsDirty();assert.equal(app.state.dirty,false);assert.equal(app.element('#btnZip').disabled,false);
});

test('oversized PNG is rejected before allocating a decoded bitmap',async()=>{
  const app=await appHarness();app.settings.outputFormat='png8';let decoded=false;app.setDecode(async()=>{decoded=true;});
  const bytes=new Uint8Array(45),dv=new DataView(bytes.buffer);bytes.set([137,80,78,71,13,10,26,10]);dv.setUint32(8,13);bytes.set(new TextEncoder().encode('IHDR'),12);dv.setUint32(16,5000);dv.setUint32(20,5000);bytes.set(new TextEncoder().encode('IDAT'),37);
  await app.addSources([{file:new File([bytes],'large.png'),path:'large.png'}]);
  assert.equal(decoded,false);assert.equal(app.state.items[0].decision,'keep');assert.match(app.state.items[0].reason,/419/);
});

test('only excluded non-image files leave ZIP download disabled',async()=>{
  const app=await appHarness();app.settings.keepOthers=false;await app.addSources([source('info.txt')]);
  assert.equal(app.element('#btnZip').disabled,true);
});
