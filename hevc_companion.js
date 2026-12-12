/* HIB 3.1.60: companion sound for a video that Firefox plays itself but whose sound it cannot play (AC-3 / E-AC-3 / Dolby Digital in MKV, MP4, MOV).
 * Typical case: HEVC decoded by the graphics card, with E-AC-3 audio. The picture stays on the browser's own <video>; this module reads only the AC-3 / E-AC-3 packets of the file (the worker in
 * sound-only mode, HTTP Range), decodes them (hevc_audio.js: FFmpeg decoder -> stereo -> Opus) and plays them from a hidden audio element that follows the video: play, pause, seek, volume,
 * mute, speed. API: HibCompanionAudio.start({url,video,trace}) -> Promise (rejects when the file has no such sound); HibCompanionAudio.stop(). */
(function(){
 'use strict';
 const AHEAD=30,BEHIND=120;
 let worker=null,vid=null,aud=null,ms=null,sb=null,objUrl=null,info=null,audio=null,done=null,inFlight=false,closed=false,pumpTimer=null,listeners=[],waiters=[],queue=[],busy=false,pendingInit=null,cacheHits=0,cacheMisses=0,switching=0,lenient=0,trace=()=>{};

 const on=(t,f)=>{vid.addEventListener(t,f);listeners.push([t,f]);};
 const wait=(types,ms2)=>new Promise((res,rej)=>{const w={types,res,rej,t:setTimeout(()=>{waiters=waiters.filter(x=>x!==w);rej(new Error('TIMEOUT '+types[0]));},ms2||60000)};waiters.push(w);});
 function dispatch(m){
  if(m.type==='hs_error'||m.type==='error'){const e=new Error(m.message||'worker error');const ws=waiters;waiters=[];for(const w of ws){clearTimeout(w.t);w.rej(e);}return;}
  const rest=[];for(const w of waiters){if(w.types.includes(m.type)){clearTimeout(w.t);w.res(m);}else rest.push(w);}waiters=rest;
 }
 async function drain(){
  if(busy||!sb)return;busy=true;
  try{
   while(queue.length&&sb&&!closed){
    if(sb.updating)await new Promise(r=>sb.addEventListener('updateend',()=>r(),{once:true}));
    const buf=queue.shift();
    await new Promise((res,rej)=>{const ok=()=>{sb.removeEventListener('error',er);res();};const er=()=>{sb.removeEventListener('updateend',ok);rej(new Error('audio SourceBuffer error'));};sb.addEventListener('updateend',ok,{once:true});sb.addEventListener('error',er,{once:true});try{sb.appendBuffer(buf);}catch(e){sb.removeEventListener('updateend',ok);sb.removeEventListener('error',er);rej(e);}});
   }
  }catch(e){trace('COMPANION_AUDIO_APPEND_FAILED',{error:String(e)});}
  finally{busy=false;}
 }
 const chunkAt=t=>{let lo=0,hi=info.times.length-1;while(lo<hi){const mid=(lo+hi+1)>>1;if(info.times[mid]<=t)lo=mid;else hi=mid-1;}return lo;};
 const audioAheadAt=t=>{try{for(let i=0;i<aud.buffered.length;i++)if(t>=aud.buffered.start(i)-0.3&&t<=aud.buffered.end(i)+0.3)return aud.buffered.end(i)-t;}catch(_){}return 0;};
 const audioAhead=()=>audioAheadAt(vid.currentTime);
 function request(from){if(closed)return;inFlight=true;worker.postMessage({type:'hs_run',from,count:1});}
 function pump(){
  if(closed||!info||inFlight)return;
  try{const cut=vid.currentTime-BEHIND;if(cut>1&&sb&&!sb.updating&&sb.buffered.length&&sb.buffered.start(0)<cut-1){sb.remove(0,cut);for(let i=0;i<info.times.length;i++)if((info.times[i+1]??Infinity)<=cut)done.delete(i);}}catch(_){}
  let i=chunkAt(vid.currentTime);
  if(done.has(i)){if(audioAhead()>=AHEAD)return;while(i<info.chunks&&done.has(i))i++;}
  if(i>=info.chunks)return;
  request(i);
 }
 // keep the sound element on the video's clock
 /* HIB 3.1.91: when the picture is moved to the local copy of the file (or reloaded) its element is emptied and restarted at the same spot, which takes about 0.1 s. The sound used to be paused for that time AND set back to 0:00 by the
  * 'timeupdate' of the emptied element (measured: the audio clock jumped 5.3 s -> 0 s and the sound dropped out for ~120 ms: the "hiccup"). Now the sound keeps playing through such a restart (for 1.5 s at most), the audio clock is
  * only corrected when the picture is really showing again, and a small lead is taken out by playing the sound very slightly slower instead of jumping. */
 function follow(){
  const sw=performance.now()<switching;
  const want=(!vid.paused||sw)&&!vid.ended&&(vid.readyState>=2||(sw&&audioAheadAt(aud.currentTime)>0.5));
  if(want){if(aud.paused&&audioAhead()>0.2){try{aud.currentTime=vid.currentTime;}catch(_){}aud.play().catch(()=>{});}}
  else if(!aud.paused)aud.pause();
 }
 function mirror(){try{aud.volume=vid.volume;aud.muted=vid.muted;aud.playbackRate=vid.playbackRate;}catch(_){}}

 async function start(opts){
  stop();
  closed=false;cacheHits=0;cacheMisses=0;vid=opts.video;trace=opts.trace||(()=>{});done=new Set();queue=[];inFlight=false;pendingInit=null;
  if(!window.HibHevcAudio)throw new Error('NO_AUDIO_MODULE');
  worker=new Worker(browser.runtime.getURL('hevc_soft_worker.js'));
  worker.onmessage=e=>{
   const m=e.data||{};
   if(m.type==='hs_chunk'){done.add(m.idx);trace('COMPANION_AUDIO_CHUNK',{idx:m.idx,packets:m.x?m.x.packets.length:0,bytes:m.x&&m.x.packets[0]?m.x.packets[0].data.byteLength:0,first:m.x&&m.x.packets[0]?Math.round(m.x.packets[0].ns/1e6):null});if(m.x&&audio)void audio.feed(m.x);return;}
   if(m.type==='hs_done'){inFlight=false;pump();return;}
   if(m.type==='hs_cache_req'){   /* 3.1.87: the worker asks for sound packets from the player's local copy of the file (opts.cache); null = not copied yet, the worker then uses HTTP Range */
    Promise.resolve().then(()=>opts.cache?opts.cache(m.ranges):null).catch(()=>null).then(out=>{
     if(closed||!worker)return;
     if(out){if(++cacheHits===1||cacheHits%20===0)trace('COMPANION_AUDIO_CACHE',{hits:cacheHits,misses:cacheMisses});}else{if(++cacheMisses===1||cacheMisses%20===0)trace('COMPANION_AUDIO_CACHE_MISS',{hits:cacheHits,misses:cacheMisses});}
     try{worker.postMessage({type:'hs_cache_res',id:m.id,bytes:out},out||[]);}catch(_){try{worker.postMessage({type:'hs_cache_res',id:m.id,bytes:null});}catch(_2){}}
    });
    return;
   }
   dispatch(m);
  };
  worker.onerror=e=>dispatch({type:'error',message:'WORKER '+(e&&e.message)});
  const p=wait(['hs_opened']);worker.postMessage({type:'hs_open',url:opts.url,audioOnly:true,cache:!!opts.cache});
  info=(await p).info;
  if(!info.xaudio||!info.chunks)throw new Error('NO_XAUDIO ('+(info.audioSeen||'no audio track')+')');
  audio=HibHevcAudio.create({trace,onInit:b=>{pendingInit=b;},onSegment:b=>{queue.push(b);void drain();}});
  await audio.prepare();
  ms=new MediaSource();objUrl=URL.createObjectURL(ms);
  aud=new Audio();aud.preload='auto';aud.src=objUrl;
  await new Promise((res,rej)=>{ms.addEventListener('sourceopen',res,{once:true});setTimeout(()=>rej(new Error('MSE_OPEN_TIMEOUT')),15000);});
  sb=ms.addSourceBuffer('audio/mp4; codecs="opus"');sb.mode='segments';
  try{ms.duration=info.duration;}catch(_){}
  if(pendingInit){queue.unshift(pendingInit);pendingInit=null;}
  void drain();
  mirror();
  on('play',()=>{mirror();follow();});
  on('playing',()=>follow());
  on('pause',()=>follow());
  on('waiting',()=>follow());
  on('ended',()=>follow());
  on('volumechange',mirror);
  on('ratechange',mirror);
  on('emptied',()=>{if(aud&&!aud.paused)switching=performance.now()+1500;});
  on('seeking',()=>{
   if(closed)return;
   if(audioAheadAt(vid.currentTime)>0.5)return;   // the sound for the new spot is already buffered: nothing to cancel, nothing to pause (a restart of the same picture, or a jump inside what is buffered)
   try{worker.postMessage({type:'hs_cancel'});}catch(_){}void audio.reset();inFlight=false;try{aud.pause();}catch(_){}pump();
  });
  on('seeked',()=>{
   try{
    const wasSw=switching>0;if(wasSw)lenient=performance.now()+4000;   // after a restart of the same picture the sound may lead by up to ~0.8 s: it is slowed a little until the picture catches up, never rewound (a rewind repeats sound)
    if(Math.abs(aud.currentTime-vid.currentTime)>(wasSw?0.8:0.25))aud.currentTime=vid.currentTime;
   }catch(_){}
   switching=0;follow();
  });
  on('timeupdate',()=>{
   pump();
   if(!aud.paused&&vid.readyState>=2){   // not while the picture is being restarted (its clock reads 0 then)
    const dr=aud.currentTime-vid.currentTime;
    if(Math.abs(dr)>((switching>0||performance.now()<lenient)?0.8:0.25)){   // (the picture's 'timeupdate' comes just BEFORE its 'seeked': the restart window must already count)
     try{aud.currentTime=vid.currentTime;aud.playbackRate=vid.playbackRate;}catch(_){}}
    else if(Math.abs(dr)>0.04){const k=Math.abs(dr)>0.15?0.10:0.04;try{aud.playbackRate=vid.playbackRate*(dr>0?1-k:1+k);}catch(_){}}   // a lead / lag is taken out smoothly (10 % slower / faster for a larger one)
    else if(aud.playbackRate!==vid.playbackRate){try{aud.playbackRate=vid.playbackRate;}catch(_){}}
   }
   follow();
  });
  pumpTimer=setInterval(()=>{pump();follow();},500);
  trace('COMPANION_AUDIO_STARTED',{codec:info.xaudio.codec,chunks:info.chunks});
  try{opts.onState&&opts.onState('started',{codec:info.xaudio.codec});}catch(_){}
  let reported=false;
  aud.addEventListener('playing',()=>{if(reported)return;reported=true;try{opts.onState&&opts.onState('playing',{volume:aud.volume,muted:aud.muted});}catch(_){}});
  aud.addEventListener('error',()=>{try{opts.onState&&opts.onState('error',{message:aud.error&&aud.error.message});}catch(_){}});
  setTimeout(()=>{if(!reported&&!closed&&!vid.paused){try{opts.onState&&opts.onState('silent',{paused:aud.paused,ahead:+audioAhead().toFixed(1),volume:aud.volume,muted:aud.muted,readyState:aud.readyState});}catch(_){}}},6000);
  pump();
 }
 function stop(){
  closed=true;
  if(pumpTimer){clearInterval(pumpTimer);pumpTimer=null;}
  for(const [t,f] of listeners){try{vid&&vid.removeEventListener(t,f);}catch(_){}}listeners=[];
  if(worker){try{worker.terminate();}catch(_){}worker=null;}
  waiters.forEach(w=>clearTimeout(w.t));waiters=[];
  if(audio){try{audio.close();}catch(_){}audio=null;}
  if(aud){try{aud.pause();aud.removeAttribute('src');aud.load();}catch(_){}aud=null;}
  if(objUrl){try{URL.revokeObjectURL(objUrl);}catch(_){}objUrl=null;}
  ms=null;sb=null;info=null;
 }
 window.HibCompanionAudio={start,stop,active:()=>!!worker&&!closed,get element(){return aud;}};
})();
