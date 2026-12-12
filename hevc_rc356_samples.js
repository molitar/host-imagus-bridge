"use strict";
(() => {
const cases = [{"title": "4K HEVC multiview — known working base layer", "container": "Direct MP4", "format": "3840×2160 / 24fps / multilayer HEVC", "kind": "direct", "url": "https://lf-tk-sg.ibytedtos.com/obj/tcs-client-sg/resources/hevc_4k24P_main_multiview_1.mp4", "note": "Confirmed working base-layer-only in RC352–RC354."}, {"title": "Kodi HEVC 10-bit 59.94fps broadcast", "container": "MKV via Google Drive", "format": "4K / Main10 / 59.94fps", "kind": "page", "url": "https://drive.google.com/file/d/0BwxFVkl63-lEdVBuZkltckdZZ0k/view?resourcekey=0-k91iv2m3Plumc5jdKCbxdQ", "note": "Player page: opens in a separate tab and arms existing Play with HIB global detection. Click Play in the host player to trigger its media requests. Not a direct MP4 URL."}, {"title": "Kodi HDR HEVC 10-bit 25fps Astra", "container": "TS via Google Drive", "format": "HDR / 10-bit / 25fps / no audio", "kind": "page", "url": "https://drive.google.com/file/d/0BwxFVkl63-lEdU9Ma0VYc3YxSVE/view?resourcekey=0-FJsSx7fEhiVEtQMRwo_ePQ", "note": "Player page: opens in a separate tab and arms existing Play with HIB global detection. Click Play in the host player to trigger its media requests. Not a direct MP4 URL."}, {"title": "Kodi HDR10 4K 59.94fps iPhone", "container": "MOV via Google Drive", "format": "HDR10 / 59.94fps", "kind": "page", "url": "https://drive.google.com/file/d/1Ic9DZXMSo07EJMqCFaQRKSSrSw6y1mYv/view", "note": "Player page: opens in a separate tab and arms existing Play with HIB global detection. Click Play in the host player to trigger its media requests. Not a direct MP4 URL."}, {"title": "Kodi HDR 10-bit HEVC 24fps", "container": "MP4 via MEGA", "format": "4K HDR / 10-bit / 24fps", "kind": "page", "url": "https://mega.nz/file/Sfw1hDpK", "note": "Player page: opens in a separate tab and arms existing Play with HIB global detection. Click Play in the host player to trigger its media requests. Not a direct MP4 URL."}, {"title": "Kodi HDR 10-bit HEVC 59.94fps", "container": "MP4 via MEGA", "format": "HDR / 10-bit / 59.94fps", "kind": "page", "url": "https://mega.nz/file/aOIj3RgY", "note": "Player page: opens in a separate tab and arms existing Play with HIB global detection. Click Play in the host player to trigger its media requests. Not a direct MP4 URL."}, {"title": "Kodi HEVC 1080p 59.94fps ATSC", "container": "MKV via MEGA", "format": "1080p / 59.94fps", "kind": "page", "url": "https://mega.nz/file/SfYHyBoR", "note": "Player page: opens in a separate tab and arms existing Play with HIB global detection. Click Play in the host player to trigger its media requests. Not a direct MP4 URL."}];
const sel=document.getElementById('rc356-sample');
const detail=document.getElementById('rc356-detail');
const load=document.getElementById('rc356-load');
const open=document.getElementById('rc356-open');
const input=document.getElementById('url');
const start=document.getElementById('start');
const log=document.getElementById('log');
if(!sel||!input)return;
for(let i=0;i<cases.length;i++){const o=document.createElement('option');o.value=String(i);o.textContent=cases[i].title;sel.append(o);}
function selected(){return cases[Number(sel.value)];}
function logLine(msg){log.textContent+=msg+'\n';log.scrollTop=log.scrollHeight;}
function refresh(){const c=selected();detail.textContent='Container: '+c.container+' | Profile: '+c.format+'\n'+c.note;load.disabled=c.kind!=='direct';open.disabled=c.kind==='direct';open.textContent='Open player + arm HIB detector';
 if(c.kind==='direct')input.value=c.url;
 else input.value=c.url;
 document.getElementById('status').textContent=c.kind==='direct'?'Direct MP4: press Start HEVC test':'Player page: press Start test to open host page and arm HIB; do not send HTML to WASM';}
sel.addEventListener('change',refresh);
load.addEventListener('click',()=>{if(selected().kind==='direct')input.value=selected().url;});
async function openPlayer(c){
 const id=window.hibRunNumber=(window.hibRunNumber||0)+1;
 logLine('======== RC358 PLAYER TEST RUN '+id+' | '+new Date().toISOString()+' ========');
 logLine('Source: '+c.title+' | '+c.url);
 logLine('Opening original player page; running EXISTING global HIB takeover (not WASM on HTML).');
 try {
  const tab=await browser.tabs.create({url:c.url,active:true});
  const tabId=tab.id;
  const onUpdated=async(tid,change)=>{
   if(tid!==tabId||change.status!=='complete')return;
   browser.tabs.onUpdated.removeListener(onUpdated);
   try{await browser.tabs.executeScript(tabId,{file:'hib_takeover.js'});
    logLine('Existing global HIB takeover armed. Press Play on host page. Detector retries media discovery for up to 30 seconds.');
   }catch(e){logLine('HIB takeover could not be armed: '+String(e.message||e));}
  };
  browser.tabs.onUpdated.addListener(onUpdated);
  if(tab.status==='complete')onUpdated(tabId,{status:'complete'});
 }catch(e){logLine('Could not open player: '+String(e.message||e));}
 logLine('======== END PLAYER TEST RUN '+id+' ========');
}
open.addEventListener('click',()=>openPlayer(selected()));
start.addEventListener('click',e=>{const c=selected();if(c?.kind==='page' && input.value.trim()===c.url){e.stopImmediatePropagation();openPlayer(c);}},true);
// Invalid HTML must never be given to fMP4 parser. Custom player URLs can still be opened using global takeover.
const legacyInputListener=e=>{};
refresh();
})();