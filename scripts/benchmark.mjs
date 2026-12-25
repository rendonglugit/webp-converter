import {encodePng8} from '../src/encoders/png-quant.mjs';
import {PNG_MAX_PIXELS} from '../src/core/file-policy.mjs';
const size=Number(process.argv[2]||1024);
if(!Number.isInteger(size)||size<1||size*size>PNG_MAX_PIXELS)throw new Error('Expected a square size between 1 and 2048');
const rgba=new Uint8Array(size*size*4);let seed=1;
for(let p=0;p<rgba.length;p+=4){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  rgba[p]=seed&255;rgba[p+1]=(seed>>>8)&255;rgba[p+2]=(seed>>>16)&255;rgba[p+3]=255;
}
const start=performance.now();
const result=await encodePng8({rgba,width:size,height:size,colors:256,dither:true});
console.log(JSON.stringify({size,pixels:size*size,seconds:+((performance.now()-start)/1000).toFixed(3),quality:+result.quality.toFixed(3),bytes:result.bytes.length,maxRSSMiB:+(process.resourceUsage().maxRSS/1024).toFixed(1)},null,2));
