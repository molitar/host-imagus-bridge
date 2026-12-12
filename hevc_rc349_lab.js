"use strict";
const $=id=>document.getElementById(id);let worker=null,media=null,source=null,objectUrl=null,aborted=false;
function log(...parts){const t=parts.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' '); console.log('[RC349]',t);$('log').textContent+=t+'\n';$('log').scrollTop=$('log').scrollHeight;}
function status(s){$('status').textContent=s;log(s)}
function boxScan(buffer){const dv=new DataView(buffer),b=[];let n=0;while(n+8<=buffer.byteLength){let len=dv.getUint32(n),type=String.fromCharCode(...new Uint8Array(buffer,n+4,4));let h=8;if(len===1){if(n+16>buffer.byteLength)throw Error('short large box');const x=dv.getBigUint64(n+8);if(x>BigInt(Number.MAX_SAFE_INTEGER))throw Error('large box');len=Number(x);h=16}if(len===0)len=buffer.byteLength-n;if(len<h||n+len>buffer.byteLength)throw Error('invalid box '+type+' @'+n);b.push({type,start:n,end:n+len,bytes:len});n+=len;}if(n!==buffer.byteLength)throw Error('invalid final box');return b;}
function awaitWorker(w,kind,id,timeout=120000){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{w.removeEventListener('message',on);reject(Error('worker timeout: '+kind))},timeout);function on(e){const m=e.data;if(m.type==='error'&&(m.id===id||m.id===-1)||m.type===kind&&(id===undefined||m.id===id)){clearTimeout(timer);w.removeEventListener('message',on);if(m.type==='error')reject(Error(m.message));else resolve(m)}}w.addEventListener('message',on)})}
function waitEvent(obj,event){return new Promise((resolve,reject)=>{obj.addEventListener(event,resolve,{once:true});obj.addEventListener('error',()=>reject(Error('MediaSource error')),{once:true})})}
function append(sb,buf){return new Promise((resolve,reject)=>{if(!buf||!buf.byteLength)return resolve();sb.addEventListener('updateend',resolve,{once:true});sb.addEventListener('error',()=>reject(Error('SourceBuffer error')),{once:true});sb.appendBuffer(buf)})}
function teardown(){aborted=true;if(worker){worker.terminate();worker=null}if(source&&source.readyState==='open')try{source.endOfStream()}catch{}source=null;if(objectUrl){URL.revokeObjectURL(objectUrl);objectUrl=null}$('v').removeAttribute('src');$('v').load()}
$('stop').onclick=()=>{try{window.HibHevcSoft&&HibHevcSoft.stop();}catch(_){}teardown();status('Stopped')};
const legacyStart=async()=>{teardown();aborted=false;window.hibRunNumber=(window.hibRunNumber||0)+1;const runNumber=window.hibRunNumber;const testSource=$('url').value.trim();const selectedTest=$('rc356-sample');const selectedName=selectedTest?.selectedOptions?.[0]?.textContent||'Custom URL';log('======== RC357 TEST RUN '+runNumber+' | '+new Date().toISOString()+' ========');log('Selected catalog entry:',selectedName);log('Source URL:',testSource);log('Output resolution:', $('resolution').selectedOptions[0]?.textContent||$('resolution').value);$('start').disabled=true;let t0=performance.now();let benchmark=[];let totalSourceBytes=0;try{
status('Fetching source...');const res=await fetch($('url').value,{cache:'no-store'});if(!res.ok)throw Error('HTTP '+res.status);const ct=res.headers.get('content-type')||'';if(/(?:text\/html|application\/json)/i.test(ct))throw Error('PLAYER_PAGE_NOT_MEDIA: HTML/JSON returned, use Kodi dropdown → Open player + arm HIB detector');const file=await res.arrayBuffer();totalSourceBytes=file.byteLength;if(aborted)return;const boxes=boxScan(file);log('file bytes',file.byteLength,'MP4 boxes',boxes);const first=boxes.findIndex(b=>b.type==='moof');if(first<0||!boxes.some(b=>b.type==='mvex')&&!new TextDecoder('latin1').decode(file.slice(0,boxes[first].start)).includes('mvex'))throw Error('Source not recognizable as fMP4');const chunks=boxes.filter(b=>b.type==='moof').map((b,i,all)=>file.slice(b.start,all[i+1]?.start??file.byteLength));const init=file.slice(0,boxes[first].start);log('init bytes',init.byteLength,'fragments',chunks.map(a=>a.byteLength));
if(!MediaSource.isTypeSupported('video/mp4; codecs="avc1.640028"'))log('WARN avc1.640028 MSE unsupported');
worker=new Worker(browser.runtime.getURL('hevc_rc349_worker.js'));worker.addEventListener('error',e=>log('WORKER EXCEPTION',e.message));
const outputHeight=Number($('resolution').value); if(![720,1080,1440,2160].includes(outputHeight)) throw Error('Invalid output resolution'); log('RC353 output resolution',outputHeight,'source decoding remains at 3840x2160; 24fps retained');const config={fps:24,outputHeight,wasmUrl:browser.runtime.getURL('hevc_rc349_decoder.js'),wasmBinaryUrl:browser.runtime.getURL('hevc_rc349_decoder.wasm')};
let p=awaitWorker(worker,'ready',undefined,60000);worker.postMessage({type:'init',config});await p;status('WASM decoder initialized');
p=awaitWorker(worker,'initParsed');worker.postMessage({type:'initSegment',data:init},[init]);await p;status('HEVC init parsed; transcoding first fragment');
media=new MediaSource();objectUrl=URL.createObjectURL(media);$('v').src=objectUrl;await waitEvent(media,'sourceopen');let sb=null;let codec=null;
for(let i=0;i<chunks.length;i++){if(aborted)return;p=awaitWorker(worker,'transcoded',i,180000);const part=chunks[i];worker.postMessage({type:'mediaSegment',id:i,data:part},[part]);const result=await p;if(result.perf) benchmark.push({index:i, ...result.perf, outputBytes:result.h264?.byteLength||0});log('fragment',i,'perf',result.perf,'selected output height',outputHeight,'output bytes',result.h264?.byteLength||0,'codec',result.codec||codec);if(!sb){codec=result.codec;if(!codec)throw Error('First result missing output codec');const mime='video/mp4; codecs="'+codec+'"';log('MediaSource codec',mime,MediaSource.isTypeSupported(mime));if(!MediaSource.isTypeSupported(mime))throw Error('Unsupported transcoded codec '+mime);sb=media.addSourceBuffer(mime);sb.mode='segments';if(result.initSegment)await append(sb,result.initSegment);else throw Error('First result missing H.264 initialization segment');}
if(result.h264)await append(sb,result.h264);status('Fragment '+(i+1)+'/'+chunks.length+' transcoded');if(i===0){$('v').play().catch(e=>log('Click Play on video:',e.message))}}
if(!aborted){p=awaitWorker(worker,'flushed',undefined,60000);worker.postMessage({type:'flush'});const flushed=await p;if(flushed.h264)await append(sb,flushed.h264);if(media.readyState==='open')media.endOfStream();const elapsedMs=performance.now()-t0;
const sum=k=>benchmark.reduce((n,b)=>n+(Number(b[k])||0),0);
const frames=sum('frames'),sourceMs=sum('segDurMs'),demuxMs=sum('demuxMs'),decodeMs=sum('decodeMs'),encodeMs=sum('encodeMs');
const computeMs=demuxMs+decodeMs+encodeMs;
const report={RC:'RC357',outputHeight,sourceBytes:totalSourceBytes,fragments:benchmark.length,frames,sourceSeconds:+(sourceMs/1000).toFixed(2),elapsedSeconds:+(elapsedMs/1000).toFixed(2),throughputFps:+(frames/(elapsedMs/1000)).toFixed(2),sourceFps:sourceMs>0?+(frames/(sourceMs/1000)).toFixed(2):null,realTimeFactor:sourceMs>0?+(sourceMs/elapsedMs).toFixed(3):null,demuxSeconds:+(demuxMs/1000).toFixed(2),decodeSeconds:+(decodeMs/1000).toFixed(2),encodeSeconds:+(encodeMs/1000).toFixed(2),otherSeconds:+(Math.max(0,elapsedMs-computeMs)/1000).toFixed(2),outputBytes:sum('outputBytes')};
log('RC357 BENCHMARK SUMMARY',report);
status('Transcode finished in '+(elapsedMs/1000).toFixed(2)+'s. Play video and verify actual frames; benchmark summary above.');}
}catch(e){status('FAILED: '+e.message);console.error('[RC349]',e)}finally{log('======== END TEST RUN '+runNumber+' ========');$('start').disabled=false}};

/* HIB 3.1.47: the Start button now plays the address in the URL line through the same software HEVC path as the HIB player (ordinary / fragmented MP4, MOV, MKV; HTTP Range). Only when that path
 * says the file is a fragmented MP4 does the original fragmented-MP4 benchmark below run, so every address typed here is used. */
$('start').onclick=async()=>{
 const u=$('url').value.trim();let path='';try{path=new URL(u).pathname;}catch(_){status('FAILED: the URL line does not hold a valid address');return;}
 if(!/\.(?:mp4|m4v|mov|mkv)$/i.test(path)||!window.HibHevcSoft){return legacyStart();}
 teardown();window.hibRunNumber=(window.hibRunNumber||0)+1;
 log('======== SOFTWARE HEVC RUN '+window.hibRunNumber+' | '+new Date().toISOString()+' ========');log('Source URL:',u);
 $('start').disabled=true;const t0=performance.now();
 try{
  status('Opening and decoding in software...');
  const r=await HibHevcSoft.start({url:u,video:$('v'),resumeAt:0,trace:(n,d)=>{if(/OPENED|FAILED|END_OF_STREAM/.test(n))log(n,d||{});},onConfirmed:i=>log('HEVC confirmed:',{codec:i.codec,size:i.width+'x'+i.height,seconds:Math.round(i.duration),chunks:i.chunks,audio:i.audio,audioSkipped:i.audioSkipped||null})});
  log('First picture ready after',((performance.now()-t0)/1000).toFixed(2)+'s',{width:r.width,height:r.height,duration:Math.round(r.duration)});
  status('Playing (software HEVC). Seek freely; Stop ends it.');
  try{await $('v').play();}catch(e){
   // Firefox blocks sound that starts without a click (this page can be opened by the URL test): start muted, the video's speaker button un-mutes
   try{$('v').muted=true;await $('v').play();log('Autoplay with sound was blocked by Firefox: playing muted. Use the speaker button on the video for sound.');}catch(e2){log('Click Play on the video:',e2.message);}
  }
 }catch(e){
  const why=String(e&&e.message||e);try{HibHevcSoft.stop();}catch(_){}
  if(/^NOT_HEVC|MP4_NO_VIDEO_SAMPLES/.test(why)&&/\.(?:mp4|m4v|mov)$/i.test(path)&&!/NOT_HEVC \(file could not be read/.test(why)){log('Not an ordinary MP4 with HEVC ('+why+'): trying the fragmented-MP4 benchmark');$('start').disabled=false;return legacyStart();}
  if(/MP4_NO_VIDEO_SAMPLES/.test(why)){$('start').disabled=false;return legacyStart();}
  status('FAILED: '+why);log('FAILED',why);
 }finally{$('start').disabled=false;}
};

// Opened from the Direct URL playback test (or "Play with HIB" fallbacks): ?hibAuto=1&source=<address> fills the URL line and starts the software player.
(async()=>{
 const q=new URLSearchParams(location.search);if(q.get('hibAuto')!=='1')return;
 const raw=q.get('source')||q.get('url');let u;try{u=new URL(raw);}catch{return;}
 if(!/^https?:$/.test(u.protocol))return;
 setTimeout(()=>{$('url').value=u.href;$('start').click();},400);   // after the catalog script has filled its default address
})();
