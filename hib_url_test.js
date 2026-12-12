"use strict";
/* HIB test-only diagnostic; no changes to the normal scanner, players or discovery pipeline. */
(()=>{
 const $=id=>document.getElementById(id);
 const v=$('video'), events=[], report={test:'HIB direct URL playback',testVersion:'3.1.48'};
 let controller=null,runId=0,started=0,playTimer=null;
 const safeUrl=value=>{try{const u=new URL(value);return u.origin+u.pathname+(u.search?'?[query redacted]':'')+(u.hash?'#[fragment redacted]':'');}catch(_){return '(invalid URL)';}};
 const say=s=>{$('status').textContent=s;};
 const tick=(type,detail={})=>{
   const entry={elapsedMs:Math.round(performance.now()-started),type,...detail};events.push(entry);
   if(events.length>400)events.shift();
   $('timeline').textContent=events.map(e=>JSON.stringify(e)).join('\n');
 };
 const view=()=>{
   $('evidence').textContent=JSON.stringify(report.source||{},null,2);
   $('playback').textContent=JSON.stringify(report.playback||{},null,2);
 };
 const err=e=>String(e&&e.message||e);
 const mediaState=()=>({readyState:v.readyState,networkState:v.networkState,paused:v.paused,currentTime:Number(v.currentTime.toFixed(2)),duration:Number.isFinite(v.duration)?v.duration:null,width:v.videoWidth,height:v.videoHeight,error:v.error?{code:v.error.code,message:v.error.message}:null});
 const ebmlId=(bytes,pos)=>{if(pos>=bytes.length)return null;let first=bytes[pos],n=1,mask=128;while(!(first&mask)&&n<5){n++;mask>>=1;}if(n>4||pos+n>bytes.length)return null;let id=0;for(let i=0;i<n;i++)id=(id*256)+bytes[pos+i];return {value:id,length:n};};
 const ebmlSize=(bytes,pos)=>{if(pos>=bytes.length)return null;let first=bytes[pos],n=1,mask=128;while(!(first&mask)&&n<9){n++;mask>>=1;}if(n>8||pos+n>bytes.length)return null;let value=first&(mask-1);for(let i=1;i<n;i++)value=value*256+bytes[pos+i];const unknown=value===Math.pow(2,7*n)-1;return {value,unknown,length:n};};
 const textAt=(b,s,e)=>new TextDecoder().decode(b.subarray(s,e));
 function parseMatroska(bytes){
   let docType=null;const codecIds=new Set();const tracks=[];const maxDepth=6;
   const containerIds=new Set([0x1A45DFA3,0x18538067,0x1654AE6B,0xAE]);
   const walk=(start,end,depth,current)=>{
     if(depth>maxDepth)return;
     let at=start,loops=0;
     while(at+2<=end&&loops++<18000){
       const id=ebmlId(bytes,at);if(!id)break;
       const len=ebmlSize(bytes,at+id.length);if(!len)break;
       const begin=at+id.length+len.length;
       if(begin>end)break;
       const declaredEnd=len.unknown?end:begin+len.value;
       const finish=Math.min(declaredEnd,end);
       if(finish<begin)break;
       if(id.value===0x4282)docType=textAt(bytes,begin,finish);
       else if(id.value===0x86){const codec=textAt(bytes,begin,finish);codecIds.add(codec);if(current)current.codecId=codec;}
       else if(id.value===0x83&&current){let type=0;for(let j=begin;j<finish;j++)type=type*256+bytes[j];current.trackType=type;}
       else if(containerIds.has(id.value)){
         const track=id.value===0xAE?{}:current;
         walk(begin,finish,depth+1,track);
         if(id.value===0xAE&&Object.keys(track).length)tracks.push(track);
       }
       if(len.unknown)break;
       at=declaredEnd;
     }
   };
   walk(0,bytes.length,0,null);
   return {ebmlSignature:bytes.length>=4&&bytes[0]===0x1a&&bytes[1]===0x45&&bytes[2]===0xdf&&bytes[3]===0xa3,docType,tracks,codecIds:[...codecIds],hevcDetected:codecIds.has('V_MPEGH/ISO/HEVC'),note:'Track enumeration depends on requested bytes containing the Tracks element; absence is not proof of absent HEVC.'};
 }
 const sniff=b=>{const hex=[...b.slice(0,16)].map(n=>n.toString(16).padStart(2,'0')).join(' ');return {firstBytesHex:hex,container:b.length>=4&&b[0]===0x1a&&b[1]===0x45&&b[2]===0xdf&&b[3]===0xa3?'Matroska/WebM EBML':b.length>=8&&textAt(b,4,8)==='ftyp'?'ISO BMFF / MP4':b.length>=7&&textAt(b,0,7)==='#EXTM3U'?'HLS playlist':b.length>=4&&textAt(b,0,4)==='\x1aE\xdf\xa3'?'EBML':'unclassified'};};
 const mimeByName=pathname=>/\.mkv$/i.test(pathname)?'video/x-matroska':/\.webm$/i.test(pathname)?'video/webm':/\.mp4$/i.test(pathname)?'video/mp4':/\.m3u8$/i.test(pathname)?'application/vnd.apple.mpegurl':'unknown';
 const videoEvents=['loadstart','durationchange','loadedmetadata','loadeddata','canplay','canplaythrough','playing','play','pause','waiting','stalled','suspend','progress','seeking','seeked','timeupdate','error','emptied','abort'];
 for(const name of videoEvents)v.addEventListener(name,()=>{
   if(!started)return;
   if(name==='timeupdate'&&events.some(x=>x.type==='video.timeupdate'&&performance.now()-started-x.elapsedMs<2000))return;
   tick('video.'+name,{state:mediaState()});report.playback={...report.playback,...mediaState(),lastEvent:name};view();
   if(name==='playing')say('PLAYING — native playback started; inspect time progression to confirm video frames.');
   if(name==='error')say('NATIVE PLAYBACK FAILED — check video error and codec/container evidence.');
 });
 const timeout=(ms,signal)=>new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('Playback attempt timed out')),ms);signal?.addEventListener('abort',()=>{clearTimeout(t);reject(Error('Stopped'))},{once:true});});
 async function start(){
   const raw=$('url').value.trim();let u;
   try{u=new URL(raw);if(!/^https?:$/.test(u.protocol))throw Error('Only HTTP(S) URLs are supported');}catch(e){say('Invalid media URL: '+err(e));return;}
   if(controller)controller.abort();controller=new AbortController();const signal=controller.signal;
   runId++;const id=runId;started=performance.now();events.length=0;
   const sanitized=safeUrl(u.href);Object.assign(report,{timestamp:new Date().toISOString(),url:sanitized,source:{url:sanitized,extensionHint:mimeByName(u.pathname)},playback:{status:'pending'},capabilities:{hvc1:v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"'),hev1:v.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"'),matroska:v.canPlayType('video/x-matroska'),webm:v.canPlayType('video/webm')}});
   tick('test.start',{url:sanitized});view();say('Checking source headers and container bytes...');
   v.pause();v.removeAttribute('src');v.load();
   const fetchController=new AbortController();
   const abortFetch=()=>fetchController.abort();
   signal.addEventListener('abort',abortFetch,{once:true});
   const fetchLimit=setTimeout(()=>fetchController.abort(),10000);
   try{
     const r=await fetch(u.href,{method:'GET',headers:{Range:'bytes=0-1048575'},cache:'no-store',signal:fetchController.signal});
     if(id!==runId)return;
     report.source.http={status:r.status,statusText:r.statusText,contentType:r.headers.get('content-type'),contentLength:r.headers.get('content-length'),contentRange:r.headers.get('content-range'),acceptRanges:r.headers.get('accept-ranges'),corsReadable:true};
     tick('http.response',report.source.http);
     if(!r.ok)throw Error('HTTP '+r.status+' — source request rejected');
     const reader=r.body?.getReader();let chunks=[],total=0;const limit=1048576;
     if(reader){
       while(total<limit){const {value,done}=await reader.read();if(done)break;chunks.push(value);total+=value.length;}
       try{await reader.cancel();}catch(_){}
     }else{const b=new Uint8Array(await r.arrayBuffer());chunks=[b.subarray(0,limit)];total=chunks[0].length;}
     const bytes=new Uint8Array(Math.min(total,limit));let k=0;for(const c of chunks){const part=c.subarray(0,Math.min(c.length,bytes.length-k));bytes.set(part,k);k+=part.length;if(k>=bytes.length)break;}
     report.source.bytesRead=bytes.length;report.source.signature=sniff(bytes);
     if(report.source.signature.container==='Matroska/WebM EBML')report.source.matroska=parseMatroska(bytes);
     if(report.source.signature.container==='ISO BMFF / MP4')report.source.mp4CodecMarkers={hvc1:textAt(bytes,0,Math.min(bytes.length,1048576)).includes('hvc1'),hev1:textAt(bytes,0,Math.min(bytes.length,1048576)).includes('hev1'),note:'Marker search is an indicator, not a complete MP4 track parser.'};
     tick('container.inspection',{bytesRead:bytes.length,container:report.source.signature.container,codecIds:report.source.matroska?.codecIds||[]});
   }catch(e){
     report.source.acquisitionError=err(e);report.source.http??={corsReadable:false};
     tick('http.error',{message:err(e)});
     // Native player may still work even when extension-page fetch cannot read the response.
   }
   clearTimeout(fetchLimit);signal.removeEventListener('abort',abortFetch);
   if(signal.aborted||id!==runId)return;
   say('Testing native browser playback...');view();
   v.src=u.href;v.load();
   try{
     const promise=v.play();
     await Promise.race([promise,timeout(12000,signal)]);
     if(id!==runId)return;
     report.playback.status='play-started';tick('play.resolved',{state:mediaState()});
     await Promise.race([new Promise(res=>setTimeout(res,2500)),timeout(3500,signal)]);
     report.playback={...report.playback,...mediaState()};
     report.playback.status=v.readyState>=2&&v.currentTime>0?'playback-verified-time-advanced':'play-started-not-yet-verified';
     tick('play.verification',{status:report.playback.status,state:mediaState()});
     say(report.playback.status==='playback-verified-time-advanced'?'PLAYBACK VERIFIED — media time advanced.':'Playback started; time progression not yet confirmed.');
   }catch(e){
     if(id!==runId)return;
     report.playback={...report.playback,...mediaState(),status:'native-playback-failed',exception:err(e)};
     tick('play.failed',{message:err(e),state:mediaState()});
     say('NATIVE PLAYBACK FAILED — URL may still be a valid media source. Copy the diagnostic report.');
   }
   view();
 }
 $('run').onclick=()=>start().catch(e=>{say('TEST ERROR: '+err(e));tick('test.error',{message:err(e)});});
 $('stop').onclick=()=>{runId++;if(controller)controller.abort();v.pause();v.removeAttribute('src');v.load();tick('test.stopped');say('Stopped.');};
 $('copy').onclick=async()=>{try{await navigator.clipboard.writeText(JSON.stringify({...report,timeline:events},null,2));say('Diagnostic JSON copied.');}catch(e){say('Copy failed: '+err(e));}};
 $('download').onclick=()=>{const blob=new Blob([JSON.stringify({...report,timeline:events},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='HIB-URL-test-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),15000);};
 $('clear').onclick=()=>{runId++;if(controller)controller.abort();v.pause();v.removeAttribute('src');v.load();events.length=0;for(const key of Object.keys(report))if(key!=='test'&&key!=='testVersion')delete report[key];started=0;$('timeline').textContent='Not tested.';view();say('Ready.');};
 $('wasm').onclick=()=>{
   let url;try{url=new URL($('url').value.trim());if(!/^https?:$/.test(url.protocol))throw Error('Only HTTP(S) media URLs are supported');}
   catch(e){say('Cannot open WASM lab: '+err(e));return;}
   const lab=new URL(browser.runtime.getURL('hevc_rc349_lab.html'));
   lab.searchParams.set('source',url.href);lab.searchParams.set('hibAuto','1');
   browser.tabs.create({url:lab.href}).catch(e=>say('Cannot open WASM lab: '+err(e)));
 };
 const params=new URLSearchParams(location.search);if(params.has('url'))$('url').value=params.get('url');
})();