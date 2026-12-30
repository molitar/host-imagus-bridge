/* ===== START VIDEO SECTION - HIB PLAYER (hib101_player.js) - VIDEO FINAL (RC507) =====
 * The extension-page player that runs inside the HIB window. FEATURE MAP of what was added in RC456-RC507 (each part carries its own comment where it is defined):
 *   Streams (DASH / HLS)
 *     RC456/RC479/RC483/RC499  Segment store + adaptive prefetch (pfStore, pfPut, pfTick, pfAdd): memory only, the current video only, wiped by stop() / pfClear().
 *                              An XHR hook (HibXHR) answers the player's own segment requests from the store. Speed follows the buffer (short = fast, comfortable = slow).
 *     RC474                    dash.js keeps what was played (bufferToKeep) and buffers further ahead.
 *     RC502                    pfSegmentRuns(): what the store holds, drawn green on the seek bar and shown as 'cache N%'.
 *   Single files (html5)
 *     RC479-RC503              fullCacheStart(): ONE full local copy of the video in memory (2 MB pieces, follows the playhead, yields to the player, no '.mp4' needed in the address).
 *     RC489 / hib_mp4fix.js    repairs a file index that lists almost no sync samples (hentaisea) so jumps are fast; the copy also keeps the audio track (all chunk tables shift).
 *     RC485-RC489              partial copies serve jumps before the copy is complete (only for files whose index was repaired).
 *     RC500/RC505              SEEK LOCK (setSeekLock): slider + Left/Right wait until at least 20 s of the video are cached ahead of the playhead (3.0.7.20; the copy need not be complete), or the copy is complete. Play waits for the first 'canplay'.
 *     RC473/RC486/RC488        stall watchdog (reviveDirect), fresh address on refusal / expiry / start stall (needFresh, replaceSource), probes after a long pause or a stall.
 *   Controls
 *     RC478/RC481/RC502        buffered / cached bands on the seek bar (paintBuffer), '+Ns' / 'cache N%' / 'cached' label.
 *     RC480                    text subtitles drawn by HIB above the control bar (capLayer); RC441 track list and default language.
 *     RC493/RC494/RC507        volume OSD; arrows always mean volume (Up/Down) and jump (Left/Right); the player takes keyboard focus when it opens.
 *     RC496                    resume position is also written by the page script (survives the iframe being removed); a position under 8 s never erases a saved one.
 * ===== (the code follows; the matching END marker is at the end of this file) ===== */
(() => {
'use strict';
const BRIDGE='hib-unified-v101';
const $=id=>document.getElementById(id);
const video=$('media'),message=$('message'),play=$('play'),seek=$('seek'),current=$('current'),duration=$('duration'),mute=$('mute'),volume=$('volume'),label=$('volumeLabel'),captions=$('captions'),boost=$('boost'),boostLabel=$('boostLabel');
/* 3.0.1: the volume bar and its percentage are ONE unit (no flex gap between them), so the number is read as belonging to the bar */
{const w=document.createElement('span');w.id='volWrap';w.style.cssText='display:flex;align-items:center;gap:4px;flex:0 0 auto';volume.parentNode.insertBefore(w,volume);w.appendChild(volume);w.appendChild(label);label.style.minWidth='30px';label.style.margin='0';label.style.textAlign='left';}
/* Keep boost slider and percentage together, like volume. */
{const w=document.createElement('span');w.id='boostWrap';
w.style.cssText='display:flex;align-items:center;gap:3px;flex:0 0 auto;min-width:0;';
boost.parentNode.insertBefore(w,boost);w.append(boost,boostLabel);
boostLabel.style.minWidth='35px';boostLabel.style.margin='0';
boostLabel.style.textAlign='left';}
// Keep player timestamps and controls out of browser/page translation systems.
for(const node of [document.documentElement,$('player'),$('controls'),current,duration,seek]){node.setAttribute('translate','no');node.classList.add('notranslate');}

let engine=null,hls=null,dash=null,started=false,blob=null,volumeEditing=false,subtitles=null,seekEditing=false,seekTarget=null,lastSource=null,seekPending=null,seekPendingSince=0;
/* 3.1.100 RATE LIMIT (HTTP 429). A server that answers 429 is asking for fewer requests, not reporting a dead address. The local copy uses up to 3 connections;
 * every 429 lowers that by one (3, 2, 1) and opens a quiet window (the server's Retry-After, or 3 s, 6 s, 12 s ... up to 60 s while it keeps happening). During the window
 * the stall probe and the reconnect reload stay off and the address is NOT treated as expired. Workers above the allowed number step aside. */
const rl={until:0,hits:0,last:0,cap:3};
function rlNote(r,where){const now=Date.now();if(now-rl.last>60000)rl.hits=0;const fresh=now>=rl.until;rl.last=now;rl.hits++;if(fresh)rl.cap=Math.max(1,rl.cap-1);let s=Number(r&&r.headers&&r.headers.get&&r.headers.get('Retry-After'));if(!Number.isFinite(s)||s<=0)s=Math.min(60,3*Math.pow(2,rl.hits-1));s=Math.min(120,s);rl.until=Math.max(rl.until,now+s*1000);try{trace('RATE_LIMIT',{where,hits:rl.hits,waitSeconds:s,connections:rl.cap});}catch(_){}}
const rlActive=()=>Date.now()<rl.until;
let recoveryAttempts=0,recoveryTimer=null,hlsParsingFailures=0,invalidKeyResponse=false;
const diagnosticHistory=[];
const TRACE_MAX_EVENTS=350;
const TRACE_MAX_CHARS=180000;
const traceStart=performance.now();
let traceSequence=0,traceLastPosition=-1,traceLastPersist=-Infinity,traceDownloadedFailure=false;
const traceSession='hib93-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
// Never serialize HLS.js level details, fragment arrays, browser internals or cyclic references.
function traceSafe(value,depth=0,seen=new WeakSet()){
 if(value==null||typeof value==='boolean')return value;
 if(typeof value==='number')return Number.isFinite(value)?value:null;
 if(typeof value==='string'){
  let x=value;
  // Strip all query strings from logged URLs; signed key URLs must not enter export logs.
  x=x.replace(/https?:\/\/[^\s"'<>]+/g,u=>{try{let q=new URL(u);return q.origin+q.pathname;}catch(_){return u;}});
  return x.length>550?x.slice(0,550)+'…[truncated]':x;
 }
 if(typeof value!=='object')return String(value).slice(0,120);
 if(depth>3)return '[depth limit]';
 if(seen.has(value))return '[circular]';
 seen.add(value);
 if(Array.isArray(value))return value.slice(0,12).map(x=>traceSafe(x,depth+1,seen));
 const out={};
 for(const key of Object.keys(value).slice(0,24)){
  if(/^(details|fragments|_?stats|loader|key|decryptdata|levelkeys|payload|data|buffer|bytes)$/i.test(key)&&depth>0)continue;
  try{out[key]=traceSafe(value[key],depth+1,seen);}catch(_){out[key]='[unavailable]';}
 }
 return out;
}
function trace(type,data={}){
 const entry={seq:++traceSequence,elapsedMs:Math.round(performance.now()-traceStart),type,data:traceSafe(data)};
 diagnosticHistory.push(entry);if(diagnosticHistory.length>TRACE_MAX_EVENTS)diagnosticHistory.shift();
 // Production: retain diagnostic history without console output.
 return entry;
}
function recordDiagnostic(type,data){return trace(type,data);}
window.hibDebugTrace=()=>diagnosticHistory.slice(-80);   // read-only view of the player's own event history (the player frame is cross-origin to the page)
async function persistTrace(reason){
 try{const report={schema:'hib-player-trace-v2',session:traceSession,reason,capturedAt:new Date().toISOString(),...playerDiagnostics()};
 // Enforce a hard export ceiling while keeping the latest, most relevant failure events.
 while(JSON.stringify(report).length>TRACE_MAX_CHARS&&report.history.length>12)report.history.splice(0,Math.min(25,report.history.length-12));
 await browser.storage.local.set({hibRc90LastPlayerTrace:report});
 // Trace storage status remains available through diagnostics.
 const manual=reason==='MANUAL_CAPTURE';
 send('diagnostics',{report,automatic:!manual,reason});
 // RC437: a trace file is downloaded ONLY for the manual "Capture report" button. Automatic failures are still recorded (stored in the add-on's
 // storage and in the diagnostic window) but never written to the Downloads folder.
 const shouldDownload=manual;
 if(shouldDownload){
   if(!manual)traceDownloadedFailure=true;
   /* HIB 3.1.69: the manual "Capture Diagnostics" copies the trace to the CLIPBOARD (paste it into a message). The file download is only the fallback when copying is not possible. */
   try{
    const text=JSON.stringify(report,null,1);
    let copied=false;
    try{await Promise.race([navigator.clipboard.writeText(text),new Promise((_,rej)=>setTimeout(()=>rej(new Error('clipboard timeout')),1200))]);copied=true;}
    catch(_){try{const ta=document.createElement('textarea');ta.value=text;ta.style.cssText='position:fixed;left:-9999px;top:0';document.body.appendChild(ta);ta.focus();ta.select();copied=!!document.execCommand('copy');ta.remove();}catch(_2){}}
    if(copied){
     trace('DIAGNOSTICS_COPIED_TO_CLIPBOARD',{chars:text.length,events:(report.history||[]).length});
     send('diagnostics-download',{ok:true,filename:'clipboard',chars:text.length});
     send('status',{code:'DIAGNOSTICS_DOWNLOAD_COMPLETE',detail:'Diagnostics copied to the clipboard ('+Math.round(text.length/1024)+' KB)'});
     return;
    }
   }catch(_){}
   /* HIB 3.1.75: no file is ever downloaded for "Capture Diagnostics". The frame cannot always write to the clipboard (Firefox wants the click that started it); the page-side button copies the same
    * report when it receives it, and the trace is also kept in the add-on's storage (Diagnostics page > Copy Current Tab Diagnostics). */
   trace('DIAGNOSTICS_COPY_LEFT_TO_PAGE',{});
 }
 }catch(e){console.error('[HIB RC90 PLAYER TRACE SAVE FAILED]',String(e));}
}
function traceFailure(reason){trace('PLAYER_FAILURE',{reason});const now=performance.now();if(now-traceLastPersist<5000)return;traceLastPersist=now;void persistTrace(reason);}
const mediaEvents=['loadstart','loadedmetadata','loadeddata','canplay','canplaythrough','play','playing','pause','waiting','stalled','suspend','emptied','abort','error','ended','seeking','seeked','durationchange','ratechange'];
for(const name of mediaEvents)video.addEventListener(name,()=>{
 trace('MEDIA_'+name.toUpperCase(),{time:video.currentTime,readyState:video.readyState,networkState:video.networkState,paused:video.paused,error:video.error?{code:video.error.code,message:video.error.message}:null});
 if(name==='error'||name==='stalled')traceFailure('MEDIA_'+name.toUpperCase());
});
// RC104: signal actual decoded media readiness, not the earlier optimistic PLAYING status.
video.addEventListener('playing',()=>{if(video.readyState>=2)send('status',{code:'PLAYBACK_CONFIRMED',detail:''});});
video.addEventListener('canplay',()=>{if(video.readyState>=2)send('status',{code:'PLAYBACK_CONFIRMED',detail:''});});
video.addEventListener('timeupdate',()=>{if(video.currentTime-traceLastPosition>=2||video.currentTime<traceLastPosition){traceLastPosition=video.currentTime;trace('MEDIA_TIMEUPDATE',{time:video.currentTime,readyState:video.readyState});}});
/* HIB 3.1.85: frame statistics. The media clock (currentTime) can keep running while the picture is frozen (the decoder or the renderer is behind). These counters show what the browser really parsed,
 * decoded, drew and dropped. A FRAME_STATS line is written every 10 s of playback, and at once when the picture is not moving, frames are dropped, or fewer frames are drawn than decoded. */
function frameStats(){
 const o={};
 try{const q=video.getVideoPlaybackQuality&&video.getVideoPlaybackQuality();if(q){o.total=q.totalVideoFrames;o.dropped=q.droppedVideoFrames;o.corrupted=q.corruptedVideoFrames;}}catch(_){}
 for(const k of ['mozParsedFrames','mozDecodedFrames','mozPresentedFrames','mozPaintedFrames']){try{if(typeof video[k]==='number')o[k.slice(3,4).toLowerCase()+k.slice(4)]=video[k];}catch(_){}}
 try{if(typeof video.mozFrameDelay==='number')o.frameDelay=+video.mozFrameDelay.toFixed(3);}catch(_){}
 return o;
}
let fsPrev=null,fsLastLog=0,fsFrozenRun=0;
setInterval(()=>{
 try{
  if(video.paused||video.ended||video.readyState<2||!video.videoWidth){fsPrev=null;fsFrozenRun=0;return;}
  const s=frameStats(),now=performance.now(),t=video.currentTime;
  if(!fsPrev){fsPrev={s,now,t};return;}
  const dt=(now-fsPrev.now)/1000;if(dt<0.5)return;
  const adv=t-fsPrev.t,d=k=>(typeof s[k]==='number'&&typeof fsPrev.s[k]==='number')?s[k]-fsPrev.s[k]:null;
  /* 3.1.86: a new source (the switch to the local copy, a reload) restarts the browser's counters at 0: that second is not a measurement (3.1.85 reported it as PICTURE_FROZEN with negative frame counts) */
  if(['presentedFrames','decodedFrames','total'].some(k=>{const v=d(k);return v!==null&&v<0;})){fsPrev={s,now,t};return;}
  const pres=d('presentedFrames')!==null?d('presentedFrames'):d('total'),dec=d('decodedFrames'),drop=d('dropped'),paint=d('paintedFrames');
  const moving=adv>0.4*dt;                                   // the clock is advancing
  const frozen=moving&&pres!==null&&pres<=0;                 // ...but no new picture was presented
  const behind=moving&&pres!==null&&dec!==null&&dec>4&&pres<0.7*dec;
  fsFrozenRun=frozen?fsFrozenRun+1:0;
  const abnormal=frozen||behind||(drop!==null&&drop>0);
  if(abnormal||now-fsLastLog>=10000){
   fsLastLog=now;
   trace(frozen?'PICTURE_FROZEN':'FRAME_STATS',{time:+t.toFixed(2),secs:+dt.toFixed(2),clockAdvance:+adv.toFixed(2),presented:pres,decoded:dec,painted:paint,dropped:drop,presentedPerSec:pres!==null?+(pres/dt).toFixed(1):null,decodedPerSec:dec!==null?+(dec/dt).toFixed(1):null,frozenSecondsInARow:fsFrozenRun,totals:s,size:video.videoWidth+'x'+video.videoHeight,rs:video.readyState});
  }
  fsPrev={s,now,t};
 }catch(_){}
},1000);
window.addEventListener('error',e=>traceFailure('WINDOW_ERROR '+String(e.message||e.error||'')));
window.addEventListener('unhandledrejection',e=>traceFailure('UNHANDLED_REJECTION '+String(e.reason||'')));
trace('PLAYER_BOOT',{userAgent:navigator.userAgent,session:traceSession});
function playerDiagnostics(){
 const ranges=[];for(let i=0;i<video.buffered.length;i++)ranges.push([video.buffered.start(i),video.buffered.end(i)]);
 return {schema:"hib-player-trace-v2",session:traceSession,capturedAt:new Date().toISOString(),source:lastSource||null,engine,started,hlsVersion:typeof Hls!=='undefined'?Hls.version:null,failures:hlsParsingFailures,recoveryAttempts,video:{currentTime:video.currentTime,duration:Number.isFinite(video.duration)?video.duration:null,paused:video.paused,ended:video.ended,readyState:video.readyState,networkState:video.networkState,errorCode:video.error?.code||null,videoWidth:video.videoWidth,videoHeight:video.videoHeight,buffered:ranges,frames:frameStats()},hls:hls?{levels:hls.levels?.map(l=>({width:l.width,height:l.height,videoCodec:l.videoCodec,audioCodec:l.audioCodec,codecSet:l.codecSet,url:l.url})),audioTracks:hls.audioTracks?.map(t=>({name:t.name,lang:t.lang,url:t.url})),currentLevel:hls.currentLevel,loadLevel:hls.loadLevel}:null,history:diagnosticHistory};
}
function clearRecovery(){if(recoveryTimer!==null){clearTimeout(recoveryTimer);recoveryTimer=null;}}
let desiredMuted=false;   // the user's real preference (set by useAudio()); playSafely() restores this after any forced-mute autoplay workaround, or if something else reset .muted since useAudio() ran - the happy (no-error) path alone would otherwise never notice, since muted playback never throws.
function playSafely(){if(typeof rc355Failed!=='undefined'&&rc355Failed)return Promise.resolve();return video.play().then(()=>{if(video.muted!==desiredMuted){video.muted=desiredMuted;showAudio();}}).catch(e=>{if(e?.name==='AbortError'){send('status',{code:'PLAY_INTERRUPTED',detail:String(e)});return;}if(e?.name==='NotAllowedError'){if(video.paused){video.muted=true;showAudio();return video.play().then(()=>{if(!desiredMuted){video.muted=false;showAudio();status('PLAYING');}else{status('PLAYING_MUTED','Playing muted — click 🔊 to unmute');}}).catch(()=>{status('AUTOPLAY_PERMISSION_DISABLED','Autoplay permission disabled — click Play to start');});}else{status('PLAYING');}return;}if(e?.name==='NotSupportedError'){try{const u=String(lastSource?.url||'');if(typeof rc355FallbackPending!=='undefined'&&(rc355FallbackPending||rc355FallbackActive||(!rc355Tried&&/\.(?:mp4|m4v|mov|mkv)(?:[?#]|$)/i.test(u)))){trace('PLAY_REJECTED_FALLBACK_PENDING',{error:String(e)});return;}}catch(_){}}
status('PLAY_REJECTED',String(e));send('error',{code:'PLAY_REJECTED',detail:String(e)});});}

/* RC421  START GATE ("buffer first, then play").
 * Before: every engine called playSafely() the moment the source was attached, so the video started with an empty buffer, ran out of data at once
 * and the buffer never got ahead (hentaisea.com episodes). Now the source is attached PAUSED and the browser/hls.js buffers; playback starts when
 *   - the buffer ahead of the playhead reaches targetLead() = 15 % of the duration, clamped to 3..20 s (8 s while the duration is unknown), or
 *   - the whole file is already buffered, or
 *   - the wait runs long: 20 s with at least 1.5 s ahead, or 45 s regardless (never hang on a slow or odd source).
 * A press on Play / the toggle starts at once (toggle() calls playSafely directly) and ends the gate. A new source or stop() ends it too.
 * While waiting the status line shows "Buffering before play...". */
let gateTimer=null;
/* 3.1.160: a single-rendition HLS page (hanime-style) only reveals its other qualities through the slow page-quality-menu probe (hib3158LoadPageChoices), which can
 * finish anywhere from a few seconds to over a minute after the manifest parses. Previously the video was always let through to play at whatever quality the probe
 * happened to be on when the probe DID finish, then switched to the preferred one mid-playback - a visible rewind, sometimes minutes into the video. Now, when the
 * manifest shows only one rendition, the auto-play gate below is held (nothing has played yet, so there is nothing to rewind) until the probe applies the preferred
 * quality or gives up, capped at 12 s so a page with no quality menu at all never adds a real delay. */
let hibQualityHoldUntil=0;
/* 3.1.393: FULL_CACHE held back for the quality-variant probe. fullCacheStart() used to fire the moment metadata loaded, often on a page's DEFAULT
 * quality (e.g. 1080p) rather than the viewer's saved preference; it then spent many seconds pulling an MP4 index and the first pieces of that file over
 * the same (sometimes rate-limited) connection the lightweight hibLoadVariants() page fetch needed to discover the real preferred-quality address, delaying
 * that fetch and, with it, the moment a visible picture plays - looking like a hang. Full-cache now waits for hibLoadVariants() to settle (or this cap) first. */
let hibFullCacheHoldUntil=0;
function hibFullCacheGate(fn){if(Date.now()>=hibFullCacheHoldUntil){fn();return;}const iv=setInterval(()=>{if(Date.now()>=hibFullCacheHoldUntil){clearInterval(iv);fn();}},300);}
function targetLead(){const L=window.hibCompanionOrig?((video.currentTime||0)<1?30:(hibCompSpeed()>=1.25?8:20)):20;   /* 3.1.155: the companion's stream is converted only about 1.4x faster than it plays and its first segments are slow: the start waits for 30 s ahead (was 8 s, which stalled at 18 s and 24 s on a 4K 12-bit video); after a seek 10 s */
    /* 3.1.97: the FFmpeg companion's stream is converted at about 2x speed: start (and resume after a seek) with 8 s ahead instead of 20 s */
 const d=video.duration,t=video.currentTime||0;return Number.isFinite(d)&&d>0?Math.min(L,Math.max(0,d-t)):L;}
function bufferedAheadSec(){const t=video.currentTime||0;for(let i=0;i<video.buffered.length;i++){const a=video.buffered.start(i),b=video.buffered.end(i);if(a<=t+2&&b>=t)return b-Math.max(t,a);   /* RC457: the first range of some files starts a moment after 0 (it used to count as 'nothing buffered' and held the start gate for 45 s) */}return 0;}
let gateNoDataSince=0;
function clearGate(){if(gateTimer){clearInterval(gateTimer);gateTimer=null;}}
function playWhenBuffered(){
 clearGate();
 try{video.preload='auto';}catch(_){}
 status('BUFFERING','Buffering before play...');
 const began=Date.now();
 gateTimer=setInterval(()=>{
  if(!started||!video.paused){clearGate();return;}                         // user pressed play, or the session ended
  const lead=bufferedAheadSec(),d=video.duration,waited=Date.now()-began;
  /* 3.1.118: 'whole file buffered' only when the range that holds the PLAYHEAD reaches the end. The browser also reads the MP4 index at the end of the file, which shows up as a tiny extra range at the end; the last range alone made the gate think everything was buffered and playback started with 0.1 s ahead (xanimeporn). */
  const full=Number.isFinite(d)&&d>0&&(()=>{const ct=video.currentTime||0;for(let i=0;i<video.buffered.length;i++){if(video.buffered.start(i)<=ct+2&&video.buffered.end(i)>=d-0.5)return true;}return false;})();
  /* HIB395_GATE_NO_DATA_FRESH: a saved address whose host never answers (its check timed out = "inconclusive", opened anyway) left the player here for good: the video stays
   * paused while it buffers, and every stall / start-stall recovery skips a paused video. No data at all after 10 s = ask the page for a fresh address (once per 45 s). */
  /* HIB395_GATE_NO_DATA_SINCE: counted from when the video LAST had no data, not from the gate's start - a reconnect empties the video for a moment and fired this 83 ms later */
  if(video.readyState===0&&!video.buffered.length){if(!gateNoDataSince)gateNoDataSince=Date.now();}else gateNoDataSince=0;
  if(gateNoDataSince&&Date.now()-gateNoDataSince>10000&&!window.hibCompanionOrig){gateNoDataSince=0;needFresh('gate-no-data');}
  if(window.hibCompanionOrig&&!full&&lead<targetLead())message.textContent=hibCompText(targetLead());
  if(lead>=targetLead()||full){
   if(Date.now()<hibQualityHoldUntil){message.textContent='Finding best quality...';return;}   // 3.1.160: buffered enough, but still give the page-quality-menu probe its capped window first
   clearGate();trace('START_GATE_OPEN',{lead:Math.round(lead*10)/10,waitedMs:waited,full});
   hibCompBanner=false;if(/^(?:Buffering|Converting|HIB Companion|Finding best quality)/.test(message.textContent))message.textContent='';   // the gate is open: playback starts now, the wait message must go
   void playSafely();
  }
 },250);
}
const send=(type,detail={})=>parent.postMessage({bridge:BRIDGE,type,...detail},'*');

// Single global caption style for both HTML5 and HLS engines. Settings persist independently of volume.
const CAPTION_KEY='hib101CaptionPreferences';
let captionScale=2.8; // percentage of player height, clamped below
const captionSmaller=$('captionSmaller'),captionLarger=$('captionLarger');
const captionStyle=document.createElement('style');document.head.appendChild(captionStyle);
function updateCaptionStyle(){
 const px=Math.round(Math.max(16,Math.min(140,innerHeight*captionScale/100)));
 captionStyle.textContent=`video::cue { font-size: ${px}px; }`;
 try{capLayout();capRender();}catch(_){}
 captionSmaller.title=`Decrease subtitles (current ${px}px)`;
 captionLarger.title=`Increase subtitles (current ${px}px)`;
}
function changeCaptionScale(change){
 captionScale=Math.max(1.5,Math.min(14.0,Math.round((captionScale+change)*10)/10));
 updateCaptionStyle();
 try{if(window.hibAssSubtitles&&window.hibAssSubtitles.has())window.hibAssSubtitles.step(change>0?1.15:1/1.15);}catch(_){}   // 3.0.1: styled (ASS) subtitles follow A- / A+ too
 browser.storage.local.set({[CAPTION_KEY]:{scale:captionScale}}).catch(()=>{});
 hibSubSizeSave();
}
/* HIB395_SUB_SIZE_PER_SITE: A- / A+ are also remembered per site (same host key as the per-site quality), for plain and styled (ASS) subtitles.
 * Load order: site value if this site has one, otherwise the global value above. Saved on every A- / A+ press. */
const HIB_SUB_SITES='hibSubtitleSizeSites';
let hibSubSiteHost='',hibSubSiteApplied=false;
function hibSubSizeSave(){
 const host=hibSubSiteHost||hibQualityHost;if(!host)return;
 let ass=null;try{ass=window.hibAssSubtitles&&window.hibAssSubtitles.factor?window.hibAssSubtitles.factor():null;}catch(_){}
 browser.storage.local.get(HIB_SUB_SITES).then(v=>{
  const sites=v[HIB_SUB_SITES]&&typeof v[HIB_SUB_SITES]==='object'?v[HIB_SUB_SITES]:{};
  const entry={...(sites[host]||{}),scale:captionScale};if(Number.isFinite(ass))entry.ass=ass;
  return browser.storage.local.set({[HIB_SUB_SITES]:{...sites,[host]:entry}});
 }).then(()=>trace('SITE_SUB_SIZE_SAVED',{host,scale:captionScale,ass})).catch(e=>trace('SITE_SUB_SIZE_SAVE_FAILED',{error:String(e)}));
}
async function hibSubSizeLoad(host){
 hibSubSiteHost=host||'';if(!hibSubSiteHost)return;
 try{
  const v=await browser.storage.local.get(HIB_SUB_SITES);
  const e=v?.[HIB_SUB_SITES]?.[hibSubSiteHost];
  if(!e){trace('SITE_SUB_SIZE_LOADED',{host:hibSubSiteHost,site:false});return;}
  const s=Number(e.scale);if(Number.isFinite(s)&&s>=1.5&&s<=14){captionScale=s;hibSubSiteApplied=true;updateCaptionStyle();}
  const a=Number(e.ass);if(Number.isFinite(a)){try{window.hibAssSubtitles&&window.hibAssSubtitles.setFactor&&window.hibAssSubtitles.setFactor(a);}catch(_){}}
  trace('SITE_SUB_SIZE_LOADED',{host:hibSubSiteHost,site:true,scale:captionScale,ass:Number.isFinite(a)?a:null});
 }catch(err){trace('SITE_SUB_SIZE_LOAD_FAILED',{error:String(err)});}
}
/* HIB395_SUB_SIZE_GREY: A- / A+ only size SOFT subtitles (a text/ASS track HIB draws). With no such track (hard subtitles burned into the picture, or none)
 * they do nothing, so they are greyed out. They follow the CC button, which is enabled exactly when a soft track is loaded. */
(()=>{const sync=()=>{const off=!!(captions.disabled||captions.hidden);for(const b of [captionSmaller,captionLarger]){b.disabled=off;b.style.opacity=off?'0.35':'';b.style.cursor=off?'default':'';}};
 const st=document.createElement('style');st.textContent='#captionSmaller:disabled,#captionLarger:disabled{pointer-events:none;filter:grayscale(1)}';document.head.appendChild(st);
 new MutationObserver(sync).observe(captions,{attributes:true,attributeFilter:['disabled','hidden']});sync();})();
captionSmaller.addEventListener('click',()=>changeCaptionScale(-0.4));
captionLarger.addEventListener('click',()=>changeCaptionScale(0.4));
window.addEventListener('resize',updateCaptionStyle);
browser.storage.local.get(CAPTION_KEY).then(v=>{
 const saved=Number(v?.[CAPTION_KEY]?.scale);
 if(!hibSubSiteApplied&&Number.isFinite(saved)&&saved>=1.5&&saved<=14)captionScale=saved;   // a per-site size already applied wins
 updateCaptionStyle();
}).catch(updateCaptionStyle);
updateCaptionStyle();

const clamp=v=>Math.max(0,Math.min(1,Number.isFinite(Number(v))?Number(v):1));
const stamp=t=>{if(!Number.isFinite(t))return '0:00';const x=Math.max(0,Math.floor(t));return `${Math.floor(x/60)}:${String(x%60).padStart(2,'0')}`;};
/* 3.1.156 TRANSCODING MESSAGE WITH AN ETA. The companion converts at its own speed (often under 1x for a heavy 4K file). The converted video that is ready (end of the buffered range) is sampled once a second; the speed
 * of the last 20 s gives the wait still needed to get the wanted lead ahead of the playhead. */
let hibCompBanner=false;
const hibCompSamples=[];let hibCompT0=0,hibCompTimer=0;
function hibCompEnd(){let e=0;for(let i=0;i<video.buffered.length;i++)e=Math.max(e,video.buffered.end(i));return e;}
function hibCompStart(){hibEtaShown=-1;hibCompT0=performance.now();hibCompSamples.length=0;if(!hibCompTimer)hibCompTimer=setInterval(()=>{if(!window.hibCompanionOrig)return;hibCompSamples.push({t:performance.now(),end:hibCompEnd()});while(hibCompSamples.length>40)hibCompSamples.shift();},1000);}
function hibCompSpeed(){const n=hibCompSamples.length;if(n<2)return 0;const last=hibCompSamples[n-1];let first=hibCompSamples[0];for(const s of hibCompSamples)if(last.t-s.t<=20000){first=s;break;}const dt=(last.t-first.t)/1000;return dt>2?Math.max(0,(last.end-first.end)/dt):0;}
function hibCompEta(wantLead){const d=video.duration,t=video.currentTime||0,end=hibCompEnd();let need=t+wantLead-end;if(Number.isFinite(d))need=Math.min(need,d-end);if(need<=0)return 0;let sp=hibCompSpeed();const el=(performance.now()-hibCompT0)/1000;if(!(sp>0.05)){sp=el>3&&end>0?end/el:0;}if(!(sp>0.05)&&window.hibCompGuess>0&&end<=0){return Math.max(3,Math.ceil(need/window.hibCompGuess+8-el));}return sp>0.05?Math.ceil(need/sp):-1;}
/* 3.1.384: the converted video arrives in bursts and the wanted lead changes (30 / 20 / 8 s), so the raw estimate jumped (53, 23, 13, 29 s). The shown wait now counts down from
 * what was last shown and each new measurement only pulls it a quarter of the way; above 20 s it is rounded to 5 s. */
var hibEtaShown=-1,hibEtaAt=0;
function hibCompEtaSmooth(wantLead){const raw=hibCompEta(wantLead);const now=performance.now();
 if(raw<=0){hibEtaShown=-1;return raw;}
 if(hibEtaShown<0||now-hibEtaAt>5000){hibEtaShown=raw;hibEtaAt=now;}
 else{const left=Math.max(1,hibEtaShown-(now-hibEtaAt)/1000);hibEtaShown=Math.max(1,left*0.75+raw*0.25);hibEtaAt=now;}
 const e=Math.ceil(hibEtaShown);return e>20?Math.round(e/5)*5:e;}
function hibCompText(wantLead){const eta=hibCompEtaSmooth(wantLead);return 'HIB Companion: now transcoding, please wait'+(eta>0?String.fromCharCode(10)+'Expected wait: about '+(eta>=90?Math.round(eta/60)+' min':eta+' s'):(eta===0?String.fromCharCode(10)+'Almost ready':String.fromCharCode(10)+'Estimating the wait…'));}
   /* 3.1.155: while the FFmpeg companion converts, the first line of the message says so until playback has started; the current status sits under it */
function status(code,detail=''){trace('STATUS',{code,detail});
 if(code==='COMPANION')hibCompBanner=true;else if(code==='PLAYING'||code==='ENDED'||code==='PLAY_REJECTED')hibCompBanner=false;
 if(window.hibCompanionOrig&&(code==='BUFFERING'||code==='COMPANION'))message.textContent=hibCompText(code==='COMPANION'?30:(video.currentTime<1?30:20));else message.textContent=detail||'';send('status',{code,detail});}
function showAudio(){const n=Math.round(video.volume*100);volume.value=String(n);label.value=n+'%';label.textContent=n+'%';mute.textContent=video.muted||n===0?'🔇':'🔊';mute.setAttribute('aria-label',video.muted?'Unmute':'Mute');send('volume',{volume:video.volume,muted:video.muted});}
// Volume boost beyond 100%: the native <video> volume caps at 1.0, so going louder needs the browser's own audio mixer (Web Audio GainNode).
// createMediaElementSource() may run only ONCE per <video> element for its whole lifetime, so the graph is built lazily on first actual use and kept across source changes within this same player window.
let boostCtx=null,boostGain=null,boostSource=null;
function ensureBoostGraph(){
  if(boostSource)return true;
  try{boostCtx=new (window.AudioContext||window.webkitAudioContext)();boostSource=boostCtx.createMediaElementSource(video);boostGain=boostCtx.createGain();boostSource.connect(boostGain);boostGain.connect(boostCtx.destination);return true;}
  catch(e){console.warn('[HIB player] volume boost unavailable:',e);boostSource=null;return false;}
}
/* HIB395_LEVEL_CUT_AND_BOOST: the boost slider is now one audio level control with 100% in the middle. Left of the middle turns the sound DOWN below what
 * the volume slider can (some sites are far too loud even at 1% volume), right of it boosts up to 400% as before. The middle is a snap position: let go
 * within a few steps of it and it returns to 100%. Slider position 0..200: 0..100 = 1%..100% (squared, so the quiet end has fine steps), 100..200 = 100%..400%. */
const LEVEL_CENTER=100,LEVEL_SNAP=7,LEVEL_MIN_PCT=1,LEVEL_MAX_PCT=400;
function levelPctFromPos(pos){
  pos=Math.min(200,Math.max(0,Number(pos)||0));
  if(Math.abs(pos-LEVEL_CENTER)<=LEVEL_SNAP)return 100;
  const span=LEVEL_CENTER-LEVEL_SNAP;   /* each side starts where the snap zone ends, so no level is skipped */
  if(pos<LEVEL_CENTER)return Math.min(99,Math.max(LEVEL_MIN_PCT,Math.round(100*Math.pow(pos/span,2))));
  return Math.max(101,Math.round(100+(pos-LEVEL_CENTER-LEVEL_SNAP)/span*(LEVEL_MAX_PCT-100)));
}
function levelPosFromPct(pct){
  pct=Math.min(LEVEL_MAX_PCT,Math.max(LEVEL_MIN_PCT,Number(pct)||100));
  const span=LEVEL_CENTER-LEVEL_SNAP;
  if(pct===100)return LEVEL_CENTER;
  if(pct<100)return Math.min(LEVEL_CENTER-LEVEL_SNAP-1,Math.round(span*Math.sqrt(pct/100)));
  return Math.max(LEVEL_CENTER+LEVEL_SNAP+1,Math.round(LEVEL_CENTER+LEVEL_SNAP+(pct-100)/(LEVEL_MAX_PCT-100)*span));
}
function applyBoost(pct,fromSlider=false){
  const clamped=Math.min(LEVEL_MAX_PCT,Math.max(LEVEL_MIN_PCT,Math.round(Number(pct)||100)));
  if(!fromSlider)boost.value=String(levelPosFromPct(clamped));
  boostLabel.value=clamped+'%';boostLabel.textContent=clamped+'%';
  const boostIcon=$('boostIcon');
  if(boostIcon){const tip=clamped>100?'Audio level: boosted to '+clamped+'%':clamped<100?'Audio level: turned down to '+clamped+'%':'Audio level: 100% (normal)';
   boostIcon.dataset.active=String(clamped>100);boostIcon.dataset.mode=clamped>100?'boost':clamped<100?'cut':'normal';boostIcon.title=tip;boostIcon.setAttribute('aria-label',tip);boost.title=tip+' - drag left for quieter, right for louder; the middle snaps back to 100%';}
  if(clamped===100){if(boostGain)boostGain.gain.value=1;return;}
  if(!ensureBoostGraph())return;
  boostGain.gain.value=clamped/100;
  if(boostCtx.state==='suspended')boostCtx.resume().catch(()=>{});
}
boost.addEventListener('input',()=>{
  if(Math.abs(Number(boost.value)-LEVEL_CENTER)<=LEVEL_SNAP&&boost.value!==String(LEVEL_CENTER))boost.value=String(LEVEL_CENTER);   /* sticks to the middle while dragged across it */
  applyBoost(levelPctFromPos(boost.value),true);
});
/* letting go near the middle puts the thumb exactly on it */
boost.addEventListener('change',()=>{if(Math.abs(Number(boost.value)-LEVEL_CENTER)<=LEVEL_SNAP){boost.value=String(LEVEL_CENTER);applyBoost(100);}});
boost.addEventListener('dblclick',()=>{boost.value=String(LEVEL_CENTER);applyBoost(100);});
function stop(){try{pfClear();}catch(_){}try{fcAbort=true;if(fcUrl)URL.revokeObjectURL(fcUrl);}catch(_){}saveResume(true);clearGate();if(rc355FallbackFrame){rc355FallbackFrame.remove();rc355FallbackFrame=null;}rc355FallbackActive=false;rc355FallbackPending=false;trace('STOP',{engine,started});clearRecovery();recoveryAttempts=0;seekEditing=false;seekTarget=null;seekPending=null;if(hls){try{hls.destroy()}catch(_){}hls=null;}if(dash){try{dash.reset()}catch(_){}dash=null;}video.pause();video.removeAttribute('src');video.load();if(blob){URL.revokeObjectURL(blob);blob=null;}window.hibAssSubtitles?.clear();started=false;}
function useAudio(setting){video.volume=clamp(setting?.volume);desiredMuted=setting?.muted===true;video.muted=desiredMuted;showAudio();applyBoost(Number.isFinite(+setting?.boost)?Math.round(+setting.boost*100):100);}
// Apply bottom anchoring to parsed cues, never by rewriting WebVTT text.
// A cue with an authored line position remains untouched.
function positionParsedCues(track){
 if(!track)return;
 for(const cue of track.cues||[]){
  placeCue(cue);
 }
}
/* RC449: keep the whole cue (every line) above the control bar. The cue box is anchored by its bottom edge at a fixed distance from the bottom of
 * the video, so a two-line cue grows upward instead of its second line sitting under the seek bar. Applied to every showing track (direct and HLS). */
function placeCue(cue){
 try{
  const h=Math.max(120,video.clientHeight||innerHeight);
  const pct=Math.max(40,Math.min(92,100-(78/h)*100));
  if(cue.snapToLines===false&&cue.lineAlign==='end'&&cue.__hibLine===pct)return;
  if(cue.line!=='auto'&&cue.__hibLine===undefined)return; // an authored position stays
  cue.snapToLines=false;cue.lineAlign='end';cue.line=pct;cue.__hibLine=pct;
 }catch(_){/* browser may expose readonly cues */}
}
function placeActiveCues(){
 for(const tr of video.textTracks||[]){
  if(tr.mode!=='showing')continue;
  for(const c of tr.activeCues||[])placeCue(c);
 }
}
video.addEventListener('timeupdate',placeActiveCues);
video.addEventListener('seeked',placeActiveCues);
window.addEventListener('resize',placeActiveCues);
/* RC480: TEXT SUBTITLES (WebVTT / SRT, direct or from HLS) are drawn by HIB itself in a layer whose BOTTOM edge sits just above the control bar. The browser's own cue box is
 * anchored from its top edge in some versions, so a cue that wraps to two lines slid its second line under the bar. Here the whole block is anchored by its bottom line:
 * a wrapped cue grows UPWARD and nothing is ever covered. The tracks are kept in 'hidden' mode (cues still run, the browser draws nothing). */
const capLayer=document.createElement('div');capLayer.id='hib-cap-layer';
capLayer.style.cssText='position:absolute;left:0;right:0;bottom:50px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding:0 4%;pointer-events:none;z-index:2;text-align:center;';
$('player').appendChild(capLayer);
const capAdopted=new WeakSet();
// places the caption layer just above the control bar and sizes its text
function capLayout(){try{const h=$('controls').offsetHeight||42;capLayer.style.bottom=(h+8)+'px';const px=Math.round(Math.max(16,Math.min(140,innerHeight*captionScale/100)));capLayer.style.fontSize=px+'px';capLayer.style.lineHeight='1.25';capLayer.style.fontFamily='Arial,sans-serif';}catch(_){}}
// draws the active subtitle cues into the HIB caption layer (its bottom edge sits above the control bar)
/* HIB SMART TEXT WRAP:
 * Repair orphaned middle lines in plain-text subtitles.
 * Preserve speakers, lyrics, markup, ASS/SSA and cue timing.
 */
/* HIB 3.0.7.2 CAPTION WRAP (plain text subtitles only - styled ASS subtitles are drawn by hibAssSubtitles and are not touched):
 * - The WIDTH is fixed: the box may use up to 92% of the player whatever the font size. A- / A+ change the font size only.
 * - Hard line breaks that the subtitle file put in only to fit a small screen are joined back into flowing text, then wrapped here to that width
 *   (dialogue dashes, speaker labels, [sound] notes and lyric marks still start a new line).
 * - The wrapped lines are balanced (equal-looking lines, no one-word last line) and written with explicit breaks, so the result does not depend on the
 *   browser's own wrapping (text-wrap:balance narrowed the box to about 40% of the video and produced 5-8 line subtitles). */
const hibCapCtx=document.createElement('canvas').getContext('2d');
const hibCapCjk=/[⺀-鿿가-힯豈-﫿＀-￯　-〿]/;
const hibCapNoStart=/^[、。，．,.!?！？：；:;)\]）］｝」』】〉》〕…‥ー・゛゜ゝゞヽヾ々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ%]/;
function hibCapTokens(text){
 const raw=text.match(/[⺀-鿿가-힯豈-﫿＀-￯　-〿]|[^\s⺀-鿿가-힯豈-﫿＀-￯　-〿]+|\s+/g)||[];
 const out=[];
 for(const t of raw){
  if(/^\s+$/.test(t)){out.push({t:' ',space:true});continue;}
  if(out.length&&!out[out.length-1].space&&t.length===1&&hibCapCjk.test(t)&&hibCapNoStart.test(t)){out[out.length-1].t+=t;continue;}   // no line may start with a closing mark
  out.push({t,space:false});
 }
 return out;
}
function hibCapGreedy(tokens,W,m){
 const lines=[];let cur='';
 const push=()=>{if(cur.trim())lines.push(cur.trim());cur='';};
 for(const k of tokens){
  if(k.space){if(cur)cur+=' ';continue;}
  const test=cur+k.t;
  if(cur&&m(test.trimEnd())>W){push();cur=k.t;}else cur=test;
 }
 push();return lines;
}
/* wraps one paragraph to at most W pixels, then narrows W as far as it can without adding a line, so the lines come out even */
function hibCapWrap(text,W,m){
 const tokens=hibCapTokens(text);if(!tokens.length)return [];
 const first=hibCapGreedy(tokens,W,m);
 if(first.length<2)return first;
 let lo=0,hi=W;for(const k of tokens)if(!k.space)lo=Math.max(lo,Math.min(W,m(k.t)));
 let best=first;
 for(let i=0;i<14&&hi-lo>2;i++){const mid=(lo+hi)/2;const r=hibCapGreedy(tokens,mid,m);if(r.length<=first.length){best=r;hi=mid;}else lo=mid;}
 return best;
}
function hibCapParagraphs(raw){
 const lines=String(raw||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 const paras=[];
 for(const l of lines){
  const startsNew=/^[-–—♪♫\[(（【]/.test(l)||/^[A-Z][A-Za-z0-9 .'’]{0,18}:\s/.test(l);
  if(!paras.length||startsNew||/[♪♫]$/.test(paras[paras.length-1]))paras.push(l);
  else{const prev=paras[paras.length-1];paras[paras.length-1]=prev+((hibCapCjk.test(prev.slice(-1))||hibCapCjk.test(l[0]))?'':' ')+l;}
 }
 return paras;
}
function hibCapPlainText(cue,fragment,widthPx,fontPx){
 if(fragment.querySelector('*'))return null;                           // styled (italic / colour / voice) cue: left to the browser
 const raw=fragment.textContent||String(cue.text||'');
 try{
  hibCapCtx.font=fontPx+'px Arial,sans-serif';
  const m=s=>hibCapCtx.measureText(s).width;
  const out=[];for(const p of hibCapParagraphs(raw))out.push(...hibCapWrap(p,widthPx,m));
  return out.length?out.join('\n'):null;
 }catch(_){return null;}
}
/* HIB 3.0.7.5 ONE LANGUAGE INSIDE A MIXED TRACK: some subtitle files carry two languages in the SAME track (a Japanese cue, a duplicate of it, and the English cue all active
 * at the same time). When a track really mixes CJK and Latin-script cues, only the cues in the wanted language are drawn (the selected track's language, else the
 * Subtitle language setting, default English), and identical cues are drawn once. A track that holds only one script is never filtered. */
const hibCapScriptOf=t=>{let c=0,l=0;for(const ch of String(t||'').replace(/<[^>]+>/g,'')){if(hibCapCjk.test(ch))c++;else if(/[A-Za-zÀ-ɏ]/.test(ch))l++;}return c>l?'cjk':(l>0?'latin':'other');};
const hibCapMixed=new WeakMap();
function hibCapTrackIsMixed(tr){
 try{
  const cues=tr.cues;if(!cues||!cues.length)return false;
  const hit=hibCapMixed.get(tr);if(hit&&hit.n===cues.length)return hit.mixed;
  let cjk=0,latin=0;for(let i=0;i<cues.length;i++){const k=hibCapScriptOf(cues[i].text);if(k==='cjk')cjk++;else if(k==='latin')latin++;}
  const mixed=cjk>=3&&latin>=3;hibCapMixed.set(tr,{n:cues.length,mixed});return mixed;
 }catch(_){return false;}
}
const hibCapCjkLang=/^(ja|jp|jpn|japanese|zh|chi|zho|chinese|ko|kor|korean)/i;
function hibCapWantedScript(){
 let lang='',alt=false;
 try{const cid=String(subCurrent||'');alt=/\|alt$/.test(cid);const cur=subTracks.find(t=>t.id===cid.replace(/\|alt$/,''));lang=String((cur&&cur.lang)||'');}catch(_){}
 if(!lang){try{lang=String(subPrefLang||'en');}catch(_){lang='en';}}
 if(/^(auto|off)$/i.test(lang))lang='en';
 const primary=hibCapCjkLang.test(lang)?'cjk':'latin';
 return alt?(primary==='cjk'?'latin':'cjk'):primary;   // 3.0.7.8: the '|alt' choice in the selector is the OTHER language of a track that carries two
}
/* HIB 3.0.7.8: a subtitle file that carries two languages (CJK + Latin cues) is listed in the selector TWICE: once per language. Returns null when it is not mixed. */
function hibCapVttMixed(text){
 try{
  let cjk=0,latin=0,kana=false,hangul=false;
  for(const block of String(text||'').split(/\r?\n\r?\n/)){
   const lines=block.split(/\r?\n/);const i=lines.findIndex(l=>l.includes('-->'));if(i<0)continue;
   const payload=lines.slice(i+1).join(' ');const k=hibCapScriptOf(payload);
   if(k==='cjk'){cjk++;if(/[぀-ヿ]/.test(payload))kana=true;if(/[가-힯]/.test(payload))hangul=true;}else if(k==='latin')latin++;
  }
  return cjk>=3&&latin>=3?{cjkName:kana?'Japanese':hangul?'Korean':'Chinese'}:null;
 }catch(_){return null;}
}
function hibCapActiveCues(tr){
 let cues=[...(tr.activeCues||[])];
 if(cues.length>1||hibCapTrackIsMixed(tr)){
  if(hibCapTrackIsMixed(tr)){const want=hibCapWantedScript();cues=cues.filter(c=>hibCapScriptOf(c.text)===want);}
  const seen=new Set();cues=cues.filter(c=>{const k=String(c.text||'').replace(/\s+/g,' ').trim();if(seen.has(k))return false;seen.add(k);return true;});
 }
 return cues;
}
function capRender(){
 try{
  const frag=document.createDocumentFragment();
  /* HIB 3.0.7.4: ONE language at a time. When HIB's own subtitle selector is in charge (it lists the available languages), only the track it attached - the one chosen
   * in the selector - is drawn; any other text track the stream or page carries (e.g. a Japanese track beside the English one) is ignored, and 'Subtitles off' / a styled
   * ASS choice draws no text track at all. With no selector (native tracks only) a single track is drawn, English first. */
  let managed=false;try{managed=subTracks.length>0;}catch(_){}
  const own=video.querySelector('track[data-hib]');const ownTrack=own&&own.track||null;
  let drawn=[...(video.textTracks||[])].filter(tr=>capAdopted.has(tr)&&tr.mode!=='disabled');
  if(managed)drawn=drawn.filter(tr=>tr===ownTrack);
  else if(drawn.length>1)drawn=[drawn.find(tr=>/^en/i.test(tr.language||''))||drawn[0]];
  for(const tr of drawn){
   for(const c of hibCapActiveCues(tr)){
    /* HIB 3.0.7.1/3.0.7.2: the caption line was capped at 42ch (about 60% of the video at the usual size, so a long cue wrapped into 6-8 lines). It may now use the whole caption layer (92% of the player: the layer has 4% padding each side); text-wrap:balance still keeps wrapped lines even. */
    /* RC511: the row is FULL WIDTH and centred. Sized to its own content (fit-content) Firefox measured the row from the FIRST line only, so a two-line cue wrapped into three ('houses.' alone on a third line); a full-width row wraps only when a line really is wider than the screen. */
    const line=document.createElement('div');line.style.cssText='display:block;width:100%;box-sizing:border-box;text-align:center;color:rgba(255,255,255,.97);background:transparent;padding:.02em .3em;-webkit-box-decoration-break:clone;box-decoration-break:clone;font-family:Arial,sans-serif;font-weight:600;-webkit-text-stroke:1px #171717;text-shadow:0 2px 3px rgba(0,0,0,.72);white-space:pre-line;overflow-wrap:anywhere;';
    try{
      const fragment=c.getCueAsHTML();
      const fontPx=parseFloat(capLayer.style.fontSize)||24;
      const avail=Math.max(200,capLayer.clientWidth*0.92-fontPx*0.6);   // fixed share of the player: the font size never changes the width
      const wrapped=hibCapPlainText(c,fragment,avail,fontPx);
      if(wrapped!==null){line.textContent=wrapped;line.style.whiteSpace='pre';}   /* HIB 3.0.7.3: the box itself is a FIXED width (the whole caption layer) for every cue and every font size; only the text inside it changes */
      else line.appendChild(fragment);
     }catch(_){line.textContent=String(c.text||'').replace(/<[^>]+>/g,'');}
    const row=document.createElement('div');row.style.cssText='width:100%;max-width:100%;margin:2px 0;text-align:center;';row.appendChild(line);frag.appendChild(row);
   }
  }
  capLayer.replaceChildren(frag);capLayout();
 }catch(_){}
}
// takes over every showing text track: hidden for the browser, drawn by HIB
function capAdoptTracks(){
 for(const tr of video.textTracks||[]){
  if(tr.kind!=='subtitles'&&tr.kind!=='captions')continue;
  if(!capAdopted.has(tr)){capAdopted.add(tr);tr.addEventListener('cuechange',capRender);}
  if(tr.mode==='showing')tr.mode='hidden';
 }
 capRender();
}
setInterval(capAdoptTracks,400);video.addEventListener('timeupdate',capRender);window.addEventListener('resize',capLayout);capLayout();
function attachDirectVtt(text,name){
 window.hibDlShown={text:String(text||''),label:name||'English'};   // 3.1.388: the subtitle text on screen is always offered to Download, however it arrived
 if(blob)URL.revokeObjectURL(blob);
 const old=video.querySelector('track[data-hib]');old?.remove();
 blob=URL.createObjectURL(new Blob([text],{type:'text/vtt'}));
 const t=document.createElement('track');
 t.dataset.hib='true';t.kind='subtitles';t.srclang='en';t.label=name||'English';t.default=true;t.src=blob;
 // Some browsers load tracks only after textTrack mode is enabled.
 video.append(t);t.track.mode='hidden';
 t.addEventListener('load',()=>{t.track.mode='hidden';});
 captions.hidden=false;captions.disabled=false;captions.title='Toggle subtitles';
}

/* RC441  SUBTITLE TRACKS + SELECTOR + DEFAULT LANGUAGE.
 * Every subtitle source registers its tracks here: the HLS manifest (EXT-X-MEDIA .vtt entries) and the page / scan (message 'subtitle-tracks' from the
 * window, list built by the background). Each track has a language code (from the manifest's LANGUAGE/NAME, the address, or the script of its text).
 * A <select> next to the CC button lists "Off" + the tracks and switches at once. The track shown at start is chosen by the DEFAULT LANGUAGE setting
 * (storage hibSubtitleLang, popup -> Video Playback Settings -> Subtitle language): 'en' (default), another language code, 'auto' (first track) or 'off'.
 * For English with no English track, a track of UNKNOWN Latin-script language is used; otherwise nothing is shown (the selector still lists the rest),
 * so a foreign track (Arabic, ...) can never appear just because it came first. */
const subSel=document.createElement('select');
subSel.id='subsel';subSel.hidden=true;subSel.title='Subtitles';
subSel.style.cssText='max-width:130px;margin-left:6px;background:#1b2430;color:#fff;border:1px solid #556;border-radius:6px;padding:2px 4px;font:12px system-ui;';
captions.after(subSel);
const LANG_LABEL={cs:'Czech',da:'Danish',fi:'Finnish',hu:'Hungarian',nl:'Dutch',pl:'Polish',ro:'Romanian',sv:'Swedish',uk:'Ukrainian',no:'Norwegian',bg:'Bulgarian',hr:'Croatian',sk:'Slovak',sl:'Slovenian',sr:'Serbian',ca:'Catalan',ms:'Malay',fa:'Persian',bn:'Bengali',ta:'Tamil',en:'English',ar:'Arabic',ja:'Japanese',es:'Spanish',fr:'French',de:'German',pt:'Portuguese',it:'Italian',ru:'Russian',ko:'Korean',zh:'Chinese',id:'Indonesian',th:'Thai',vi:'Vietnamese',tr:'Turkish',hi:'Hindi',he:'Hebrew',el:'Greek'};
const LANG_TOKEN={cs:'cs',da:'da',fi:'fi',hu:'hu',nl:'nl',pl:'pl',ro:'ro',sv:'sv',uk:'uk',no:'no',bg:'bg',hr:'hr',sk:'sk',sl:'sl',sr:'sr',ca:'ca',ms:'ms',fa:'fa',bn:'bn',ta:'ta',he:'he',el:'el',cze:'cs',dan:'da',fin:'fi',hun:'hu',nld:'nl',dut:'nl',pol:'pl',ron:'ro',rum:'ro',swe:'sv',ukr:'uk',nor:'no',czech:'cs',danish:'da',finnish:'fi',hungarian:'hu',dutch:'nl',polish:'pl',romanian:'ro',swedish:'sv',ukrainian:'uk',hebrew:'he',greek:'el',en:'en',eng:'en',english:'en',ar:'ar',ara:'ar',arabic:'ar',ja:'ja',jp:'ja',jpn:'ja',japanese:'ja',es:'es',spa:'es',spanish:'es',fr:'fr',fra:'fr',fre:'fr',french:'fr',de:'de',deu:'de',ger:'de',german:'de',pt:'pt',por:'pt',portuguese:'pt',it:'it',ita:'it',italian:'it',ru:'ru',rus:'ru',russian:'ru',ko:'ko',kor:'ko',korean:'ko',zh:'zh',zho:'zh',chi:'zh',chinese:'zh',id:'id',ind:'id',indonesian:'id',th:'th',tha:'th',thai:'th',vi:'vi',vie:'vi',vietnamese:'vi',tr:'tr',tur:'tr',turkish:'tr',hi:'hi',hin:'hi',hindi:'hi'};
let subTracks=[],subCurrent='off',subDefaultApplied=false,subDefaultTries=0,subPrefLang='en',subSeq=0;
browser.storage.local.get('hibSubtitleLang').then(v=>{if(typeof v.hibSubtitleLang==='string')subPrefLang=v.hibSubtitleLang;}).catch(()=>{});
function subLangFromName(...parts){
 /* RC508: parts are (language, name, label, url). language and label are explicit tags: every word counts. A file NAME or an ADDRESS also holds the TITLE, and a title
  * word ('Honi de Yatte Mitara' = 'de', 'id', 'it', 'hi' ...) must never be read as a language, so there only (a) a SUFFIX tag counts: one of the last 3 pieces before the
  * extension, read from the end, a 2-letter code glued by . _ - [ ( not by spaces; and (b) a folder that IS the language ('en', 'eng/', 'english', 'subs-en'). */
 const strictPath=raw=>{
  const segs=raw.split('/').filter(Boolean);
  const file=(segs.pop()||'').replace(/\.[a-z0-9]{2,4}$/,'');
  const pieces=[...file.matchAll(/([^a-z]*)([a-z]+)/g)].map(m=>({delim:m[1],tok:m[2]}));
  for(const pc of pieces.slice(-3).reverse()){
   if(!LANG_TOKEN[pc.tok]||pc.tok.length<2)continue;
   if(pc.tok.length===2&&!/[._\-\[(]$/.test(pc.delim))continue;
   return LANG_TOKEN[pc.tok];
  }
  for(const seg of segs.reverse()){
   const m=seg.trim().match(/^(?:(?:subs?|subtitles?|captions?|srt|vtt)[ ._-]*)?([a-z]{2,})$/);
   if(m&&LANG_TOKEN[m[1]])return LANG_TOKEN[m[1]];
  }
  return null;
 };
 for(let i=0;i<parts.length;i++){
  let str=String(parts[i]||'').toLowerCase();if(!str)continue;
  if(i===1||i===3){try{if(/^https?:/.test(str))str=decodeURIComponent(new URL(str).pathname);}catch(_){}const r=strictPath(str);if(r)return r;continue;}
  for(const tok of str.split(/[^a-z]+/)){if(tok.length>=2&&LANG_TOKEN[tok])return LANG_TOKEN[tok];}
 }
 return null;
}
function subTrackLabel(tr){
 const name=(LANG_LABEL[tr.lang]||(tr.lang?tr.lang.toUpperCase():'')||tr.label||'Subtitles');
 return tr.kind==='ass'||tr.format==='ass'?name+' (styled)':name;
}
function rebuildSubSelect(){
 subSel.replaceChildren();
 const off=document.createElement('option');off.value='off';off.textContent='Subtitles off';subSel.append(off);
 for(const tr of subTracks){
  const o=document.createElement('option');o.value=tr.id;o.textContent=subTrackLabel(tr);subSel.append(o);
  if(tr.mixed){const primaryCjk=hibCapCjkLang.test(String(tr.lang||subPrefLang||'en'));const a2=document.createElement('option');a2.value=tr.id+'|alt';a2.textContent=primaryCjk?'English':tr.mixed.cjkName;subSel.append(a2);}   // HIB 3.0.7.8: the other language inside the same file
 }
 subSel.value=subCurrent;subSel.hidden=!subTracks.length;
 if(subTracks.length){captions.hidden=false;captions.disabled=false;}
}
function clearSubtitleDisplay(){
 try{subTracks.forEach(t=>{t.__attachedId=null;});}catch(_){}
 const old=video.querySelector('track[data-hib]');old?.remove();
 try{window.hibAssSubtitles?.clear?.();}catch(_){}
}
async function applySubTrack(id){
 subCurrent=id;subSel.value=id;
 if(id==='off'){clearSubtitleDisplay();return;}
 const baseId=String(id).replace(/\|alt$/,'');
 const tr=subTracks.find(x=>x.id===baseId);if(!tr)return;
 if(id!==baseId&&video.querySelector('track[data-hib]')&&tr.__attachedId===tr.id){capRender();return;}   // same file, other language: nothing to reload
 try{
  if(tr.kind==='ass'||tr.format==='ass'){
   const u=new URL(tr.url);if(u.protocol!=='https:')throw Error('Invalid ASS URL');
   const response=await fetch(u.href,{credentials:'omit'});if(!response.ok)throw Error('HTTP '+response.status);
   const txt=await response.text();if(txt.length>3000000||!/^\s*(?:\uFEFF)?\[Script Info\]/i.test(txt))throw Error('Not an ASS subtitle document');
   if(subCurrent!==id)return;                          // the user already chose another track while this one was loading
   clearSubtitleDisplay();
   const count=window.hibAssSubtitles.attach(txt);status('ASS_SUBTITLES_READY',count+' subtitle events');
  }else{
   let text=tr.text;
   if(typeof text!=='string'){const r=await fetch(tr.url,{credentials:'omit'});if(!r.ok)throw Error('HTTP '+r.status);text=await r.text();}
   text=String(text).replace(/^\uFEFF/,'');
   if(!/^WEBVTT(?:\s|$)/.test(text))throw Error('Subtitle response is not WebVTT');
   if(subCurrent!==id)return;
   clearSubtitleDisplay();
   attachDirectVtt(text,subTrackLabel(tr));tr.__attachedId=tr.id;
   if(tr.mixed===undefined){tr.mixed=hibCapVttMixed(text);if(tr.mixed)rebuildSubSelect();}   // text that arrived with the track / was fetched just now
  }
 }catch(e){console.warn('[HIB 1.0.1 caption]','SUBTITLE_TRACK_FAILED',String(e));send('error',{code:'SUBTITLE_FETCH',detail:String(e)});}
}
function chooseDefaultSubTrack(){
 const pref=subPrefLang||'en';
 if(pref==='off')return 'off';
 if(pref==='auto')return subTracks[0]?.id||'off';
 const exact=subTracks.find(t=>t.lang===pref);if(exact)return exact.id;
 if(pref==='en'){const latin=subTracks.find(t=>!t.lang&&t.latin!==false);if(latin)return latin.id;}
 return 'off';
}
/* A track is listed ONLY when it is really available: a track that came with its text is; a track that is just an address (HLS manifest entry) is fetched
 * first and dropped when the request fails or the answer is not WebVTT / ASS. So a video offering Arabic, English and Japanese lists exactly those three. */
async function probeSubTrack(tr){
 try{
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),9000);
  try{
   const r=await fetch(tr.url,{credentials:'omit',signal:ctrl.signal});if(!r.ok)return false;
   const text=String(await r.text()).replace(/^﻿/,'');
   if(tr.kind==='ass'||tr.format==='ass')return /^\s*\[Script Info\]/i.test(text);
   if(!/^WEBVTT(?:\s|$)/.test(text))return false;
   tr.text=text;tr.mixed=hibCapVttMixed(text);return true;
  }finally{clearTimeout(timer);}
 }catch(_){return false;}
}
/* list: [{kind:'vtt'|'ass'|'srt', url?, text?, label?, lang?, name?, latin?}] ; merged with the tracks already known (same address = same track) */
function registerSubTracks(list){
 const fresh=[];
 for(const raw of list||[]){
  if(!raw||(!raw.url&&typeof raw.text!=='string'))continue;
  if(raw.url&&subTracks.some(t=>t.url===raw.url)||fresh.some(t=>t.url&&t.url===raw.url))continue;
  const text=typeof raw.text==='string'?raw.text:undefined;
  const lang=raw.lang||subLangFromName(raw.language,raw.name,raw.label,raw.url)||null;
  fresh.push({id:'t'+(++subSeq),kind:raw.kind||(/\.ass(?:$|[?#])/i.test(String(raw.url||''))?'ass':'vtt'),format:raw.format,url:raw.url,text,label:raw.label||raw.name||'Subtitles',lang,latin:raw.latin,mixed:(text&&!/^\s*\[Script Info\]/i.test(text))?hibCapVttMixed(text):undefined});
 }
 Promise.all(fresh.map(async tr=>((typeof tr.text==='string'||tr.kind==='ass'&&!tr.url)?true:await probeSubTrack(tr)))).then(ok=>{
  fresh.forEach((tr,i)=>{if(ok[i])subTracks.push(tr);});
  rebuildSubSelect();
  if(!subDefaultApplied&&subTracks.length){const pick=chooseDefaultSubTrack();if(pick!=='off'||subPrefLang==='off'||++subDefaultTries>=3)subDefaultApplied=true;if(pick!=='off'||subDefaultApplied)void applySubTrack(pick);}   // RC472: a first batch without the preferred language no longer ends the default for good
 });
}
subSel.addEventListener('change',()=>{void applySubTrack(subSel.value);});

/* RC444  HLS MASTER WITHOUT .vtt SUBTITLE ENTRIES.
 * hentaihaven's master playlist lists its subtitles as  #EXT-X-MEDIA:TYPE=SUBTITLES,URI="s/en.vtt"  (a WebVTT FILE, not an HLS playlist). hls.js loads
 * the default one as a playlist, fails with a FATAL "levelParsingError: Missing format identifier #EXTM3U" and aborts the video downloads, so the video
 * stayed at 0:00 (or recovered only after "HLS reconnecting" messages). Now the master is read first: its .vtt subtitle entries are taken out (they
 * become tracks of the subtitle selector instead) and the playlist is handed to hls.js with every address made absolute (as a blob: URL). A master
 * without such entries, or any failure here, uses the original address unchanged. */
async function hibPrepareHlsSource(url){
 if(window.hibCompanionOrig)return url;   // the companion's stream is a plain media playlist, loaded through the background page
 try{
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),8000);
  let text;
  try{const r=await fetch(url,{credentials:'include',signal:ctrl.signal});if(!r.ok)return url;text=await r.text();}finally{clearTimeout(timer);}
  if(!/^#EXTM3U/.test(text)||!/#EXT-X-STREAM-INF/.test(text))return url;
  const subs=[],out=[];
  const abs=u=>{try{return new URL(u,url).href;}catch(_){return u;}};
  for(const line of text.split(/\r?\n/)){
   if(/^#EXT-X-MEDIA:/.test(line)&&/TYPE=SUBTITLES/i.test(line)){
    const uri=(line.match(/URI="([^"]+)"/i)||[])[1];
    if(uri&&/\.vtt(?:[?#]|$)/i.test(uri)){
     subs.push({kind:'vtt',url:abs(uri),name:(line.match(/NAME="([^"]*)"/i)||[])[1],language:(line.match(/LANGUAGE="([^"]*)"/i)||[])[1]});
     continue;                                           // dropped from the playlist hls.js sees
    }
   }
   if(line.startsWith('#')){
    out.push(line.replace(/URI="([^"]+)"/g,(m,u)=>'URI="'+abs(u)+'"').replace(/,SUBTITLES="[^"]*"/,''));
   }else out.push(line.trim()?abs(line.trim()):line);
  }
  if(!subs.length)return url;
  registerSubTracks(subs.map(x=>({kind:'vtt',url:x.url,name:x.name,language:x.language,label:x.name||x.language})));
  trace('HLS_MASTER_REWRITTEN',{subtitleEntries:subs.length});
  return URL.createObjectURL(new Blob([out.join('\n')],{type:'application/vnd.apple.mpegurl'}));
 }catch(e){trace('HLS_MASTER_REWRITE_FAILED',{error:String(e).slice(0,120)});return url;}
}
async function attachManifestCaptions(subtitleEntries){
 // An EXT-X-MEDIA subtitle entry may point straight at a WebVTT file instead of an HLS subtitle playlist; hls.js cannot play that, so it is loaded here.
 for(const entry of (subtitleEntries||[]).slice(0,4)){
  let vtt;try{const u=new URL(entry?.url||'');if(u.protocol!=='https:'||!/\.vtt$/i.test(u.pathname))continue;vtt=u.href;}catch(_){continue;}
  try{console.info('[HIB 1.0.1 caption]','MANIFEST_VTT',new URL(vtt).pathname);const r=await fetch(vtt,{credentials:'omit'});if(!r.ok)throw Error('HTTP '+r.status);const text=await r.text();if(!/^WEBVTT(?:\s|$)/.test(text.replace(/^﻿/,'')))throw Error('Subtitle response is not WebVTT');attachDirectVtt(text,entry.name||entry.lang||'Subtitles');console.info('[HIB 1.0.1 caption]','SUBTITLES_READY');send('status',{code:'SUBTITLES_READY'});return;}
  catch(e){console.warn('[HIB 1.0.1 caption]','SUBTITLE_FETCH',String(e));send('error',{code:'SUBTITLE_FETCH',detail:String(e)});}
 }
}
// The player must play whatever a video site's scan verified, however the address is written. An address that does not look like a plain
// video file is checked by its first bytes: "#EXTM3U" is HLS, "<MPD" is DASH (an extension-less /hls/<id> address, a /stream/<token> ...).
async function sniffEngine(url,engine){
 if(engine!=='html5'||/\.(?:mp4|m4v|webm|ogv|ogg|mov|mkv)(?:[?#]|$)/i.test(url))return engine;
 try{
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),4000);
  try{
   const r=await fetch(url,{headers:{Range:'bytes=0-2047'},credentials:'include',signal:ctrl.signal});
   const ct=(r.headers.get('content-type')||'').toLowerCase();
   const head=(await r.text()).slice(0,2048).replace(/^﻿/,'').trimStart();
   if(head.startsWith('#EXTM3U')||/mpegurl/.test(ct)){trace('SNIFFED_HLS',{url});return 'hls';}
   if(/<MPD[\s>]/i.test(head)||/dash\+xml/.test(ct)){trace('SNIFFED_DASH',{url});return 'dash';}
  }finally{clearTimeout(timer);}
 }catch(e){trace('SNIFF_FAILED',{error:String(e).slice(0,80)});}
 return engine;
}
// RC355: isolated HEVC-on-native-decode-failure bridge. No HLS/DASH interception.
/* HIB 3.1.97  OPTIONAL FFmpeg COMPANION: when the video cannot be played by the browser or by HIB's software decoder, and the user switched the companion on in Tools, the file is handed to the companion
 * (through the background page), which converts it on the fly to H.264 + AAC and serves it as an HLS stream on 127.0.0.1. The player then plays that stream with its normal HLS engine; the Download button
 * still saves the ORIGINAL file. Anything that goes wrong returns false and the player behaves exactly as without the companion. */
let fcPort=null,fcSeq=0;const fcWait=new Map();
function fcGetPort(){   // one connection to the background page for all the companion's requests
 if(fcPort)return fcPort;
 const p=browser.runtime.connect({name:'hib-fc'});fcPort=p;
 p.onMessage.addListener(m=>{const w=m&&fcWait.get(m.id);if(w){fcWait.delete(m.id);w(m);}});
 p.onDisconnect.addListener(()=>{if(fcPort===p)fcPort=null;for(const [,w] of fcWait)w({ok:false,status:0,error:'the connection to the add-on background page closed'});fcWait.clear();});
 return p;
}
class HibFcLoader{   // hls.js loader for the companion's stream: every request goes through the background page (see hib_companion_bg.js)
 constructor(){this.stats={aborted:false,loaded:0,retry:0,total:0,chunkCount:0,bwEstimate:0,loading:{start:0,first:0,end:0},parsing:{start:0,end:0},buffering:{start:0,first:0,end:0}};this.context=null;this.dead=false;this.id=0;}
 destroy(){this.abort();}
 abort(){
  if(this.dead)return;this.dead=true;this.stats.aborted=true;
  if(this.id&&fcWait.has(this.id)){fcWait.delete(this.id);try{fcPort&&fcPort.postMessage({type:'abort',id:this.id});}catch(_){}}   // the old request is cancelled at once (a seek)
 }
 getCacheAge(){return null;}
 getResponseHeader(){return null;}
 load(context,config,callbacks){
  this.context=context;const st=this.stats;st.loading.start=performance.now();
  const text=context.responseType!=='arraybuffer',id=++fcSeq;this.id=id;
  fcWait.set(id,r=>{
   try{trace('FC_HTTP',{part:String(context.url).split('/').pop(),totalMs:Math.round(performance.now()-st.loading.start),bgMs:r&&r.bgMs,ok:!!(r&&r.ok)});}catch(_){}
   if(this.dead)return;
   if(!r||!r.ok){callbacks.onError({code:(r&&r.status)||0,text:String((r&&r.error)||'the companion did not answer')},context,null,st);return;}
   st.loading.first=performance.now();st.loading.end=st.loading.first+1;
   const n=text?String(r.data).length:r.data.byteLength;st.loaded=st.total=n;
   callbacks.onSuccess({url:context.url,data:r.data},st,context,null);
  });
  try{fcGetPort().postMessage({type:'http',id,url:context.url,text});}
  catch(e){fcWait.delete(id);if(!this.dead)callbacks.onError({code:0,text:String(e&&e.message||e)},context,null,st);}
 }
}
async function hibFcTake(rawUrl,why){
 if(window.__hibFcBusy)return true;window.__hibFcBusy=true;setTimeout(()=>{window.__hibFcBusy=false;},8000);   /* one companion open at a time (a second open replaced the running one) */
 try{
  const st=await browser.storage.local.get('hibFfmpegCompanionEnabled');
  if(st.hibFfmpegCompanionEnabled!==true)return false;
  status('COMPANION','Converting with the FFmpeg companion…');
  const r=await browser.runtime.sendMessage({type:'hib-fc-open',url:rawUrl,referer:String(hibPageDest||'')});
  if(!r||!r.ok){window.hibFcError=String((r&&r.error)||'no answer');trace('FFMPEG_COMPANION_UNAVAILABLE',{error:window.hibFcError,needPermission:!!(r&&r.needPermission)});return false;}
  trace('FFMPEG_COMPANION_OPENED',{why:String(why).slice(0,80),duration:r.duration,video:r.video,audio:r.audio});
  window.hibFcError='';window.hibCompanionOrig=rawUrl;window.hibCompanionSid=r.sid;try{const v=r.video||{},pf=String(v.pix_fmt||''),mp=(v.w||1920)*(v.h||1080)/1e6*(v.fps||24),T=/444|12le|12be/.test(pf)?120:(/422|10le|10be/.test(pf)?200:350);window.hibCompGuess=Math.max(0.1,T/Math.max(1,mp));}catch(_){window.hibCompGuess=1;}hibCompStart();
  try{window.HibHevcSoft&&window.HibHevcSoft.stop();}catch(_){}
  rc355FallbackActive=false;rc355FallbackPending=false;rc355Failed=false;started=false;
  try{video.removeAttribute('src');video.load();}catch(_){}
  window.hibFcPlaylist=r.playlist;
  start(r.playlist,'hls');
  say2Fc('Playing through the FFmpeg companion: converted to H.264 ('+(r.video&&r.video.w?r.video.w+'×'+r.video.h:'')+(r.video&&r.video.pix_fmt?' '+r.video.pix_fmt:'')+')');
  window.addEventListener('pagehide',()=>{try{browser.runtime.sendMessage({type:'hib-fc-close',sid:r.sid});}catch(_){}},{once:true});
  return true;
 }catch(e){window.hibFcError=String(e&&e.message||e);trace('FFMPEG_COMPANION_FAILED',{error:window.hibFcError});return false;}
}
function say2Fc(t){try{message.textContent=t;setTimeout(()=>{try{if(message.textContent===t)message.textContent='';}catch(_){}},7000);}catch(_){}}
let rc355Info=null,rc355FallbackActive=false,rc355FallbackPending=false,rc355FallbackFrame=null,rc355Tried=false,rc355Failed=false;
/* 3.2.404 DASH SOUND WITHOUT PICTURE: the browser's DASH player can leave an HEVC video track out (black screen, sound playing) - typically when the manifest names the codec only as "hvc1".
 * HIB then feeds the segments itself through the HEVC path: the browser's own decoder first (with the full codec name), software decoding when that fails. Decided by what the player shows, never by site. */
let hibDashBlack=null,hibDashBlackTried=false;
function hibDashBlackTick(){
 const f=frameStats();
 if(!(engine==='dash'&&started&&dash&&!hibDashBlackTried&&!video.mediaKeys&&!video.paused&&!video.seeking&&video.readyState>=2&&!video.videoWidth&&!video.videoHeight&&!f.total)){hibDashBlack=null;return;}
 if(hibDashBlack===null||video.currentTime<hibDashBlack){hibDashBlack=video.currentTime;return;}
 if(video.currentTime-hibDashBlack<2)return;
 hibDashBlackTried=true;void hibDashHevcFallback();
}
setInterval(hibDashBlackTick,1000);
async function hibDashHevcFallback(){
 const url=lastSource&&lastSource.url,instance=dash;
 if(!url||!window.HibHevcSoft||!window.hibDashDownloadPlan)return;
 let v,a,selection;
 try{
  const r=await fetch(url,{credentials:'include'});if(!r.ok)throw Error('manifest HTTP '+r.status);
  const text=await r.text(),base=r.url||url;
  const heights=[...new DOMParser().parseFromString(text,'application/xml').getElementsByTagName('Representation')].map(x=>Number(x.getAttribute('height'))).filter(h=>h>0);
  if(!heights.length)return;                       // sound-only manifest: nothing is missing
  const best=hibQualityChoose(heights.map(h=>({h})),hibQualityPref);
  selection={video:{height:best.h,width:0,bitrate:0},audio:{}};
  [v,a]=window.hibDashDownloadPlan(text,base,selection);
  if(!/^(?:hvc1|hev1)/i.test(v.codec)){trace('DASH_BLACK_NOT_HEVC',{codec:v.codec});return;}
  const timed=p=>p&&p.jobs[0].role==='init'&&p.jobs.slice(1).every(j=>Number.isFinite(j.t)&&j.d>0)&&Math.abs(p.jobs[1].t)<1;
  if(!timed(v)||(a&&!timed(a)))throw Error('this manifest layout is not handled yet');
 }catch(e){trace('DASH_HEVC_FALLBACK_UNAVAILABLE',{reason:String(e&&e.message||e)});message.textContent='This browser shows no picture for this DASH video. Use Download to watch the file.';return;}
 if(dash!==instance||lastSource?.url!==url)return;
 const resumeAt=video.currentTime;
 trace('DASH_HEVC_FALLBACK',{codec:v.codec,segments:v.jobs.length-1,t:Math.round(resumeAt)});
 message.textContent='No picture from the DASH player: opening the HEVC video directly...';
 rc355FallbackActive=true;window.hibDashFallbackSelection=selection;clearGate();clearRecovery();
 dash=null;try{instance.reset();}catch(_){}
 try{document.getElementById('hibDashLevel')?.remove();}catch(_){}
 const part=p=>p&&{codec:p.codec,fps:p.fps,init:p.jobs[0],segs:p.jobs.slice(1)};
 try{
  const got=await window.HibHevcSoft.start({url,video,resumeAt,trace,tryPassthrough:true,dash:{video:part(v),audio:part(a)}});
  trace('DASH_HEVC_PLAYING',{mode:got.mode,w:got.width,h:got.height});
  message.textContent=got.mode==='pass'?'':'Decoding HEVC in software';
  setTimeout(()=>{if(message.textContent==='Decoding HEVC in software')message.textContent='';},6000);
  status('PLAYING');void playSafely();
 }catch(e){
  try{window.HibHevcSoft.stop();}catch(_){}
  trace('DASH_HEVC_FALLBACK_FAILED',{reason:String(e&&e.message||e)});
  message.textContent='The HEVC picture could not be decoded here. Use Download to watch the file.';
 }
}
async function rc355TryHevcFallback(){
 if(rc355FallbackActive||rc355FallbackPending||engine!=='html5'||!lastSource?.url||!window.HibHevcSoft)return false;
 let url;try{url=new URL(lastSource.url);}catch(_){return false;}
 if(url.protocol!=='https:'||!/\.(?:mp4|m4v|mov|mkv)$/i.test(url.pathname))return false;
 rc355FallbackPending=true;
 try{
  /* 3.1.45: Firefox could not decode this file (no HEVC decoder on this computer). The software HEVC path (hevc_soft.js + hevc_soft_worker.js) reads the file itself, so the container is checked there:
   * anything that is not HEVC in an ordinary / fragmented MP4 is rejected with NOT_HEVC and the player's normal error handling continues. */
  const resumeAt=video.currentTime>1?video.currentTime:((Number.isFinite(resumeTarget)&&resumeTarget>=8)?resumeTarget:0);
  const nativeErr=video.error?{code:video.error.code,message:video.error.message}:null;
  rc355FallbackActive=true;fcStarted=true;   /* 3.1.367: the full copy is stopped only once software HEVC really takes over (onConfirmed / real failure below); a plain decode error in an H.264 file used to stop it for good */   // the local full copy / blob swap of the normal path must not take the picture over
  /* 3.1.70 diagnostics: what Firefox itself says about this stream, recorded before anything else is tried */
  try{
   const probe={nativeErr,canPlay:{hvc1:video.canPlayType('video/mp4; codecs="hvc1.2.4.L153.B0"'),dvh1:video.canPlayType('video/mp4; codecs="dvh1.05.09"'),hev1:video.canPlayType('video/mp4; codecs="hev1.1.6.L120.90"')},mse:{hvc1:MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L153.B0"'),dvh1:MediaSource.isTypeSupported('video/mp4; codecs="dvh1.05.09"')}};
   trace('HEVC_NATIVE_PROBE',probe);
  }catch(_){}
  /* 3.1.155: the software decoder gives a CLEAN picture only for Main / Main 10 (4:2:0, up to 10-bit). The Range-Extensions profile (hvc1.4.x: 4:0:0, 4:2:2, 4:4:4, 12-bit) decodes to garbage (green / magenta blocks) for several chroma formats, so it is never tried: the optional companion takes it, or the "Save this video" card is shown. */
  try{
   const sn=await browser.runtime.sendMessage({type:'hib-format-sniff',url:url.href}).catch(()=>null);
   if(sn&&sn.hevc&&(sn.profile===4||sn.chroma!==1||sn.bitDepth>10)){
    rc355Info={codec:'hvc1.4',chroma:sn.chroma,bitDepth:sn.bitDepth,width:sn.width||0,height:sn.height||0};
    throw new Error('RC_REXT_SKIPPED: BASE_LAYER_FEED not tried: Range Extensions format (profile '+sn.profile+', chroma '+sn.chroma+', '+sn.bitDepth+'-bit)');
   }
  }catch(e){if(/^RC_REXT_SKIPPED/.test(String(e&&e.message)))throw e;}
  const r=await window.HibHevcSoft.start({url:url.href,video,resumeAt,trace,tryPassthrough:true,onConfirmed:(inf)=>{fcAbort=true;rc355Info=inf;
   /* 3.1.63: say what really happened. This message used to claim "Firefox has no HEVC decoder here" for every HEVC file that failed, although many computers decode most HEVC on the graphics card and fail only on particular streams (multi-view / 3D HEVC, 4:4:4 or 12-bit "RExt" HEVC, very high levels, some HDR). */
   const nat=String((nativeErr&&nativeErr.message)||'').replace(/^NS_ERROR_DOM_MEDIA_/,'').replace(/\s*\(0x[0-9a-f]+\)/i,'').slice(0,60);
   const dim=inf&&inf.width?(inf.width+'x'+inf.height):'';
   if(inf&&inf.pass)status('HEVC_SOFTWARE','This file is labelled '+inf.codec+' (Dolby Vision), which Firefox refuses to open as it is; the picture is handed to your graphics card relabelled as plain HEVC...');else
   status('HEVC_SOFTWARE','Firefox could not decode this HEVC video ('+[inf&&inf.codec,dim,nat].filter(Boolean).join(', ')+'): decoding it in software...');
   if(/^dv(?:h1|he)\.05\./i.test(String(inf&&inf.codec||'')))setTimeout(()=>{try{if(window.HibDv&&HibDv.active()){message.textContent='';return;}message.textContent='Dolby Vision profile 5: shown without Dolby processing, so the colors look wrong (green / purple). Profile 8 files look right.';}catch(_){}},2500);
  }});
  trace('RC355_HEVC_SOFTWARE_PLAYING',{w:r.width,h:r.height,dur:Math.round(r.duration)});
  status('PLAYING');
  void playSafely();   // the player's own start: falls back to muted when Firefox blocks sound without a click
  return true;
 }catch(e){
  rc355FallbackActive=false;try{window.HibHevcSoft.stop();}catch(_){}
  const why=String(e&&e.message||e);trace('RC355_HEVC_SOFTWARE_FAILED',{reason:why});
  if(/^NOT_HEVC/.test(why))return false;   /* 3.1.367: not HEVC: the full copy keeps running */
  fcAbort=true;
  /* 3.1.382 (user rule 6): a file too large/complex to convert in real time (Range Extensions above about 1080p; 4K 4:4:4 12-bit ran at 0.95x and stuttered) is NOT converted
   * automatically. When the transcoder companion is installed the user chooses: Transcode (play through the companion) or Save video (the original file, one download
   * with every video / audio / subtitle track it has). Same size limit as the page badge's download-only mark (hover_video_player.js hibFmtDecide). */
  try{
   const ci=rc355Info||{},w=ci.width||video.videoWidth||0,h=ci.height||video.videoHeight||0;
   const heavy=(/^h(?:vc|ev)1\.4\./i.test(String(ci.codec||''))||ci.chroma>=2||ci.chroma===0||ci.bitDepth>10)&&w*h>1920*1088;
   const fcOn=(await browser.storage.local.get('hibFfmpegCompanionEnabled')).hibFfmpegCompanionEnabled===true;
   if(heavy&&fcOn&&!window.__hibFcChosen){
    rc355Failed=true;try{video.pause();}catch(_){}
    let el=document.getElementById('hibUnsupported');if(el)el.remove();
    el=document.createElement('div');el.id='hibUnsupported';
    const names=['4:0:0','4:2:0','4:2:2','4:4:4'];
    const fmt=['HEVC',ci.chroma!=null?names[ci.chroma]:null,ci.bitDepth?ci.bitDepth+'-bit':null,w?w+'×'+h:null].filter(Boolean).join(' · ');
    el.innerHTML='<div class="hu-card"><h2>Transcoder Companion installed</h2><p class="hu-fmt"></p>'
     +'<p>This video is too large to convert while it plays: transcoding is slower than real time here, so playback will pause to buffer.</p>'
     +'<p class="hu-hint">Transcode it to watch it now, or save the video (one file with all its video, audio and subtitle tracks) and open it in VLC or mpv.</p>'
     +'<button type="button" class="hu-fc">Transcode</button> <button type="button" class="hu-save">Save video</button></div>';
    el.querySelector('.hu-fmt').textContent=fmt;
    el.querySelector('.hu-save').addEventListener('click',()=>{const b=document.getElementById('hibDownload');if(b){b.hidden=false;b.disabled=false;b.click();}});
    el.querySelector('.hu-fc').addEventListener('click',async()=>{window.__hibFcChosen=true;el.remove();rc355Failed=false;trace('FC_CHOICE',{choice:'transcode'});if(!(await hibFcTake(url.href,why))){status('HEVC_FAILED','The transcoder companion could not open this video'+(window.hibFcError?': '+window.hibFcError:'')+'. Use Save video.');}});
    if(!document.getElementById('hibUnsupportedCss')){const st=document.createElement('style');st.id='hibUnsupportedCss';st.textContent='#hibUnsupported{position:absolute;left:0;top:0;right:0;bottom:42px;display:flex;align-items:center;justify-content:center;background:#000c;z-index:20}#hibUnsupported .hu-card{max-width:520px;padding:22px 26px;border-radius:14px;background:#15171c;color:#e8e8ec;text-align:center;font:14px system-ui}#hibUnsupported .hu-fmt{opacity:.75}#hibUnsupported .hu-hint{opacity:.8}#hibUnsupported button{margin:8px 6px 0;padding:8px 18px;border-radius:8px;border:0;background:#2b6fd6;color:#fff;font-weight:600;cursor:pointer}';document.head.appendChild(st);}
    (document.getElementById('player')||document.body).appendChild(el);
    trace('FC_CHOICE_SHOWN',{w,h,chroma:ci.chroma,bitDepth:ci.bitDepth});status('FC_CHOICE','Transcoder Companion installed: transcode or save this video');
    return true;
   }
  }catch(e){trace('FC_CHOICE_ERROR',{e:String(e).slice(0,120)});}
  if(await hibFcTake(url.href,why))return true;   // 3.1.97: the optional FFmpeg companion (only when switched on)
  /* 3.1.65: the software decoder handles Main / Main 10 (4:2:0, up to 10-bit) and the base layer of multi-view files; the Range-Extensions profiles (4:2:2, 4:4:4, 12-bit; codec "hvc1.4.x") fail on the first frame, and graphics cards do not decode them either */
  const rext=(/^h(?:vc|ev)1\.4\./i.test(String(rc355Info&&rc355Info.codec||''))||(rc355Info&&rc355Info.chroma>=2))&&/Feed failed|BASE_LAYER_FEED/.test(why);
  rc355Failed=true;   // permanent: no "fresh link" retries, the message stays

  /* HIB 3.1.76: a clear card for a format nothing here can decode (4:2:2 / 4:4:4 HEVC): what it is, why, and what to do. */
  try{
   const ci=rc355Info||{},names=['4:0:0 (monochrome)','4:2:0','4:2:2','4:4:4'];
   const chromaBad=ci.chroma>=2;
   if(rext||chromaBad){
    let el=document.getElementById('hibUnsupported');if(el)el.remove();
    el=document.createElement('div');el.id='hibUnsupported';
    const fmt=['HEVC',ci.chroma!=null?names[ci.chroma]:null,ci.bitDepth?ci.bitDepth+'-bit':null,ci.width?ci.width+'×'+ci.height:null].filter(Boolean).join(' · ');
    el.innerHTML='<div class="hu-card"><svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true"><rect x="8" y="14" width="48" height="36" rx="5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M26 25v14l13-7z" fill="currentColor" opacity=".55"/><path d="M10 54L54 10" stroke="#ff6b6b" stroke-width="4" stroke-linecap="round"/></svg>'
     +'<h2>Save this video</h2>'
     +'<p class="hu-fmt"></p>'
     +'<p>This is a professional video format. Neither your graphics card nor HIB’s software decoder can decode it, so it can’t be played in the browser.</p>'
     +'<p class="hu-hint">Save the file and open it in VLC or mpv.</p>'
     +'<button type="button" class="hu-save">Save video</button></div>';
    el.querySelector('.hu-fmt').textContent=fmt;
    if(window.hibFcError){const pf=document.createElement('p');pf.className='hu-hint';pf.textContent='FFmpeg companion: '+window.hibFcError;el.querySelector('.hu-card').insertBefore(pf,el.querySelector('.hu-save'));}
    el.querySelector('.hu-save').addEventListener('click',()=>{const b=document.getElementById('hibDownload');if(b){b.hidden=false;b.disabled=false;b.click();}});
    if(!document.getElementById('hibUnsupportedCss')){const st=document.createElement('style');st.id='hibUnsupportedCss';st.textContent='#hibUnsupported{position:absolute;left:0;top:0;right:0;bottom:42px;display:flex;align-items:center;justify-content:center;background:#0b0b0f;color:#e8e8ee;z-index:5;text-align:center}#hibUnsupported .hu-card{max-width:460px;padding:26px 30px}#hibUnsupported svg{color:#9aa0b4}#hibUnsupported h2{margin:12px 0 4px;font:600 20px system-ui,sans-serif}#hibUnsupported p{margin:8px 0;font:14px/1.45 system-ui,sans-serif;color:#c3c6d2}#hibUnsupported .hu-fmt{font-weight:600;color:#ffd479;letter-spacing:.2px}#hibUnsupported .hu-hint{color:#9aa0b4}#hibUnsupported .hu-save{margin-top:10px;padding:8px 18px;border:0;border-radius:6px;background:#3b6df0;color:#fff;font:600 14px system-ui,sans-serif;cursor:pointer}#hibUnsupported .hu-save:hover{background:#4f7dff}';document.head.appendChild(st);}
    (document.getElementById('player')||document.body).appendChild(el);
   }
  }catch(_){}
  status('HEVC_FAILED',rext?'This HEVC format (Range Extensions: 4:2:2, 4:4:4 or 12-bit; '+String(rc355Info.codec)+') is not supported by your graphics card or by the HIB software decoder. Save it with the download button (the arrow below) and open it in a player such as VLC or mpv.':'This HEVC video could not be decoded in software: '+why.slice(0,160));
  try{if(document.getElementById('hibUnsupported'))message.textContent='';}catch(_){}
  return true;   // handled: the window stays open and shows the reason (it used to close silently)
 }finally{rc355FallbackPending=false;}
}
/* 3.1.156 MONOCHROME (4:0:0) HEVC. Firefox and the graphics card "decode" it without an error, but the missing colour planes come out as a green / magenta picture. With the FFmpeg companion on, such a file is
 * converted instead (it is a true grey picture then); without it, the player says what is wrong. */
async function hibMonoCheck(u){
 if(window.__hibMonoBusy||window.hibCompanionOrig)return;window.__hibMonoBusy=true;
 try{
  const sn=await browser.runtime.sendMessage({type:'hib-format-sniff',url:u}).catch(()=>null);
  if(!(sn&&sn.hevc&&sn.chroma===0))return;
  const st=await browser.storage.local.get('hibFfmpegCompanionEnabled');
  trace('MONOCHROME_HEVC',{companion:st.hibFfmpegCompanionEnabled===true,bitDepth:sn.bitDepth});
  if(st.hibFfmpegCompanionEnabled===true){try{video.pause();}catch(_){}try{started=false;}catch(_){}if(await hibFcTake(u,'MONOCHROME_4_0_0'))return;started=true;}
  say2Fc('Monochrome (4:0:0) HEVC: the colours of this picture are wrong in the browser. Switch on the FFmpeg companion (Tools) to play it correctly.');
 }catch(_){}
}
function start(url,selected){
 try{document.getElementById('hibUnsupported')?.remove();}catch(_){}
 try{rc355Failed=false;}catch(_){}
 trace('START_REQUEST',{url,selected});
 if(started)return;started=true;recoveryAttempts=0;hlsParsingFailures=0;invalidKeyResponse=false;clearRecovery();engine=selected;lastSource={url,selected};
 /* HIB 3.0.7.11 RESUME FIRST: a saved position is handed to the engine as its START position, so the engine fetches and buffers AT that position and the start gate opens when the data
  * there is ready. Before, every engine loaded from 0:00, played, and only then jumped to the saved position (the first stretch of caching was wasted). */
 const rs=(Number.isFinite(resumeTarget)&&resumeTarget>=8)?resumeTarget:0;
 if(rs>0)trace('RESUME_START_POSITION',{engine:selected,t:rs});
 if(selected==='html5'&&/[.](?:mp4|m4v|mov)(?:[?#]|$)/i.test(String(url).split('#')[0])&&!window.hibCompanionOrig)video.addEventListener('loadeddata',()=>{void hibMonoCheck(url);},{once:true});   /* 3.1.156 */
 if(selected==='html5'){console.info('[HIB 1.0.1 caption]','DIRECT_VIDEO_NO_EXTERNAL_TRACK_IN_SOURCE_CONTRACT',new URL(url).hostname);if(rs>0)video.addEventListener('loadedmetadata',()=>{try{if(!Number.isFinite(video.duration)||rs<video.duration-20)video.currentTime=rs;}catch(_){}},{once:true});video.addEventListener('loadedmetadata',()=>{if(!fcStarted&&!fcActive)hibFullCacheGate(()=>{if(!fcStarted&&!fcActive)void fullCacheStart(url);});},{once:true});video.src=url;playWhenBuffered();return;}
 if(selected==='dash'){
  if(typeof dashjs==='undefined'||typeof dashjs.MediaPlayer!=='function'){
   started=false;status('NO_DASH','DASH engine unavailable');send('error',{code:'NO_DASH'});return;
  }
  try{
   dash=dashjs.MediaPlayer().create();
   const E=dashjs.MediaPlayer.events;
   dash.on(E.STREAM_INITIALIZED,()=>{trace('DASH_STREAM_INITIALIZED');status('DASH_READY');hibLoadDashLevels();playWhenBuffered();});
   dash.on(E.ERROR,e=>{trace('DASH_ERROR',{error:String(e?.error?.message||e?.event?.message||e?.error?.code||'DASH_ERROR')});traceFailure('DASH_ERROR');const detail=String(e?.error?.message||e?.event?.message||e?.error?.code||'DASH_ERROR');status('DASH_ERROR',detail);send('error',{code:'DASH_ERROR',detail});if(/pars|manifest|load/i.test(detail))needFresh('dash '+detail,true);   /* 3.0.1: some streaming sites hand out several mirror hosts and one of them answers with a web page instead of the manifest: scan again, the page picks another host */});
   for(const [key,eventName] of Object.entries(E)){
    if(!/ERROR|FRAGMENT|MANIFEST|BUFFER|QUALITY|PLAYBACK/.test(key)||key==='ERROR')continue;
    dash.on(eventName,e=>trace('DASH_'+key,{type:e?.type,error:e?.error?.message||null}));
   }
   // RC474: keep what was already played (seeking back reuses it instead of fetching again; dash.js keeps only 20 s behind the playhead by default) and buffer further ahead, like the HLS path does
   try{dash.updateSettings({streaming:{buffer:{bufferToKeep:1800,bufferPruningInterval:60,bufferTimeAtTopQuality:120,bufferTimeAtTopQualityLongForm:180}}});}catch(e){trace('DASH_SETTINGS_FAILED',{error:String(e)});}
   try{dash.on(E.FRAGMENT_LOADING_COMPLETED,e=>{const rq=e&&e.request;if(!rq||rq.type!=='MediaSegment'||!rq.url)return;pfJudge(rq);pfLastSeg.set(String(rq.mediaType||'x'),rq.url);if(Number.isFinite(rq.startTime)&&rq.duration>0)pfDashInfo[String(rq.mediaType||'x')]={url:rq.url,start:rq.startTime,dur:rq.duration};pfTick();});}catch(_){}   // RC479
   dash.initialize(video,url,false,rs>0?rs:undefined);   // 4th argument: the start position (seconds)
   status('DASH_LOADING','Loading DASH manifest…');
  }catch(e){started=false;status('DASH_INIT_FAILED',String(e));send('error',{code:'DASH_INIT_FAILED',detail:String(e)});}
  return;
 }
 if(selected!=='hls'){send('error',{code:'INVALID_ENGINE'});return;}
 if(typeof Hls==='undefined'){started=false;status('NO_HLS','HLS engine unavailable');return;}
 if(Hls.isSupported()){
  // RC100: Inspect HLS key-response integrity without recording or exporting key bytes.
  const HlsBaseLoader=Hls.DefaultConfig.loader;
  class HIBKeyIntegrityLoader extends HlsBaseLoader {
   load(context,config,callbacks){
    if(context?.type!=='key')return super.load(context,config,callbacks);
    const startedAt=performance.now();
    trace('HLS_KEY_REQUEST',{host:(()=>{try{return new URL(context.url).hostname}catch(_){return null}})(),signed:(()=>{try{return new URL(context.url).searchParams.has('key')}catch(_){return false}})()});
    const wrapped={...callbacks,onSuccess:(response,stats,ctx,networkDetails)=>{
     const raw=response?.data;
     const length=raw instanceof ArrayBuffer?raw.byteLength:ArrayBuffer.isView(raw)?raw.byteLength:typeof raw==='string'?raw.length:null;
     let looksLikeHTML=false;
     if(typeof raw==='string')looksLikeHTML=/^\s*<(?:!doctype|html|head|body)/i.test(raw);
     else if(raw instanceof ArrayBuffer||ArrayBuffer.isView(raw)){
      const bytes=new Uint8Array(raw instanceof ArrayBuffer?raw:raw.buffer,raw instanceof ArrayBuffer?0:raw.byteOffset,Math.min(32,length||0));
      const prefix=String.fromCharCode(...bytes);
      looksLikeHTML=/^\s*<(?:!doctype|html|head|body)/i.test(prefix);
     }
     const sample=raw instanceof ArrayBuffer?new Uint8Array(raw,0,Math.min(24,raw.byteLength)):ArrayBuffer.isView(raw)?new Uint8Array(raw.buffer,raw.byteOffset,Math.min(24,raw.byteLength)):typeof raw==='string'?new TextEncoder().encode(raw.slice(0,24)):new Uint8Array(0);
     const prefix=Array.from(sample).map(b=>String.fromCharCode(b)).join('');
     const signature=looksLikeHTML?'html':prefix.startsWith('\x89PNG')?'png':prefix.startsWith('GIF8')?'gif':prefix.startsWith('%PDF')?'pdf':prefix.startsWith('PK\x03\x04')?'zip':prefix.startsWith('\x1f\x8b')?'gzip':/^\s*[{[]/.test(prefix)?'json-possible':/^\s*</.test(prefix)?'markup-possible':sample.length&&sample[0]===0x47?'mpegts-possible':'unknown';
     let contentType=null;
     try{contentType=networkDetails?.getResponseHeader?.('content-type')||null;}catch(_){}
     trace('HLS_KEY_RESPONSE_INTEGRITY',{length,validAES128Length:length===16,looksLikeHTML,signature,contentType,elapsedMs:Math.round(performance.now()-startedAt)});
     if(length!==16){
      invalidKeyResponse=true;
      trace('HLS_INVALID_AES_KEY_RESPONSE',{length,signature,contentType,keyHost:(()=>{try{return new URL(context.url).hostname}catch(_){return null}})()});
      traceFailure('HLS_INVALID_AES_KEY_RESPONSE');
      clearRecovery();
      hls?.stopLoad();
      status('HLS_INVALID_AES_KEY_RESPONSE','Encrypted HLS key response was '+length+' bytes; expected 16.');
      // Reject invalid key material before hls.js attempts WebCrypto decryption.
      return callbacks.onError({code:200,text:'Invalid AES-128 key response length',url:context.url},ctx,networkDetails,stats);
     }
     return callbacks.onSuccess(response,stats,ctx,networkDetails);
    },onError:(response,ctx,networkDetails,stats)=>{
     trace('HLS_KEY_RESPONSE_FAILURE',{status:response?.code||null,elapsedMs:Math.round(performance.now()-startedAt)});
     return callbacks.onError(response,ctx,networkDetails,stats);
    }};
    return super.load(context,config,wrapped);
   }
  }
  hls=new Hls({enableWorker:false,loader:(window.hibCompanionOrig?HibFcLoader:HIBKeyIntegrityLoader),maxBufferLength:120,maxMaxBufferLength:180,maxBufferSize:120*1000*1000,backBufferLength:3600,startPosition:rs>0?rs:-1});   // RC456: keep already played data (seeking back reuses it instead of fetching again)
  hls.on(Hls.Events.KEY_LOADED,(_evt,data)=>{
   const key=data?.frag?.decryptdata?.key;
   trace('HLS_KEY_LOADED',{keyLength:key?.byteLength??key?.length??null,validAES128Length:(key?.byteLength??key?.length)===16});
  });
  // A manifest whose subtitle entries are direct WebVTT files: hls.js must not manage subtitles, the shared VTT loader does.
  let directVtt=false;
  hls.on(Hls.Events.MANIFEST_LOADED,(_event,data)=>{
   const subs=(data?.subtitles||[]).filter(x=>/\.vtt(?:$|[?#])/i.test(String(x?.url||'')));
   if(subs.length){directVtt=true;registerSubTracks(subs.map(x=>({kind:'vtt',url:String(x.url),name:x.name,language:x.lang||x.language,label:x.name||x.lang})));}   // RC441: all manifest tracks, default language chosen by setting
  });
  hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED,()=>{if(hls&&directVtt)hls.subtitleTrack=-1;});
  hls.on(Hls.Events.FRAG_LOADED,(_e,d)=>{try{const f=d&&d.frag;if(!f||f.type!=='main')return;const det=hls.levels&&hls.levels[f.level]&&hls.levels[f.level].details;if(det){pfHls={det,sn:f.sn};pfHlsDet=det;}pfTick();}catch(_){}});   // RC483
  hls.on(Hls.Events.MEDIA_ATTACHED,()=>{trace('HLS_MEDIA_ATTACHED');if(Date.now()-(window.__hibSwitchAt||0)<4000)return;   /* 3.1.149: hls.loadSource() itself detaches and re-attaches the video; this must not load the stream a second time right after a resolution switch (it put the video back to 0:00) */
   hibPrepareHlsSource((lastSource&&lastSource.url)||url).then(u=>{if(hls)hls.loadSource(u);});});   /* 3.1.98 (from the old 3.1.120): when hls.js re-attaches the video after a media error, reload the stream that is CURRENT (the quality the user chose), not the one the player was first opened with. */
  hls.on(Hls.Events.MANIFEST_PARSED,()=>{
   if(directVtt && hls)hls.subtitleTrack=-1;
   hibApplyHlsQuality();
   /* 3.1.160: a single-rendition manifest (no native levels) is exactly the case hib3158LoadPageChoices has to probe the page's own quality menu for - hold the
    * auto-play gate for that probe's capped window (see playWhenBuffered) instead of letting it play now and switching underneath the viewer later. */
   if(!window.hibCompanionOrig&&!/[.](?:mp4|m4v|mkv|webm|mov|m3u8|mpd|ts)(?:[?#]|$)/i.test(String(hibPageDest||''))&&hibPageDest&&!(hls&&hls.levels&&hls.levels.length>1))hibQualityHoldUntil=Date.now()+12000;
if(!window.__hibQAsk){window.__hibQAsk=true;for(const hibQms of [500,2000,50000,100000])setTimeout(()=>{try{if(engine!=='hls'){return;}if(window.hibCompanionOrig||/[.](?:mp4|m4v|mkv|webm|mov|m3u8|mpd|ts)(?:[?#]|$)/i.test(String(hibPageDest||'')))return;   /* 3.1.153: a stream converted by the companion, or a plain media address, has no page with a quality menu */
if(!hibPageDest){message.textContent='Resolutions: the page address is unknown';return;}if(!$('hibLevel')&&!(hls&&hls.levels&&hls.levels.length>1))browser.runtime.sendMessage({type:'hib-quality-probe',page:hibPageDest}).catch(()=>{});}catch(_){}},hibQms);}
if(!window.__hibQualLoop){window.__hibQualLoop=true;for(let hibN=1;hibN<=20;hibN++)setTimeout(()=>{if(hibN===20)window.__hibQualLastTry=true;void (window.hib3158LoadPageChoices&&window.hib3158LoadPageChoices(hibN===20?3:hibN));},1500+(hibN-1)*2000);}   /* 3.1.66: asked every 2 s while the video caches and plays (until a list is shown); the last try may say none was found */
   playWhenBuffered();
  });
  hls.on(Hls.Events.MANIFEST_PARSED,(_event,data)=>{
    /* RC544: report parsed quality levels without changing playback. */
    try{
     const mu=new URL(url);
     const levels=(data?.levels||hls?.levels||[]).map(l=>({
      width:Number(l?.width||0),
      height:Number(l?.height||0),
      bitrate:Number(l?.bitrate||0)
     }));
     browser.runtime.sendMessage({
      type:'hib-rc544-hls-report',
      engine,
      count:levels.length,
      levels,
      manifestHost:mu.hostname,
      manifestPath:mu.pathname
     }).catch(()=>{});
    }catch(_){}

   const tracks=(data?.levels||hls?.levels||[]).map(x=>({width:x?.width,height:x?.height,videoCodec:x?.videoCodec,audioCodec:x?.audioCodec,codecSet:x?.codecSet,url:Array.isArray(x?.url)?x.url.slice(0,2):x?.url}));
   recordDiagnostic('HLS_MANIFEST',{source:url,levels:tracks});
    // Production: manifest diagnostics retained without console output.
  });
  hls.on(Hls.Events.FRAG_LOADED,(_event,data)=>{
   const f=data?.frag;trace('HLS_FRAG_LOADED',{sn:f?.sn,type:f?.type,level:f?.level,url:f?.url,bytes:data?.payload?.byteLength,loaded:data?.stats?.loaded,total:data?.stats?.total});
    // Production: fragment diagnostics retained without console output.
  });
  hls.on(Hls.Events.ERROR,(_e,data)=>{
   const detail=String(data?.details||'HLS_ERROR');
   const f=data?.frag;
   const diagnostic={source:url,detail,type:data?.type,fatal:!!data?.fatal,reason:String(data?.reason||''),error:String(data?.error?.message||''),fragment:f?{sn:f.sn,type:f.type,level:f.level,url:f.url,cc:f.cc,start:f.start,duration:f.duration}:null,response:data?.response?{code:data.response.code,text:data.response.text,url:data.response.url}:null,video:{readyState:video.readyState,paused:video.paused,currentTime:video.currentTime,buffered:video.buffered.length},hlsVersion:Hls.version};
   recordDiagnostic('HLS_ERROR',diagnostic);if(data?.fatal)traceFailure('HLS_FATAL_'+detail);
   console.error('[HIB TEST RC85] HLS_FRAGMENT_DIAGNOSTIC',diagnostic);
   send('error',{code:'RC85_HLS_DIAGNOSTIC',detail:JSON.stringify(diagnostic)});
   send('diagnostic-event',{event:diagnostic});
   /* RC468: refused playlist / segment before anything played: ask the background to add the Referer for this host, then restart loading (once) */
   if(!window.__hibRefTried&&/^(?:frag|level|manifest)LoadError$/.test(detail)&&[401,403,404,410,412].includes(Number(data?.response?.code))&&!(video.buffered.length>0)){
    window.__hibRefTried=1;
    browser.runtime.sendMessage({type:'hib-rc468-need-referer',url}).then(r=>{if(r&&r.ok){trace('HLS_REFERER_RETRY',{flagged:r.flagged});setTimeout(()=>{try{hls.startLoad(-1);}catch(_){}},400);}}).catch(()=>{});
   }
   if(invalidKeyResponse){hls.stopLoad();return;}
   if(detail==='keyLoadError' && Number(data?.response?.code)===403){
     trace('HLS_KEY_ACCESS_DENIED',{httpStatus:403,detail:'AES-128 key request rejected by source server',keyHost:(()=>{try{return new URL(data?.response?.url).hostname}catch(_){return null}})()});
     traceFailure('HLS_KEY_ACCESS_DENIED');
     clearRecovery();
     hls.stopLoad();
     status('HLS_KEY_ACCESS_DENIED','Playback blocked: source server denied access to the HLS decryption key (HTTP 403).');
     return;
   }
   if(/fragParsingError|remuxAllocError|bufferAppendError/.test(detail)){
      hlsParsingFailures++;
      if(hlsParsingFailures>=3){traceFailure('HLS_FRAGMENT_PARSE_FAILURE');clearRecovery();hls.stopLoad();status('HLS_FORMAT_INCOMPATIBLE','HLS fragment parsing failed repeatedly. Player diagnostics saved automatically.');return;}
   }

   // RC441/RC444: an error that belongs to a SUBTITLE track (a .vtt answered as a playlist: "levelParsingError ... Missing format identifier #EXTM3U") is not a
   // video error and must never show "HLS recovery failed". BUT hls.js treats it as FATAL and aborts the video downloads too, so the video would stay at 0:00
   // forever: the subtitle track is switched off and loading is restarted quietly (no message, at most 6 times). The subtitle selector serves those tracks.
   {const errUrl=String(data?.url||data?.context?.url||data?.response?.url||'');
    if(data?.context?.type==='subtitle'||/\.vtt(?:[?#]|$)/i.test(errUrl)||subTracks.some(t=>t.url&&t.url===errUrl)){
     trace('HLS_SUBTITLE_TRACK_ERROR_QUIET_RESTART',{detail,url:errUrl.slice(0,160)});
     if(hls&&started&&(window.__hibSubErr=(window.__hibSubErr||0)+1)<=6){try{hls.subtitleTrack=-1;}catch(_){}try{hls.startLoad(-1);}catch(_){}}
     return;}}
   send('error',{code:detail,detail:String(data?.reason||data?.type||'')});
   if(!data?.fatal)return;
   if(!video.paused&&!video.ended&&video.readyState>=2){send('status',{code:'HLS_ERROR_WITH_ACTIVE_PLAYBACK',detail});return;}
   const recoverable=data.type===Hls.ErrorTypes.NETWORK_ERROR||data.type===Hls.ErrorTypes.MEDIA_ERROR;
   if(!recoverable){status('PLAYBACK_ERROR','HLS playback error: '+detail);return;}
   if(recoveryTimer!==null)return;
   // RC443: no message on screen while the player quietly retries; the error box appears ONLY when the video really cannot play (nothing buffered and
   // not playing). Before, "HLS reconnecting (attempt 2/3)" / "recovery failed" were shown during the normal buffer-then-play start.
   const videoAlive=()=>(!video.paused&&!video.ended&&video.readyState>=2)||(video.buffered.length>0&&video.buffered.end(video.buffered.length-1)>1);
   if(recoveryAttempts>=3){if(videoAlive()){trace('HLS_RECOVERY_FAILED_BUT_VIDEO_ALIVE',{detail});return;}status('PLAYBACK_ERROR','HLS recovery failed after 3 attempts: '+detail);return;}
   const attempt=++recoveryAttempts;
   send('status',{code:'RECOVERING',detail:'HLS reconnecting (attempt '+attempt+'/3)'});trace('HLS_RECOVERING',{attempt,detail});
   recoveryTimer=setTimeout(()=>{recoveryTimer=null;if(!hls||!started)return;try{
     if(data.type===Hls.ErrorTypes.NETWORK_ERROR)hls.startLoad();
     else hls.recoverMediaError();
   }catch(e){status('PLAYBACK_ERROR','HLS recovery failed: '+String(e));}},Math.min(4000,500*2**(attempt-1)));
  });
  for(const [key,eventName] of Object.entries(Hls.Events)){
   if(!/MANIFEST|LEVEL|AUDIO_TRACK|FRAG_|BUFFER_|INIT_PTS|MEDIA_DETACHED/.test(key)||['FRAG_LOADED','MANIFEST_PARSED'].includes(key))continue;
   hls.on(eventName,(_evt,data)=>{const f=data?.frag;trace('HLS_'+key,{frag:f?{sn:f.sn,type:f.type,level:f.level,url:f.url}:null,level:data?.level,details:data?.details?{live:!!data.details.live,totalduration:Number(data.details.totalduration)||null,fragmentCount:data.details.fragments?.length||0,targetduration:Number(data.details.targetduration)||null,encrypted:!!data.details.fragments?.[0]?.levelkeys}:null,buffered:Number.isFinite(video.currentTime)?video.currentTime:null});});
  }
  hls.attachMedia(video);
 }else if(video.canPlayType('application/vnd.apple.mpegurl')){video.src=url;playWhenBuffered();}
 else {started=false;status('NO_HLS','HLS unsupported by this Firefox configuration');}
}
window.addEventListener('message',e=>{
 if(e.source!==parent||!/^https:\/\//i.test(e.origin)&&!/^moz-extension:\/\//i.test(e.origin))return;
 const d=e.data;if(d?.bridge!==BRIDGE)return;
 if(d.type==='capture-diagnostics'){trace('MANUAL_CAPTURE');void persistTrace('MANUAL_CAPTURE');return;}
 /* RC509: Report Issue / Submit Request ask the OPEN player for its trace (nothing is saved, nothing is downloaded); the last 150 events only. */
 if(d.type==='report-trace'){try{const r=playerDiagnostics();if(Array.isArray(r.history))r.history=r.history.slice(-150);send('report-trace-result',{report:r});}catch(e){send('report-trace-result',{report:null,error:String(e)});}return;}
 if(d.type==='request-ready'){send('ready');return;}
 if(d.type==='replace-source'){replaceSource(d.url);return;}
 if(d.type==='open'){try{window.focus();document.body.setAttribute('tabindex','-1');document.body.focus({preventScroll:true});}catch(_){}}   // RC507: keys go to the player from the start (handling of 'open' continues below)
 if(d.type==='shortcut'){hibKeyRepeat=!!d.repeat;playbackKey(d.key);hibKeyRepeat=false;return;}
 if(d.type==='settings'){applyPlayerSettings(d);return;}
 if(d.type==='destroy'){stop();return;}
 if(d.type==='subtitle-tracks'){try{window.hibAssSubtitles&&window.hibAssSubtitles.setPageFonts(d.fonts);}catch(_){}registerSubTracks(Array.isArray(d.tracks)?d.tracks:[]);return;}   // RC441
 if(d.type==='subtitles'){if(typeof d.text==='string'&&d.text.startsWith('WEBVTT'))attachDirectVtt(d.text,d.label);return;}
 if(d.type==='ass-subtitle-url'){
  (async()=>{try{
   const u=new URL(d.url);if(u.protocol!=='https:'||!u.pathname.toLowerCase().endsWith('.ass'))throw Error('Invalid ASS URL');
   const response=await fetch(u.href,{credentials:'omit'});if(!response.ok)throw Error('HTTP '+response.status);
   const txt=await response.text();if(txt.length>3000000||!/^\s*(?:\uFEFF)?\[Script Info\]/i.test(txt))throw Error('Not an ASS subtitle document');
   (window.hibDlExtra=window.hibDlExtra||[]).push({name:'subtitles',ext:'ass',text:txt});const count=window.hibAssSubtitles.attach(txt);captions.hidden=false;captions.disabled=false;captions.title='Toggle ASS subtitles';
   status('ASS_SUBTITLES_READY',count+' subtitle events');
  }catch(error){send('error',{code:'ASS_SUBTITLES_FAILED',detail:String(error)});}})();return;
 }
 if(d.type!=='open'||started)return;
 let url;try{url=new URL(d.url);}catch(_){send('error',{code:'INVALID_URL'});return;}
 if(url.protocol!=='https:'||!['hls','html5','dash'].includes(d.engine)){send('error',{code:'UNSUPPORTED_SOURCE'});return;}
 resumeUrl=(typeof d.destination==='string'&&/^https?:\/\//i.test(d.destination))?d.destination:url.href;resumeDone=true;if(Number.isFinite(d.resumeAt)&&d.resumeAt>=8)resumeTarget=d.resumeAt;   /* HIB 3.0.7.7: the page script hands over the saved position */ try{trace('RESUME_OPEN',{key:resumeId(resumeUrl),resumeAt:Number.isFinite(d.resumeAt)?d.resumeAt:null,dest:typeof d.destination==='string'?d.destination.slice(0,120):null});}catch(_){}    // HIB 3.0.7.2: keyed by the episode PAGE, not the stream address (which changes every time)
 useAudio(d.audio);hibQualityLoad(d.destination||d.site||url.href).then(()=>hibSubSizeLoad(hibQualityHost)).then(()=>sniffEngine(url.href,d.engine)).then(e=>start(url.href,e));
});
/* RC449: RESUME. The play position is saved (per episode address without its query string) every few seconds and when the player closes, and
 * restored when the same video is opened again, so closing the player and coming back continues where it stopped. Nothing but the position is kept. */
let resumeUrl='',resumeDone=true,resumeSaved=0;
const resumeId=u=>{try{const x=new URL(u);return x.origin+x.pathname+x.search;}catch(_){return u;}};
// stores the playback position (also sent to the page script, which writes it reliably)
function saveResume(force){
 if(!resumeUrl||!started)return;
 const t=video.currentTime,d=video.duration;
 if(!Number.isFinite(t)||!Number.isFinite(d)||d<60)return;
 if(!force&&Math.abs(t-resumeSaved)<3)return;
 resumeSaved=t;
 const id=resumeId(resumeUrl);
 /* RC496: the position is ALSO sent to the page (hib-resume), whose script outlives this iframe and writes it to the store: a write started while the iframe is being removed
  * (pressing X) can be lost, which made the last position vanish. A position under 8 s never erases a saved one (closing at once must not forget where the video was). */
 /* HIB 3.0.7.2: the position is kept by the background page for as long as the tab's cached page lives (see hib_rc306_tab_cache.js). Watched to the end = forgotten. */
 if(t>d-20){send('resume-pos',{key:id,t:0,d:Math.round(d)});return;}
 if(t<8)return;
 send('resume-pos',{key:id,t:Math.round(t*10)/10,d:Math.round(d)});
 if(!window.__hibResumeLogAt||Date.now()-window.__hibResumeLogAt>20000){window.__hibResumeLogAt=Date.now();try{trace('RESUME_SAVE',{key:id,t:Math.round(t),force:!!force});}catch(_){}}
}
// Explicit user seek to the start is a new resume decision, not a shutdown
// before 8 seconds. Clear the old position in both persistent writers.
function clearResumeAtStart(){
 if(!resumeUrl)return;
 const id=resumeId(resumeUrl);
 resumeTarget=null;resumeDone=true;resumeSaved=0;resumeGuardTarget=null;
 send('resume-pos',{key:id,t:0,d:Number.isFinite(video.duration)?video.duration:0});
 trace('USER_RESTART_FROM_ZERO',{key:id});
}
video.addEventListener('timeupdate',()=>saveResume(false));
/* HIB395_SERVER_SLOW_NOTICE: when the video's own server is the problem (one hentaisea file: the server stopped sending and refused extra requests), the player used to
 * show "Buffering..." for ever. While the player is trying to play (playing, waiting to start, or seeking) and NO new video data arrives for 30 s, or the server keeps
 * refusing requests (429), a plain message tells the user to close the video and try later. It goes away by itself as soon as data flows again. */
{let slowSig='',slowAt=Date.now(),slowShown=false;
 const SLOW_TEXT='The site\'s video server isn\'t responding right now. Please close the video and try again later.';
 setInterval(()=>{try{
  if(!started||video.ended){slowAt=Date.now();slowShown=false;return;}
  let bsum=0;for(let i=0;i<video.buffered.length;i++)bsum+=video.buffered.end(i)-video.buffered.start(i);
  let held=0;try{if(fcMap)for(const x of fcMap)if(x)held++;}catch(_){}   // the local copy's pieces count as data arriving too (the browser's own download can be stuck while the copy works)
  const sig=Math.floor((video.currentTime||0)*2)+'|'+Math.round(bsum*2)+'|'+video.readyState+'|'+held;
  if(sig!==slowSig){slowSig=sig;slowAt=Date.now();if(slowShown){slowShown=false;if(message.textContent===SLOW_TEXT)message.textContent='';trace('SERVER_SLOW_NOTICE_CLEARED',{});}return;}
  const trying=!video.paused||!!gateTimer||video.seeking;
  const refused=rlActive()&&rl.hits>=8;
  if(trying&&(refused||(video.readyState<3&&Date.now()-slowAt>30000))){
   if(!slowShown){slowShown=true;trace('SERVER_SLOW_NOTICE',{why:refused?'rate-limited':'no-data-30s',hits:rl.hits,pos:Math.round(video.currentTime),rs:video.readyState,seeking:video.seeking});send('status',{code:'SERVER_SLOW',detail:SLOW_TEXT});}
   if(message.textContent!==SLOW_TEXT)message.textContent=SLOW_TEXT;
  }
 }catch(_){}},2000);}
video.addEventListener('pause',()=>saveResume(true));
window.addEventListener('pagehide',()=>saveResume(true));
/* RC457: RESUME is applied only once the video is really PLAYING from the start (never while the start gate waits or while the first data is loading), and it is
 * abandoned (back to 0:00, playback continues) when the seek does not complete within 8 s, so an address that cannot seek can never hold the player on 'Buffering'. */
let resumeTarget=null;
let resumeGuardTarget=null,resumeGuardUntil=0,resumeGuardTries=0;
video.addEventListener('playing',()=>{
 if(resumeTarget===null)return;
 const t=resumeTarget;resumeTarget=null;
 try{trace('RESUME_PLAYING',{target:t,currentTime:video.currentTime,duration:video.duration});}catch(_){}
 if(Math.abs(video.currentTime-t)<=6){status('RESUMED','Resumed at '+stamp(t));resumeGuardTarget=t;resumeGuardUntil=Date.now()+8000;resumeGuardTries=0;return;}   // HIB 3.0.7.11: the engine started AT the saved position
 if(video.currentTime>15)return;                // the user already moved on (HIB 3.0.7.11: was 3 s; a slow start must not cancel the resume)
 if(Number.isFinite(video.duration)&&t>=video.duration-20)return;   // nothing worth resuming
 let done=false;
 const fin=()=>{done=true;video.removeEventListener('seeked',fin);};
 video.addEventListener('seeked',()=>{if(!done){fin();status('RESUMED','Resumed at '+stamp(t));resumeGuardTarget=t;resumeGuardUntil=Date.now()+8000;resumeGuardTries=0;}},{once:true});
 try{video.currentTime=t;}catch(_){return;}
 /* HIB 3.0.7.11: a seek on a streamed (DASH / HLS) source can take longer than 8 s to land on a slow start; give it 20 s before giving up */
 setTimeout(()=>{if(done)return;done=true;if(video.currentTime<1||video.readyState<3){try{video.currentTime=0;}catch(_){}status('RESUME_SKIPPED','Could not resume - playing from the start');try{trace('RESUME_SKIPPED',{target:t,currentTime:video.currentTime,readyState:video.readyState});}catch(_){}}},20000);
});
/* HIB 3.0.7.11: some streaming engines jump back to the start (their own initial position) right after the resume seek. Within 8 s of "Resumed", a fall back to the very start is put right, twice at most. */
video.addEventListener('timeupdate',()=>{
 if(resumeGuardTarget===null)return;
 if(Date.now()>resumeGuardUntil||resumeGuardTries>=2){resumeGuardTarget=null;return;}
 if(video.currentTime<2&&resumeGuardTarget>30){resumeGuardTries++;try{trace('RESUME_REAPPLY',{target:resumeGuardTarget,currentTime:video.currentTime,try:resumeGuardTries});}catch(_){}try{video.currentTime=resumeGuardTarget;}catch(_){}}
});
video.addEventListener('volumechange',()=>{if(!volumeEditing)showAudio();});
volume.addEventListener('input',()=>{volumeEditing=true;video.volume=Number(volume.value)/100;if(video.muted&&video.volume>0){video.muted=false;desiredMuted=false;}showAudio();volumeEditing=false;});
mute.addEventListener('click',()=>{video.muted=!video.muted;desiredMuted=video.muted;showAudio();});
/* RC306: Tab-owned temporary chunk cache. The background IndexedDB store is
 * discarded when the source tab reloads/closes, and bounded per tab. A player
 * close must not remove it. All cache calls are optional; network is fallback. */
const hib306Cache={
 async get(key,part){try{const r=await browser.runtime.sendMessage({type:'hib-rc306-cache-get',key,part});return r?.ok&&r.bytes?new Uint8Array(r.bytes):null;}catch(_){return null;}},
 put(key,part,bytes){try{const copy=bytes.slice().buffer;void browser.runtime.sendMessage({type:'hib-rc306-cache-put',key,part,bytes:copy}).catch(()=>{});}catch(_){}},
};
/* RC479 / RC483: ADAPTIVE SEGMENT PREFETCH (DASH / HLS). A segmented stream is fetched one segment at a time, so on a server that answers only about as fast as
 * the video plays the read-ahead never gets going. The next segments are requested in parallel into the browser's HTTP cache; the player's own request for them is
 * then answered from the cache at once. The effort follows the buffer: SHORT buffer (< 15 s) = 6 requests at once, 14 segments ahead; 15-45 s = 3 at once; 45-100 s =
 * 1 at a time; more than 100 s ahead = idle. A seek drops the queued (now useless) requests and the new position is fed first. Nothing is stored by HIB; if the
 * prefetched segments do not come back fast from the cache (cache disabled / not cacheable) the prefetch switches itself off so it never doubles the traffic. */
const pfDone=new Set(),pfSeen=new Set(),pfStore=new Map(),pfEnd=new Set();let pfBytes=0,pfServed=0;const PF_CAP=600*1024*1024;
/* RC485: IN-MEMORY SEGMENT STORE (current video only). Prefetched segments live here, not in the browser's disk cache, and are served to the player's own requests by the XHR
 * hook below. Player-local hot copy is dropped on close; a bounded source-tab disk cache survives closing the player and is removed on tab close/reload. */
function pfKey(u){return String(u).replace(/\d+(?=\.[a-z0-9]{2,5}(?:[?#]|$))/i,'#');}
function pfPut(u,b,fromCache=false){if(pfStore.has(u))return;pfStore.set(u,b);pfBytes+=b.byteLength;pfDone.add(u);if(!fromCache)hib306Cache.put('seg:'+u,0,new Uint8Array(b));while(pfBytes>PF_CAP&&pfStore.size>1){const k=pfStore.keys().next().value;pfBytes-=pfStore.get(k).byteLength;pfStore.delete(k);}}
function pfClear(){pfStore.clear();pfBytes=0;pfDone.clear();pfSeen.clear();pfEnd.clear();pfQueue.length=0;}
(function(){const Real=window.XMLHttpRequest;if(!Real||Real.__hib)return;
 function HibXHR(){const x=new Real();let hit=false,url='',method='GET',hdr=false;const fk={readyState:0,status:0,statusText:'',response:null,responseURL:''};
  const call=(n,e)=>{try{const f=x[n];if(typeof f==='function')f.call(p,e);}catch(_){}};
  const p=new Proxy(x,{
   get(t,k){
    if(hit&&(k==='readyState'||k==='status'||k==='statusText'||k==='response'||k==='responseURL'))return fk[k];
    if(k==='open')return function(m,u,...r){method=String(m).toUpperCase();url=String(u);hit=false;hdr=false;return t.open(m,u,...r);};
    if(k==='setRequestHeader')return function(n,v){if(/^range$/i.test(n))hdr=true;return t.setRequestHeader(n,v);};
    if(k==='send')return function(b){
     if(method==='GET'&&!hdr&&t.responseType==='arraybuffer'&&pfStore.has(url)){
      hit=true;pfServed++;const buf=pfStore.get(url).slice(0);fk.readyState=4;fk.status=200;fk.statusText='OK';fk.response=buf;fk.responseURL=url;
      setTimeout(()=>{if(!hit)return;const ev=(type)=>({type,target:p,currentTarget:p,loaded:buf.byteLength,total:buf.byteLength,lengthComputable:true});call('onreadystatechange',ev('readystatechange'));call('onprogress',ev('progress'));call('onload',ev('load'));call('onloadend',ev('loadend'));},0);
      return;}
     return t.send(b);};
    if(k==='getResponseHeader')return n=>hit?(/^content-length$/i.test(n)?String(fk.response.byteLength):null):t.getResponseHeader(n);
    if(k==='getAllResponseHeaders')return ()=>hit?('content-length: '+fk.response.byteLength+'\r\n'):t.getAllResponseHeaders();
    if(k==='abort')return ()=>{hit=false;try{t.abort();}catch(_){}};
    const v=t[k];return typeof v==='function'?v.bind(t):v;},
   set(t,k,v){t[k]=v;return true;}});
  return p;}
 HibXHR.__hib=true;HibXHR.prototype=Real.prototype;window.XMLHttpRequest=HibXHR;})();let pfQueue=[],pfBusy=0,pfPauseUntil=0,pfOff=false,pfHit=0,pfMiss=0,pfConc=3,pfSeg=10;const pfLastSeg=new Map();let pfHls=null,pfHlsDet=null;   /* 3.1.143: pfHlsDet keeps the playlist details across a seek (only the green drawing uses it) */
// starts queued prefetch requests, up to the current concurrency (pfConc)
/* 3.1: only a real END of the stream (404 / 410 / 416: no such segment) marks the numbered family as finished. Before, ANY failed request (429 / 5xx / a dropped
 * connection) did that, and the prefetch (the green "cache" bar) then stopped for the rest of the video. Other failures put the address back and rest 6 s. */
function pfFail(u){pfSeen.delete(u);pfPauseUntil=Date.now()+6000;}
function pfPump(){if(pfOff){pfQueue.length=0;return;}
 if(Date.now()<pfPauseUntil)return;
 while(pfBusy<pfConc&&pfQueue.length){const u=pfQueue.shift();pfBusy++;(async()=>{const cached=await hib306Cache.get('seg:'+u,0);if(cached?.byteLength){pfPut(u,cached.buffer,true);return;}const r=await fetch(u);if(r.ok){pfPut(u,await r.arrayBuffer());return;}if(r.status===404||r.status===410||r.status===416){pfEnd.add(pfKey(u));return;}pfFail(u);})().catch(()=>{pfFail(u);}).finally(()=>{pfBusy--;pfPump();});}}
// queues segment addresses for prefetch (known / already ended ones are skipped)
function pfAdd(urls){for(const u of urls){if(!u||pfSeen.has(u)||pfEnd.has(pfKey(u)))continue;if(pfSeen.size>900){pfSeen.clear();}pfSeen.add(u);pfQueue.push(u);}pfPump();}
// seconds of video buffered ahead of the playhead
function pfAheadSeconds(){try{let e=0;for(let i=0;i<video.buffered.length;i++)if(video.buffered.start(i)<=video.currentTime+1)e=Math.max(e,video.buffered.end(i));return e-video.currentTime;}catch(_){return 0;}}
// the next segment addresses: the number in an address counted up (from +from to +count)
function pfNumbered(url,count,from){const m=/^(.*?)(\d+)(\.[a-z0-9]{2,5})?([?#].*)?$/i.exec(String(url));if(!m)return[];const w=m[2].length,n=Number(m[2]),out=[];for(let i=(from||1);i<=count;i++)out.push(m[1]+String(n+i).padStart(w,'0')+(m[3]||'')+(m[4]||''));return out;}
// counts whether a prefetched segment came back fast from the cache (information only)
function pfJudge(rq){try{if(!pfDone.has(rq.url)||pfOff)return;const es=performance.getEntriesByName(rq.url),e=es.length?es[es.length-1]:null;if(!e)return;if(e.duration<250)pfHit++;else pfMiss++;}catch(_){}}
// the adaptive controller: sets concurrency / look-ahead from the buffer and tops the queue up
function pfTick(){
 try{
  if(pfOff||!started)return;
  const ahead=pfAheadSeconds();
  if(ahead<3){pfConc=6;pfSeg=14;}else if(ahead<15){pfConc=5;pfSeg=14;}else if(ahead<45){pfConc=3;pfSeg=10;}else if(ahead<100){pfConc=2;pfSeg=10;}else{pfConc=2;pfSeg=40;}   // buffer comfortable: keep filling the whole video at one request at a time (until the memory cap)
  for(const last of pfLastSeg.values())pfAdd(pfNumbered(last,pfSeg+1,2));   // from +2: +1 is what the player asks for itself right away
  if(pfHls){const {det,sn}=pfHls;const fr=det&&det.fragments;if(fr){const i=fr.findIndex(x=>x.sn===sn);if(i>=0)pfAdd(fr.slice(i+1,i+1+pfSeg).filter(x=>x.url&&!(x.byteRange&&x.byteRange.length)).map(x=>x.url));}}
  pfPump();
 }catch(_){}
}
setInterval(pfTick,500);
video.addEventListener('seeking',()=>{pfQueue.length=0;pfLastSeg.clear();pfHls=null;});
/* RC493: VOLUME OSD. Any volume change (keys, slider, mute, wheel on the slider) shows the level for about 1.2 s in the upper left of the picture, so the setting can be read
 * without moving to the control bar. Not shown for the player's own start-up volume. */
const volOsd=document.createElement('div');volOsd.id='hibVolOsd';
volOsd.style.cssText='position:absolute;top:10px;left:10px;z-index:4;padding:5px 10px;border-radius:6px;background:rgba(16,16,22,.82);color:#fff;font:600 15px system-ui,sans-serif;pointer-events:none;opacity:0;transition:opacity .18s ease;';
$('player').appendChild(volOsd);
let volOsdArmed=0,volOsdTimer=null,volOsdLast=null;
video.addEventListener('playing',()=>{if(!volOsdArmed)volOsdArmed=Date.now()+1500;},{once:true});
video.addEventListener('volumechange',()=>{
 const level=video.muted?'m':Math.round(video.volume*100);
 if(level===volOsdLast)return;volOsdLast=level;
 if(!volOsdArmed||Date.now()<volOsdArmed)return;
 volOsd.textContent=video.muted||video.volume===0?'🔇 Muted':'🔊 Volume '+Math.round(video.volume*100)+'%';
 volOsd.style.opacity='1';clearTimeout(volOsdTimer);volOsdTimer=setTimeout(()=>{volOsd.style.opacity='0';},1200);
});
/* RC502: what the in-memory segment store holds, as time ranges [start,end] in seconds (HLS: from the playlist's segment times; DASH: from the time of the last segment the
 * player loaded and the numbering of the stored ones). Drawn green on the seek bar and counted in the 'cache N%' label, the same as the single-file copy. */
const pfDashInfo={};
function pfSegmentRuns(){
 const runs=[];
 try{
  if(engine==='hls'&&(pfHls||pfHlsDet)&&((pfHls&&pfHls.det)||pfHlsDet).fragments){for(const f of ((pfHls&&pfHls.det)||pfHlsDet).fragments)if(pfStore.has(f.url))runs.push([f.start,f.start+f.duration]);}
  else if(engine==='dash'){
   const info=pfDashInfo.video||pfDashInfo[Object.keys(pfDashInfo)[0]];
   if(info&&info.dur>0){const re=/^(.*?)(\d+)(\.[a-z0-9]{2,5})?([?#].*)?$/i,m0=re.exec(info.url);
    if(m0){const n0=Number(m0[2]),key=pfKey(info.url);for(const u of pfStore.keys()){if(pfKey(u)!==key)continue;const mm=re.exec(u);if(!mm)continue;const st=info.start+(Number(mm[2])-n0)*info.dur;runs.push([st,st+info.dur]);}}}
  }
 }catch(_){}
 runs.sort((a,b)=>a[0]-b[0]);const out=[];
 for(const r of runs){const last=out[out.length-1];if(last&&r[0]<=last[1]+0.6)last[1]=Math.max(last[1],r[1]);else out.push(r.slice());}
 return out;
}
/* 3.1.103 HONEST BLUE BAR. The partial local copy is a file as long as the original with zeros where nothing is held, so the browser reports ALL of it as buffered and the bar
 * showed blue end to end while the cache said 12 %. While the picture plays from that copy only the stretches that really are held (the green pieces) are believed. */
function hibHeldRuns(){const out=[];if(!fcMap||!fcMap.length)return out;const d=video.duration;if(!(d>0))return out;const n=fcMap.length;let st=-1;for(let k=0;k<=n;k++){if(k<n&&fcMap[k]){if(st<0)st=k;}else if(st>=0){out.push([st/n*d,k/n*d]);st=-1;}}return out;}
function hibTrustedBuffered(){const nat=[];for(let i=0;i<video.buffered.length;i++)nat.push([video.buffered.start(i),video.buffered.end(i)]);if(!fcSparse)return nat;const held=hibHeldRuns(),out=[];for(const [a,b] of nat)for(const [x,y] of held){const lo=Math.max(a,x),hi=Math.min(b,y);if(hi>lo)out.push([lo,hi]);}return out;}
/* RC478: the seek bar shows how much is already buffered (lighter band ahead of the playhead), so it can be seen that the player is reading ahead. */
function paintBuffered(){
 try{const d=video.duration;if(!(d>0)||!Number.isFinite(d))return;
  const lay=(ranges,col)=>{const g=[];let pos=0;for(const [a0,b0] of ranges){const a=Math.max(0,a0/d*100),b=Math.min(100,b0/d*100);if(b<=a)continue;if(a>pos)g.push('transparent '+pos+'% '+a+'%');g.push(col+' '+a+'% '+b+'%');pos=Math.max(pos,b);}g.push('transparent '+pos+'% 100%');return 'linear-gradient(to right,'+g.join(',')+')';};
  const nat=hibTrustedBuffered();
  const fc=[];if(fcMap&&fcMap.length){const n=fcMap.length;let st=-1;for(let k=0;k<=n;k++){if(k<n&&fcMap[k]){if(st<0)st=k;}else if(st>=0){fc.push([st/n*d,k/n*d]);st=-1;}}}
  seek.style.setProperty('--buf',(fcSparse?lay(fc,'#58a583')+','+lay(nat,'#9fb0c8'):lay(nat,'#9fb0c8')+','+lay(fc,'#58a583'))+',#3a3d46');
  let ahead=0;for(const [a,b] of nat)if(a<=video.currentTime+1)ahead=Math.max(ahead,b-video.currentTime);
  let txt='';if(fcMap&&fcMap.length&&!fcActive){const pct=Math.round(100*fcMap.filter(Boolean).length/fcMap.length);txt='cache '+pct+'%'+(fcFixState==='ok'?' · seek-fix ✓':fcFixState==='failed'?' · seek-fix ✗':'');}else if(fcActive)txt='cached'+(fcFixState==='ok'?' · seek-fix ✓':'');else if((engine==='hls'||engine==='dash')&&pfStore.size>2){const sr=pfSegmentRuns();let sum=0;for(const r of sr)sum+=Math.min(r[1],d)-Math.max(0,r[0]);const pct=Math.max(0,Math.min(100,Math.round(100*sum/d)));txt=pct>=99?'cached':'cache '+pct+'%';}else if(ahead>=1)txt='+'+Math.round(ahead)+'s';
  if(!aheadEl){aheadEl=document.createElement('span');aheadEl.id='hibAhead';aheadEl.style.cssText='font:11px system-ui,sans-serif;color:#9fb0c8;white-space:nowrap;margin-left:2px;';current.after(aheadEl);}
  if(aheadEl.textContent!==txt)aheadEl.textContent=txt;}catch(_){}
}
video.addEventListener('progress',paintBuffered);video.addEventListener('timeupdate',paintBuffered);video.addEventListener('loadedmetadata',paintBuffered);setInterval(paintBuffered,1000);
function syncSeek(){
 const now=video.currentTime;
 if(seekPending!==null){
   if(Math.abs(now-seekPending)<1.25 || (performance.now()-seekPendingSince)>5500){seekPending=null;}
   else {current.textContent=stamp(seekPending);return;}
 }
 if(!seekEditing){current.textContent=stamp(now);if(Number.isFinite(video.duration)&&video.duration>0)seek.value=String(Math.round(1000*now/video.duration));}
}
// Global buffered-range visualization: played / buffered-ahead / not-yet-buffered.
// Buffered range is measured from HTMLMediaElement.buffered, not guessed from download status.
const playedRange=$('playedRange'),bufferedRange=$('bufferedRange');
let lastBufferLogAt=0; let bufferedSegKey='';
function paintBuffer(){
 const total=video.duration;
 if(!Number.isFinite(total)||total<=0){playedRange.style.width='0%';bufferedRange.textContent='';bufferedSegKey='';return;}
 const t=Math.max(0,video.currentTime);
 const played=Math.max(0,Math.min(100,t/total*100));
 let contiguous=t;
 const spans=[];
 for(const [a,b] of hibTrustedBuffered()){
  spans.push([Math.round(a*10)/10,Math.round(b*10)/10]);
  if(a<=contiguous+0.3&&b>=contiguous)contiguous=Math.max(contiguous,b);
 }
 /* RC455: every buffered range is drawn as its own segment of the full-width layer (the old single 0..contiguous bar hid data before the playhead and any
 * range not touching it, e.g. after seeking back). Rebuilt only when the ranges change. */
 const fcRuns=[];if(typeof fcMap!=='undefined'&&fcMap&&fcMap.length&&!fcActive){const n=fcMap.length;let st=-1;for(let k=0;k<=n;k++){if(k<n&&fcMap[k]){if(st<0)st=k;}else if(st>=0){fcRuns.push([st/n*total,k/n*total]);st=-1;}}}   // RC481: the full-copy download is drawn too (green)
 if(!fcRuns.length&&(engine==='hls'||engine==='dash'))for(const r of pfSegmentRuns())fcRuns.push(r);   // RC502: and the segment store of a segmented stream
 const key=spans.map(s=>s[0]+'-'+s[1]).join(',')+'/'+Math.round(total)+'/'+fcRuns.map(r=>Math.round(r[0])+'-'+Math.round(r[1])).join(',')+(fcSparse?'/S':'');
 if(key!==bufferedSegKey){bufferedSegKey=key;bufferedRange.textContent='';for(const [sa,sb] of fcRuns){const seg=document.createElement('div');seg.className='bseg fc';seg.style.left=Math.max(0,sa/total*100)+'%';seg.style.width=Math.max(0,Math.min(100,sb/total*100)-Math.max(0,sa/total*100))+'%';bufferedRange.appendChild(seg);}for(const [sa,sb] of spans){const seg=document.createElement('div');seg.className='bseg';seg.style.left=Math.max(0,sa/total*100)+'%';seg.style.width=Math.max(0,Math.min(100,sb/total*100)-Math.max(0,sa/total*100))+'%';bufferedRange.appendChild(seg);}if(fcSparse){for(const c of [...bufferedRange.children])if(c.classList.contains('fc'))bufferedRange.appendChild(c);}}   /* 3.1.111: green on top while playing from the local copy */
 playedRange.style.width=played+'%';
 bufferedRange.style.width='100%';
 seek.title=`Buffered to ${stamp(contiguous)} of ${stamp(total)}`;
 const now=performance.now();
 if(now-lastBufferLogAt>12000){
  lastBufferLogAt=now;
   // Production: periodic buffer reporting disabled.
 }
}
video.addEventListener('progress',paintBuffer);setInterval(()=>{try{paintBuffer();}catch(_){}},1000);
video.addEventListener('loadedmetadata',paintBuffer);
video.addEventListener('durationchange',paintBuffer);
video.addEventListener('seeking',paintBuffer);
video.addEventListener('seeked',paintBuffer);
video.addEventListener('timeupdate',paintBuffer);
video.addEventListener('timeupdate',syncSeek);
video.addEventListener('seeked',()=>{seekPending=null;syncSeek();if(video.readyState>=2)status('SEEK_COMPLETE');});
video.addEventListener('durationchange',()=>duration.textContent=stamp(video.duration));
seek.addEventListener('pointerdown',()=>{seekEditing=true;});
seek.addEventListener('input',()=>{seekEditing=true;if(Number.isFinite(video.duration)&&video.duration>0){seekTarget=video.duration*Number(seek.value)/1000;current.textContent=stamp(seekTarget);}});
function commitSeek(){
 if(!seekEditing)return;
 const target=seekTarget;
 seekTarget=null;seekEditing=false;
 if(target===null||!Number.isFinite(target))return;
 if(seekLocked&&target>video.currentTime+0.25&&!(fcCachedAt&&fcCachedAt(target)>=3)){trace('FORWARD_SEEK_BLOCKED',{from:video.currentTime,target});syncSeek();status('CACHE_SEEK_LOCK','Forward seeking unlocks when 20 seconds are cached');return;}
 seekPending=target;seekPendingSince=performance.now();
 if(target<=1)clearResumeAtStart();
 try{video.currentTime=target;}catch(e){seekPending=null;send('error',{code:'SEEK_FAILED',detail:String(e)});}
}
seek.addEventListener('change',commitSeek);
seek.addEventListener('pointerup',commitSeek);
seek.addEventListener('pointercancel',()=>{seekTarget=null;seekEditing=false;syncSeek();});
seek.addEventListener('blur',commitSeek);
video.addEventListener('play',()=>{clearRecovery();recoveryAttempts=0;play.textContent='❚❚';status('PLAYING');});
video.addEventListener('pause',()=>{play.textContent='▶';pausedAt=Date.now();});
video.addEventListener('play',()=>{
 const was=pausedAt;pausedAt=0;
 if(!was||Date.now()-was<30000||engine!=='html5'||fcActive||!lastSource||!lastSource.url)return;
 // a long pause: is the address still good? (short, ranged request; a refused answer or a different total size = ran out)
 fetch(fcLiveUrl||lastSource.url,{headers:{Range:'bytes=0-0'}}).then(r=>{const m=/\/(\d+)$/.exec(r.headers.get('Content-Range')||'');if(r.status>=400||(fcTotal&&m&&Number(m[1])!==fcTotal)||(r.status===206&&!m))needFresh('after-pause '+r.status);try{r.arrayBuffer();}catch(_){}}).catch(()=>needFresh('after-pause network'));
});
video.addEventListener('loadedmetadata',()=>send('aspect',{width:video.videoWidth,height:video.videoHeight}));
video.addEventListener('waiting',()=>{if(window.hibCompanionOrig&&started&&!video.seeking&&!gateTimer&&!video.paused&&hibCompEnd()-video.currentTime<1){try{video.pause();}catch(_){}trace('COMPANION_REBUFFER',{t:Math.round(video.currentTime),speed:Math.round(hibCompSpeed()*100)/100});playWhenBuffered();return;}let covered=false;try{const t=video.currentTime;for(let i=0;i<video.buffered.length;i++)if(video.buffered.start(i)<=t+0.1&&video.buffered.end(i)>t+2)covered=true;}catch(_){}if(covered)status('BUFFERING','Buffering…');else status('BUFFERING','Buffering…');});
// RC441: also clears the start gate's "Buffering before play..." (it was never cleared, so the box stayed on screen while the video played)
function clearBufferStatus(code){if(/^(?:Buffering|Decoding)/.test(message.textContent))status(code);}
video.addEventListener('canplay',()=>clearBufferStatus('CAN_PLAY'));
video.addEventListener('playing',()=>{if(message.textContent==='Autoplay permission disabled — click Play to start'){status('PLAYING');}else{clearBufferStatus('PLAYING');}});
video.addEventListener('seeked',()=>{if(video.readyState>=2)clearBufferStatus('SEEK_COMPLETE');});
/* HIB 3.1.60: the browser plays this file's picture itself (HEVC from the graphics card, H.264 ...) but cannot play its AC-3 / E-AC-3 sound (video.mozHasAudio stays false): the sound is added by the companion
 * audio (hevc_companion.js), which follows this video. Only for plain files; HLS / DASH and the software HEVC path have their own sound handling. */
video.addEventListener('loadeddata',()=>{(()=>{try{
 /* 3.1.62: starts as soon as the picture data is ready (waiting for playback made the sound arrive seconds late). It runs beside the video and never blocks its start. */
 trace('COMPANION_AUDIO_CHECK',{engine,mozHasAudio:String(video.mozHasAudio),module:!!window.HibCompanionAudio});
 if(engine!=='html5'||rc355FallbackActive||rc355FallbackPending||!window.HibCompanionAudio||video.mozHasAudio===true||window.HibCompanionAudio.active())return;
 const cu=new URL(lastSource&&lastSource.url||'');if(cu.protocol!=='https:'||!/\.(?:mp4|m4v|mov|mkv)$/i.test(cu.pathname))return;
 void window.HibCompanionAudio.start({url:cu.href,video,trace,cache:rng=>fcReadRanges?fcReadRanges(cu.href,rng):null,onState:(st,d)=>{
  trace('COMPANION_AUDIO_'+st.toUpperCase(),d||{});
  const say2=t=>{try{message.textContent=t;}catch(_){}};
  if(st==='started')say2('Adding '+(d.codec||'AC-3')+' sound...');
  else if(st==='playing'){say2('Sound added ('+Math.round((d.volume||0)*100)+'% volume'+(d.muted?', muted':'')+')');setTimeout(()=>{if(message.textContent.indexOf('Sound added')===0)message.textContent='';},4000);}
  else if(st==='silent')say2('Sound is ready but not playing (paused='+d.paused+', buffered '+d.ahead+' s, volume '+Math.round((d.volume||0)*100)+'%, muted='+d.muted+')');
  else if(st==='error')say2('Sound error: '+(d.message||'unknown'));
 }}).catch(e=>{const why=String(e&&e.message||e);trace('COMPANION_AUDIO_SKIPPED',{reason:why});/* 3.1.380: a sound track in a format nothing here can play (e.g. mp4a.dd = Vorbis in MP4, mp4a.a9 = DTS) is said, not left silent */const xc=(why.match(/^NO_XAUDIO \(([^)]+)\)/)||[])[1];if(xc&&!/no audio track/i.test(xc)){const nm={'mp4a.dd':'Vorbis','mp4a.a9':'DTS','mp4a.aa':'DTS-HD','mp4a.ab':'DTS-HD MA','mp4a.ac':'DTS Express'}[xc]||xc;try{message.textContent='No sound: this video’s audio ('+nm+') cannot be played in the browser or in HIB. Save it (download button) and use VLC / mpv for sound.';}catch(_){}try{status('AUDIO_UNPLAYABLE',nm);}catch(_){}}else if(!/^NO_XAUDIO/.test(why))try{message.textContent='Could not add the sound: '+why.slice(0,120);}catch(_){}});
}catch(_){}})();},{once:true});
video.addEventListener('error',()=>{if(rc355FallbackActive||rc355FallbackPending||rc355Failed)return;if(engine==='html5'&&video.error&&(video.error.code===3||video.error.code===4)&&window.HibHevcSoft&&/\.(?:mp4|m4v|mov|mkv)(?:[?#]|$)/i.test(String(lastSource&&lastSource.url||''))&&!rc355Tried){rc355Tried=true;void rc355TryHevcFallback().then(ok=>{if(!ok&&video.error)videoErrorFallthrough();});return;}videoErrorFallthrough();});
/* HIB 3.1.300: reverted the host/format-keyed decode-error branch (3.1.296-299) - HIB fixes are
 * keyed on player TYPE, never on a site or a file extension. A diagnostic trace showed the plain
 * generic direct-file reconnect (reviveDirect, already used for error codes 2/4 on every html5
 * source) also recovers a code-3 decode error and lets playback continue - so decode errors now
 * just join the same generic path instead of getting their own site-shaped retry machinery. */
function videoErrorFallthrough(){
 const err=video.error;
 /* HIB 3.1.301: needFresh() must stay OFF for code 3 (decode) - it requests a new address in
  * parallel with reviveDirect()'s own immediate reload, and the fresh address lands seconds
  * later and reloads a SECOND time even after reviveDirect already recovered, which looked
  * like the picture jumping back to an older scene. reviveDirect() already asks for a fresh
  * address itself once its own direct reloads stop working (see its rvTries>=2 check), so
  * nothing is lost by not asking again here. */
 if(hibAutoQualityFallback&&err&&err.code===4){hibAutoQualitySettling=false;hibAutoQualitySettleTries=9;}   // HIB395: a missing higher file (code 4) goes straight to the fallback below, no reconnect rounds
 else if(engine==='html5'&&err&&(err.code===2||err.code===4))needFresh('error '+err.code);
 if(!(hibAutoQualityFallback&&err&&err.code===4)&&rvAlive()&&!rvBusy&&err&&reviveDirect('error '+err.code))return;
 if(hibAutoQualitySettling&&hibAutoQualitySettleTries++<3){status('BUFFERING','Checking available resolutions...');trace('AUTO_QUALITY_SETTLE_RETRY',{code:err?.code,tries:hibAutoQualitySettleTries});return;}
 hibAutoQualitySettling=false;
 /* HIB395_AUTO_QUALITY_FALLBACK: the higher quality picked automatically does not play (removed from the site, refused): go back to the address that was playing before it. */
 if(hibAutoQualityFallback&&lastSource&&hibPathKey(lastSource.url)!==hibPathKey(hibAutoQualityFallback.url)){const fb=hibAutoQualityFallback;hibAutoQualityFallback=null;trace('AUTO_QUALITY_FALLBACK',{code:err?.code,to:fb.label});try{const sel=$('hibRes');if(sel){for(const o of [...sel.options])if(o.value&&hibPathKey(o.value)!==hibPathKey(fb.url)&&hibPathKey(o.value)===hibPathKey(lastSource.url))o.remove();}}catch(_){}hibSwitchSource(fb.url,fb.label,{fallback:true});return;}
 status('MEDIA_ERROR','Media could not be decoded or fetched');
 send('error',{code:'MEDIA_ERROR',detail:String(err?.code||'unknown')});
}
/* RC479: FULL LOCAL CACHE for a single direct file (mp4 / webm). The browser reads such a file over ONE connection and only a little ahead of the playhead; servers
 * that limit each connection (hentaisea: ~0.7 MB/s per connection, ~3 MB/s over four) leave almost no read-ahead and a seek outside it restarts from nothing.
 * Once the file is playing it is downloaded in 8 MB pieces, four at a time (the piece at the playhead first), into memory. When it is complete the player switches to
 * the local copy at the same position: after that every seek is instant. Safety: every piece must be a proper 206 of the SAME total size (a server answering a
 * short stand-in clip is detected and the attempt dropped), the copy is only used when its duration matches the stream's, and files over 2.5 GB are not copied (3.1.302 raised this from 700 MB:
 * the finished copy is held as one Blob in memory, so the ceiling bounds how much RAM a single tab can hold; long single-file posts of any
 * format on any site - a player-TYPE limit, not site-keyed - were routinely over 700 MB and so never got cached, left streaming live off a
 * signed URL for their whole length and depending on that URL surviving as long as playback does). */
/* RC500: SEEK LOCK. While the full local copy of a single-file video is still being made (the green part of the bar is not full yet) the time line and the Left / Right keys
 * are switched off: a jump in that state breaks playback. They unlock when the copy is complete and in use (the bar turns blue), when the copy cannot be made, or when it
 * makes no progress for 60 s. */
let seekLocked=false,fcCtype='',fcCachedAt=null;   // fcCachedAt(t): seconds of video that are cached from time t onward without a gap (set while a local copy is being made)
function setSeekLock(on){seekLocked=!!on;try{seek.disabled=false;seek.title=on?'Backward seeking is available. Forward seeking unlocks when 20 seconds are cached.':'';seek.style.opacity='';}catch(_){}}
let fcReadRanges=null;   // 3.1.87: (href,[offset,length,...]) -> Promise<ArrayBuffer[]|null>: byte ranges of the file cut out of the local copy, null when not all of it is copied (used by the companion sound)
let fcSparse=false;   // 3.1.103: true while the picture plays from the padded partial copy (its 'buffered' ranges cannot be believed)
let fcActive=false,fcStarted=false,fcAbort=false,fcUrl=null,fcMap=null,aheadEl=null,fcFixState='';   // fcFixState: '' unknown, 'ok' repaired index in use, 'none' index fine, 'failed'
async function fullCacheStart(url){
 if(fcStarted||fcActive||rc355FallbackActive||rc355FallbackPending||rc355Failed)return;fcStarted=true;fcAbort=false;const lockT0=Date.now();
 const status0=(c,d)=>{try{status(c,d);}catch(_){}};
 try{
  const head=await fetch(url,{headers:{Range:'bytes=0-0'}});
  const cr=/\/(\d+)$/.exec(head.headers.get('Content-Range')||'');if(head.status!==206||!cr){trace('FULL_CACHE_SKIP',{why:'no range support',status:head.status});return;}
  const ctype=String(head.headers.get('Content-Type')||'');if(!/^(?:video\/|audio\/|application\/octet-stream|binary\/octet-stream)/i.test(ctype)){trace('FULL_CACHE_SKIP',{why:'not a media file',ctype});return;}   // RC503: any single-file video address (no '.mp4' needed in it: rule34video / others)
  const total=Number(cr[1]);fcTotal=total;fcCtype=ctype;try{await head.arrayBuffer();}catch(_){}
  if(!(total>=4e6&&total<=2.5e9)){trace('FULL_CACHE_SKIP',{why:'size',total});return;}
  setSeekLock(true);                                    // RC500: no forward jumping until enough is cached (3.0.7.20: 20 s ahead of the playhead, see unlockWatch below)
  // Seek lock stays one-way until the copy completes or its workers give up.
  const hib306FileKey='file:'+url+'|'+total+'|'+ctype;
  const CH=2*1024*1024,n=Math.ceil(total/CH),parts=new Array(n),zeroPiece=new Uint8Array(CH),mime=/video\/webm/i.test(String(fcCtype))||/[.]webm(?:$|[?#\/])/i.test(url)?'video/webm':'video/mp4';fcMap=new Array(n).fill(false);let done=0,failed=false;
  /* 3.0.7.20: the forward-seek lock lifts as soon as at least 20 s of the video are CACHED - the green part of the bar - and not only when the whole copy is complete.
   * "Cached" is read exactly as the bar draws it (finished pieces, spread evenly over the duration), so what you see green is what counts: the total of all green parts,
   * or what the player itself has buffered ahead of the playhead, reaching 20 s, or the green running to the end of the file, or fewer than 20 s left to play.
   * While still locked, a jump INTO a green stretch (at least 3 s of it ahead of the target, or up to the end) is allowed at once. Once lifted it stays lifted. */
  const UNLOCK_CACHED_S=20,pieceBytes=k=>(k===n-1)?(total-(n-1)*CH):CH;
  /* 3.1.87: the sound helper reads its packets from this copy (pieces while it is being made, the finished blob afterwards) instead of downloading the video data a second time. */
  let fcBlob=null,fix=null;
  const fcHref=(()=>{try{return new URL(url).href;}catch(_){return url;}})();
  fcReadRanges=async(href,rng)=>{
   if(fcAbort||failed||href!==fcHref)return null;
   const out=[];
   for(let q=0;q<rng.length;q+=2){
    const o=rng[q],z=rng[q+1];
    if(!(o>=0)||!(z>=0)||o+z>total)return null;
    if(z===0){out.push(new ArrayBuffer(0));continue;}
    if(fcBlob){if(fix)return null;out.push(await fcBlob.slice(o,o+z).arrayBuffer());continue;}   // a repaired index shifts the offsets: then the network is used
    const k0=Math.floor(o/CH),k1=Math.floor((o+z-1)/CH);
    for(let k=k0;k<=k1;k++)if(!parts[k]||!fcMap[k]||parts[k].byteLength!==pieceBytes(k))return null;
    const b=new Uint8Array(z);
    for(let k=k0;k<=k1;k++){const ps=k*CH,s0=Math.max(o,ps),e0=Math.min(o+z,ps+parts[k].byteLength);if(e0>s0)b.set(parts[k].subarray(s0-ps,e0-ps),s0-o);}
    out.push(b.buffer);
   }
   return out;
  };
  fcCachedAt=t=>{                                          /* seconds cached from time t on, without a gap (0 when t is not in a green stretch) */
   const dur=video.duration;if(!(dur>0)||!fcMap)return 0;
   const bps=total/dur,byte=Math.min(total-1,Math.max(0,Math.floor(t*bps)));let k=Math.floor(byte/CH);const k0=k;let bytes=0;
   while(k<n&&fcMap[k]){bytes+=pieceBytes(k);k++;}
   if(!bytes)return 0;
   return k>=n?Math.max(dur-t,bytes/bps):(bytes-(byte-k0*CH))/bps;};
  const unlockWatch=setInterval(()=>{
   try{
    if(!seekLocked||fcAbort){clearInterval(unlockWatch);return;}
    const dur=video.duration;if(!(dur>0))return;
    const bps=total/dur,pos=Math.max(0,video.currentTime||0);
    let cachedBytes=0;for(let k=0;k<n;k++)if(fcMap[k])cachedBytes+=pieceBytes(k);
    const cachedTotal=cachedBytes/bps,ahead=fcCachedAt(pos);
    let bufAhead=0;try{const b=video.buffered;for(let i=0;i<b.length;i++)if(b.start(i)<=pos+0.5&&b.end(i)>pos)bufAhead=Math.max(bufAhead,b.end(i)-pos);}catch(_){}
    const toEnd=dur-pos,toTheEnd=fcMap[n-1]&&cachedBytes>=total;
    if(Math.max(cachedTotal,ahead,bufAhead)>=UNLOCK_CACHED_S||toTheEnd||toEnd<=UNLOCK_CACHED_S){
     clearInterval(unlockWatch);setSeekLock(false);
     trace('SEEK_UNLOCKED',{cachedTotal:Math.round(cachedTotal*10)/10,ahead:Math.round(ahead*10)/10,bufAhead:Math.round(bufAhead*10)/10,toEnd:Math.round(toEnd)});
     status0('CACHE_SEEK_UNLOCKED','Forward seeking available ('+UNLOCK_CACHED_S+' s cached)');
    }
   }catch(_){}
  },500);
  const inflight=new Set(),ctls=new Set();
  /* RC489: a file whose index lists almost no sync samples (hentaisea: one in 34 084 frames, although a random-access picture exists every ~10 s) makes every jump decode from
   * the first frame. The corrected index (hibMp4Fix) is built from the first piece + a few hundred small reads and is used in every local copy made below. */
  let moovTail=null;   // 3.1.102: for a file whose index (moov) sits at the END: {off, bytes}; the partial local copy appends it at its real position
  let plain=null;   // plain: the parsed index of a file whose index needs no repair (3.1: used to play from the local copy during stalls)
  let idxBusy=0;   // HIB395: index reads in flight
  const readBytes=async(o,l)=>{const k0=Math.floor(o/CH),k1=Math.floor((o+l-1)/CH);if(k0===k1&&parts[k0]){const a0=o-k0*CH;return parts[k0].subarray(a0,a0+l);}
   /* HIB395_INDEX_READS_OBEY_RATE_LIMIT: the sync scan runs 6 readers that swallow errors, so a 429 went straight on to the next read (hentaisea: 54 x 429 in 2 s, the
    * wait grew to 60 s but nothing waited). A read now waits while the server's quiet window is open, uses at most rl.cap connections, and repeats itself after a 429. */
   if(k0===k1){const disk=await hib306Cache.get(hib306FileKey,k0);if(disk?.byteLength===Math.min(CH,total-k0*CH)){const a0=o-k0*CH;return disk.subarray(a0,a0+l);}}   // HIB395: a piece kept from an earlier viewing (tab cache) answers without the server
   for(let attempt=0;;attempt++){
    while(!fcAbort&&(rlActive()||idxBusy>=rl.cap))await new Promise(res=>setTimeout(res,rlActive()?Math.min(1000,Math.max(50,rl.until-Date.now())):50));
    if(fcAbort)throw Error('aborted');
    if(k0===k1&&parts[k0]){const a0=o-k0*CH;return parts[k0].subarray(a0,a0+l);}   // HIB395: the copy fetched this piece while the read waited
    idxBusy++;let r;try{r=await fetch(fcLiveUrl||url,{headers:{Range:'bytes='+o+'-'+(o+l-1)}});}finally{idxBusy--;}
    if(r.status===429){rlNote(r,'index');if(attempt<4)continue;}
    if(r.status!==206)throw Error('status '+r.status);return new Uint8Array(await r.arrayBuffer());
   }};
  /* 3.1.102 INDEX AT THE END. hibMp4Fix.analyze only reads an index that is in front of the media data, so a file with its index at the end (very common) never got a partial local copy and a
   * jump into the green stalled until the WHOLE copy was done. The top-level boxes are walked with small reads (ftyp, mdat ... moov), the index is read once, and a copy of it placed in front of a
   * dummy media box is given to the same parser. The local copy then holds the real pieces, zeros where nothing is held, and the real index at the end of the file at its real position. */
  const tailIndex=async()=>{try{
   if(!window.hibMp4Fix||!parts[0])return;
   let off=0,guard=0,mo=-1,ms=0;
   while(off<total&&guard++<12){
    const hdr=await readBytes(off,16),d=new DataView(hdr.buffer,hdr.byteOffset,hdr.byteLength);
    let sz=d.getUint32(0),h=8;const type=String.fromCharCode(hdr[4],hdr[5],hdr[6],hdr[7]);
    if(sz===1){sz=Number(d.getBigUint64(8));h=16;}else if(sz===0)sz=total-off;
    if(sz<h||off+sz>total)return;
    if(type==='moov'){mo=off;ms=sz;break;}
    if(type==='moof')return;
    off+=sz;
   }
   if(mo<0||ms>16*1024*1024)return;
   const bytes=await readBytes(mo,ms);if(fcAbort||bytes.length!==ms)return;
   const head=new Uint8Array(ms+8);head.set(bytes,0);const hd=new DataView(head.buffer);hd.setUint32(ms,8);head.set([0x6d,0x64,0x61,0x74],ms+4);   // a dummy 'mdat' after the index
   const info=hibMp4Fix.analyze(head);
   if(!info){trace('MP4_INDEX_TAIL_NONE',{off:mo});return;}
   if(info.needsFix){trace('MP4_INDEX_TAIL_NEEDS_FIX',{off:mo});return;}
   plain=info;moovTail={off:mo,bytes};trace('MP4_INDEX_TAIL_OK',{off:mo,bytes:ms,samples:info.n});
  }catch(e){trace('MP4_INDEX_TAIL_ERROR',{error:String(e)});}};
  const prepFix=async()=>{try{
   for(let i=0;i<200&&!parts[0]&&!fcAbort;i++)await new Promise(res=>setTimeout(res,300));if(!parts[0]||fcAbort||!window.hibMp4Fix)return;
   const info=hibMp4Fix.analyze(parts[0]);if(!info){await tailIndex();fcFixState='none';trace('MP4_INDEX_OK',{info:!!plain,tail:!!moovTail});return;}if(!info.needsFix){plain=info;fcFixState='none';trace('MP4_INDEX_OK',{info:true});return;}
   trace('MP4_SYNC_SCAN_START',{samples:info.n,syncsInFile:info.stssCount});
   /* HIB395_SYNC_NEAR_PLAYHEAD_FIRST: a resumed start (hentaisea 226 s: 1 jump point in 33 977 frames) waited for the whole-file scan (~300 reads, over 80 s on a
    * rate-limited server). The 30 s before to 90 s after the playhead are scanned first (a few dozen reads) and used at once; the whole-file scan then replaces it. */
   if((video.currentTime||0)>5){try{const fps=info.fps||24,s0=Math.floor((video.currentTime||0)*fps);
    const near=await hibMp4Fix.findSyncs(info,readBytes,{range:[s0-Math.ceil(30*fps),s0+Math.ceil(90*fps)]});
    if(!fcAbort&&near.length>1){const pn=hibMp4Fix.patch(parts[0],info,near);if(pn){fix={info,syncs:near,head:pn.head,origLen:pn.origLen};fcFixState='ok';trace('MP4_SYNC_FIXED_NEAR',{syncs:near.length,at:Math.round(video.currentTime)});}}
   }catch(e){trace('MP4_SYNC_NEAR_ERROR',{error:String(e)});}}
   if(fcAbort)return;
   const syncs=await hibMp4Fix.findSyncs(info,readBytes,{trace:x=>trace('MP4_SYNC_SCAN',x)});if(fcAbort)return;
   const pt=hibMp4Fix.patch(parts[0],info,syncs);if(!pt){fcFixState='failed';trace('MP4_PATCH_FAILED');return;}
   fix={info,syncs,head:pt.head,origLen:pt.origLen};fcFixState='ok';trace('MP4_SYNC_FIXED',{syncs:syncs.length,was:info.stssCount,delta:pt.delta});
  }catch(e){fcFixState='failed';trace('MP4_SYNC_ERROR',{error:String(e)});}};
  const buildBlob=(last)=>{const list=[];let from=0;
   if(fix&&parts[0]){list.push(fix.head);list.push(parts[0].subarray(fix.origLen));from=1;}
   for(let k=from;k<=last;k++){const len=(k===n-1)?(total-(n-1)*CH):CH;list.push(parts[k]||(len===CH?zeroPiece:new Uint8Array(len)));}
   if(moovTail&&!fix&&last<n-1){let gap=moovTail.off-(last+1)*CH;if(gap>=0){for(;gap>0;gap-=CH)list.push(gap>=CH?zeroPiece:new Uint8Array(gap));list.push(moovTail.bytes);const rest=total-(moovTail.off+moovTail.bytes.length);if(rest>0)list.push(new Uint8Array(rest));}}   // 3.1.102: the file's real index at its real place
   return new Blob(list,{type:mime});};
  const timeAtByte=(bytePos)=>{const I=fix?fix.info:plain;if(!I)return (bytePos/Math.max(1,total))*(video.duration||0);const o=I.offs;let lo=0,hi=o.length-1;while(lo<hi){const m=(lo+hi+1)>>1;if(o[m]<=bytePos)lo=m;else hi=m-1;}return lo/(I.fps||24);};
  /* the next piece is always the nearest MISSING one at / after the playhead (it follows the user's seeks) */
  const pick=()=>{if(!parts[0]&&!inflight.has(0))return 0;
  const dur=video.duration||1,p=Math.min(n-1,Math.max(0,Math.floor((Math.max(0,video.currentTime-12)/dur)*n)));   /* 3.1: from 12 s BEFORE the playhead: a local copy that plays the stalled spot must start at the picture group before it *//* 3.1.113 A WINDOW BEHIND THE PLAYHEAD. The copy used to fetch only from 12 s before the playhead onward (wrapping to the start when everything ahead was held), so on a slow server a jump back of 20-25 s
   * always landed where nothing was held. Order now: about 90 s ahead of the playhead first, then about 60 s behind it (nearest first), then everything else as before. */
  const at=s=>Math.min(n-1,Math.max(0,Math.floor((Math.max(0,s)/dur)*n)));
  const aheadEnd=at(video.currentTime+90);for(let k=p;k<=aheadEnd;k++)if(!parts[k]&&!inflight.has(k))return k;
  const backEnd=at(video.currentTime-60);for(let k=p-1;k>=backEnd;k--)if(!parts[k]&&!inflight.has(k))return k;
  for(let d=0;d<n;d++){const k=(p+d)%n;if(!parts[k]&&!inflight.has(k))return k;}return -1;};
  /* a seek or a stall belongs to the player's own request: the copy's requests in flight are dropped and the copy waits until playback is smooth again */
  const onSeek=()=>{for(const c of ctls){try{c.abort();}catch(_){}}};
  video.addEventListener('seeking',onSeek);
  /* 3.1 SLOW-PER-CONNECTION SERVERS (rule34video: ~300 KB/s per request while the video needs ~330 KB/s; parallel requests each keep the full speed).
   * The speed of finished pieces is measured; when a connection is slower than 1.5x the video's own data rate the copy no longer steps aside while playback stalls
   * (it is the only way to get ahead) and two extra workers join. On a fast server nothing changes (the copy still waits for smooth playback). */
  let fcWaiting=0,fcStarveGo=0,fcTimeoutsNoPiece=0,fcSeekStuck=false;video.addEventListener('seeked',()=>{fcSeekStuck=false;});   // HIB395: the stuck seek has ended
  /* 3.0.7.22: a progress line every 10 s in the log (FULL_CACHE_PROGRESS): how much is held, where the first missing pieces are, what the workers are doing */
  const progressT=setInterval(()=>{
   try{
    if(fcAbort||failed||done>=n){clearInterval(progressT);return;}
    const miss=[];for(let k=0;k<n&&miss.length<6;k++)if(!fcMap[k])miss.push(k);
    trace('FULL_CACHE_PROGRESS',{done,n,pct:Math.round(100*done/n),inflight:inflight.size,waiting:fcWaiting,slow:slowSrc(),extrasOff,speedKBs:Math.round(pieceSpeed/1024),pos:Math.round(video.currentTime),ahead:Math.round(pfAheadSeconds()*10)/10,rs:video.readyState,paused:video.paused,firstMissing:miss.join(',')});
   }catch(_){}
  },10000);
  let pieceSpeed=0,extrasOff=false;   // extrasOff: set at the first failed request; back to the careful 3.0.0 behaviour
  const slowSrc=()=>{if(extrasOff)return false;const b=(video.duration>0)?total/video.duration:0;return pieceSpeed>0&&b>0&&pieceSpeed<b*1.5;};
  const oneWorker=async(extra,idx=0)=>{
   let rounds=0;
   while(!failed&&!fcAbort){
    if(idx>=rl.cap){if(done>=n)return;await new Promise(res=>setTimeout(res,1000));continue;}   // 3.1.100: more workers than the server allows (after a 429): wait
    /* 3.0.7.22: the copy steps aside while the player is short of data, but it must not wait for ever: a player that never builds a 3 s buffer (a server that hands data out
     * just in time) kept every worker waiting and the green part stopped growing (88 % for good). After 8 s of waiting WITHOUT a real stall (picture flowing, not seeking)
     * the worker fetches one piece anyway, so the copy always keeps moving. */
    let waitedMs=0;fcWaiting++;
    while(!fcAbort&&!video.ended&&!(fcSeekStuck&&video.seeking)&&(video.seeking||(!slowSrc()&&!video.paused&&(video.readyState<3||pfAheadSeconds()<3)))){   /* 3.1.104: no 'pieceSpeed>0' test: with no piece finished yet the copy used to fight the player for a slow server's bandwidth and nothing was ever finished */
     /* HIB395_COPY_GOES_ON_STUCK_SEEK: a seek that has not finished after 8 s is stuck (hentaisea resume at 54 s: a file with one jump point needs the repaired index,
      * which needs the copy's first piece - and the copy waited for the seek = nothing for good). The copy then fetches anyway. */
     if(waitedMs>=4000&&video.seeking){fcSeekStuck=true;if(++fcStarveGo%10===1)trace('FULL_CACHE_SEEK_STUCK_GO',{done,n,pos:Math.round(video.currentTime),rs:video.readyState,count:fcStarveGo});break;}
     if(waitedMs>=8000&&!video.seeking&&video.readyState>=3){if(++fcStarveGo%10===1)trace('FULL_CACHE_STARVED_GO',{done,n,ahead:Math.round(pfAheadSeconds()*10)/10,count:fcStarveGo});break;}
     await new Promise(res=>setTimeout(res,500));waitedMs+=500;}
    fcWaiting--;
    if(extra&&!slowSrc()){if(pick()<0||extrasOff&&done>=n)return;await new Promise(res=>setTimeout(res,1000));continue;}
    const k=pick();if(k<0)return;
    inflight.add(k);
    const a=k*CH,b=Math.min(total-1,a+CH-1);
    let ok=false,bad=0,stepAside=false;
    const disk=await hib306Cache.get(hib306FileKey,k);
    if(disk?.byteLength===b-a+1){parts[k]=disk;done++;fcMap[k]=true;ok=true;}
    if(ok){inflight.delete(k);rounds=0;continue;}
    while(!ok&&bad<8&&!fcAbort&&!failed){
     const ctl=new AbortController();ctls.add(ctl);let timedOut=false;const t0=performance.now();const tmo=setTimeout(()=>{timedOut=true;try{ctl.abort();}catch(_){}},30000);
     try{
      const r=await fetch(fcLiveUrl||url,{headers:{Range:'bytes='+a+'-'+b},signal:ctl.signal});
      const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('Content-Range')||'');
      if(r.status===206&&m&&(Number(m[3])!==total||Number(m[1])!==a)){failed=true;trace('FULL_CACHE_BAD_PIECE',{k,status:r.status,range:r.headers.get('Content-Range')});break;}   // the file is not the same one
      if(r.status===429){rlNote(r,'full-copy');extrasOff=true;try{await r.arrayBuffer();}catch(_){}while(!fcAbort&&!failed&&rlActive())await new Promise(res=>setTimeout(res,500));if(idx>=rl.cap){inflight.delete(k);stepAside=true;break;}continue;}   /* 3.1.100: a busy server, not a failed piece; a worker above the new allowed number steps aside */
      if(r.status!==206||!m){extrasOff=true;bad++;trace('FULL_CACHE_PIECE_STATUS',{k,status:r.status,bad});try{await r.arrayBuffer();}catch(_){}await new Promise(res=>setTimeout(res,Math.min(15000,600*bad*bad)));continue;}   // 403 / 429 / 5xx: expired address or a busy server, try again
      const buf=new Uint8Array(await r.arrayBuffer());
      if(buf.length!==b-a+1)throw Error('short piece');
      {const sp=buf.length/Math.max(0.05,(performance.now()-t0)/1000);pieceSpeed=pieceSpeed?pieceSpeed*0.6+sp*0.4:sp;}
      parts[k]=buf;done++;ok=true;if(fcMap)fcMap[k]=true;
      hib306Cache.put(hib306FileKey,k,buf);
     }catch(e){
      if(timedOut){extrasOff=true;bad++;trace('FULL_CACHE_PIECE_TIMEOUT',{k,bad});rlNote(null,'piece-timeout');if(done===0&&++fcTimeoutsNoPiece>=2){failed=true;trace('FULL_CACHE_GIVEUP_SLOW',{timeouts:fcTimeoutsNoPiece,why:'no piece finished and two timed out: the server cannot serve the copy as well as the video; the video streams by itself'});break;}await new Promise(res=>setTimeout(res,Math.min(15000,600*bad*bad)));if(idx>=rl.cap){inflight.delete(k);stepAside=true;break;}}   /* 3.1.104: a timeout is a busy server: fewer connections, and no copy at all when nothing has ever completed */
      else if(e&&e.name==='AbortError'){while(!fcAbort&&(video.seeking||(!video.paused&&video.readyState<3)))await new Promise(res=>setTimeout(res,500));}   // dropped for the player's sake: try again, not a failure
      else{extrasOff=true;bad++;await new Promise(res=>setTimeout(res,Math.min(15000,600*bad*bad)));}
     }finally{clearTimeout(tmo);ctls.delete(ctl);}
    }
    inflight.delete(k);
    if(stepAside)continue;
    if(ok)rounds=0;
    else if(!failed&&!fcAbort){if(++rounds>10){failed=true;return;}trace('FULL_CACHE_REST',{k,rounds});await new Promise(res=>setTimeout(res,Math.min(60000,5000*rounds)));}
   }
  };
  // Restore a few initial pieces before workers start, without delaying playback indefinitely.
  for(let k=0;k<Math.min(n,4)&&!fcAbort;k++){const buf=await hib306Cache.get(hib306FileKey,k);const expected=Math.min(CH,total-k*CH);if(buf?.byteLength===expected){parts[k]=buf;fcMap[k]=true;done++;}}
  trace('FULL_CACHE_START',{total,pieces:n,restored:done});
  /* RC485: PARTIAL LOCAL COPY. The pieces the copy already holds can serve a seek at once, before the whole file is there: when the player seeks (or stalls) to a spot whose
   * pieces (and the file's index, piece 0) are all held, the player switches to a local copy that contains everything up to the end of that held stretch (holes before it are
   * zero-filled and never read). Near the end of the held stretch it rebuilds the copy if more is held, otherwise it goes back to the original address at the same
   * position. Needs the file's index (moov) at the start. Any error in the copy sends it straight back to the original address. */
  const dur0=video.duration||0,bps=dur0>0?total/dur0:0;
  let mode='native',sparseUrl=null,sparseLast=-1,sparseEndT=0,swapping=false,sparseOff=false;
  
  const coveredLast=(t,secs)=>{
   /* 3.1: a partial local copy is now used for EVERY file whose index (moov) sits in front, not only the repaired ones: while the stream itself stalls (a server that
    * answers slower than the video plays) the pieces the copy already holds are played instead. A file with a sound index has no sync table to start from, so the copy starts
    * 12 s before the target (longer than any normal group of pictures) and holds one piece more at the end (sound runs slightly ahead of the picture). */
   const I=fix?fix.info:plain;if(!I)return -1;
   const fps=I.fps||24,s=Math.min(I.n-1,Math.max(0,Math.floor(t*fps)));
   let from;
   if(fix){let lo=0,hi=fix.syncs.length-1;while(lo<hi){const m=(lo+hi+1)>>1;if(fix.syncs[m]-1<=s)lo=m;else hi=m-1;}from=fix.syncs[lo]-1;}   // the sync sample at / before the target
   else from=Math.max(0,s-Math.ceil(12*fps));
   const e=Math.min(I.n-1,s+Math.ceil(secs*fps)),a=Math.floor(I.offs[from]/CH),b=Math.min(n-1,Math.floor((I.offs[e]+I.sizes[e])/CH)+(fix?0:1));
   if(!parts[0]||(moovTail&&(b+1)*CH>moovTail.off))return -1;for(let k=Math.max(1,a);k<=b;k++)if(!parts[k])return -1;return b;};
  const toNative=(pos,why)=>{if(mode==='native')return;trace('FULL_CACHE_TO_NATIVE',{why,pos});mode='native';fcSparse=false;swapping=true;const old=sparseUrl;sparseUrl=null;try{video.addEventListener('loadedmetadata',()=>{try{video.currentTime=pos;}catch(_){}swapping=false;void playSafely();if(old)setTimeout(()=>{try{URL.revokeObjectURL(old);}catch(_){}},3000);},{once:true});video.src=fcLiveUrl||url;}catch(_){swapping=false;}};
  const swapSparse=(t,last,why)=>{
   if(swapping||fcActive||fcAbort||sparseOff)return;swapping=true;
   const expectDur=video.duration>0&&Number.isFinite(video.duration)?video.duration:dur0;   // HIB395_SPARSE_DURATION_AT_SWAP: dur0 was 0 when the copy began before the length was known
   const local=URL.createObjectURL(buildBlob(last));const old=sparseUrl;sparseUrl=local;sparseLast=last;mode='sparse';fcSparse=true;
   sparseEndT=Math.max(0,timeAtByte((last+1)*CH-1)-10);
   video.addEventListener('loadedmetadata',()=>{
    if(expectDur>0&&!(Math.abs((video.duration||0)-expectDur)<=2)){sparseOff=true;trace('FULL_CACHE_DURATION_MISMATCH',{dur0:expectDur,newDur:video.duration,sparseOff:true});swapping=false;mode='sparse';toNative(t,'duration');return;}   // HIB395: a real mismatch turns the partial copy off for this video (it looped 4x a second)
    try{video.currentTime=t;}catch(_){}swapping=false;void playSafely();trace('FULL_CACHE_PARTIAL',{why,t,last,endT:sparseEndT});status0('FULL_CACHE_READY','Jump served from the local copy');setTimeout(()=>{if(/^Jump served/.test(message.textContent))status0('PLAYING');},3000);
    if(old)setTimeout(()=>{try{URL.revokeObjectURL(old);}catch(_){}},3000);
   },{once:true});
   video.src=local;
  };
  video.addEventListener('seeking',()=>{if(swapping||fcActive||fcAbort)return;const t=video.currentTime;let nativeHas=false;try{for(let i=0;i<video.buffered.length;i++)if(video.buffered.start(i)<=t&&video.buffered.end(i)>t+3)nativeHas=true;}catch(_){}
   if(mode==='sparse'&&t>=0&&t<sparseEndT-3){return;}   // inside the held stretch: nothing to do
   if(nativeHas&&mode==='native')return;
   const last=coveredLast(t,45);if(last>=0)swapSparse(t,last,'seek');else if(mode==='sparse')toNative(t,'seek-outside');});
  setInterval(()=>{if(swapping||fcActive||fcAbort||video.ended)return;const t=video.currentTime;
   if(mode==='sparse'&&t>sparseEndT-6){const last=coveredLast(t,45);if(last>sparseLast+2)swapSparse(t,last,'extend');else if(t>sparseEndT)toNative(t,'edge');}
   else if(mode==='native'&&video.paused&&gateTimer&&t<1){const last=coveredLast(0,25);if(last>=0){clearGate();swapSparse(0,last,'cached-start');}}
   /* HIB395_CACHED_RESUME: the same for a RESUMED start (t > 0): the browser's own jump to the saved spot can stay stuck (hentaisea 54 s: one jump point in the file), the start
    * gate waits for it for good and the video never starts. Once the local copy holds the spot, the player plays from it (and starts by itself, as at 0 s). */
   else if(mode==='native'&&video.paused&&gateTimer&&t>=1&&(video.seeking||video.readyState<3)){const last=coveredLast(t,25);if(last>=0){clearGate();swapSparse(t,last,'cached-resume');}}
   else if(mode==='native'&&!video.paused&&video.readyState<3&&video.currentTime>0){const last=coveredLast(t,30);if(last>=0)swapSparse(t,last,'stall');}},1000);
  video.addEventListener('error',()=>{if(mode==='sparse'&&!swapping)toNative(video.currentTime||0,'error');});
  prepFix();
  await Promise.all([oneWorker(false,0),oneWorker(false,1),oneWorker(true,2)]);   /* 3.1.100: at most 3 connections (was 4), fewer after a 429 */
  if(failed||fcAbort||rc355FallbackActive||done!==n){trace('FULL_CACHE_GIVEUP',{done,n,failed});setSeekLock(false);return;}
  const blob=buildBlob(n-1);fcBlob=blob;parts.length=0;
  const local=URL.createObjectURL(blob);
  const oldDur=video.duration,pos=video.currentTime,wasPlaying=!video.paused||!!gateTimer;   // HIB395: a start still waiting behind the gate (a stuck resume) also starts on the full copy
  if(gateTimer)clearGate();
  const back=()=>{ // the copy does not look like the stream: go back to the original address
   try{URL.revokeObjectURL(local);}catch(_){}fcActive=false;setSeekLock(false);try{video.src=url;video.addEventListener('loadedmetadata',()=>{try{video.currentTime=pos;}catch(_){}if(wasPlaying)void playSafely();},{once:true});}catch(_){}
  };
  fcUrl=local;mode='full';fcSparse=false;try{if(sparseUrl)setTimeout(()=>{try{URL.revokeObjectURL(sparseUrl);}catch(_){}},4000);}catch(_){}
  video.addEventListener('loadedmetadata',()=>{
   if(oldDur>0&&Number.isFinite(oldDur)&&!(Math.abs((video.duration||0)-oldDur)<=2)){trace('FULL_CACHE_DURATION_MISMATCH',{oldDur,newDur:video.duration});back();return;}
   fcActive=true;setSeekLock(false);try{video.currentTime=pos;}catch(_){}
   if(wasPlaying)void playSafely();
   status0('FULL_CACHE_READY','Fully cached - seeking is instant');trace('FULL_CACHE_SWITCHED',{pos,total});
   setTimeout(()=>{if(/^Fully cached/.test(message.textContent))status0('PLAYING');},4000);
  },{once:true});
  video.src=local;
 }catch(e){trace('FULL_CACHE_ERROR',{error:String(e)});setSeekLock(false);}
}
video.addEventListener('playing',()=>{if(!fcStarted&&engine==='html5'&&lastSource&&lastSource.url&&!fcActive)setTimeout(()=>{if(!video.paused&&!video.error&&!fcStarted&&!fcActive)hibFullCacheGate(()=>{if(!video.paused&&!video.error&&!fcStarted&&!fcActive)void fullCacheStart(lastSource.url);});},800);},{once:false});
/* RC473: a direct file (html5) that stops mid-way (the connection dropped, the server closed the stream) was never retried: it sat on 'Buffering' or paused and the Play button did nothing.
 * Now: stalled for 8 s (not paused by the user), or a media error, or Play pressed on a dead stream -> the same address is loaded again and the position restored (3 tries per stall).
 * If it keeps failing the address has probably run out: the message says to close and right-click the card again (a stale address is re-scanned there). */
/* RC486: FRESH ADDRESS. A signed address runs out (hentaisea: pause for a while, press play, and the new request is refused / answered with a short stand-in clip).
 * When the player cannot reconnect (two reloads did not help), the address is refused on resume, or the browser reports a source error, the page is asked for a new
 * address of the same video (the same scan as the right-click refresh); the answer replaces the address at the same position. Once per 45 s. */
let fcLiveUrl=null,fcTotal=0,freshAt=0,pausedAt=0;
let manifestRetries=0;
function needFresh(why,quick){if(rc355FallbackActive||rc355FallbackPending||rc355Failed)return;const now=Date.now();if(quick){if(manifestRetries>=3||now-freshAt<6000)return;manifestRetries++;}else if(now-freshAt<45000)return;freshAt=now;trace('NEED_FRESH_SOURCE',{why,quick:!!quick,retry:manifestRetries});send('need-fresh-source',{why});try{status('BUFFERING','Buffering… getting a fresh link');}catch(_){}}
/* 3.1.116 DIAGNOSTICS ONLY: player events for the Capture report (RC386_*). Never a full address: only host, a short path stub and the last 6 characters of a token. */
function hibRep(event,detail){try{browser.runtime.sendMessage({type:'hib-rc360-log',event:'RC386_'+event,detail:detail||{}}).catch(()=>{});}catch(_){}}

/* 3.1.117: a resolution option must really change the picture. After a switch the decoded size is checked for up to 9 s; if it never becomes the requested size, the option does not deliver that
 * quality on this site (captured on hanime.tv: three "different" resolutions all played the same 720p or the same 360p): it is removed from the list, the choice is NOT saved as the site's
 * preference, and the user is told. A newer switch cancels an older check. */
let hibSwitchSeq=0;
function hibVerifySwitch(res,optUrl,userChoice){
 const seq=++hibSwitchSeq,t0=Date.now(),tol=Math.max(12,res*0.08);
 const iv=setInterval(()=>{
  if(seq!==hibSwitchSeq){clearInterval(iv);return;}
  const h=video.videoHeight||0,w=video.videoWidth||0;
  const ok=h>0&&(Math.abs(h-res)<=tol||Math.abs(Math.round(w*9/16)-res)<=tol);
  if(ok){clearInterval(iv);hibRep('SWITCH_VERIFIED',{res,h,ms:Date.now()-t0});if(userChoice)hibQualitySave(hibQualityCanonical(res));return;}
  if(Date.now()-t0>9000){
   clearInterval(iv);
   if(h<=0)return;                                   // nothing decoded yet: no verdict
   hibRep('SWITCH_MISMATCH',{res,h,w});   /* 3.1.120: report only; the option stays in the list (3.1.117 removed it, which hid real qualities) */
  }
 },500);
}
function replaceSource(u){
 try{const x=new URL(u);if(x.protocol!=='https:')return;trace('REPLACE_SOURCE',{host:x.hostname});lastSource.url=x.href;fcLiveUrl=x.href;fcLiveEpoch++;
  const pos0=Math.max(video.currentTime||0,lastGoodT);
  if(engine==='dash'&&dash){pfClear();try{dash.attachSource(x.href,pos0>1?pos0-1:0);}catch(e){trace('REPLACE_SOURCE_DASH_FAILED',{error:String(e)});}return;}   // RC498: a segmented stream restarts on the fresh manifest at the same position
  if(engine==='hls'&&hls){pfClear();try{
   /* 3.1.115: hls.loadSource(newUrl) + an immediate startLoad(pos) restarted the video at 0:00 and left it paused (tested on real fMP4 HLS streams with the bundled hls.js): the picture changed
    * but playback was lost, so a resolution switch looked like it did nothing. The load position is now set when the new playlist is parsed, and the position / play state are restored once the new
    * picture can play. */
   const resume=pos0>1?pos0-1:0,wasPaused=video.paused;
   const hibSw0=Date.now(),hibSwTail=x.href.slice(-6);
   const hibSwRep=(e,d)=>hibRep('SWITCH_'+e,Object.assign({ms:Date.now()-hibSw0,host:x.hostname,path:x.pathname.slice(0,28),tail:hibSwTail},d||{}));
   hibSwRep('START',{resume:Math.round(resume),wasPaused,levelsBefore:(hls.levels||[]).length,curHeight:video.videoHeight||0});
   const hibSwErr=(ev,data)=>hibSwRep('HLS_ERROR',{type:data&&data.type,details:data&&data.details,fatal:!!(data&&data.fatal),code:data&&data.response&&data.response.code,reqTail:String((data&&data.url)||'').slice(-6)});
   try{hls.on(Hls.Events.ERROR,hibSwErr);hls.once(Hls.Events.MANIFEST_PARSED,()=>hibSwRep('MANIFEST_PARSED',{levels:(hls.levels||[]).length}));hls.once(Hls.Events.FRAG_LOADED,()=>hibSwRep('FIRST_FRAGMENT_LOADED'));}catch(_){}
   setTimeout(()=>{try{hls.off(Hls.Events.ERROR,hibSwErr);}catch(_){}hibSwRep('STATE_AFTER_8S',{paused:video.paused,ct:+(video.currentTime||0).toFixed(1),h:video.videoHeight||0,readyState:video.readyState,mediaError:video.error?video.error.code:null});},8000);
   /* 3.1.119: hls.js starts a NEW playlist at its config.startPosition (HIB sets -1, i.e. the beginning); the later startLoad(resume) did not move it. Captured on hanime.tv: after a switch the first
    * segment fetched was segment 0 again while the viewer was minutes in, so playback kept using the old, already buffered picture and the resolution never changed. Tested on real 2-minute fMP4
    * streams (also with the whole video pre-buffered at the old quality): with the start position set BEFORE loadSource the new stream loads at the resume point, the picture changes at once and
    * playback continues. The previous value is restored after the first segment. (No detach/attach: MEDIA_ATTACHED reloads the original address in this player.) */
   const hibPrevStart=hls.config.startPosition;
   hls.config.startPosition=resume>0?resume:-1;
   window.__hibSwitchAt=Date.now();
   hls.loadSource(x.href);
   hls.once(Hls.Events.MANIFEST_PARSED,()=>{try{hls.startLoad(resume);}catch(_){}});
   hls.once(Hls.Events.FRAG_LOADED,()=>{try{hls.config.startPosition=hibPrevStart;}catch(_){}});
   const fixPos=()=>{try{if(resume>0&&Math.abs((video.currentTime||0)-resume)>1)video.currentTime=resume;}catch(_){}if(!wasPaused)void playSafely();};
   video.addEventListener('loadedmetadata',fixPos,{once:true});video.addEventListener('canplay',fixPos,{once:true});
  }catch(e){trace('REPLACE_SOURCE_HLS_FAILED',{error:String(e)});}return;}
  if(engine==='html5'&&!fcActive){const pos=Math.max(video.currentTime||0,lastGoodT);rvTries=0;rvBusy=true;
   video.addEventListener('loadedmetadata',()=>{try{if(pos>1)video.currentTime=pos-1;}catch(_){}rvBusy=false;void playSafely();},{once:true});
   setTimeout(()=>{rvBusy=false;},15000);
   video.src=x.href;video.load();}
 }catch(e){trace('REPLACE_SOURCE_FAILED',{error:String(e)});}
}
/* RC498: a saved address can still answer the manifest and then never deliver video (old / revoked media files). If playback was asked for and nothing played within 14 s,
 * a fresh address is requested once (same mechanism as for direct files). Not while the player waits for the user (autoplay prompt) or is paused on purpose. */
let everPlayed=false,startedAt=0;video.addEventListener('playing',()=>{everPlayed=true;});
setInterval(()=>{if(!started){startedAt=0;return;}if(!startedAt)startedAt=Date.now();
 if(!everPlayed&&!video.paused&&video.readyState<3&&Date.now()-startedAt>14000&&!/click Play/i.test(message.textContent))needFresh('start-stall');},2000);
let fcLiveEpoch=0,lastGoodT=0;video.addEventListener('timeupdate',()=>{if(video.currentTime>1&&!video.error&&video.readyState>=2)lastGoodT=video.currentTime;});
let rvTries=0,rvLast=-1,rvSince=0,rvBusy=false,rvProbed=false;
/* HIB394_AUTO_QUALITY_SETTLING: the automatic switch to a saved/preferred resolution right after a page opens
 * (hibSwitchSource(...,{auto:true})) swaps the address the probe already verified for an address built from the
 * page's own quality list, which is read fresh and can briefly 404 / need a token refresh before the real file is
 * reachable. videoErrorFallthrough() already recovers from that (reviveDirect / needFresh), generically, for any
 * player; the only problem was cosmetic - the alarming "Media could not be decoded or fetched" flashed during that
 * normal, expected settling instead of the recovery being allowed to finish quietly. A few retries' grace, not a
 * site exception: any direct-file player doing an automatic quality switch gets the same quiet window. */
let hibAutoQualitySettling=false,hibAutoQualitySettleTries=0;let hibAutoQualityFallback=null;   // HIB395_AUTO_QUALITY_FALLBACK: the address that played before the automatic switch to a higher quality; used if the higher file fails
// true while the direct-file recovery (reload / fresh address) applies to the current source
function rvAlive(){return !!(lastSource&&lastSource.url)&&engine==='html5'&&started;}
// reloads the same address at the same position after a stall / error (max 3 tries); the 2nd failure asks for a fresh address
function reviveDirect(why){if(rc355FallbackActive||rc355FallbackPending||rc355Failed)return false;
 if(!rvAlive()||rvBusy)return false;
 if(rlActive()){trace('REVIVE_WAITS_FOR_RATE_LIMIT',{why,seconds:Math.ceil((rl.until-Date.now())/1000)});return false;}   // 3.1.100: reloading now would only add requests
 if(rvTries>=2||(rvTries>=1&&/^error 3/.test(String(why))))needFresh('revive-failed');
 if(rvTries>=3){status('PLAYBACK_ERROR','This stream stopped and could not be reconnected (its address has probably run out). Close the player and right-click the card again.');return false;}
 rvBusy=true;rvTries++;const pos=video.currentTime||0;
 /* HIB 3.1.365 (from 3.1.361): a frame Firefox cannot decode made every reconnect restart 1 s earlier and fail at the same spot again. The second decode error near the same spot restarts 1.5 s AFTER it instead. */
 let resumeTo=pos>1?pos-1:0;
 if(/^error 3/.test(String(why))){if(window.__hib361Dec3!=null&&Math.abs(pos-window.__hib361Dec3)<3){resumeTo=pos+1.5;trace('DECODE_ERROR_SKIP_AHEAD',{pos,resumeTo});}window.__hib361Dec3=pos;}
 trace('DIRECT_REVIVE',{why,pos,try:rvTries,readyState:video.readyState,networkState:video.networkState});
 status('BUFFERING','Buffering… reconnecting');
 const back=()=>{video.removeEventListener('loadedmetadata',back);try{if(resumeTo>0)video.currentTime=resumeTo;}catch(_){}rvBusy=false;void playSafely();};
 video.addEventListener('loadedmetadata',back);
  // RC510: video.load() may never deliver loadedmetadata (dead/expired CDN URL).
  // It also pauses the video, so the ordinary stall watchdog skips it forever.
  // Continue the bounded recovery independently of the paused state. An attempt
  // token prevents an earlier timeout from interrupting a newer successful retry.
  const recoveryAttempt=rvTries;
  setTimeout(()=>{
   if(!rvBusy||!started||engine!=='html5'||rvTries!==recoveryAttempt)return;
   video.removeEventListener('loadedmetadata',back);
   rvBusy=false;
   trace('DIRECT_REVIVE_METADATA_TIMEOUT',{attempt:recoveryAttempt,pos,readyState:video.readyState,networkState:video.networkState});
   if(video.readyState>=2&&!video.error){void playSafely();return;}
   if(rvTries>=3){
    traceFailure('DIRECT_RECONNECT_EXHAUSTED');
    needFresh('metadata-timeout');
    status('PLAYBACK_ERROR','Stream reconnect failed after 3 attempts: no media metadata received. Try reopening the video for a fresh address.');
    return;
   }
   reviveDirect('metadata-timeout');
  },15000);
 try{video.src=(fcActive&&fcUrl)?fcUrl:lastSource.url;video.load();}catch(_){rvBusy=false;}
 return true;
}
setInterval(()=>{
 if(!rvAlive()||rvBusy||video.ended||video.paused||video.seeking){rvLast=-1;rvSince=Date.now();return;}
 const t=video.currentTime;
 if(t!==rvLast){rvLast=t;rvSince=Date.now();rvProbed=false;return;}
 if(video.readyState<3&&Date.now()-rvSince>4500&&!rvProbed&&!rlActive()){rvProbed=true;   // RC487: a stall after a jump: is the address still accepted? (refused / stand-in clip = ran out: ask for a fresh one at once)
  fetch(fcLiveUrl||lastSource.url,{headers:{Range:'bytes=0-0'}}).then(r=>{const m=/\/(\d+)$/.exec(r.headers.get('Content-Range')||'');if(r.status===429)rlNote(r,'stall-probe');else if(r.status>=400||(fcTotal&&m&&Number(m[1])!==fcTotal)||(r.status===206&&!m))needFresh('stall-probe '+r.status);try{r.arrayBuffer();}catch(_){}}).catch(()=>{});}
 /* HIB 3.1.86: Firefox sometimes stops reading a large file while the picture is still short of data (readyState 2, networkState 1 = idle, nothing in flight; seen at the start of the 4K60 Dolby Vision
  * P8.1 file, the 400 MB HDR10 file and the 5.7K file). Nothing was loading, and the local copy's workers were waiting for the player, so it sat for ~10 s until the reload below. When the
  * player is idle and short of data the reload now comes after 3.5 s instead of 8 s; a stall while data IS arriving (networkState 2) keeps the old 8 s. */
 if(video.readyState<3&&Date.now()-rvSince>(video.networkState===1&&!video.seeking&&!video.paused?3500:8000)){rvSince=Date.now();rvProbed=false;reviveDirect('stalled');}
},2000);
video.addEventListener('playing',()=>{if(video.currentTime>0)setTimeout(()=>{if(!video.paused&&video.readyState>=3)rvTries=0;},20000);});
/* RC500: the Play button stays off until enough is buffered to start (first 'canplay'); a 25 s fallback enables it anyway so it can never stay dead. */
play.disabled=true;play.title='Waiting until enough is buffered…';
let playReady=false;const enablePlay=()=>{if(playReady)return;playReady=true;play.disabled=false;play.title='';};
video.addEventListener('canplay',enablePlay);video.addEventListener('playing',enablePlay);video.addEventListener('error',enablePlay);setTimeout(enablePlay,25000);
// play / pause (ignored while Play is still disabled; a dead stream is revived on Play)
function toggle(){if(play.disabled)return;if(video.paused){if(rvAlive()&&!rvBusy&&(video.error||video.networkState===3||(video.readyState<2&&video.currentTime>1&&!video.ended))&&reviveDirect('play-pressed'))return;void playSafely();}else video.pause();}
play.addEventListener('click',toggle);video.addEventListener('click',toggle);
// Control-bar opacity (0-100 % in steps of 5): the bar lets the picture and the subtitles show through.
// While the setting is being changed the bar is kept in view (window.__hibBarPinnedUntil, read by reveal()) so the change can be seen live.
{const apply=v=>{const n=Number(v);const a=Number.isFinite(n)?Math.min(100,Math.max(0,Math.round(n/5)*5))/100:0.7;document.documentElement.style.setProperty('--hib-bar-alpha',String(a));};
 apply(70);
 try{browser.storage.local.get(['hibPlayerBarOpacity','hibPlayerHideSeconds']).then(d=>{if(d&&d.hibPlayerBarOpacity!=null)apply(d.hibPlayerBarOpacity);const h=Number(d&&d.hibPlayerHideSeconds);if(d&&d.hibPlayerHideSeconds!=null&&h>=0&&h<=60)window.__hibHideMs=h*1000;}).catch(()=>{});
 browser.storage.onChanged.addListener((c,area)=>{
  if(area!=='local')return;
  if(c.hibPlayerBarOpacity)apply(c.hibPlayerBarOpacity.newValue);
  if(c.hibPlayerHideSeconds){const h=Number(c.hibPlayerHideSeconds.newValue);if(h>=0&&h<=60){window.__hibHideMs=h*1000;window.dispatchEvent(new Event('hib-bar-pin'));}}   /* 3.1.384: Hide setting changed in the toolbar */
  if(c.hibPlayerBarOpacity||c.hibPlayerBarPreviewUntil){window.__hibBarPinnedUntil=Date.now()+4000;window.dispatchEvent(new Event('hib-bar-pin'));}
 });}catch(_){}}
// Jump length of the Left / Right arrow keys (Settings > Jump, 5-30 s in steps of 5, default 5).
let jumpSeconds=5;
{const readJump=v=>{const n=Math.round(Number(v)/5)*5;return Number.isFinite(n)?Math.min(30,Math.max(5,n)):5;};
 try{browser.storage.local.get('hibPlayerJumpSeconds').then(d=>{if(d&&d.hibPlayerJumpSeconds!=null)jumpSeconds=readJump(d.hibPlayerJumpSeconds);}).catch(()=>{});
 browser.storage.onChanged.addListener((c,area)=>{if(area==='local'&&c.hibPlayerJumpSeconds)jumpSeconds=readJump(c.hibPlayerJumpSeconds.newValue);});}catch(_){}}
let volumeStep=5;
// Settings pushed by the page script (the iframe cannot rely on reading extension storage itself).
function applyPlayerSettings(d){
 const num=v=>Number.isFinite(Number(v))&&v!==null&&v!==undefined?Number(v):null;
 const bar=num(d.barOpacity);if(bar!==null)document.documentElement.style.setProperty('--hib-bar-alpha',String(Math.min(100,Math.max(0,Math.round(bar/5)*5))/100));
 const jump=num(d.jump);if(jump!==null)jumpSeconds=Math.min(30,Math.max(5,Math.round(jump/5)*5));
 const hide=num(d.hide);if(hide!==null&&hide>=0&&hide<=60){window.__hibHideMs=hide*1000;try{window.dispatchEvent(new Event('hib-hide-changed'));}catch(_){}}   /* 3.1.384: Hide setting, 0 = never */
 const step=num(d.volumeStep);if(step!==null)volumeStep=Math.min(99,Math.max(1,Math.round(step)));
 const pv=num(d.previewUntil);if(pv!==null&&pv>Date.now()-500){window.__hibBarPinnedUntil=Date.now()+4000;window.dispatchEvent(new Event('hib-bar-pin'));}
 try{send('status',{code:'SETTINGS_APPLIED',detail:JSON.stringify({bar:getComputedStyle(document.getElementById('controls')).backgroundColor,jump:jumpSeconds,step:volumeStep})});}catch(_){}
}
{const readStep=v=>{const n=Math.round(Number(v));return Number.isFinite(n)?Math.min(99,Math.max(1,n)):5;};
 try{browser.storage.local.get('hibVolumeStep').then(d=>{if(d&&d.hibVolumeStep!=null)volumeStep=readStep(d.hibVolumeStep);}).catch(()=>{});
 browser.storage.onChanged.addListener((c,area)=>{if(area==='local'&&c.hibVolumeStep)volumeStep=readStep(c.hibVolumeStep.newValue);});}catch(_){}}
// one keyboard map for the player: Space, Up/Down = volume, Left/Right = jump (Left/Right wait while the copy is being made)
/* 3.1.112 KEY JUMPS GO THE SLIDER'S WAY. The Left / Right keys used to set video.currentTime at once, one seek per key press (holding the key = dozens of seeks a second, each one reaching the local-copy
 * logic and the server), and they skipped the slider's bookkeeping (the pending-seek time display, the forward-seek lock check). Now presses are added up and ONE seek is made 150 ms after the last press,
 * through the same steps as a slider commit. The time display follows the presses at once. */
/* 3.1.145 HOLD = STEP AFTER STEP, LIKE A NORMAL PLAYER. A tap is one step (the jump setting, 5 s). While the key is HELD, one step is taken every 250 ms (5 s per step = 20 s of video per second held)
 * and each step is a REAL seek, so the picture follows while holding and the key can be let go on the wanted spot (4 minutes = about 12 s of holding). The key-repeat rate of the keyboard is ignored. */
let hibJumpTarget=null,hibJumpTimer=null,hibKeyRepeat=false,hibStepAt=0,hibHoldSince=0;   /* 3.1.146: a step every 150 ms (33 s/s), doubled after 1 s held; a new seek is only made when the last one has finished (seeks on top of seeks made it jerky) */
function hibJumpCommit(){
 clearTimeout(hibJumpTimer);hibJumpTimer=null;const target=hibJumpTarget;hibJumpTarget=null;if(target===null)return;
 trace('KEY_JUMP',{from:Math.round(video.currentTime*10)/10,to:Math.round(target*10)/10});
 if(seekLocked&&target>video.currentTime+0.25&&!(fcCachedAt&&fcCachedAt(target)>=3)){trace('FORWARD_SEEK_BLOCKED',{from:video.currentTime,target});syncSeek();status('CACHE_SEEK_LOCK','Forward seeking unlocks when 20 seconds are cached');return;}
 seekPending=target;seekPendingSince=performance.now();if(target<=1)clearResumeAtStart();
 try{video.currentTime=target;}catch(e){seekPending=null;send('error',{code:'SEEK_FAILED',detail:String(e)});}
}
video.addEventListener('seeked',()=>{if(hibJumpTarget!==null&&performance.now()-hibStepAt<500)hibJumpCommit();});
function hibJumpKey(dir){
 const d=video.duration;if(!Number.isFinite(d)||!(d>0))return;
 const nowMs=performance.now();
 if(!hibKeyRepeat)hibHoldSince=nowMs;
 if(hibKeyRepeat&&nowMs-hibStepAt<150)return;   /* held key: a step every 150 ms, whatever the keyboard repeat rate */
 hibStepAt=nowMs;
 const base=hibJumpTarget!==null?hibJumpTarget:(seekPending!==null?seekPending:video.currentTime);
 const stepNow=jumpSeconds*(hibKeyRepeat&&nowMs-hibHoldSince>1000?2:1);
 hibJumpTarget=Math.max(0,Math.min(d,base+dir*stepNow));seekEditing=false;current.textContent=stamp(hibJumpTarget);
 if(hibKeyRepeat){if(!video.seeking){hibJumpCommit();return;}clearTimeout(hibJumpTimer);hibJumpTimer=setTimeout(hibJumpCommit,300);return;}
 clearTimeout(hibJumpTimer);hibJumpTimer=setTimeout(hibJumpCommit,150);
}
function playbackKey(key){switch(key){case ' ':case 'Spacebar':toggle();return true;case 'ArrowUp':video.volume=Math.min(1,Math.round(video.volume*100+volumeStep)/100);if(video.volume>0){video.muted=false;desiredMuted=false;}return true;case 'ArrowDown':video.volume=Math.max(0,Math.round(video.volume*100-volumeStep)/100);return true;case 'ArrowLeft':hibJumpKey(-1);return true;case 'ArrowRight':if(seekLocked)return true;hibJumpKey(1);return true;default:return false;}}
window.addEventListener('keydown',e=>{const t=e.target;if(t?.matches?.('input:not([type=range]),textarea,select,[contenteditable]'))return;hibKeyRepeat=!!e.repeat;const hibKeyHandled=playbackKey(e.key);hibKeyRepeat=false;if(hibKeyHandled){e.preventDefault();e.stopPropagation();}},true);   // RC494: with the time line / volume slider focused the arrows keep their player meaning: Up/Down = volume, Left/Right = jump (the slider's own arrow handling is suppressed)
captions.hidden=false;captions.disabled=true;captions.title='No subtitle track available';
captions.addEventListener('click',()=>{const t=(video.querySelector('track[data-hib]')||{}).track||[...video.textTracks].find(x=>x.kind==='subtitles');if(t){t.mode=t.mode==='disabled'?'hidden':'disabled';captions.style.opacity=t.mode==='disabled'?'.5':'1';capAdoptTracks();}else if(window.hibAssSubtitles?.has()){captions.style.opacity=window.hibAssSubtitles.toggle()?'1':'.5';}});
$('fullscreen').addEventListener('click',()=>{if(!document.fullscreenElement)document.documentElement.requestFullscreen().catch(()=>{});else document.exitFullscreen().catch(()=>{});});
window.addEventListener('wheel',e=>{e.preventDefault();send('wheel',{deltaY:e.deltaY});},{passive:false});
window.addEventListener('pagehide',stop);
send('ready');
// Shared controls: visible when paused or active; fade after inactivity while playing.
(() => {
 const root=$('player'),bar=$('controls');let hideTimer;
 window.addEventListener('hib-bar-pin',()=>reveal());
 function reveal(){root.classList.remove('hib-controls-idle');clearTimeout(hideTimer);const hideMs=window.__hibHideMs==null?2200:window.__hibHideMs;if(hideMs>0&&!video.paused&&!video.ended){hideTimer=setTimeout(()=>{if(Date.now()<(window.__hibBarPinnedUntil||0)){reveal();return;}if(!video.paused&&!video.ended&&!bar.matches(':hover'))root.classList.add('hib-controls-idle');},hideMs);}}
 ['mousemove','pointermove','pointerdown','touchstart','keydown','focusin'].forEach(name=>root.addEventListener(name,reveal,{passive:true}));
 bar.addEventListener('pointerleave',reveal);
 video.addEventListener('play',reveal);video.addEventListener('pause',reveal);video.addEventListener('waiting',reveal);
 reveal();
})();
/* 3.0.1 RESOLUTION CHOICE (KVS players: rule34video and the sites built on the same engine). The page lists every resolution in its player settings
 * (video_url / video_alt_url / video_alt_url2 with the labels 360p / 480p / 720p). The background fetches the page when the player opens (so the addresses are fresh:
 * they carry short-lived tokens) and returns the list; a selector appears in the control bar when there are two or more. Choosing one reopens the video at the same
 * position. A switched source streams from the server (no full local copy, so no seek lock). Generic by player engine, not by site name. */

/* 3.0.7: site-specific quality preference; the player selector and toolbar site
 * settings both write to this one storage map. "highest" is best available;
 * "auto" lets adaptive HLS select, while direct sources choose best available. */
const HIB_Q_GLOBAL='hibTestVideoQualityPreference';
const HIB_Q_SITES='hibVideoQualityBySite';
const HIB_Q_ALLOWED=new Set(['highest','auto','2160','1440','1080','720','480','360','240']);
let hibQualityHost='',hibQualityPref='highest',hibQualityGlobal='highest',hibQualitySite='';
function hibQualityHostFor(url){try{return new URL(url).hostname.toLowerCase().replace(/^www\./,'');}catch(_){return '';}}
function hibQualityCanonical(height){const n=Math.round(Number(height));return Number.isInteger(n)&&n>=144&&n<=4320?String(n):'highest';}
/* 3.2.401: the height a list entry stands for, and whether the red ring is due. */
function hibResHeight(label){const t=String(label||''),m=t.match(/(\d{3,4})\s*p/i);return m?Number(m[1]):/\b4k\b/i.test(t)?2160:/\b2k\b/i.test(t)?1440:0;}
function hibResRed(playing,offered,preferred){
 const list=(offered||[]).filter(n=>n>0);
 if(!(playing>0)||!list.length)return false;
 const best=Math.max(...list),want=/^\d{3,4}$/.test(String(preferred))?Number(preferred):best;
 return playing<want&&best>=want;
}
function hibQualityChoose(entries,preference){
 if(!entries.length)return null;
 const ranked=entries.filter(x=>Number(x.h)>0).sort((a,b)=>b.h-a.h||Number(b.b||0)-Number(a.b||0));
 if(!ranked.length)return null;
 if(!/^[0-9]{3,4}$/.test(preference))return ranked[0];
 /* 3.2.403 (user's rule): Auto opens the Preferred quality when the video has it; otherwise the one CLOSEST to it, and of two equally close the higher one (preferred 1080, offered 1440 / 720 -> 1440).
  * Before, it took the highest one not above the preference. */
 const want=Number(preference);
 return ranked.slice().sort((a,b)=>Math.abs(a.h-want)-Math.abs(b.h-want)||b.h-a.h||Number(b.b||0)-Number(a.b||0))[0];
}
async function hibQualityLoad(dest){
 hibQualityHost=hibQualityHostFor(dest);
 try{
  /* HIB395_AUTO_OR_SITE_PICK: the menu opens on "Auto" = the closest resolution to the global
   * Preferred quality. Only a resolution the user picks by hand in the menu is saved for the
   * site; picking "Auto" removes it again. Automatic choices are never saved. */
  const saved=await browser.storage.local.get([HIB_Q_GLOBAL,HIB_Q_SITES]);
  const g=saved[HIB_Q_GLOBAL];hibQualityGlobal=HIB_Q_ALLOWED.has(g)?g:'highest';
  const s=(saved[HIB_Q_SITES]||{})[hibQualityHost];hibQualitySite=HIB_Q_ALLOWED.has(s)&&s!=='auto'?s:'';
  hibQualityPref=hibQualitySite||hibQualityGlobal;
 }catch(_){hibQualityPref=hibQualityGlobal='highest';hibQualitySite='';}
 trace('SITE_QUALITY_LOADED',{host:hibQualityHost,quality:hibQualityPref,from:hibQualitySite?'site pick':'auto (global)',global:hibQualityGlobal});
}
/* 3.2.402: a Preferred quality (or site pick) changed while this player is open is taken over at once; before, the value read when the player opened was used until it was closed. */
try{browser.storage.onChanged.addListener((c,area)=>{
 if(area!=='local')return;
 if(c[HIB_Q_GLOBAL]){const g=c[HIB_Q_GLOBAL].newValue;hibQualityGlobal=HIB_Q_ALLOWED.has(g)?g:'highest';}
 if(c[HIB_Q_SITES]&&hibQualityHost){const v=(c[HIB_Q_SITES].newValue||{})[hibQualityHost];hibQualitySite=HIB_Q_ALLOWED.has(v)&&v!=='auto'?v:'';}
 if(c[HIB_Q_GLOBAL]||c[HIB_Q_SITES])hibQualityPref=hibQualitySite||hibQualityGlobal;
});}catch(_){}
function hibQualitySave(choice){
 if(!HIB_Q_ALLOWED.has(choice)||!hibQualityHost)return;
 const reset=choice==='auto';
 hibQualitySite=reset?'':choice;
 hibQualityPref=hibQualitySite||hibQualityGlobal;
 browser.storage.local.get(HIB_Q_SITES).then(v=>{
  const sites={...(v[HIB_Q_SITES]&&typeof v[HIB_Q_SITES]==='object'?v[HIB_Q_SITES]:{})};
  if(reset)delete sites[hibQualityHost];else sites[hibQualityHost]=choice;
  return browser.storage.local.set({[HIB_Q_SITES]:sites});
 }).catch(e=>trace('SITE_QUALITY_SAVE_FAILED',{error:String(e)}));
 trace(reset?'SITE_QUALITY_RESET_TO_AUTO':'SITE_QUALITY_SAVED',{host:hibQualityHost,quality:hibQualityPref});
}
function hibApplyHlsQuality(){
 if(!hls||!hls.levels?.length)return;
 const p=hibQualityPref;
 if(p==='auto'){hls.currentLevel=-1;trace('HLS_QUALITY_AUTO');return;}
 const qualities=hls.levels.map((l,i)=>({i,h:Number(l?.height||0),b:Number(l?.bitrate||0)}));
 const chosen=hibQualityChoose(qualities,p);
 if(chosen){hls.currentLevel=chosen.i;trace('HLS_QUALITY_SELECTED',{requested:p,selected:chosen.h});}
}

let hibPageDest='',hibPlayerTitle='',hibPlayerSite='',hibSourceFrame='';   // hibPlayerTitle: the title shown in the player's own title bar ("site • episode · 1080p · Sub"); the saved files are named after it
function hibPathKey(u){try{const x=new URL(u);return x.origin+x.pathname.replace(/[/]+$/,'');}catch(_){return String(u);}}
/* HIB394_QUALITY_SOURCE_FRAME: the wrapping page (hibPageDest) is the common case and tried first; a page that
 * merely embeds a cross-origin player (hibSourceFrame set, nhentai34.com -> rule34video.com) never carries the
 * KVS-style quality list itself, so the embed's own page is tried too when the first one came back empty. Generic
 * by whether the two addresses differ, never by which sites they are. */
async function hibKvsVariants(extra){
 const pages=[hibPageDest,hibSourceFrame].filter((p,i,a)=>p&&a.indexOf(p)===i);
 let last=null;
 for(const page of pages){
  const r=await browser.runtime.sendMessage({type:'hib-kvs-variants',page,...extra}).catch(()=>null);
  last=r;
  if(r&&r.ok&&Array.isArray(r.variants)&&r.variants.length>=2)return r;
 }
 return last;
}
async function hibLoadVariants(){
 try{
  if(!hibPageDest||!lastSource||!lastSource.url||engine!=='html5')return;
  const r=await hibKvsVariants();
  const list=(r&&r.ok&&Array.isArray(r.variants))?r.variants:[];
  trace('VARIANTS',{count:list.length,labels:list.map(v=>v.label),dbg:(r&&r.dbg)||null,ok:!!(r&&r.ok),err:(r&&r.error)||''});
  try{window.__hibQualDbg='file lookup: '+(r&&r.ok?'ok':'failed '+((r&&r.error)||'no reply'))+'; qualities='+list.length+'; '+JSON.stringify((r&&r.dbg)||{});}catch(_){}
  hibOfferToUmd(list);
  if(list.length<2||$('hibRes'))return;
  // Apply a saved preference before presenting the selector. Do not switch
  // sources when an equivalent-quality URL is already playing.
  const offered=list.map(v=>({v,h:Number(v.res)||Number(String(v.label||'').match(/(\d{3,4})\s*p/i)?.[1]||0)}));
  const preferred=hibQualityChoose(offered.filter(x=>x.h>0).map(x=>({h:x.h,v:x.v})),hibQualityPref);
  if(preferred && hibPathKey(preferred.v.url)!==hibPathKey(lastSource.url)){
   trace('SOURCE_QUALITY_APPLY',{requested:hibQualityPref,height:preferred.h});
   hibSwitchSource(preferred.v.url,preferred.v.label||preferred.h+'p',{auto:true});
  }
  const sel=document.createElement('select');sel.id='hibRes';sel.title='Resolution';sel.setAttribute('aria-label','Resolution');
  sel.style.cssText='background:#202026;color:#fff;border:1px solid #555;border-radius:4px;font:12px system-ui,sans-serif;padding:2px 3px;max-width:104px;';
  const curKey=hibPathKey(lastSource.url);let matched=false;
  const autoOpt=document.createElement('option');autoOpt.value='__auto';autoOpt.textContent='Auto';autoOpt.dataset.hibAuto='1';autoOpt.title='Closest to Preferred quality';sel.appendChild(autoOpt);   // HIB395_AUTO_OR_SITE_PICK
  for(const v of list){const o=document.createElement('option');o.value=v.url;o.textContent=v.label||(v.res?v.res+'p':'?');if(hibQualitySite&&hibPathKey(v.url)===curKey){o.selected=true;matched=true;}sel.appendChild(o);}
  if(!hibQualitySite)autoOpt.selected=true;
  else if(!matched){const o=document.createElement('option');o.value='';o.textContent='current';o.selected=true;sel.insertBefore(o,autoOpt.nextSibling);}
  sel.addEventListener('change',()=>{const u=sel.value;
   if(u==='__auto'){hibQualitySave('auto');const best=hibQualityChoose(offered.filter(x=>x.h>0).map(x=>({h:x.h,v:x.v})),hibQualityPref);if(best&&hibPathKey(best.v.url)!==hibPathKey(lastSource.url))hibSwitchSource(best.v.url,best.v.label||best.h+'p');}
   else if(u){const match=String(sel.options[sel.selectedIndex].textContent).match(/(\d{3,4})\s*p/i);if(match)hibQualitySave(hibQualityCanonical(match[1]));hibSwitchSource(u,sel.options[sel.selectedIndex].textContent);}
   try{sel.blur();window.focus();}catch(_){}});
  sel.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' ','Spacebar'].includes(e.key)){e.preventDefault();e.stopPropagation();playbackKey(e.key);}});   // mouse only: the arrow keys keep meaning volume / jump, they never change the resolution
  const ctl=$('controls'),before=$('captionSmaller');ctl.insertBefore(sel,before||$('fullscreen'));
 }catch(e){trace('VARIANTS_FAILED',{error:String(e)});}
 finally{hibFullCacheHoldUntil=0;if(engine!=='hls')hibQualityHoldUntil=0;}   // HIB395_HOLD_FOR_FILE_QUALITY: list read (switched or not) - the start gate may open   // 3.1.393: the probe settled (found variants, switched, or gave up) - full-cache no longer needs to wait
}
/* 3.0.7: DASH adaptive levels share the same saved site preference as HLS. */
function hibLoadDashLevels(){
 try{
  if(!dash||typeof dash.getBitrateInfoListFor!=='function')return;
  const levels=dash.getBitrateInfoListFor('video')||[];
  const items=levels.map((l,i)=>({i:Number.isInteger(l.qualityIndex)?l.qualityIndex:i,h:Number(l.height||0),b:Number(l.bitrate||0)}));
  const preferred=hibQualityChoose(items,hibQualityPref);
  const apply=choice=>{
   const auto=choice==='auto';
   try{dash.updateSettings({streaming:{abr:{autoSwitchBitrate:{video:auto}}}});}catch(_){}
   if(!auto){const chosen=hibQualityChoose(items,choice);if(chosen&&typeof dash.setQualityFor==='function')dash.setQualityFor('video',chosen.i);}
  };
  apply(hibQualityPref);
  if(items.filter(x=>x.h>0).length<2||$('hibDashLevel'))return;
  const sel=document.createElement('select');sel.id='hibDashLevel';sel.title='Quality';sel.setAttribute('aria-label','Quality');
  sel.style.cssText='background:#202026;color:#fff;border:1px solid #555;border-radius:4px;font:12px system-ui,sans-serif;padding:2px 3px;max-width:104px;';
  const auto=document.createElement('option');auto.value='auto';auto.textContent='Auto';auto.dataset.hibAuto='1';auto.title='Closest to Preferred quality';sel.appendChild(auto);
  const shown=new Set();
  for(const x of items.slice().sort((a,b)=>b.h-a.h||b.b-a.b)){
   if(!x.h||shown.has(x.h))continue;shown.add(x.h);
   const opt=document.createElement('option');opt.value=String(x.h);opt.textContent=x.h+'p';sel.appendChild(opt);
  }
  const selected=hibQualitySite?preferred:null;   // HIB395_AUTO_OR_SITE_PICK
  sel.value=selected?String(selected.h):'auto';
  sel.addEventListener('change',()=>{const choice=sel.value==='auto'?'auto':hibQualityCanonical(sel.value);hibQualitySave(choice);apply(hibQualityPref);try{sel.blur();window.focus();}catch(_){}});
  sel.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' ','Spacebar'].includes(e.key)){e.preventDefault();e.stopPropagation();playbackKey(e.key);}});
  const ctl=$('controls'),before=$('captionSmaller');ctl.insertBefore(sel,before||$('fullscreen'));
  trace('DASH_QUALITY_READY',{requested:hibQualityPref,selected:sel.value,available:items.map(x=>x.h)});
 }catch(e){trace('DASH_QUALITY_FAILED',{error:String(e)});}
}
/* 3.0.1 QUALITY CHOICE FOR HLS STREAMS (the stream's own qualities, e.g. 360p / 720p / 1080p): a selector in the control bar, filled from the player's quality list as soon as
 * it is known. Auto = the player decides; a height = that quality at once. Mouse only (the arrow keys keep meaning volume / jump). Generic by player engine, not by site. */
function hibLoadLevels(){
/* HIB 3.1.58 TEST: HLS player with no quality list of its own (its playlist is ONE rendition, e.g. v1-a1.m3u8): the page's own player configuration is asked for its qualities
 * (generic by player type; the same page reader as for plain files, here allowed to return playlists). Shown in the existing Quality control, switched with replaceSource. */
async function hib3158LoadPageChoices(att){
 try{
  const hibOwn=$('hibLevel')&&$('hibLevel').dataset.hibPage==='1';
  if(engine!=='hls'||!lastSource?.url||!hibPageDest||($('hibLevel')&&!hibOwn)||$('hibRes')||$('hibDashLevel')){window.__hibQualDbg='lookup try '+att+' skipped: engine='+engine+', pageAddress='+(hibPageDest?'set':'EMPTY')+', list='+($('hibLevel')||$('hibRes')||$('hibDashLevel')?'already shown':'none');return;}
  window.__hibQualDbg='lookup try '+att+' asking...';
  const reply=await hibKvsVariants({hls:true});
  const list=(reply&&reply.ok&&Array.isArray(reply.variants))?reply.variants:[];
  trace('PAGE_QUALITIES_HLS',{count:list.length,labels:list.map(v=>v.label),dbg:(reply&&reply.dbg)||null,err:(reply&&reply.error)||''});
  try{const qp=reply&&reply.dbg&&reply.dbg.qualityProbe;if(qp&&list.length<2){const tx=qp.state==='loading'?'Looking for other resolutions...':qp.state==='probing'?'Checking resolutions ('+((qp.labels||[]).join('p, '))+'p)...':qp.state==='no-menu'?'Resolutions: the page has no quality menu':qp.state==='failed'?'Resolutions: could not read them ('+(qp.why||'unknown')+')':'';if(tx&&!$('hibLevel')&&!hibCompBanner){message.textContent=tx;setTimeout(()=>{if(message.textContent===tx)message.textContent='';},8000);}}}catch(_){}   /* 3.1.150: what the probe is doing is shown, so a missing list can be explained */
  try{const d=(reply&&reply.dbg)||{};window.__hibQualDbg='try '+att+' page lookup: '+(reply&&reply.ok?'ok':'failed '+((reply&&reply.error)||'no reply'))+'; qualities='+list.length+'; masters='+(Array.isArray(reply&&reply.masters)?reply.masters.length:0)+'; '+JSON.stringify(d);}catch(_){}
  const by=new Map();
  for(const v of list){const h=Number(v.res)||0;if(h>=144&&h<=4320&&/^https:/i.test(String(v.url))&&!by.has(h))by.set(h,v.url);}
  /* HIB 3.1.59: the page declares a MASTER playlist: load it once, hls.js then lists every quality and the player's own Quality control appears */
  if(by.size<2&&att===3&&window.__hibQualLastTry===true&&!window.hibCompanionOrig&&!$('hibLevel')&&!$('hibRes')&&!$('hibDashLevel')&&!(hls&&hls.levels&&hls.levels.length>1)&&!(Array.isArray(reply&&reply.masters)&&reply.masters.length)){
   hibQualityHoldUntil=0;   // 3.1.160: final attempt, still nothing - stop holding playback for a list that was never going to show up
   const txt0='Resolutions: no list found on the page ('+list.length+' found)';
   try{if(!message.textContent){message.textContent=txt0;setTimeout(()=>{if(message.textContent===txt0)message.textContent='';},9000);}}catch(_){}
  }
  if(by.size<2&&Array.isArray(reply&&reply.masters)&&reply.masters.length&&!window.__hibMasterTried&&!$('hibLevel')&&!(hls&&hls.levels&&hls.levels.length>1)){
   window.__hibMasterTried=true;hibQualityHoldUntil=0;trace('PAGE_MASTER_PLAYLIST',{count:reply.masters.length});replaceSource(reply.masters[0]);return;
  }
  if(hibOwn){const have=[...$('hibLevel').options].filter(o=>o.value).length;if(by.size<=have)return;$('hibLevel').remove();}   /* 3.1.149: the list grew (a quality was verified later): the control is rebuilt */
  if(by.size<2||($('hibLevel'))||$('hibRes')||$('hibDashLevel')||engine!=='hls')return;
  hibQualityHoldUntil=0;   // 3.1.160: a real list showed up - whatever happens next (auto-switch or not), the gate no longer needs to wait
  const items=[...by.entries()].sort((x,y)=>y[0]-x[0]);
  /* 3.1.159: this list never applied the saved "Preferred quality" - the dropdown only ever showed whatever height the site's own player had already
   * started at (often not the highest one offered, e.g. hanime's own Auto picked 480p). Once, the first time the list has 2+ entries, switch to the
   * saved preference the same way hibLoadVariants() already does for plain-file sites. */
  let autoSwitchedTo=null;
  if(!window.__hibPageQualityAutoApplied){
   window.__hibPageQualityAutoApplied=true;
   const preferred=hibQualityChoose(items.map(([h,u])=>({h,u})),hibQualityPref);
   const playingH=Number(/(?:^|[/_-])(\d{3,4})[pP]?_/.exec(String(lastSource.url))?.[1]||0)||[...by.keys()].filter(h=>h<=(video.videoHeight||0)*1.06).sort((x,y)=>y-x)[0]||0;
   if(preferred&&preferred.h!==playingH&&preferred.u!==lastSource.url){
    trace('PAGE_QUALITY_AUTO_APPLY',{requested:hibQualityPref,height:preferred.h,from:playingH});
    replaceSource(preferred.u);hibVerifySwitch(preferred.h,preferred.u,false);
    autoSwitchedTo=preferred;   /* the switch just reset the decoded picture, so video.videoHeight is briefly 0 or stale: do NOT let the "current" guess below run on that */
   }
  }
  const sel=document.createElement('select');sel.id='hibLevel';sel.dataset.hibPage='1';sel.title='Resolution';sel.setAttribute('aria-label','Resolution');
  sel.style.cssText='background:#202026;color:#fff;border:1px solid #555;border-radius:4px;font:12px system-ui,sans-serif;padding:2px 3px;max-width:104px;';
  /* 3.1.159: the playing resolution (from the playing address, else the picture height) picks which real option starts selected. A vague "Current" placeholder used to be
   * inserted whenever none of the probed heights matched exactly (routinely true right after the auto-switch above, since the new picture has not decoded a frame yet) -
   * it told the user nothing and never became a real label later. Dropped: when there is no exact match, the closest real resolution in the list is selected instead, so
   * the box always reads one of the actual numbers it offers. */
  const autoOpt=document.createElement('option');autoOpt.value='__auto';autoOpt.textContent='Auto';autoOpt.dataset.hibAuto='1';autoOpt.title='Closest to Preferred quality';sel.appendChild(autoOpt);   // HIB395_AUTO_OR_SITE_PICK
  for(const [h,u] of items){const o=document.createElement('option');o.value=u;o.textContent=h+'p';sel.appendChild(o);}
  const curRes=autoSwitchedTo?autoSwitchedTo.h:Number(/(?:^|[/_-])(\d{3,4})[pP]?_/.exec(String(lastSource.url))?.[1]||0)||[...by.keys()].filter(h=>h<=(video.videoHeight||0)*1.06).sort((x,y)=>y-x)[0]||0;
  const nearest=by.has(curRes)?curRes:[...by.keys()].reduce((best,h)=>Math.abs(h-curRes)<Math.abs(best-curRes)?h:best);
  sel.value=hibQualitySite?by.get(nearest):'__auto';
  sel.addEventListener('change',()=>{const u=sel.value;if(!u)return;
   if(u==='__auto'){hibQualitySave('auto');const best=hibQualityChoose(items.map(([h,u2])=>({h,u:u2})),hibQualityPref);if(best&&best.u!==lastSource?.url){replaceSource(best.u);hibVerifySwitch(best.h,best.u,false);}}
   else{const it=items.find(x=>x[1]===u);if(it)hibQualitySave(hibQualityCanonical(it[0]));if(u!==lastSource?.url){replaceSource(u);if(it)hibVerifySwitch(it[0],u,false);}}
   try{sel.blur();window.focus();}catch(_){}});
  sel.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' ','Spacebar'].includes(e.key)){e.preventDefault();e.stopPropagation();playbackKey(e.key);}});
  const controls=$('controls');if(!controls)return;
  controls.insertBefore(sel,$('captionSmaller')||$('fullscreen'));
  trace('PAGE_QUALITIES_HLS_READY',{resolutions:items.map(x=>x[0])});
 }catch(e){trace('PAGE_QUALITIES_HLS_FAILED',{error:String(e)});}
}
window.hib3158LoadPageChoices=hib3158LoadPageChoices;
try{browser.runtime.onMessage.addListener(m=>{if(m&&m.type==='hib-3105-page-qualities-ready'){try{void hib3158LoadPageChoices(1);}catch(_){}}});}catch(_){}   /* 3.1.148: the background has the list: ask now, not at the next 2 s poll */   /* 3.1.123: the HLS handler is in another scope */

 let tries=0;
 const tm=setInterval(()=>{
  try{
   if(++tries>40||engine!=='hls'&&tries>5){clearInterval(tm);return;}
   if(engine!=='hls'||!hls||!hls.levels||hls.levels.length<2||$('hibLevel')||$('hibRes'))return;
   clearInterval(tm);
   const sel=document.createElement('select');sel.id='hibLevel';sel.title='Quality';sel.setAttribute('aria-label','Quality');
   sel.style.cssText='background:#202026;color:#fff;border:1px solid #555;border-radius:4px;font:12px system-ui,sans-serif;padding:2px 3px;max-width:104px;';
   const heights=[];
   hls.levels.forEach((l,i)=>{if(l&&l.height)heights.push({i,h:Number(l.height),b:Number(l.bitrate||0)});});
   heights.sort((x,y)=>y.h-x.h||y.b-x.b);
   const auto=document.createElement('option');auto.value='-1';auto.textContent='Auto';auto.dataset.hibAuto='1';auto.title='Closest to Preferred quality';sel.appendChild(auto);
   const seen=new Set();
   for(const x of heights){if(seen.has(x.h))continue;seen.add(x.h);const o=document.createElement('option');o.value=String(x.i);o.textContent=x.h+'p';sel.appendChild(o);}
   if(sel.options.length<3)return;
   hibApplyHlsQuality();
   sel.value=hibQualitySite?String(hls.currentLevel):'-1';   // HIB395_AUTO_OR_SITE_PICK
   if(![...sel.options].some(o=>o.value===sel.value))sel.value='-1';
   sel.addEventListener('change',()=>{try{if(sel.value==='-1'){hibQualitySave('auto');hibApplyHlsQuality();}else{hls.currentLevel=Number(sel.value);hibQualitySave(hibQualityCanonical(hls.levels[Number(sel.value)]?.height));}trace('LEVEL_CHOSEN',{value:sel.value,text:sel.options[sel.selectedIndex].textContent});sel.blur();window.focus();}catch(e){trace('LEVEL_FAILED',{error:String(e)});}});
   sel.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight',' ','Spacebar'].includes(e.key)){e.preventDefault();e.stopPropagation();playbackKey(e.key);}});
   const ctl=$('controls'),before=$('captionSmaller');ctl.insertBefore(sel,before||$('fullscreen'));
   trace('LEVELS',{count:hls.levels.length,heights:heights.map(x=>x.h)});
  }catch(e){trace('LEVELS_FAILED',{error:String(e)});}
 },1000);
}
/* 3.0.1 SUBTITLE RETRY: the subtitle lookup that runs when a card is opened can come back empty (it looked next to a streaming mirror that answers with a web page, or it simply
 * ran out of time) while the video itself plays fine; the CC button then stayed greyed out until the player was reopened. If there is still no subtitle track a few seconds after
 * the player opened, the lookup is asked again for the address that is really playing (up to 3 times, 9 s apart). */
function hibSubRetry(){
 let n=0;
 const tm=setInterval(async()=>{
  try{
   if(++n>3){clearInterval(tm);return;}
   if(subTracks.length||(window.hibAssSubtitles&&window.hibAssSubtitles.has())){clearInterval(tm);return;}
   if(!lastSource||!lastSource.url)return;
   const r=await browser.runtime.sendMessage({type:'hib-rc332-get-subs',url:lastSource.url,page:hibPageDest||''});
   const tracks=(r&&Array.isArray(r.tracks))?r.tracks:[];
   if(tracks.length){try{window.hibAssSubtitles&&window.hibAssSubtitles.setPageFonts(r.fonts||[]);}catch(_){}registerSubTracks(tracks);trace('SUBTITLES_RETRY_FOUND',{n,count:tracks.length});clearInterval(tm);}
   else trace('SUBTITLES_RETRY_NONE',{n});
  }catch(e){trace('SUBTITLES_RETRY_FAILED',{error:String(e)});}
 },9000);
}
function hibSwitchSource(u,label,opts){
 try{
  const t=video.currentTime||0,wasPaused=video.paused;
  trace('SWITCH_SOURCE',{label,t:Math.round(t),auto:!!(opts&&opts.auto)});
  try{browser.runtime.sendMessage({type:'hib-rc297-media-hint',url:u,referrer:hibPageDest||u});}catch(_){}
  try{setSeekLock(false);}catch(_){}
  stop();
  /* 3.1.101: a switch the USER makes in the middle of a video streams from the server: no full local copy (and so no seek lock). The AUTOMATIC switch to the preferred quality
   * at the very start is different: nothing has played yet, so the new address is simply the video's real source and it keeps its local copy. Without it a server that is slow
   * per connection (rule34video) stalled every few seconds and the picture was reconnected again and again. */
  if(!(opts&&opts.auto))fcStarted=true;
  if(opts&&opts.auto){hibAutoQualitySettling=true;hibAutoQualitySettleTries=0;setTimeout(()=>{hibAutoQualitySettling=false;},15000);
   if(lastSource&&lastSource.url){hibAutoQualityFallback={url:lastSource.url,label:'original'};video.addEventListener('playing',()=>{setTimeout(()=>{if(!video.error)hibAutoQualityFallback=null;},3000);},{once:true});}}   // HIB395_AUTO_QUALITY_FALLBACK
  else if(!(opts&&opts.fallback))hibAutoQualityFallback=null;
  resumeUrl=u;resumeDone=true;
  video.addEventListener('loadedmetadata',()=>{try{video.currentTime=t;}catch(_){}if(!wasPaused)void playSafely();message.textContent='';hibAutoQualitySettling=false;},{once:true});
  message.textContent='Switching to '+label+'...';
  start(u,'html5');
  setTimeout(()=>hibOfferToUmd([]),500);
 }catch(e){trace('SWITCH_FAILED',{error:String(e)});}
}
/* 3.0.1 UNIVERSAL MEDIA DOWNLOADER HAND-OVER. Firefox hides this player's own requests from other add-ons, so the downloader cannot see the file the HIB player plays. The
 * player therefore offers the address (and the other resolutions of the page) to the background page, which passes it on to the downloader add-on when it is installed
 * (otherwise nothing happens). Only the address, a label, the title and the page address are sent. */
function hibOfferToUmd(variants){
 try{
  if(!lastSource||!lastSource.url)return;
  const items=[],seen=new Set();
  const add=(url,label)=>{try{const u=new URL(url);if(u.protocol!=='https:'||seen.has(u.href))return;seen.add(u.href);items.push({url:u.href,label:String(label||''),kind:engine==='hls'&&u.href===lastSource.url?'hls':(/[.]m3u8(?:$|[?#\/])/i.test(u.pathname)?'hls':(/[.]mpd(?:$|[?#\/])/i.test(u.pathname)?'dash':'video'))});}catch(_){}};
  add(lastSource.url,'');
  for(const v of (variants||[]))add(v.url,v.label);
  browser.runtime.sendMessage({type:'hib-umd-offer',items,title:String(hibPlayerTitle||'').replace(/^[^\u2022]*\u2022\s*/,''),referrer:hibPageDest||''}).catch(()=>{});
 }catch(_){}
}
window.addEventListener('message',e=>{const d=e.data;if(e.source!==parent||!d||d.bridge!==BRIDGE||d.type!=='open')return;if(d.title)hibPlayerTitle=String(d.title);if(d.site)hibPlayerSite=String(d.site);if(!d.destination)return;hibPageDest=String(d.destination);hibSourceFrame=typeof d.sourceFrame==='string'?d.sourceFrame:'';hibFullCacheHoldUntil=Date.now()+16000;if(engine!=='hls'&&!/[.](?:mp4|m4v|mkv|webm|mov|m3u8|mpd|ts)(?:[?#]|$)/i.test(hibPageDest))hibQualityHoldUntil=Math.max(hibQualityHoldUntil,Date.now()+14000);   /* HIB395_HOLD_FOR_FILE_QUALITY: a plain file from a page stays in "buffering" until the page's quality list is read (and the better file switched to), so the first quality never shows and then jumps; capped */setTimeout(()=>{hibOfferToUmd([]);hibLoadVariants();hibLoadLevels();hibSubRetry();},1500);});
/* 3.0.1: the optional Download button (3.1 feature, hib_download.js) is placed INSIDE the player scope: it needs lastSource / engine / status of the player. */
/* 3.1  OPTIONAL DOWNLOAD BUTTON (off by default; Tools > Beta features > "Download button in the player").
 * Saves what the player is playing WITHOUT joining the parts: the video, a separate sound stream when the stream has one, and every subtitle
 * track each become their own file with the same base name. Nothing is converted and no other program is used.
 *   - direct video (MP4/WEBM): the file as it is
 *   - HLS: the segments of the chosen quality are fetched in order (AES-128 decrypted) and written into one .ts (or .mp4 when the stream uses
 *          fMP4 segments) file; a separate sound playlist becomes a second file
  *   - DASH: clear static single-period streams, downloaded as selected video/audio tracks
 * The player page does the fetching, so the same Referer handling as playback applies. */
(()=>{
 const KEY='hibDownloadEnabled';
 const btn=document.createElement('button');
 btn.id='hibDownload';btn.type='button';btn.hidden=true;btn.textContent='⭳';
 btn.title='Download video and subtitles (one .mkv through the FFmpeg companion when it is on, otherwise separate files)';btn.setAttribute('aria-label','Download video and subtitles');
 const anchor=document.getElementById('captions');
 if(!anchor||!anchor.parentNode)return;
 anchor.parentNode.insertBefore(btn,anchor);
 let busy=false;
 const say=(t)=>{try{status('DOWNLOAD',t);}catch(_){}};
 /* HIB 3.1.91: PROGRESS PIE next to the button (like the download button of a browser): a blue pie that fills while the file is being fetched, a tick when it is saved, a red mark when it failed.
  * Without a known size (no Content-Length) the pie shows a turning quarter. The card for a video that cannot be played ("Save video") shows the percentage on its button as well. */
 const pie=document.createElement('span');pie.id='hibDlPie';
 pie.style.cssText='display:none;align-items:center;justify-content:center;width:24px;height:24px;margin:0 6px;flex:none;vertical-align:middle;';
 pie.innerHTML='<svg viewBox="0 0 24 24" width="24" height="24"><style>@keyframes hibDlSpin{to{transform:rotate(360deg)}}.hibSpin{transform-origin:12px 12px;animation:hibDlSpin 1s linear infinite}</style>'
  +'<circle cx="12" cy="12" r="10.5" fill="rgba(255,255,255,.16)" stroke="#fff" stroke-width="1.4"/><path id="hibDlFill" d="" fill="#4f9dff"/>'
  +'<path id="hibDlMark" d="" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
 btn.insertAdjacentElement('afterend',pie);
 /* 3.2.398: clicking the tick brings the download button back (a second copy is then a deliberate choice) */
 let pieDone=false;pie.addEventListener('click',e=>{e.stopPropagation();if(!pieDone)return;pieDone=false;pie.style.cursor='';pieShow(false);});
 /* the pie TAKES THE PLACE of the download icon while a file is being saved (as in a browser's download button) and gives it back afterwards */
 const pieShow=on=>{if(on){pie.style.display='inline-flex';btn.style.display='none';}else{pie.style.display='none';btn.style.display='';}};
 const pieFill=pie.querySelector('#hibDlFill'),pieMark=pie.querySelector('#hibDlMark');let pieHide=0,pieLast=0;
 const cardBtn=()=>document.querySelector('#hibUnsupported .hu-save');
 const sector=f=>{const a=Math.max(0.005,Math.min(1,f));if(a>=0.999)return 'M12 1.5a10.5 10.5 0 1 1 0 21a10.5 10.5 0 1 1 0-21z';const t=a*2*Math.PI,x=12+10.5*Math.sin(t),y=12-10.5*Math.cos(t);return 'M12 12L12 1.5A10.5 10.5 0 '+(a>0.5?1:0)+' 1 '+x.toFixed(2)+' '+y.toFixed(2)+'Z';};
 function pieSet(f,tip){   // f: 0..1, or null = size unknown
  clearTimeout(pieHide);pieDone=false;pie.style.cursor='';pieShow(true);pieMark.setAttribute('d','');pieFill.removeAttribute('class');pieFill.setAttribute('fill','#4f9dff');
  if(f==null){pieFill.setAttribute('d',sector(0.25));pieFill.setAttribute('class','hibSpin');}else pieFill.setAttribute('d',sector(f));
  pie.title=tip||'';pie.setAttribute('aria-label',tip||'Download progress');
  const cb=cardBtn();if(cb){cb.textContent=f==null?'Saving…':'Saving… '+Math.round(f*100)+'%';cb.disabled=true;}
 }
 function pieEnd(ok,tip){
  clearTimeout(pieHide);pieShow(true);pieFill.removeAttribute('class');
  if(ok){pieFill.setAttribute('d',sector(1));pieFill.setAttribute('fill','#2e9d57');pieMark.setAttribute('d','M7 12.5l3.2 3.2L17 8.8');}
  else{pieFill.setAttribute('d',sector(1));pieFill.setAttribute('fill','#c93a3a');pieMark.setAttribute('d','M12 6.5v7M12 17.2v.3');}
  pieDone=!!ok;pie.style.cursor=ok?'pointer':'';
  const full=ok?'Already downloaded. '+(tip||'')+' (Click to show the download button again.)':(tip||'');
  pie.title=full;pie.setAttribute('aria-label',full);
  const cb=cardBtn();if(cb){cb.textContent=ok?'Saved \u2713':'Save video';cb.disabled=false;}
  if(!ok)pieHide=setTimeout(()=>pieShow(false),8000);   /* 3.2.398: the tick stays for as long as the player is open, so the same video is not saved twice by mistake; only the red failure mark goes away */
 }
 const mb=n=>(n/1048576).toFixed(n>=1e8?0:1);
 const show=async()=>{try{const d=await browser.storage.local.get(KEY);btn.hidden=d[KEY]!==true;}catch(_){btn.hidden=true;}};
 void show();
 try{browser.storage.onChanged.addListener((c,a)=>{if(a==='local'&&c[KEY])void show();});}catch(_){}
 /* HIB 3.0.7.6: the button is GREYED OUT (disabled, with the reason as its tooltip) whenever the stream being played cannot be downloaded: a DASH stream, an
  * engine that is not direct-file or HLS, or nothing playing yet. It is re-checked twice a second because the engine is only known once playback has started. */
 const noDownloadReason=()=>{
  const src=window.hibCompanionOrig||(lastSource&&lastSource.url);
  if(!src)return 'nothing is playing yet';
   if(engine==='dash'&&!/^https?:\/\//i.test(String(src)))return 'DASH requires a web manifest address';
   if(engine!=='hls'&&engine!=='html5'&&engine!=='dash')return 'this stream type cannot be downloaded';
  if(/^(?:blob|data|mediasource):/i.test(String(src)))return 'this stream cannot be downloaded';
  return '';
 };
 const syncState=()=>{
  if(busy)return;
  const why=noDownloadReason();
  btn.disabled=!!why;
  btn.style.opacity=why?'.35':'';btn.style.filter=why?'grayscale(1)':'';btn.style.cursor=why?'not-allowed':'';
  const t=why?'Download not available: '+why:engine==='dash'?'Download clear on-demand DASH at the selected quality (one MKV with FFmpeg, otherwise separate tracks)':'Download video and subtitles (one .mkv through the FFmpeg companion when it is on, otherwise separate files)';
  if(btn.title!==t){btn.title=t;btn.setAttribute('aria-label',t);}
 };
 setInterval(syncState,500);syncState();

 const clean=s=>String(s||'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,120);
 const absolute=(u,base)=>{try{return new URL(u,base).href;}catch(_){return null;}};
 /* 3.0.1: a title that is only "Episode 4" gets the series name from the page address (/watch/kanojo-no-tomodachi/ -> "Kanojo No Tomodachi - Episode 4"); every saved file (video, sound, each subtitle language) is named from it. */
 function withSeries(title,pageUrl){
  const t=String(title||'').trim();
  if(!/^(?:episode|ep[.]?)\s*[0-9]+(?:[.][0-9]+)?$/i.test(t))return t;
  try{
   const parts=new URL(pageUrl).pathname.split('/').filter(Boolean).map(x=>decodeURIComponent(x));
   const ignore=/^(?:watch|video|videos|episode|episodes|ep|series|anime|hentai|play|stream|player|[0-9]+)$/i;
   const slug=[...parts].reverse().find(x=>!ignore.test(x)&&!/^(?:episode|ep)[-_ ]?[0-9]+$/i.test(x)&&/[a-z]/i.test(x));
   if(!slug)return t;
   return slug.replace(/[-_+]+/g,' ').replace(/\s+/g,' ').trim().replace(/\b([a-z])/g,c=>c.toUpperCase())+' - '+t;
  }catch(_){return t;}
 }
 async function pageTitle(){const own=clean(withSeries(String(hibPlayerTitle||'').replace(/^[^•]*•\s*/,''),hibPageDest));if(own)return own;try{const r=await browser.runtime.sendMessage({type:'hib-dl-title'});return clean(withSeries(r&&r.title,hibPageDest));}catch(_){return '';}}   /* 3.0.1: the player's own title first (the page's tab title is often just the site name) */
 /* 3.1.389 FILE NAME "Series - N [site]". The episode page's ADDRESS is the reliable part (/otonari-no-nie-episode-1, /watch/series-name/episode-3): the title text of many
  * pages runs labels together ("EP 2RawOtonari no Nie2026 · 1080p · Raw", where "EP 2" even belongs to the next-episode button). The series' own spelling is taken from the title when
  * the same words appear there, else the words of the address. The site tag is the first part of the host name (a trailing "hentai" dropped: animeidhentai -> animeid). No site names. */
 function siteTag(pageUrl){
  try{let h=new URL(pageUrl).hostname.toLowerCase().replace(/^(?:www|m|en)\./,'');let l=h.split('.')[0].replace(/[^a-z0-9]+/g,'');
   return l||'';}catch(_){return '';}
 }
 function episodeFromAddress(pageUrl){
  try{
   const parts=new URL(pageUrl).pathname.split('/').filter(Boolean).map(x=>decodeURIComponent(x).replace(/\.[a-z0-9]{2,5}$/i,''));
   for(let i=parts.length-1;i>=0;i--){
    let m=/^(.+?)[-_ ]+(?:episode|ep|eps)[-_ ]*([0-9]+(?:[.][0-9]+)?)(?:[-_ ].*)?$/i.exec(parts[i]);
    if(m&&/[a-z]/i.test(m[1]))return {slug:m[1],ep:m[2]};
    m=/^(?:episode|ep)[-_ ]*([0-9]+(?:[.][0-9]+)?)$/i.exec(parts[i]);
    if(m&&i>0&&/[a-z]/i.test(parts[i-1])&&!/^(?:watch|video|videos|anime|hentai|series|play|stream|player)$/i.test(parts[i-1]))return {slug:parts[i-1],ep:m[1]};
   }
  }catch(_){}
  return null;
 }
 function hibTitleFromText(raw){
   const t=String(raw||'').replace(/[·•|]+/g,' ').replace(/\s+/g,' ').trim();
   const m=/(?:^|[\s\[(\-_])(?:episode|ep|eps)\.?\s*#?\s*([0-9]{1,4}(?:[.][0-9]+)?)(?![0-9])/i.exec(t);
   if(!m)return '';
   let series=(t.slice(0,m.index)+' '+t.slice(m.index+m[0].length))
    .replace(/(?<=^|[\s\[(])(?:raw|sub|subs|subbed|dub|dubbed|eng(?:lish)?\s*sub(?:bed|s)?|uncensored|censored|preview|trailer|hd|fhd|uhd|new)(?=[\s\])]|$)/gi,' ')
    .replace(/(?:^|\s)(?:19|20)[0-9]{2}(?=\s|$)/g,' ')
    .replace(/(?<=^|[\s\[(])(?:[0-9]{3,4}p|[248]k)(?=[\s\])]|$)/gi,' ')
    .replace(/[\[(]\s*[\])]/g,' ').replace(/\s+/g,' ').replace(/^[\s\-–—:,.]+|[\s\-–—:,.]+$/g,'').trim();
   if(!/[a-z]{2}/i.test(series))return '';
   return series+' - '+m[1].replace(/^0+(?=\d)/,'');
  }
 function dlFileName(title,pageUrl){
  const site=hibPlayerSite||(/^\s*([a-z0-9.-]+\.[a-z]{2,})\s*[•·|]/i.exec(hibPlayerTitle)||[])[1]||'';
  const tag=(site&&siteTag('https://'+site.replace(/^[a-z]+:\/\//i,'').split('/')[0]))||siteTag(pageUrl),suffix=tag?' ['+tag+']':'';
  const e=episodeFromAddress(pageUrl);
  if(!e){const n=hibTitleFromText(title)||title;return n?clean(n+suffix):'';}
  const words=e.slug.split(/[-_ +]+/).filter(Boolean);
  let series='';
  try{const re=new RegExp(words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('[\\s\\W_]*'),'i');const m=re.exec(String(title||''));if(m)series=m[0].trim();}catch(_){}
  if(!series)series=words.map(w=>w.charAt(0).toUpperCase()+w.slice(1)).join(' ');
  return clean(series+' - '+e.ep.replace(/^0+(?=\d)/,'')+suffix);
 }
 function fileBase(url){try{const n=decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop()||'');return clean(n.replace(/\.[a-z0-9]{2,5}$/i,''));}catch(_){return '';}}

 /* HIB395_ASK_NAME: some sites give the player no title at all (Sankaku: the only text was the video's length "13:08" -> "13 08 [sankakucomplex].mkv").
  * A name with no real word in it (only numbers / a time, a hex file hash, "video") is not a name: a small box asks for one before the download starts.
  * The site tag is kept. Escape / Cancel stops the download; an empty box keeps the found name. */
 function weakName(n,suffix){
  let b=String(n||'');if(suffix&&b.endsWith(suffix))b=b.slice(0,-suffix.length);b=b.trim();
  return !b||!/[a-z]{3,}/i.test(b.replace(/\b[0-9a-f]{12,}\b/gi,''))||/^(?:video|videoplayback|index|master|playlist|file|download)$/i.test(b);
 }
 function askName(found){
  return new Promise(done=>{
   const old=document.getElementById('hibDlName');if(old)old.remove();
   const box=document.createElement('div');box.id='hibDlName';box.setAttribute('role','dialog');box.setAttribute('aria-label','Name for the download');
   box.style.cssText='position:fixed;right:16px;bottom:70px;z-index:2147483647;background:rgba(18,20,26,.97);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:12px 14px;font:14px system-ui,sans-serif;width:min(440px,80vw);box-shadow:0 6px 28px rgba(0,0,0,.65)';
   const h=document.createElement('div');h.textContent='No name found for this video - name the file';h.style.cssText='font-weight:600;margin-bottom:8px';box.appendChild(h);
   const inp=document.createElement('input');inp.type='text';inp.placeholder=found||'name';inp.style.cssText='width:100%;box-sizing:border-box;font:inherit;padding:5px 8px;border-radius:5px;border:1px solid rgba(255,255,255,.35);background:#0e1015;color:#fff';box.appendChild(inp);
   const bar=document.createElement('div');bar.style.cssText='display:flex;gap:8px;justify-content:flex-end;margin-top:10px';
   const mk=(txt,fn,main)=>{const b=document.createElement('button');b.type='button';b.textContent=txt;b.style.cssText='font:inherit;padding:4px 12px;border-radius:5px;cursor:pointer;border:1px solid rgba(255,255,255,.35);'+(main?'background:#2f7de1;color:#fff;border-color:#2f7de1':'background:transparent;color:#fff');b.addEventListener('click',fn);bar.appendChild(b);return b;};
   const finish=v=>{box.remove();done(v);};
   mk('Cancel',()=>finish(null));
   const go=mk('Download',()=>finish(inp.value.trim()),true);
   box.appendChild(bar);
   box.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape')finish(null);if(e.key==='Enter')go.click();});
   box.addEventListener('keyup',e=>e.stopPropagation());box.addEventListener('keypress',e=>e.stopPropagation());
   document.body.appendChild(box);inp.focus();
  });
 }
 async function save(blob,name){
  const u=URL.createObjectURL(blob);
  try{
   /* 3.0.1: this page is an extension frame inside the web page, where browser.downloads does not exist ("browser.downloads is undefined"): the background page saves it. */
   const r=await browser.runtime.sendMessage({type:'hib-dl-save',url:u,filename:name});
   if(!r||!r.ok)throw Error((r&&r.error)||'the background page could not save the file');
   return r.filename||'';
  }finally{setTimeout(()=>URL.revokeObjectURL(u),30000);}
 }
 /* 3.1.91: the file is read in pieces so the pie and the status line can show how much has arrived */
 async function getBlobProgress(url,onProgress){
  const r=await fetch(url,{credentials:'include'});
  if(!r.ok)throw Error('HTTP '+r.status+' for '+new URL(url).hostname);
  const total=Number(r.headers.get('Content-Length'))||0;
  if(!r.body||!r.body.getReader)return r.blob();
  const rd=r.body.getReader(),chunks=[];let got=0;
  for(;;){const {done,value}=await rd.read();if(done)break;chunks.push(value);got+=value.byteLength;const now=performance.now();if(now-pieLast>120){pieLast=now;onProgress(total?got/total:null,got,total);}}
  onProgress(total?1:null,got,total||got);
  return new Blob(chunks,{type:r.headers.get('Content-Type')||''});
 }
 /* 3.1.387: a host that says "too many requests" (429) or "busy" (503), or a dropped connection, is asked again after a pause (Retry-After when it gives one, else 1.5, 3, 6... s)
  * instead of failing the whole download; while one request waits, the others wait too (hibDlCalmUntil). */
 let hibDlCalmUntil=0,hibDlSlow=false;   // hibDlSlow: after a 429 only ONE piece is fetched at a time for the rest of that download
 async function get(url,type){
  for(let a=0;;a++){
   const calm=hibDlCalmUntil-Date.now();if(calm>0)await new Promise(z=>setTimeout(z,calm));
   let r;
   try{r=await fetch(url,{credentials:'include'});}catch(e){if(a<3){await new Promise(z=>setTimeout(z,1500*2**a));continue;}throw e;}
   if(r.ok)return type==='text'?r.text():type==='blob'?r.blob():r.arrayBuffer();
   if((r.status===429||r.status===503)&&a<7){const ra=Number(r.headers.get('Retry-After'));const wait=ra>0&&ra<120?ra*1000:Math.min(30000,1500*2**a);hibDlCalmUntil=Math.max(hibDlCalmUntil,Date.now()+wait);if(r.status===429)hibDlSlow=true;try{say('The server asks to slow down (HTTP '+r.status+'): waiting '+Math.round(wait/1000)+' s…');}catch(_){}continue;}
   throw Error('HTTP '+r.status+' for '+new URL(url).hostname);
  }
 }

 /* HIB 3.2.403 DASH download: static, clear, single-period MPDs only.
  * Build plans for the current video/audio representations; never save an MPD as media.
  * Playback is not changed. The existing local-file FFmpeg mux handles the optional MKV. */
 function hibDashDownloadSelection(){
  const read=(kind)=>{
   let track=null,level=null;
   try{track=dash.getCurrentTrackFor(kind)||null;}catch(_){}
   try{const q=dash.getQualityFor(kind);level=(dash.getBitrateInfoListFor(kind)||[]).find(x=>x.qualityIndex===q)||null;}catch(_){}
   return {id:track?.id??null,index:track?.index??null,lang:track?.lang||'',height:Number(level?.height)||0,width:Number(level?.width)||0,bitrate:Number(level?.bitrate)||0};
  };
  const selection={video:read('video'),audio:read('audio')};
  const chosen=document.getElementById('hibDashLevel')?.value;
  if(Number(chosen)>0&&Number(chosen)!==selection.video.height){
   selection.video.height=Number(chosen);selection.video.width=0;selection.video.bitrate=0;
  }
  return selection;
 }
 function hibDashDownloadPlan(text,manifestURL,selection){
  const fail=m=>{throw Error('DASH: '+m);};
  if(/<!DOCTYPE|<!ENTITY/i.test(text))fail('unsupported XML declaration');
  const doc=new DOMParser().parseFromString(text,'application/xml');
  const root=doc.documentElement;
  if(root?.localName!=='MPD'||doc.getElementsByTagName('parsererror').length)fail('invalid media manifest');
  const all=n=>Array.from(n.children||[]);
  const children=(n,name)=>all(n).filter(x=>x.localName===name);
  const child=(n,name)=>children(n,name)[0]||null;
  if(Array.from(root.getElementsByTagName('*')).some(n=>['ContentProtection','SegmentEncryption','CryptoPeriod'].includes(n.localName)))fail('protected/encrypted streams are not supported');
  if(root.getAttribute('type')==='dynamic')fail('live streams are not supported');
  if(Array.from(root.getElementsByTagName('*')).some(n=>Array.from(n.attributes||[]).some(a=>a.namespaceURI==='http://www.w3.org/1999/xlink')))fail('external manifest elements are not supported');
  const periods=children(root,'Period');
  if(periods.length!==1)fail('only single-period on-demand streams are supported');
  const period=periods[0];
  const secs=s=>{
   const m=/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(s||'');
   return m?(Number(m[1]||0)*86400+Number(m[2]||0)*3600+Number(m[3]||0)*60+Number(m[4]||0)):NaN;
  };
  const periodStart=secs(period.getAttribute('start')||'PT0S');
  const duration=secs(period.getAttribute('duration'))||(secs(root.getAttribute('mediaPresentationDuration'))-periodStart);
  const attr=(nodes,name)=>{for(let i=nodes.length-1;i>=0;i--)if(nodes[i]?.hasAttribute(name))return nodes[i].getAttribute(name);return null;};
  const int=(v,d,min=0)=>{if(v==null||v==='')return d;const n=Number(v);if(!Number.isSafeInteger(n)||n<min)fail('invalid segment numbering');return n;};
  const urlFor=(value,base)=>{let u;try{u=new URL(value,base);}catch(_){fail('invalid segment URL');}if(!/^https?:$/.test(u.protocol)||u.username||u.password)fail('unsupported segment URL');return u.href;};
  const baseFor=nodes=>{let u=manifestURL;for(const n of nodes){const b=child(n,'BaseURL');if(b?.textContent.trim())u=urlFor(b.textContent.trim(),u);}return u;};
  const kindOf=(a,r)=>{
   const k=attr([a,r],'contentType')||attr([a,r],'mimeType')?.split('/')[0];
   if(k)return k;
   const codec=attr([a,r],'codecs')||'';
   return /^(?:avc|hev|hvc|vp0?[89]|av01|dvhe|dvh1)/i.test(codec)?'video':/^(?:mp4a|opus|vorbis|ac-3|ec-3|flac)/i.test(codec)?'audio':'other';
  };
  const sets=children(period,'AdaptationSet');
  const pick=kind=>{
   const req=selection[kind]||{};
   let groups=sets.map((a,index)=>({a,index,reps:children(a,'Representation').filter(r=>kindOf(a,r)===kind)})).filter(g=>g.reps.length);
   if(!groups.length)return null;
   if(groups.length>1){
    const exact=req.id==null?[]:groups.filter(g=>g.a.getAttribute('id')===String(req.id));
    const byIndex=Number.isInteger(req.index)?groups.filter(g=>g.index===req.index):[];
    const byLang=req.lang?groups.filter(g=>g.a.getAttribute('lang')===req.lang):[];
    if(exact.length===1)groups=exact;
    else if(byIndex.length===1&&(!req.lang||!byIndex[0].a.hasAttribute('lang')||byIndex[0].a.getAttribute('lang')===req.lang))groups=byIndex;
    else if(byLang.length===1)groups=byLang;
    else fail('could not identify the selected '+kind+' track');
   }
   const g=groups[0], a=g.a;
   let reps=g.reps;
   const matches=(r,key,n)=>Number(attr([a,r],key))===n;
   if(kind==='video'&&req.height>0){reps=reps.filter(r=>matches(r,'height',req.height));if(!reps.length)fail('selected video height is unavailable in the manifest');}
   if(req.width>0){const byWidth=reps.filter(r=>matches(r,'width',req.width));if(byWidth.length)reps=byWidth;}
   if(req.bitrate>0){const byRate=reps.filter(r=>matches(r,'bandwidth',req.bitrate));if(byRate.length)reps=byRate;else if(reps.length>1)fail('could not match the selected '+kind+' bitrate');}
   if(reps.length>1){
    if(kind==='video'&&req.height>0&&!req.bitrate)reps=[...reps].sort((a,b)=>Number(b.getAttribute('bandwidth'))-Number(a.getAttribute('bandwidth'))).slice(0,1);
    else fail('could not identify the selected '+kind+' representation');
   }
   const r=reps[0],nodes=[root,period,a,r],base=baseFor(nodes);
   const mime=(attr([a,r],'mimeType')||'').toLowerCase();
   const codec=(attr([a,r],'codecs')||'').toLowerCase();
   const webm=mime.endsWith('/webm')||(!mime&&/^(?:vp[89]|vp0[89]|opus|vorbis)/.test(codec));
   if(mime&&!/^(?:video|audio)\/(?:mp4|webm)$/.test(mime))fail('unsupported '+kind+' container '+mime);
   const ext=webm?'webm':kind==='audio'?'m4a':'mp4';
   const jobs=[];
   const add=(value,range,role,t,d)=>{
    if(jobs.length>=50000)fail('too many segments');
    if(range!=null&&!/^\d+-\d+$/.test(range))fail('invalid byte range');
    if(range){const [a,b]=range.split('-').map(Number);if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||b<a)fail('invalid byte range');}
    jobs.push({url:urlFor(value||base,base),range:range||null,role,t,d});
   };
   const hasConcreteBase=base!==manifestURL&&!new URL(base).pathname.endsWith('/');
   const addressTypes=['SegmentTemplate','SegmentList','SegmentBase'];
   let type=null;
   for(const n of [...nodes].reverse()){
    const found=addressTypes.filter(t=>child(n,t));
    if(found.length>1)fail('ambiguous segment addressing');
    if(found.length){type=found[0];break;}
   }
   const config=type?nodes.map(n=>child(n,type)).filter(Boolean):[];
   const configChild=name=>{for(const n of [...config].reverse()){const v=child(n,name);if(v)return v;}return null;};
   if(type==='SegmentTemplate'){
    const media=attr(config,'media'),initialization=attr(config,'initialization');
    if(!media||!initialization)fail('missing segment or initialization template');
    const scale=int(attr(config,'timescale'),1,1),offset=int(attr(config,'presentationTimeOffset'),0),start=int(attr(config,'startNumber'),1),end=int(attr(config,'endNumber'),null);
    const id=r.getAttribute('id'),bandwidth=attr([a,r],'bandwidth');
    const expand=(template,num,time)=>{
     const value=template.replace(/\$\$|\$(RepresentationID|Number|Bandwidth|Time)(?:%0(\d+)d)?\$/g,(m,k,p)=>{
      if(m==='$$')return '\u0000';
      const raw={RepresentationID:id,Number:num,Bandwidth:bandwidth,Time:time}[k];
      if(raw==null||raw==='')fail('missing template value '+k);
      if(p&&Number(p)>20)fail('invalid template padding');
      return p?String(raw).padStart(Number(p),'0'):String(raw);
     });
     if(value.includes('$'))fail('unsupported segment template');
     return value.replace(/\u0000/g,'$');
    };
    add(expand(initialization,start,offset),null,'init');
    const timeline=configChild('SegmentTimeline');
    let num=start;
    const emit=(time,d)=>{if(end!=null&&num>end)return;add(expand(media,num++,time),null,'media',(time-offset)/scale,d/scale);};
    if(timeline){
     const entries=children(timeline,'S');let time=0;
     for(let i=0;i<entries.length;i++){
      const e=entries[i],t=int(e.getAttribute('t'),null),d=int(e.getAttribute('d'),null,1);
      if(!d)fail('missing timeline duration');
      if(t!=null)time=t;
      let repeat=int(e.getAttribute('r'),0,-1);
      if(repeat===-1){
       const next=int(entries[i+1]?.getAttribute('t'),null);
       const limit=next??(Number.isFinite(duration)&&duration>0?offset+duration*scale:NaN);
       if(!Number.isFinite(limit)||limit<=time)fail('unbounded segment timeline');
       repeat=Math.ceil((limit-time)/d)-1;
      }
      if(repeat>=50000)fail('too many segments');
      for(let j=0;j<=repeat;j++){if(end!=null&&num>end)break;emit(time,d);time+=d;}
     }
    }else{
     const d=int(attr(config,'duration'),null,1);
     if(!d)fail('missing segment duration');
     if(offset)fail('duration-only templates with a presentation offset are unsupported');
     const count=end!=null?end-start+1:Math.ceil(duration*scale/d);
     if(!Number.isSafeInteger(count)||count<=0||count>=50000)fail('invalid or unbounded segment count');
     for(let i=0;i<count;i++)emit(i*d,d);
    }
   }else if(type==='SegmentList'){
    const init=configChild('Initialization');
    if(!init)fail('missing segment initialization');
    if(!init.getAttribute('sourceURL')&&!hasConcreteBase)fail('missing initialization URL');
    add(init.getAttribute('sourceURL'),init.getAttribute('range'),'init');
    let list=[];
    for(const n of [...config].reverse()){list=children(n,'SegmentURL');if(list.length)break;}
    for(const seg of list){
     if(!seg.getAttribute('media')&&!hasConcreteBase)fail('missing segment URL');
     add(seg.getAttribute('media'),seg.getAttribute('mediaRange'),'media');
    }
   }else{
    const init=configChild('Initialization');
    if(init?.getAttribute('sourceURL')&&urlFor(init.getAttribute('sourceURL'),base)!==base)fail('external single-file initialization is unsupported');
    if(!hasConcreteBase||(!child(a,'BaseURL')&&!child(r,'BaseURL')))fail('missing single-file media URL');
    add(base,null,'whole');
   }
   if(!jobs.some(j=>j.role!=='init'))fail('no media segments');
   return {kind,ext,codec,fps:(x=>{const m=String(x||'').split('/');return Number(m[0])/Number(m[1]||1)||0;})(attr([a,r],'frameRate')),mime:webm?kind+'/webm':kind+'/mp4',jobs,height:Number(attr([a,r],'height'))||0,bitrate:Number(attr([a,r],'bandwidth'))||0};
  };
  const v=pick('video'),a=pick('audio');
  if(!v)fail('no downloadable video track');
  return a?[v,a]:[v];
 }
 window.hibDashDownloadPlan=hibDashDownloadPlan;
  async function hibDashResponse(url,range){
  for(let attempt=0;;attempt++){
   const wait=hibDlCalmUntil-Date.now();if(wait>0)await new Promise(r=>setTimeout(r,wait));
   let res;
   try{res=await fetch(url,{credentials:'include',headers:range?{Range:'bytes='+range}:{}});}
   catch(e){if(attempt<3){await new Promise(r=>setTimeout(r,1500*2**attempt));continue;}throw e;}
   if((res.status===429||res.status===503)&&attempt<6){
    const delay=Number(res.headers.get('Retry-After'));
    hibDlCalmUntil=Date.now()+(delay>0&&delay<120?delay*1000:Math.min(30000,1500*2**attempt));hibDlSlow=true;
    try{await res.body?.cancel();}catch(_){}continue;
   }
   /* 3.2.405: a passing server error is asked again, like a dropped connection */
   if([408,500,502,504].includes(res.status)&&attempt<3){try{await res.body?.cancel();}catch(_){}await new Promise(r=>setTimeout(r,1500*2**attempt));continue;}
   if(!res.ok)throw Error('DASH HTTP '+res.status);
   if(range){
    const m=/^bytes (\d+)-(\d+)\/(?:\d+|\*)$/i.exec(res.headers.get('Content-Range')||'');
    const [first,last]=range.split('-').map(Number);
    if(res.status!==206||!m||Number(m[1])!==first||Number(m[2])!==last){try{await res.body?.cancel();}catch(_){}throw Error('DASH server did not honor the byte range');}
   }else if(res.status!==200){try{await res.body?.cancel();}catch(_){}throw Error('DASH response was incomplete');}
   return res;
  }
 }
 /* 3.2.405: a connection that drops while a piece is arriving fetches that piece again (4 tries); before, it ended the whole download. */
 async function hibDashPiece(job){
  for(let attempt=0;;attempt++){
   const r=await hibDashResponse(job.url,job.range);
   if(/(?:text\/|html|xml|json)/i.test(r.headers.get('Content-Type')||'')){try{await r.body?.cancel();}catch(_){}throw Error('DASH segment returned a non-media response');}
   let b=null,why=null;
   try{b=await r.arrayBuffer();}catch(e){why=e;}
   if(b){
    if(!b.byteLength)why=Error('DASH segment was empty');
    else if(job.range){const [a,z]=job.range.split('-').map(Number);if(b.byteLength!==z-a+1)why=Error('DASH byte range was truncated');}
   }
   if(!why)return b;
   if(attempt>=3)throw why;
   await new Promise(z=>setTimeout(z,1500*2**attempt));
  }
 }
 async function hibDashTrack(plan,onProgress){
  const parts=new Array(plan.jobs.length);let next=0,done=0,bytes=0,failed=null;
  const worker=async n=>{
   while(!failed&&next<plan.jobs.length){
    if(n&&hibDlSlow)return;
    const i=next++,job=plan.jobs[i];
    try{
     const b=await hibDashPiece(job);
     const h=new Uint8Array(b,0,Math.min(16,b.byteLength));
     const ascii=String.fromCharCode(...h);
     if(/^\s*(?:<|\{|\[)/.test(ascii))throw Error('DASH segment was not media');
     if(i===0){
      const valid=plan.ext==='webm'?h[0]===0x1a&&h[1]===0x45&&h[2]===0xdf&&h[3]===0xa3:/^(?:ftyp|moov|styp|free|wide)$/.test(ascii.slice(4,8));
      if(!valid)throw Error('DASH initialization is not a recognized media container');
      // Defense in depth: reject common encrypted MP4 sample entries and protection boxes; never obtain keys.
      if(job.role==='init'&&plan.ext!=='webm'&&/(?:pssh|encv|enca|sinf)/.test(new TextDecoder('latin1').decode(new Uint8Array(b,0,Math.min(b.byteLength,2097152)))))throw Error('DASH protected media is not supported');
     }else if(plan.ext!=='webm'&&!/^(?:styp|moof|sidx|emsg|prft|free|skip|mdat|uuid|ssix|pdin)$/.test(ascii.slice(4,8)))throw Error('DASH segment is not a recognized MP4 fragment');
     parts[i]=b;bytes+=b.byteLength;done++;
     onProgress((plan.kind==='video'?'Video':'Audio')+': '+Math.round(done/parts.length*100)+'% ('+done+'/'+parts.length+' segments, '+mb(bytes)+' MB)',done/parts.length);
    }catch(e){failed=e;}
   }
  };
  await Promise.all([worker(0),worker(1),worker(2)]);
  if(failed)throw failed;
  if(done!==parts.length)throw Error('DASH track is incomplete');
  return new Blob(parts,{type:plan.mime});
 }

  /* ---- HLS ---- */
 function attr(line,name){const m=new RegExp('(?:^|[:,])'+name+'=("([^"]*)"|[^,]*)','i').exec(line);return m?(m[2]!==undefined?m[2]:m[1]):null;}
 async function resolvePlaylist(url){
  let text=await get(url,'text'),base=url;
  if(/#EXT-X-STREAM-INF/i.test(text)){
   const lines=text.split(/\r?\n/);let best=null;
   for(let i=0;i<lines.length;i++){
    if(!/^#EXT-X-STREAM-INF/i.test(lines[i]))continue;
    const bw=Number(attr(lines[i],'BANDWIDTH'))||0,next=lines.slice(i+1).find(l=>l&&!l.startsWith('#'));
    if(next&&(!best||bw>best.bw))best={bw,url:absolute(next,url)};
   }
   if(!best)throw Error('No video playlist found in the stream');
   base=best.url;text=await get(base,'text');
  }
  return {text,base};
 }
 function hlsLevelUrl(){
  try{
   if(typeof hls==='undefined'||!hls||!hls.levels||!hls.levels.length)return null;
   const i=hls.currentLevel>=0?hls.currentLevel:(hls.loadLevel>=0?hls.loadLevel:hls.levels.length-1);
   const l=hls.levels[i];const u=Array.isArray(l.url)?l.url[0]:(l.uri||l.url);
   return u?absolute(u,lastSource.url):null;
  }catch(_){return null;}
 }
 function hlsAudioUrl(){
  try{
   if(typeof hls==='undefined'||!hls||!hls.audioTracks||!hls.audioTracks.length)return null;
   const t=hls.audioTracks[hls.audioTrack>=0?hls.audioTrack:0];
   const u=t&&(Array.isArray(t.url)?t.url[0]:t.url);
   return u?absolute(u,lastSource.url):null;
  }catch(_){return null;}
 }
 async function downloadPlaylist(playlistUrl,label,onProgress){
  const {text,base}=await resolvePlaylist(playlistUrl);
  const lines=text.split(/\r?\n/);
  const jobs=[];let key=null,init=null,seq=0,mediaSeq=0,sawFmp4=false;
  for(const line of lines){
   if(/^#EXT-X-MEDIA-SEQUENCE/i.test(line)){mediaSeq=Number(line.split(':')[1])||0;seq=mediaSeq;}
   else if(/^#EXT-X-KEY/i.test(line)){
    const method=(attr(line,'METHOD')||'NONE').toUpperCase();
    if(method==='NONE')key=null;
    else if(method==='AES-128')key={uri:absolute(attr(line,'URI'),base),iv:attr(line,'IV')};
    else throw Error('This stream uses '+method+' encryption, which cannot be saved');
   }
   else if(/^#EXT-X-MAP/i.test(line)){init={uri:absolute(attr(line,'URI'),base),key};sawFmp4=true;}
   else if(line&&!line.startsWith('#')){jobs.push({url:absolute(line.trim(),base),key,seq:seq++});}
  }
  if(!jobs.length)throw Error('The playlist has no segments');
  const keys=new Map();
  const keyFor=async k=>{if(!keys.has(k.uri))keys.set(k.uri,crypto.subtle.importKey('raw',await get(k.uri),{name:'AES-CBC'},false,['decrypt']));return keys.get(k.uri);};
  const ivFor=(k,n)=>{
   const iv=new Uint8Array(16);
   if(k.iv){const h=k.iv.replace(/^0x/i,'').padStart(32,'0');for(let i=0;i<16;i++)iv[i]=parseInt(h.substr(i*2,2),16);}
   else{let v=n;for(let i=15;i>=8&&v>0;i--){iv[i]=v%256;v=Math.floor(v/256);}}
   return iv;
  };
  const fetchSeg=async j=>{
   let buf=await get(j.url);
   if(j.key)buf=await crypto.subtle.decrypt({name:'AES-CBC',iv:ivFor(j.key,j.seq)},await keyFor(j.key),buf);
   return buf;
  };
  const parts=new Array(jobs.length+(init?1:0));
  let at=0;
  const all=init?[{init:true,url:init.uri,key:null,seq:0},...jobs]:jobs;
  let done=0;
  hibDlSlow=false;
  async function worker(k){
   while(at<all.length){
    if(k>0&&hibDlSlow)return;
    const i=at++,j=all[i];
    parts[i]=await fetchSeg(j);
    done++;onProgress(label+' '+Math.round(done/all.length*100)+'%  ('+done+'/'+all.length+')',done/all.length);
   }
  }
  await Promise.all([worker(0),worker(1),worker(2),worker(3)]);
  return {blob:new Blob(parts),fmp4:sawFmp4};
 }

 /* 3.1.387 SUBTITLE CHOICE: every subtitle the player has (tracks of the stream / page and the extra files found for it) is offered; with more than one, a small list asks which
  * ones to save (the one being watched is ticked). With one, it is taken; with none, the video is saved alone. */
 function subCandidates(){
  const out=[];
  try{for(const t of subTracks){
   if(typeof t.text!=='string'&&!t.url)continue;
   const isAss=t.kind==='ass'||t.format==='ass'||/\.ass(?:$|[?#])/i.test(t.url||'')||(typeof t.text==='string'&&/^\s*\[Script Info\]/i.test(t.text));
   out.push({id:t.id,label:String(t.label||'Subtitles'),lang:String(t.lang||''),text:typeof t.text==='string'?t.text:null,url:t.url||null,ext:isAss?'ass':(/\.srt(?:$|[?#])/i.test(t.url||'')?'srt':'vtt')});
  }}catch(_){}
  try{(window.hibDlExtra||[]).forEach((t,i)=>{if(t&&typeof t.text==='string')out.push({id:'x'+i,label:String(t.name||'Subtitles'),lang:'',text:t.text,url:null,ext:String(t.ext||'vtt')});});}catch(_){}
  /* 3.1.388: the text the player is SHOWING (a track whose address could not be listed, or text the page handed over directly) is offered too, unless the same text is already in the list */
  try{const sh=window.hibDlShown;const norm=x=>String(x||'').replace(/^\uFEFF/,'').replace(/\r/g,'').trim();
   if(sh&&norm(sh.text)&&!out.some(t=>t.text!=null&&norm(t.text)===norm(sh.text))){
    const same=out.find(t=>t.text==null&&t.label===sh.label);   // the same track listed only by its address: use the text that is already here
    if(same){same.text=sh.text;same.ext='vtt';}
    else out.push({id:'shown',label:String(sh.label||'Subtitles'),lang:/english/i.test(String(sh.label))?'en':'',text:sh.text,url:null,ext:'vtt'});
   }}catch(_){}
  return out;
 }
 function watchedSubId(){
  try{const c=subTracks.find(t=>t.id===String(subCurrent).replace(/\|alt$/,''))||(subCurrent==='off'?subTracks.find(t=>t.id===chooseDefaultSubTrack()):null);return c?c.id:null;}catch(_){return null;}
 }
 function pickSubs(list){
  if(list.length<=1)return Promise.resolve(list);
  return new Promise(done=>{
   const old=document.getElementById('hibDlPick');if(old)old.remove();
   const box=document.createElement('div');box.id='hibDlPick';box.setAttribute('role','dialog');box.setAttribute('aria-label','Subtitles to download');
   box.style.cssText='position:fixed;right:16px;bottom:70px;z-index:2147483647;background:rgba(18,20,26,.97);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:12px 14px;font:14px system-ui,sans-serif;min-width:260px;max-width:440px;max-height:62vh;overflow:auto;box-shadow:0 6px 28px rgba(0,0,0,.65)';
   const h=document.createElement('div');h.textContent='Subtitles to download';h.style.cssText='font-weight:600;margin-bottom:8px';box.appendChild(h);
   const watched=watchedSubId();const boxes=[];
   for(const t of list){
    const row=document.createElement('label');row.style.cssText='display:flex;gap:8px;align-items:center;padding:3px 0;cursor:pointer';
    const cb=document.createElement('input');cb.type='checkbox';cb.checked=watched?t.id===watched:false;
    const tx=document.createElement('span');tx.textContent=t.label+(t.lang&&t.label.toLowerCase().indexOf(t.lang.toLowerCase())<0?' ['+t.lang+']':'')+'  ('+t.ext.toUpperCase()+')';
    row.appendChild(cb);row.appendChild(tx);box.appendChild(row);boxes.push([cb,t]);
   }
   if(!boxes.some(([cb])=>cb.checked))boxes[0][0].checked=true;
   const bar=document.createElement('div');bar.style.cssText='display:flex;gap:8px;justify-content:flex-end;margin-top:10px;flex-wrap:wrap';
   const mk=(txt,fn,main)=>{const b=document.createElement('button');b.type='button';b.textContent=txt;b.style.cssText='font:inherit;padding:4px 12px;border-radius:5px;cursor:pointer;border:1px solid rgba(255,255,255,.35);'+(main?'background:#2f7de1;color:#fff;border-color:#2f7de1':'background:transparent;color:#fff');b.addEventListener('click',fn);bar.appendChild(b);return b;};
   const finish=v=>{box.remove();done(v);};
   mk('All',()=>boxes.forEach(([cb])=>{cb.checked=true;}));
   mk('None',()=>boxes.forEach(([cb])=>{cb.checked=false;}));
   mk('Cancel',()=>finish(null));
   const go=mk('Download',()=>finish(boxes.filter(([cb])=>cb.checked).map(([,t])=>t)),true);
   box.appendChild(bar);
   box.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape')finish(null);if(e.key==='Enter'&&e.target.tagName!=='BUTTON')go.click();});
   box.addEventListener('keyup',e=>e.stopPropagation());
   document.body.appendChild(box);go.focus();
  });
 }
 /* 3.1.387 DOWNLOAD THROUGH THE FFMPEG COMPANION (when it is switched on and connected): FFmpeg copies the picture, the sound and the chosen subtitles into ONE .mkv in the browser's download
  * folder; nothing is re-encoded. The pie shows how far it is (click the pie to cancel). Returns 'done', or {err} so the browser download is used instead. */
 let fcJob=null;
 pie.addEventListener('click',()=>{if(fcJob){browser.runtime.sendMessage({type:'hib-fc-dl-cancel',job:fcJob}).catch(()=>{});}});
 async function viaCompanion(src,eng,base,picked,notes,local){
  let st=null;try{st=await browser.runtime.sendMessage({type:'hib-fc-status'});}catch(_){}
  if(!st||!st.ok||!(st.ffmpeg&&st.ffmpeg.found)||!(Array.isArray(st.features)&&st.features.includes('download')))return {err:'companion not available'+(st&&st.error?' ('+st.error+')':(st&&st.ok&&!(Array.isArray(st.features)&&st.features.includes('download'))?' (it is an older version without Download)':''))};
  let vid,aud=null;
  if(local){vid={path:local.video};if(local.audio)aud={path:local.audio};}
  else if(window.hibCompanionOrig)vid={url:window.hibCompanionOrig,hls:/[.]m3u8(?:$|[?#])/i.test(String(window.hibCompanionOrig))};
  else if(eng==='hls'){const v=hlsLevelUrl()||src;vid={url:v,hls:true};const a=hlsAudioUrl();if(a&&a!==v)aud={url:a,hls:true};}
  else vid={url:src,hls:/[.]m3u8(?:$|[?#])/i.test(String(src))};
  const subs=[];
  for(const t of picked){try{const text=t.text!=null?t.text:await get(t.url,'text');subs.push({text,lang:t.lang,label:t.label,format:t.ext==='ass'?'ass':''});}catch(e){notes.push('subtitle '+t.label+' skipped: '+String(e&&e.message||e));}}
  notes.push(subs.length+' subtitle track'+(subs.length===1?'':'s')+' handed to FFmpeg (offered: '+subCandidates().length+')');
  pieSet(null,'Starting FFmpeg…');say('FFmpeg companion: starting…');
  const dur=Number.isFinite(video.duration)&&video.duration>0?video.duration:0;
  let r=null;try{r=await browser.runtime.sendMessage({type:'hib-fc-dl-start',video:vid,audio:aud,subtitles:subs,title:base,duration:dur,referer:hibPageDest||'',deleteInputs:!!local});}catch(e){r={ok:false,error:String(e&&e.message||e)};}
  if(!r||!r.ok||!r.job)return {err:(r&&r.error)||'the companion did not start the download'};
  fcJob=r.job;pie.style.cursor='pointer';
  try{
   for(;;){
    await new Promise(z=>setTimeout(z,1000));
    let s=null;try{s=await browser.runtime.sendMessage({type:'hib-fc-dl-status',job:fcJob});}catch(_){}
    if(!s||!s.ok)return {err:(s&&s.error)||'lost contact with the companion'};
    const name=String(s.file||'').split(/[\\/]/).pop();
    if(s.state==='running'){
     const f=s.duration>0?Math.min(0.99,s.time/s.duration):null;
     const t='FFmpeg: '+(f==null?mb(s.size||0)+' MB':Math.round(f*100)+'%  ('+mb(s.size||0)+' MB)')+' → '+name+'   (click the circle to cancel)';
     say(t);pieSet(f,t);continue;
    }
    if(s.state==='done'){const t=(local?'Joined into ':'Saved ')+name+' ('+mb(s.size||0)+' MB, '+subs.length+' subtitle track'+(subs.length===1?'':'s')+') to '+String(s.file||'').replace(/[\\/][^\\/]*$/,'');say(t+(notes.length?'  ['+notes.join('; ')+']':''));pieEnd(true,t);return 'done';}
    if(s.state==='cancelled'){say('Download cancelled');pieEnd(false,'Download cancelled');return 'done';}
    return {err:'FFmpeg could not save it: '+String(s.error||'unknown error').slice(0,300),ran:true};
   }
  }finally{fcJob=null;pie.style.cursor=pieDone?'pointer':'';}
 }

 async function run(){
  if(busy)return;busy=true;btn.disabled=true;
  let fileIdx=0,fileCount=1;   // for the pie: how many files are being saved, and which one is in progress
  const overall=f=>f==null?null:Math.min(1,(fileIdx+f)/fileCount);
  const prog=(f,tip)=>pieSet(overall(f),tip);
  pieSet(0,'Starting the download…');
  try{
   const src=window.hibCompanionOrig||(lastSource&&lastSource.url);
   const eng=window.hibCompanionOrig?'html5':engine;   // while the companion converts the video, Download saves the original file
   if(!src)throw Error('Nothing is playing yet');
    if(eng==='dash'&&video.mediaKeys)throw Error('DASH protected media is not supported');
    const dashSelection=eng==='dash'?(window.hibDashFallbackSelection||hibDashDownloadSelection()):null;
   let base=dlFileName(await pageTitle(),hibPageDest)||fileBase(src)||'video';
   { const site=hibPlayerSite||(/^\s*([a-z0-9.-]+\.[a-z]{2,})\s*[•·|]/i.exec(hibPlayerTitle)||[])[1]||'';
     const tag=(site&&siteTag('https://'+site.replace(/^[a-z]+:\/\//i,'').split('/')[0]))||siteTag(hibPageDest),suffix=tag?' ['+tag+']':'';
     if(weakName(base,suffix)){pieShow(false);const typed=await askName(base);if(typed===null){say('Download cancelled');return;}
      if(typed){const t=clean(typed);base=clean(t.includes('['+tag+']')||!suffix?t:t+suffix);}} }   // HIB395_ASK_NAME
   const saved=[],notes=[];notes.push('engine '+eng);
   pieShow(false);
   const picked=await pickSubs(subCandidates());
   if(picked===null){say('Download cancelled');return;}
   pieSet(0,'Starting the download…');
    if(eng==='dash'){
     hibDlSlow=false;hibDlCalmUntil=0;
     say('DASH: reading media manifest…');
     const manifest=await hibDashResponse(src,null);
     const plans=hibDashDownloadPlan(await manifest.text(),manifest.url||src,dashSelection);
     fileCount=plans.length;
     const local={video:'',audio:''};
     // Complete each selected track before saving it. The companion joins these same files.
     for(const plan of plans){
      const media=await hibDashTrack(plan,(t,f)=>{say(t);prog(f,t);});
      const name=base+(plan.kind==='audio'?'.audio':'')+'.'+plan.ext;
      pieSet(overall(1),'Saving '+plan.kind+' to your Downloads folder…');
      local[plan.kind]=await save(media,name);saved.push(name);fileIdx++;
     }
     let companionOn=false;try{companionOn=(await browser.storage.local.get('hibFfmpegCompanionEnabled')).hibFfmpegCompanionEnabled===true;}catch(_){}
     if(companionOn){
      const joined=await viaCompanion(src,eng,base,picked,notes,local);
      if(joined==='done')return;
      notes.push(joined.err);say(joined.err+' - the separate DASH tracks are kept');
     }
    }else{
    const fc=await viaCompanion(src,eng,base,picked,notes);
    if(fc==='done')return;
   notes.push(fc.err);
   const muxAfter=!!fc.ran;   /* the companion is there but the host refused FFmpeg: the browser fetches the pieces, then the companion joins them with the subtitles into the .mkv */
   const local={video:'',audio:''};
   if(fc.ran)say(fc.err+' - the browser fetches the video, then FFmpeg joins it with the subtitles');
   if(eng==='hls'){
    const vurl=hlsLevelUrl()||src;
    const aurl0=hlsAudioUrl();fileCount=(aurl0&&aurl0!==vurl)?2:1;
    const v=await downloadPlaylist(vurl,'Video',(t,f)=>{say(t);prog(f,t);});
    const vname=base+(v.fmp4?'.mp4':'.ts');
    local.video=await save(v.blob,vname);saved.push(vname);fileIdx=1;
    const aurl=hlsAudioUrl();
    if(!aurl)notes.push('no separate sound stream in this video');else if(aurl===vurl)notes.push('the sound is in the video stream');
    if(aurl&&aurl!==vurl){
     const a=await downloadPlaylist(aurl,'Sound',(t,f)=>{say(t);prog(f,t);});
     const aname=base+'.audio'+(a.fmp4?'.m4a':'.aac');
     local.audio=await save(a.blob,aname);saved.push(aname);
    }
   }else{
    say('Video: downloading…');
    const blob=await getBlobProgress(src,(f,got,tot)=>{const t='Video: '+(f==null?mb(got)+' MB':Math.round(f*100)+'%  ('+mb(got)+' of '+mb(tot)+' MB)');say(t);prog(f,t);});
    pieSet(1,'Saving the file to your Downloads folder…');
    const ct=(blob.type||'').toLowerCase();
    const ext=/webm/.test(ct)?'.webm':/matroska/.test(ct)?'.mkv':(/\.(mp4|webm|mkv|m4v|mov)(?:$|[?#])/i.exec(src)||[])[1]?'.'+(/\.(mp4|webm|mkv|m4v|mov)(?:$|[?#])/i.exec(src))[1].toLowerCase():'.mp4';
    const vname=base+ext;local.video=await save(blob,vname);saved.push(vname);
   }
   if(muxAfter&&local.video){
    const j=await viaCompanion(src,eng,base,picked,notes,local);
    if(j==='done')return;
     notes.push(j.err);say(j.err+' - the separate files are kept');
    }
    } // DASH has its own track download and optional local-file mux above.
    /* 3.1.387: the subtitles the user chose in the list (before: only the language being watched) */
   const used=new Set();
   for(const t of picked){
    try{
     const text=t.text!=null?t.text:await get(t.url,'text');
     const tag=clean(t.lang||t.label||'subtitles').replace(/\s/g,'_');
     let n=base+'.'+tag+'.'+t.ext,k=2;while(used.has(n))n=base+'.'+tag+'.'+(k++)+'.'+t.ext;used.add(n);
     await save(new Blob([text],{type:'text/plain'}),n);saved.push(n);
    }catch(e){saved.push('(subtitle skipped: '+String(e&&e.message||e)+')');}
   }
   say('Saved '+saved.length+' file'+(saved.length===1?'':'s')+' to your Downloads folder: '+saved.join(', ')+'  ['+notes.join('; ')+']');
   pieEnd(true,'Saved to your Downloads folder: '+saved.join(', '));
  }catch(e){say('Download failed: '+String(e&&e.message||e));pieEnd(false,'Download failed: '+String(e&&e.message||e));}
  finally{busy=false;syncState();}
 }
 btn.addEventListener('click',run);
})();

/* 3.1.105 ENGINE LEDS: report which engine plays (mp4 / hls / dash / hevc / ffmpeg) to the title bar. */
(()=>{let last=null;const which=()=>{try{if(typeof rc355FallbackActive!=='undefined'&&rc355FallbackActive)return 'hevc';if(window.hibCompanionOrig)return 'ffmpeg';return engine==='html5'?'mp4':(engine==='hls'||engine==='dash')?engine:'';}catch(_){return '';}};
const tick=()=>{const v=which();if(v&&v!==last){last=v;try{send('engine',{led:v});}catch(_){}}};setInterval(tick,700);
window.addEventListener('message',e=>{if(e.source===parent&&e.data&&e.data.bridge===BRIDGE&&e.data.type==='open')setTimeout(tick,60);});})();
/* 3.1.120 PERMANENT RESOLUTION (from 3.1.56 / 3.1.66 / 3.1.69 / 3.1.70). The resolution being watched is always shown in the control bar, even when the video has only ONE resolution. It is read from the
 * picture that is really decoded, so it is true for every player type and engine. When a Resolution / Quality list exists (hibRes, hibLevel, hibDashLevel) that list shows it and this label steps aside.
 * Hover for the exact picture size. */
{
 const hibStdH=[144,240,360,480,540,576,720,1080,1440,2160,4320];
 const hibResText=()=>{
  const w=video.videoWidth||0,h=video.videoHeight||0;if(!(w>0&&h>0))return null;
  const eff=Math.max(h,Math.round(w*9/16));          // a wide / cropped picture (1920x800) is still a 1080p video
  let std=hibStdH[0];for(const c of hibStdH)if(c<=eff*1.06)std=c;
  return {text:std+'p',title:w+'\u00d7'+h};
 };
 const hibResSync=()=>{
  try{
   const ctl=$('controls');if(!ctl)return;
   let el=$('hibResNow');
   const listed=!!($('hibRes')||$('hibLevel')||$('hibDashLevel'));
   if(listed&&!window.__hibResWasListed){window.__hibBarPinnedUntil=Date.now()+7000;try{window.dispatchEvent(new Event('hib-bar-pin'));}catch(_){}}   /* 3.1.123 (from 3.1.66): show the bar for 7 s so a new list is seen without moving the mouse */
   window.__hibResWasListed=listed;
   const r=hibResText();
   /* 3.2.401 (user's rule): RED ONLY WHEN SOMETHING BETTER TO SWITCH TO EXISTS: the video plays below the Preferred quality AND this video offers the Preferred quality or higher. A video whose best is below the
    * preference, or one playing above it, is never red. With Preferred = highest, red means a higher one is offered. A locked site choice only changes the tooltip. */
   const auto=!hibQualitySite;
   const glow=(e,offered)=>{
    const red=hibResRed(r?parseInt(r.text,10):0,offered,hibQualityGlobal);
    e.style.boxShadow=red?'0 0 6px 2px rgba(255,60,60,.85)':'';e.style.borderColor=red?'#f55':'#555';
    const L=/^\d+$/.test(hibQualitySite)?hibQualitySite+'p':hibQualitySite;
    e.title=(red?'Below Preferred quality ('+hibQualityGlobal+'): a better one is in this list. ':'')+(auto?'Auto: closest to Preferred quality ('+hibQualityGlobal+')':'Locked to '+L+(r&&/^\d+$/.test(hibQualitySite)&&parseInt(r.text,10)!==Number(hibQualitySite)?', playing '+r.text:'')+' - pick Auto to unlock');
   };
   for(const s of document.querySelectorAll('#hibRes,#hibLevel,#hibDashLevel')){
    glow(s,[...s.options].filter(o=>!o.dataset.hibAuto&&o.value).map(o=>hibResHeight(o.textContent)));
    if(auto&&r){const want=parseInt(r.text,10);let best=null,bd=1e9;for(const o of s.options){if(o.dataset.hibAuto||!o.value)continue;const n=Number(String(o.textContent).match(/(\d{3,4})\s*p/i)?.[1]||0);if(n&&Math.abs(n-want)<bd){bd=Math.abs(n-want);best=o;}}if(best&&s.value!==best.value)s.value=best.value;}
   }
   if(listed||!r){if(el)el.style.display='none';return;}
   if(!el){
    el=document.createElement('span');el.id='hibResNow';
    el.style.cssText='font:12px system-ui,sans-serif;color:#fff;background:#202026;border:1px solid #555;border-radius:4px;padding:2px 6px;white-space:nowrap;flex:0 0 auto;';
    ctl.insertBefore(el,$('captionSmaller')||$('fullscreen'));
   }
   el.style.display='';
   if(el.textContent!==r.text)el.textContent=r.text;
   glow(el,[]);el.title=(auto?'Auto, only resolution found: ':'Only resolution found: ')+r.title;
  }catch(_){}
 };
 for(const ev of ['loadedmetadata','loadeddata','resize','playing'])video.addEventListener(ev,hibResSync);
 try{new MutationObserver(hibResSync).observe($('controls'),{childList:true});}catch(_){}   /* the label steps aside the moment a Resolution list is added */
 setInterval(hibResSync,1500);
}
})();
/* ===== END VIDEO SECTION - HIB PLAYER (hib101_player.js) - VIDEO FINAL (RC507) ===== */
