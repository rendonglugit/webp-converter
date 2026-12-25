import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
class Element {
  constructor(){this.hidden=false;this.disabled=false;this.children=[];this.dataset={};this.events={};this.style={setProperty(){}};this.classList={add(){},remove(){},toggle(){}};this.clientWidth=800;this.clientHeight=400;this.naturalWidth=1;this.naturalHeight=1;}
  addEventListener(type,fn){(this.events[type]??=[]).push(fn);}
  async dispatch(type,props={}){for(const fn of this.events[type]??[])await fn({target:this,...props});}
  removeAttribute(name){delete this[name];}
  getAttribute(name){return this[name];}
  setAttribute(name,value){this[name]=value;if(name==='src')queueMicrotask(()=>this.onload?.());}
  querySelector(){return new Element();}
  appendChild(){}
  getContext(){return {drawImage(){},getImageData:()=>({data:new Uint8ClampedArray([20,30,40,255])}),putImageData(){}};}
  toDataURL(){return 'data:image/png;base64,';}
  click(){return this.dispatch('click');}
}
export async function appHarness(){
  const html=await readFile(new URL('../../index.html',import.meta.url),'utf8');
  let app=html.match(/<script>\n([\s\S]*?)\n<\/script>/)[1];
  app=app.replace('(async function init(){','(async function init(){ return;');
  const hook=`globalThis.testApp={state,settings,ENC,CMP,addSources,convertAll,convertOne,cancelWork,reprocessAll,resetAll,downloadZip,bindSettings,bindUI,paintMeta,decide,closeReview,pendingReviews,markResultsDirty,settingsKey,isBusy,
    setDecode(fn){decodeImage=fn;},setEncode(fn){encodeToWebp=fn;},setPngEncode(fn){encodeToPng8=fn;},setReadZip(fn){readZip=fn;},
    stubUI(){renderList=()=>{};updateRow=()=>{};}};`;
  const end=app.lastIndexOf('})();');app=app.slice(0,end)+hook+app.slice(end);
  const elements=new Map(), downloads=[];
  const element=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
  const context={Blob,File,URL,TextDecoder,TextEncoder,AbortController,DOMException,CompressionStream,DecompressionStream,Response,Uint8Array,Uint32Array,Float32Array,Uint8ClampedArray,DataView,performance,console,queueMicrotask,
    setTimeout:(fn,delay)=>setTimeout(fn,delay===2600?0:delay),clearTimeout,
    createImageBitmap:async()=>({width:1,height:1,close(){}}),
    localStorage:{getItem(){return null;},setItem(){}},
    document:{querySelector:element,querySelectorAll:()=>[],addEventListener(){},createElement(tag){const e=new Element();if(tag==='a')e.click=()=>downloads.push({href:e.href,name:e.download});return e;}}
  };
  context.window=context;context.addEventListener=()=>{};
  vm.runInNewContext(app,context);
  const api=context.testApp;
  api.stubUI();api.ENC.native=true;
  api.setEncode(async()=>new Blob(['converted'],{type:'image/webp'}));
  return {...api,element,downloads,context};
}
export const source=(name='a.png',path=name)=>({file:new File(['source-image-original-bytes'],name),path});
export const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
export const tick=()=>new Promise(r=>setTimeout(r,0));
