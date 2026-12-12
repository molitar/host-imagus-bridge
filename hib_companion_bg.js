'use strict';
/* HIB 3.1.97  OPTIONAL FFmpeg COMPANION  -  background bridge.
 * Nothing here runs unless the user switched the companion on (Tools > FFmpeg companion) AND the browser granted the optional "nativeMessaging" permission.
 * The player / Tools page ask this script (runtime messages hib-fc-*); it talks to the companion program through the browser's native messaging
 * (the browser itself starts the program that the user registered with install_companion.bat; no port is opened by HIB).  See ffmpeg-companion/README.txt. */
(()=>{
 const HOST='hib_companion',K={on:'hibFfmpegCompanionEnabled',dir:'hibFfmpegDir',h:'hibFfmpegMaxH',enc:'hibFfmpegEncoder'};
 let np=null,seq=0,configured=false,allowedPrefix='';const pending=new Map();
 const hasPerm=async()=>{try{return await browser.permissions.contains({permissions:['nativeMessaging']});}catch(_){return false;}};
 const enabled=async()=>{try{return (await browser.storage.local.get(K.on))[K.on]===true;}catch(_){return false;}};
 function connect(){
  if(np)return np;
  const p=browser.runtime.connectNative(HOST);np=p;configured=false;
  p.onMessage.addListener(m=>{const q=pending.get(m&&m.id);if(q){pending.delete(m.id);clearTimeout(q.t);q.res(m);}});
  p.onDisconnect.addListener(()=>{
   const err=p.error&&p.error.message;if(np===p)np=null;configured=false;allowedPrefix='';
   for(const [,q] of pending){clearTimeout(q.t);q.res({ok:false,error:'The FFmpeg companion is not available'+(err?' ('+err+')':'')});}
   pending.clear();
  });
  return p;
 }
 function call(msg,timeout){
  return new Promise(res=>{
   let p;try{p=connect();}catch(e){return res({ok:false,error:String(e&&e.message||e)});}
   const id=++seq;msg.id=id;
   const t=setTimeout(()=>{pending.delete(id);res({ok:false,error:'The FFmpeg companion did not answer in time'});},timeout||60000);
   pending.set(id,{res,t});
   try{p.postMessage(msg);}catch(e){pending.delete(id);clearTimeout(t);res({ok:false,error:String(e&&e.message||e)});}
  });
 }
 async function applyConfig(){
  if(configured)return;
  const s=await browser.storage.local.get([K.dir,K.h,K.enc]);
  const r=await call({type:'config',ffmpeg_dir:s[K.dir]||'',max_height:String(s[K.h]===undefined?1080:s[K.h]),encoder:s[K.enc]||'auto'},20000);
  if(r&&r.ok)configured=true;
  return r;
 }
 try{browser.storage.onChanged.addListener((c,a)=>{if(a==='local'&&(c[K.dir]||c[K.h]||c[K.enc]))configured=false;});}catch(_){}
 /* 3.1.388: THE BROWSER'S DOWNLOAD FOLDER. Add-ons cannot read it directly. 1) the newest finished download in the history; 2) when the history is empty (it may be cleared or
  * not kept), a tiny file is saved the normal way, its path is read, and the file and its history entry are removed again. The answer is remembered (hibDlFolder). */
 async function hibDlFolder(){
  const dirOf=f=>String(f||'').replace(/[\\/][^\\/]*$/,'');
  try{const items=await browser.downloads.search({state:'complete',orderBy:['-endTime'],limit:30});const it=items.find(x=>x&&x.filename&&x.exists!==false);if(it){const d=dirOf(it.filename);await browser.storage.local.set({hibDlFolder:d});return d;}}catch(_){}
  try{
   const d=await new Promise(res=>{
    let id=null,done=false;
    const fin=v=>{if(done)return;done=true;try{browser.downloads.onCreated.removeListener(onC);browser.downloads.onChanged.removeListener(onCh);}catch(_){}res(v);};
    const onC=it=>{if(id!==null&&it.id===id&&it.filename)fin(dirOf(it.filename));};
    const onCh=async c=>{if(id===null||c.id!==id)return;if(c.filename&&c.filename.current){fin(dirOf(c.filename.current));return;}
     if(c.state&&c.state.current==='complete'){try{const it=(await browser.downloads.search({id}))[0];if(it&&it.filename)fin(dirOf(it.filename));}catch(_){}}};
    browser.downloads.onCreated.addListener(onC);browser.downloads.onChanged.addListener(onCh);
    const u=URL.createObjectURL(new Blob(['HIB checks where the browser saves downloads. This file is removed at once.']));
    browser.downloads.download({url:u,filename:'hib-download-folder-check.txt',saveAs:false,conflictAction:'uniquify'}).then(async x=>{
     id=x;try{const it=(await browser.downloads.search({id:x}))[0];if(it&&it.filename)fin(dirOf(it.filename));}catch(_){}
     setTimeout(async()=>{try{await browser.downloads.removeFile(x);}catch(_){}try{await browser.downloads.erase({id:x});}catch(_){}URL.revokeObjectURL(u);},4000);
    },()=>fin(''));
    setTimeout(()=>fin(''),8000);
   });
   if(d){await browser.storage.local.set({hibDlFolder:d});return d;}
  }catch(_){}
  try{return (await browser.storage.local.get('hibDlFolder')).hibDlFolder||'';}catch(_){return '';}
 }

 /* requests from the Tools page and the player: status, open a video, close it */
 browser.runtime.onMessage.addListener((m,sender)=>{
  if(!m||typeof m.type!=='string'||m.type.slice(0,7)!=='hib-fc-')return undefined;
  return (async()=>{
   if(!(await hasPerm()))return {ok:false,needPermission:true,error:'The browser has not granted the native messaging permission'};
   if(m.type==='hib-fc-status'){configured=false;await applyConfig();return call({type:'hello'},20000);}
   if(!(await enabled()))return {ok:false,error:'The FFmpeg companion is switched off'};
   await applyConfig();
   if(m.type==='hib-fc-open'){
    const r=await call({type:'open',url:String(m.url||''),referer:String(m.referer||'')},150000);
    if(r&&r.ok&&r.playlist){const i=r.playlist.indexOf('/s/');allowedPrefix=i>0?r.playlist.slice(0,i+1):'';}   // only this companion's address (with its secret) may be fetched below
    return r;
   }
   if(m.type==='hib-fc-close')return call({type:'close',sid:String(m.sid||'')},15000);
   /* 3.1.387 DOWNLOAD THROUGH THE COMPANION: the player's Download button hands over what it plays (picture playlist / file, separate sound if any) and the subtitle TEXTS the user
    * ticked; FFmpeg copies everything into ONE .mkv in the browser's download folder (the folder of the newest finished download; else the companion uses Windows' Downloads folder). */
   if(m.type==='hib-fc-dl-start'){
    const dir=await hibDlFolder();
    const refFor=u=>{try{const h=(typeof hib101MediaOriginHints!=='undefined')&&hib101MediaOriginHints.get(new URL(u).href);return (h&&h.referrer)||'';}catch(_){return '';}};
    const part=x=>{if(x&&typeof x.path==='string'&&x.path)return {path:x.path};if(!x||!/^https?:\/\//i.test(String(x.url||'')))return null;const ref=refFor(x.url)||String(m.referer||'');let origin='';try{origin=ref?new URL(ref).origin:'';}catch(_){}return {url:String(x.url),hls:!!x.hls,referer:ref,origin};};
    const video=part(m.video);if(!video)return {ok:false,error:'no downloadable address'};
    const subtitles=(Array.isArray(m.subtitles)?m.subtitles:[]).slice(0,20).filter(s=>s&&typeof s.text==='string'&&s.text.trim()).map(s=>({text:s.text,lang:String(s.lang||'').slice(0,12),label:String(s.label||'').slice(0,80),format:s.format==='ass'?'ass':''}));
    console.info('[HIB 3.1.388]',{status:'DOWNLOAD_TO',dir:dir||'(Windows Downloads)',subtitles:subtitles.length});
    return call({type:'dl-start',video,audio:part(m.audio),subtitles,title:String(m.title||'video').slice(0,150),duration:Number(m.duration)||0,dir,delete_inputs:m.deleteInputs===true},60000);
   }
   if(m.type==='hib-fc-dl-status')return call({type:'dl-status',job:String(m.job||'')},15000);
   if(m.type==='hib-fc-dl-cancel')return call({type:'dl-cancel',job:String(m.job||'')},15000);
   return {ok:false,error:'unknown request'};
  })();
 });

 /* The player's HLS engine loads the converted stream through a PORT (not runtime messages: those are answered one after the other, so a request that was given up at a seek held the next one back).
  * Each request runs on its own and can be cancelled. Only the address of the running companion (with its secret) is accepted: the player frame sits inside an https page and may not read http://127.0.0.1 itself. */
 browser.runtime.onConnect.addListener(port=>{
  if(port.name!=='hib-fc')return;
  const ctl=new Map();
  port.onDisconnect.addListener(()=>{for(const c of ctl.values()){try{c.abort();}catch(_){}}ctl.clear();});
  port.onMessage.addListener(async m=>{
   if(!m)return;
   if(m.type==='abort'){const c=ctl.get(m.id);if(c){try{c.abort();}catch(_){}ctl.delete(m.id);}return;}
   if(m.type!=='http')return;
   const reply=o=>{try{port.postMessage(Object.assign({id:m.id},o));}catch(_){}};
   if(!(await hasPerm())||!(await enabled()))return reply({ok:false,status:403,error:'The FFmpeg companion is switched off'});
   const u=String(m.url||'');
   if(!allowedPrefix||!u.startsWith(allowedPrefix)||!/^http:\/\/127\.0\.0\.1:[0-9]+\/t\//.test(u))return reply({ok:false,status:403,error:'address not allowed'});
   const c=new AbortController();ctl.set(m.id,c);
   const t0=performance.now();
   try{
    const r=await fetch(u,{cache:'no-store',signal:c.signal});
    if(!r.ok)return reply({ok:false,status:r.status,error:'HTTP '+r.status+(r.status===503?' (the companion could not convert this part)':'')});
    const data=m.text?await r.text():await r.arrayBuffer();
    reply({ok:true,data,bgMs:Math.round(performance.now()-t0)});
   }catch(e){if(!c.signal.aborted)reply({ok:false,status:0,error:String(e&&e.message||e)});}
   finally{ctl.delete(m.id);}
  });
 });
})();
