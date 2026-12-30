/* HIB 3.1.51: software HEVC playback for the HIB player (used only when Firefox itself cannot decode an HEVC .mp4 / .mov / .mkv).
 * The worker (hevc_soft_worker.js) reads the file with HTTP Range requests, cuts it into key-frame aligned fragments, decodes the HEVC in WebAssembly and re-encodes it as H.264 (WebCodecs).
 * This page side feeds the result to a MediaSource that the player's <video> plays, keeps about 40 s ahead of the playhead and restarts the work at the right fragment after a seek. AAC audio is
 * passed through inside the video fragments; AC-3 / E-AC-3 audio goes through hevc_audio.js into a second SourceBuffer (Opus).
 * API: HibHevcSoft.start({url,video,resumeAt,trace,onConfirmed}) -> Promise (resolves once the first picture can play; rejects with an Error whose message is the reason), HibHevcSoft.stop(). */
(function(){
 'use strict';
 const AHEAD=40,BEHIND=90,BATCH=1;
 let worker=null,ms=null,objUrl=null,vid=null,info=null,trace=()=>{},waiters=[],done=null,inFlight=false,closed=false,initDone=false,ended=false,listeners=[],pumpTimer=null,fatal=null,vApp=null,aApp=null,audio=null,audioReady=false;

 /* one SourceBuffer with its own append queue */
 function Appender(label){
  const a={sb:null,queue:[],busy:false,label};
  a.attach=sb=>{a.sb=sb;};
  a.add=buf=>{a.queue.push(buf);return a.drain();};
  a.idle=()=>!a.busy&&!a.queue.length&&(!a.sb||!a.sb.updating);
  a.drain=async()=>{
   if(a.busy||!a.sb)return;a.busy=true;
   try{
    while(a.queue.length&&a.sb&&!closed){
     if(a.sb.updating)await new Promise(r=>a.sb.addEventListener('updateend',()=>r(),{once:true}));
     const buf=a.queue.shift();
     await new Promise((res,rej)=>{
      const sb=a.sb;const ok=()=>{sb.removeEventListener('error',er);res();};const er=()=>{sb.removeEventListener('updateend',ok);rej(new Error('SourceBuffer error ('+label+')'));};
      sb.addEventListener('updateend',ok,{once:true});sb.addEventListener('error',er,{once:true});
      try{sb.appendBuffer(buf);}catch(e){sb.removeEventListener('updateend',ok);sb.removeEventListener('error',er);rej(e);}
     });
    }
   }catch(e){
    if(e&&e.name==='QuotaExceededError'){trimBehind(true);}
    else{trace('HEVC_SOFT_APPEND_FAILED',{buffer:label,error:String(e)});if(label==='video')fatal=e;else{trace('HEVC_AUDIO_DROPPED',{});}}
   }finally{a.busy=false;}
  };
  return a;
 }
 function on(type,fn){vid.addEventListener(type,fn);listeners.push([type,fn]);}
 function wait(types,timeout){return new Promise((res,rej)=>{const w={types,res,rej,t:setTimeout(()=>{waiters=waiters.filter(x=>x!==w);rej(new Error('TIMEOUT '+types[0]));},timeout||120000)};waiters.push(w);});}
 function dispatch(m){
  if(m.type==='hs_error'||m.type==='error'){const err=new Error(m.message||'worker error');fatal=err;const ws=waiters;waiters=[];for(const w of ws){clearTimeout(w.t);w.rej(err);}return;}
  const rest=[];for(const w of waiters){if(w.types.includes(m.type)){clearTimeout(w.t);w.res(m);}else rest.push(w);}waiters=rest;
 }
 function trimBehind(force){
  try{
   const cut=vid.currentTime-(force?10:BEHIND);
   if(!(cut>1))return;
   let trimmed=false;
   for(const a of [vApp,aApp]){
    if(!a||!a.sb||a.sb.updating||!a.sb.buffered.length)continue;
    if(a.sb.buffered.start(0)<cut-1){a.sb.remove(0,cut);trimmed=true;}
   }
   // chunks before the cut are gone: allow them to be fetched again after a seek back
   if(trimmed&&dashADone&&dashA)for(let i=0;i<dashA.segs.length;i++){if(dashA.segs[i].t<cut)dashADone.delete(i);}
   if(trimmed&&done)for(let i=0;i<info.times.length;i++){if((info.times[i+1]??Infinity)<=cut)done.delete(i);}
  }catch(_){}
 }
 const chunkAt=t=>{let lo=0,hi=info.times.length-1;while(lo<hi){const mid=(lo+hi+1)>>1;if(info.times[mid]<=t)lo=mid;else hi=mid-1;}return lo;};
 function isBuffered(t){try{for(let i=0;i<vid.buffered.length;i++)if(t>=vid.buffered.start(i)-0.05&&t<=vid.buffered.end(i)+0.05)return true;}catch(_){}return false;}
 function bufferedAhead(){try{const t=vid.currentTime;for(let i=0;i<vid.buffered.length;i++)if(t>=vid.buffered.start(i)-0.3&&t<=vid.buffered.end(i)+0.3)return vid.buffered.end(i)-t;}catch(_){}return 0;}

 function request(from){
  if(closed||fatal)return;
  inFlight=true;
  worker.postMessage({type:'hs_run',from,count:BATCH});
 }
 function pump(){
  if(closed||fatal||!info||!initDone)return;
  trimBehind(false);
  void feedDashAudio();
  if(inFlight)return;
  const t=vid.currentTime;
  let i=chunkAt(t);
  if(done.has(i)){
   if(bufferedAhead()>=AHEAD)return;
   while(i<info.chunks&&done.has(i))i++;
  }
  if(i>=info.chunks){
   if(!ended&&done.size>=info.chunks&&ms.readyState==='open'&&vApp.idle()&&(!aApp||aApp.idle())){
    ended=true;
    const fin=audio&&audioReady?audio.finish():Promise.resolve();
    fin.then(()=>{const iv=setInterval(()=>{if(closed){clearInterval(iv);return;}if(vApp.idle()&&(!aApp||aApp.idle())){clearInterval(iv);try{if(ms&&ms.readyState==='open'){ms.endOfStream();trace('HEVC_SOFT_END_OF_STREAM',{});}}catch(e){trace('HEVC_SOFT_END_FAILED',{error:String(e)});}}},100);});
   }
   return;
  }
  request(i);
 }
 /* 3.2.404 DASH sound: its segments are appended to their own SourceBuffer as they are, a little ahead of the playhead */
 let dashA=null,dashADone=null,dashABusy=false;
 function attachDashAudio(){
  if(!dashA||!ms||(aApp&&aApp.sb))return;
  aApp=Appender('audio');aApp.attach(ms.addSourceBuffer('audio/mp4; codecs="'+dashA.codec+'"'));aApp.sb.mode='segments';
  dashADone=new Set();
  void dashGet(dashA.init).then(b=>{if(closed||!aApp)return;aApp.queue.unshift(b);dashADone.add('init');void aApp.drain();pump();}).catch(e=>{trace('HEVC_DASH_AUDIO_FAILED',{error:String(e)});});
 }
 async function dashGet(job){const r=await fetch(job.url,{headers:job.range?{Range:'bytes='+job.range}:{},credentials:'include'});if(!r.ok)throw new Error('HTTP '+r.status);return new Uint8Array(await r.arrayBuffer());}
 async function feedDashAudio(){
  if(dashABusy||!dashA||!aApp||!dashADone||!dashADone.has('init'))return;
  dashABusy=true;
  try{
   const app=aApp,t=vid.currentTime;
   for(let i=0;i<dashA.segs.length&&!closed&&app===aApp;i++){
    const g=dashA.segs[i];
    if(g.t+g.d<=t-1||dashADone.has(i))continue;
    if(g.t>t+AHEAD)break;
    const b=await dashGet(g);if(closed||app!==aApp)return;
    dashADone.add(i);void app.add(b);
   }
  }catch(e){trace('HEVC_DASH_AUDIO_FAILED',{error:String(e)});}
  finally{dashABusy=false;}
 }
 function onChunk(m){
  if(m.idx!==undefined&&!m.partial)done.add(m.idx);   // a partial batch is not a finished fragment
  trace('HEVC_SOFT_CHUNK',{idx:m.idx,t0:Math.round(m.t0*100)/100,bytes:m.h264?m.h264.byteLength:(m.pass&&m.pass.v?m.pass.v.byteLength:0),pass:!!m.pass,decMs:m.perf&&m.perf.decodeMs,encMs:m.perf&&m.perf.encodeMs,frames:m.perf&&m.perf.frames,audioPackets:m.x?m.x.packets.length:0});
  inFlight=true;
  if(m.dv&&window.HibDv)HibDv.add(m.dv);
  if(m.pass){if(m.pass.v)vApp.queue.push(new Uint8Array(m.pass.v));if(m.pass.a&&aApp&&aApp.passAudio)aApp.queue.push(new Uint8Array(m.pass.a));void vApp.drain();if(aApp&&aApp.passAudio)void aApp.drain();if(m.x&&audio&&audioReady)void audio.feed(m.x);return;}
  if(m.initSegment&&!vApp.sb){
   const mime='video/mp4; codecs="'+(m.codec||'avc1.64002a')+'"';
   if(!MediaSource.isTypeSupported(mime)){fatal=new Error('MSE_TYPE_UNSUPPORTED '+mime);return;}
   vApp.attach(ms.addSourceBuffer(mime));vApp.sb.mode='segments';
   vApp.queue.push(new Uint8Array(m.initSegment));
   attachDashAudio();
   if(audioReady&&aApp&&!aApp.sb){aApp.attach(ms.addSourceBuffer('audio/mp4; codecs="opus"'));aApp.sb.mode='segments';if(aApp.pendingInit){aApp.queue.unshift(aApp.pendingInit);aApp.pendingInit=null;}void aApp.drain();}
  }
  if(m.h264)vApp.queue.push(new Uint8Array(m.h264));
  void vApp.drain();
  if(m.x&&audio&&audioReady)void audio.feed(m.x);
 }

 async function start(opts){
  if(opts&&opts.tryPassthrough){
   try{return await start1(opts);}
   catch(e){const why=String(e&&e.message||e);trace('HEVC_PASS_FAILED',{reason:why,video:vid&&vid.error?{code:vid.error.code,message:vid.error.message}:null});try{stop();}catch(_){}return start1({...opts,tryPassthrough:false,passFailed:why});}
  }
  return start1(opts);
 }
 async function start1(opts){
  stop();
  closed=false;fatal=null;dashA=(opts.dash&&opts.dash.audio)||null;dashADone=null;dashABusy=false;vid=opts.video;trace=opts.trace||(()=>{});done=new Set();ended=false;initDone=false;inFlight=false;audio=null;audioReady=false;aApp=null;vApp=Appender('video');
  worker=new Worker(browser.runtime.getURL('hevc_soft_worker.js'));
  worker.onmessage=e=>{
   const m=e.data||{};
   if(m.type==='hs_chunk'){onChunk(m);return;}
   if(m.type==='hs_done'){inFlight=false;pump();return;}
   if(m.type==='partialTranscoded')return;
   dispatch(m);
  };
  worker.onerror=e=>{fatal=new Error('WORKER '+(e&&e.message));dispatch({type:'error',message:fatal.message});};
  let p=wait(['hs_opened']);worker.postMessage({type:'hs_open',url:opts.url,dash:opts.dash?opts.dash.video:null});
  try{info=(await p).info;}catch(e){throw new Error('NOT_HEVC (file could not be read as MP4 or MKV: '+(e&&e.message)+')');}   // not a file we can index: leave it to the player's normal error handling
  if(!/^(hvc1|hev1|dvh1|dvhe)/i.test(info.codec||''))throw new Error('NOT_HEVC '+info.codec);   // dvh1 / dvhe = Dolby Vision, an HEVC stream
  try{opts.onConfirmed&&opts.onConfirmed(info);}catch(_){}
  trace('HEVC_SOFT_OPENED',{codec:info.codec,w:info.width,h:info.height,dur:Math.round(info.duration),chunks:info.chunks,audio:info.audio,xaudio:info.xaudio?info.xaudio.codec:null,audioSkipped:info.audioSkipped||null,index:info.index||null});
  let usePass=false;
  if(opts.tryPassthrough&&info.pass){const mime='video/mp4; codecs="'+info.pass.codec+'"';let sup=false;try{sup=MediaSource.isTypeSupported(mime);}catch(_){}let mc=null;try{if(navigator.mediaCapabilities)mc=await navigator.mediaCapabilities.decodingInfo({type:'media-source',video:{contentType:mime,width:info.width,height:info.height,bitrate:Math.round(info.width*info.height*info.fps*0.08)||8e6,framerate:info.fps||30}});}catch(_){}usePass=sup;trace('HEVC_PASS_CHECK',{codec:info.pass.codec,mseSupported:sup,mediaCapabilities:mc?{supported:mc.supported,smooth:mc.smooth,powerEfficient:mc.powerEfficient}:null,audio:info.pass.aCodec||null});}
  const lim=info.height<=720?720:1080;      // 1440p / 4K sources are scaled to 1080p: software decoding must stay near real time
  const base=browser.runtime.getURL('');
  if(usePass)p=Promise.resolve();else p=wait(['ready'],60000);
  /* HIB 3.1.59: the H.264 stage re-encodes the picture, so its bitrate sets how clean it looks. The encoder's own default (0.1 bit per pixel per frame, real-time mode) made visible blocks on a 480p film.
   * 0.35 bit per pixel per frame (about 4.6 Mbit/s at 1146x480 / 24 fps, 17 Mbit/s at 1080p) keeps it clean; it only travels between this page's decoder and its own player. */
  const fpsUse=Math.round(info.fps*1000)/1000||24,scale=Math.min(1,lim/info.height),outW=Math.max(2,Math.round(info.width*scale/2)*2),outH=Math.max(2,Math.round(info.height*scale/2)*2);
  const bitrate=Math.min(40e6,Math.max(2e6,Math.round(outW*outH*fpsUse*0.35)));
  trace('HEVC_SOFT_ENCODE',{outW,outH,fps:fpsUse,bitrate});
  if(!usePass)worker.postMessage({type:'init',config:{fps:fpsUse,outputHeight:lim,bitrate,wasmUrl:base+'hevc_rc349_decoder.js',wasmBinaryUrl:base+'hevc_rc349_decoder.wasm'}});
  await p;
  if(!usePass){p=wait(['hs_prepared'],60000);worker.postMessage({type:'hs_prepare'});await p;}
  // sound the browser cannot play itself (AC-3 / E-AC-3): decoded here. When this browser cannot do it, the picture plays without sound.
  if(info.xaudio&&window.HibHevcAudio){
   try{
    audio=HibHevcAudio.create({trace,onInit:b=>{if(aApp.sb){aApp.queue.unshift(b);void aApp.drain();}else aApp.pendingInit=b;},onSegment:b=>{void aApp.add(b);}});
    aApp=Appender('audio');aApp.pendingInit=null;
    await audio.prepare();audioReady=true;
    trace('HEVC_AUDIO_READY',{codec:info.xaudio.codec});
   }catch(e){audio=null;aApp=null;trace('HEVC_AUDIO_UNAVAILABLE',{reason:String(e&&e.message||e)});}
  }
  ms=new MediaSource();objUrl=URL.createObjectURL(ms);
  vid.src=objUrl;
  await new Promise((res,rej)=>{ms.addEventListener('sourceopen',res,{once:true});setTimeout(()=>rej(new Error('MSE_OPEN_TIMEOUT')),15000);});
  try{ms.duration=info.duration;}catch(_){}
  if(usePass){
   vApp.attach(ms.addSourceBuffer('video/mp4; codecs="'+info.pass.codec+'"'));vApp.sb.mode='segments';vApp.queue.push(new Uint8Array(info.pass.vInit));
   if(info.pass.aInit&&info.pass.aCodec){
    if(!aApp)aApp=Appender('audio');
    try{aApp.attach(ms.addSourceBuffer('audio/mp4; codecs="'+info.pass.aCodec+'"'));aApp.sb.mode='segments';aApp.passAudio=true;aApp.queue.push(new Uint8Array(info.pass.aInit));}catch(e){aApp=null;trace('HEVC_PASS_AUDIO_UNSUPPORTED',{error:String(e)});}
   }else if(aApp&&audioReady){aApp.attach(ms.addSourceBuffer('audio/mp4; codecs="opus"'));aApp.sb.mode='segments';if(aApp.pendingInit){aApp.queue.unshift(aApp.pendingInit);aApp.pendingInit=null;}void aApp.drain();}
   attachDashAudio();
   void vApp.drain();if(aApp&&aApp.passAudio)void aApp.drain();
   worker.postMessage({type:'hs_pass',on:true});
   trace('HEVC_PASSTHROUGH_START',{codec:info.pass.codec});
  }
  initDone=true;
  const startAt=Math.max(0,Math.min(info.duration-1,Number(opts.resumeAt)||0));
  const firstIdx=chunkAt(startAt);
  on('seeking',()=>{if(closed||!info)return;const t=vid.currentTime;if(isBuffered(t))return;
   try{worker.postMessage({type:'hs_cancel'});}catch(_){}
   if(audio&&audioReady)void audio.reset();
   inFlight=false;pump();});   // data already received stays queued: it is marked done and must still be appended
  on('timeupdate',()=>pump());
  on('waiting',()=>{try{const r=[];for(let i=0;i<vid.buffered.length;i++)r.push(vid.buffered.start(i).toFixed(2)+'-'+vid.buffered.end(i).toFixed(2));trace('HEVC_SOFT_WAITING',{t:+vid.currentTime.toFixed(2),ranges:r.join(' '),done:[...done].join(','),inFlight});}catch(_){}pump();});
  pumpTimer=setInterval(pump,700);
  request(firstIdx);
  // resolves when the first picture can play
  await new Promise((res,rej)=>{
   const t0=Date.now();const iv=setInterval(()=>{
    if(fatal){clearInterval(iv);rej(fatal);return;}
    if(usePass&&(vid.error||Date.now()-t0>9000&&!(vid.readyState>=2))){clearInterval(iv);rej(new Error('PASS_NOT_PLAYING '+(vid.error?vid.error.message:'no picture in 9 s')));return;}
    if(vid.buffered.length&&vid.readyState>=2||(vid.buffered.length&&Date.now()-t0>3000)){clearInterval(iv);res();}
    else if(Date.now()-t0>90000){clearInterval(iv);rej(new Error('HEVC_SOFT_TIMEOUT'));}
   },200);
  });
  if(startAt>0){try{vid.currentTime=startAt;}catch(_){}}
  let dvOn=false;if(usePass&&info.pass&&info.pass.dvProfile===5&&window.HibDv){dvOn=HibDv.attach(vid,trace);}
  trace('HEVC_PLAY_MODE',{mode:usePass?'hardware-passthrough':'software-transcode',passFailed:opts.passFailed||null,dolbyVisionColors:dvOn});
  return {duration:info.duration,width:info.width,height:info.height,mode:usePass?'pass':'soft',dvColors:dvOn};
 }
 function stop(){
  closed=true;
  if(pumpTimer){clearInterval(pumpTimer);pumpTimer=null;}
  for(const [t,f] of listeners){try{vid&&vid.removeEventListener(t,f);}catch(_){}}listeners=[];
  if(worker){try{worker.postMessage({type:'hs_cancel'});}catch(_){}try{worker.terminate();}catch(_){}worker=null;}
  waiters.forEach(w=>clearTimeout(w.t));waiters=[];
  if(window.HibDv){try{HibDv.detach();}catch(_){}}
  if(audio){try{audio.close();}catch(_){}audio=null;}
  if(objUrl){try{URL.revokeObjectURL(objUrl);}catch(_){}objUrl=null;}
  ms=null;vApp=null;aApp=null;info=null;
 }
 window.HibHevcSoft={start,stop,active:()=>!!worker&&!closed&&!fatal,get fatal(){return fatal;}};
})();
