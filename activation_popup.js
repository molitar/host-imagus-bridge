"use strict";
/* ===== TOOLBAR / SITE & PLAYER PREFERENCES ===== */
(async()=>{
 const $=id=>document.getElementById(id);
 const tab=(await browser.tabs.query({active:true,currentWindow:true}))[0];
 const norm=h=>String(h||'').trim().toLowerCase().replace(/^www\./,'').replace(/\.$/,'');
 // "Current site" is the domain part of the page's address (muchohentai.com). ?site= lets the page be previewed outside a web tab.
 const host=(()=>{
  const forced=new URLSearchParams(location.search).get('site');
  if(forced)return norm(forced);
  try{const u=new URL(tab?.url||'');return /^https?:$/.test(u.protocol)?norm(u.hostname):null;}catch{return null;}
 })();
 const config={delay:'hibHoverVideoDelaySeconds'};
 const AUDIO_KEY='hibTestVideoPlaybackDefaults'; // read by the player: {volume 0..1, muted, boost 1..4}
 $('version').textContent='Host Imagus Bridge v'+browser.runtime.getManifest().version;
 $('host').textContent=host||'Not a website';
 const say=m=>{$('status').textContent=m;};
 let state=null,imageOn=false;

 /* ---------- header ---------- */
 $('closeBtn').onclick=()=>window.close();
 $('helpBtn').onclick=()=>$('help').classList.toggle('show');
 // (the old Settings window is gone: display sizes + preferred source now live in Tools)

 /* ---------- site controls ---------- */
 async function readSite(h){
  const [s,all]=await Promise.all([browser.runtime.sendMessage({type:'hib-rc153-read-activation',host:h}),browser.storage.local.get('hibImageSiteHosts')]);
  return {state:s,image:all.hibImageSiteHosts?.[h]===true};
 }
 async function setImage(h,on){
  const d=await browser.storage.local.get('hibImageSiteHosts');const map={...(d.hibImageSiteHosts||{})};
  if(on)map[h]=true;else delete map[h];
  await browser.storage.local.set({hibImageSiteHosts:map});
 }
 // A site is "previously verified" when HIB has a playback-verified rule for it (a player type saved after a real, played video).
 async function wasVerified(h){
  const d=await browser.storage.local.get('hibRc133VerifiedSiteRules');
  const cards=d.hibRc133VerifiedSiteRules?.[h]?.cards||{};
  return Object.values(cards).some(c=>c&&c.verified&&c.kind!=='landing');
 }
 // Video ON: a previously verified site is restored explicitly; any other site only enters SCAN mode and is registered later, by a
 // verified playback. Enabling video never bypasses verification. Video OFF removes the registration and the scan mode.
 async function setVideo(h,on){
  if(on){
   if(await wasVerified(h))await browser.runtime.sendMessage({type:'hib-rc154-set-site',host:h,value:true});
   else await browser.runtime.sendMessage({type:'hib-rc153-set-test',host:h,value:true});
   return;
  }
  await browser.runtime.sendMessage({type:'hib-rc154-set-site',host:h,value:false});
  await browser.runtime.sendMessage({type:'hib-rc153-set-test',host:h,value:false});
 }
 /* 3.1.140: a change of the site's image / video setting only reaches the page after a reload, so the page is reloaded for the user */
 async function reloadPage(){try{if(host&&tab?.id!=null&&/^https?:/i.test(tab.url||''))await browser.tabs.reload(tab.id);}catch(_){}}
 async function sync(){
  if(!host)return;
  const r=await readSite(host);state=r.state;imageOn=r.image;
  const video=state.permanentVideo||state.override;
  $('imageSiteText').textContent=imageOn?'Remove Image Site':'Add Image Site';
  $('videoSiteText').textContent=video?'Remove Video Site':'Add Video Site';
  const on=imageOn||video;
  $('siteToggle').checked=on;
  $('siteText').textContent=on?'HIB is enabled on this site.':'HIB is disabled on this site.';
 }
 $('siteToggle').onchange=async()=>{
  if(!host)return;
  /* HIB395_ENABLE_IS_VIDEO_ONLY: enabling HIB on a site turns on VIDEO only; images (HIB's gallery + viewer in place of Imagus) are a separate,
    * manual choice (Add Image Site). Switching HIB off still removes both. */
  if($('siteToggle').checked){await setVideo(host,true);say('HIB enabled for '+host+' (video). Use Add Image Site to let HIB handle images here too. The page was reloaded. The video site is registered after a verified playback.');}
  else{await setImage(host,false);await setVideo(host,false);say('HIB disabled for '+host+'. The page was reloaded.');}
  await sync();await reloadPage();
 };
 $('imageSite').onclick=async()=>{if(!host)return;await setImage(host,!imageOn);await sync();say('Image site '+(imageOn?'added':'removed')+'; learned card rules preserved. The page was reloaded.');await reloadPage();};
 $('videoSite').onclick=async()=>{
  if(!host)return;
  if(state?.permanentVideo||state?.override){await setVideo(host,false);say('Video site removed. Learned rules preserved. The page was reloaded.');}
  else{await setVideo(host,true);say('Video site added. The site is registered after a verified playback. The page was reloaded.');}
  await sync();await reloadPage();
 };

 /* ---------- playback + hover delay ---------- */
 const prefs=await browser.storage.local.get([config.delay,AUDIO_KEY]);
 const audio=prefs[AUDIO_KEY]&&typeof prefs[AUDIO_KEY]==='object'?prefs[AUDIO_KEY]:{};
 const number=(v,min,max,def)=>Number.isFinite(+v)&&v!==undefined&&v!==null&&+v>=min&&+v<=max?+v:def;
 const delayText=n=>n+(n===1?' second':' seconds');
 $('hoverDelay').value=number(prefs[config.delay],1,10,3);$('delayValue').textContent=delayText(+$('hoverDelay').value);
 const vol=Number.isFinite(+audio.volume)&&audio.volume!==null?Math.round(Math.min(1,Math.max(0,+audio.volume))*100):100;$('volume').value=vol;$('volumePct').value=vol;
 $('startMuted').checked=audio.muted===true;
 const clampBoostPct=v=>Math.min(400,Math.max(100,Math.round(Number(v)||100)));
 const boostPct=Number.isFinite(+audio.boost)&&audio.boost!==null?clampBoostPct(+audio.boost*100):100;$('boost').value=boostPct;$('boostPct').value=boostPct;
 const store=async(k,v)=>{await browser.storage.local.set({[k]:v});say('Setting saved.');};
 $('hoverDelay').oninput=()=>{$('delayValue').textContent=delayText(+$('hoverDelay').value);};
 $('hoverDelay').onchange=()=>store(config.delay,Number($('hoverDelay').value));
 // RC441: default subtitle language for the HIB player (storage hibSubtitleLang; 'en' when never set)
 {const sl=await browser.storage.local.get('hibSubtitleLang');$('subLang').value=typeof sl.hibSubtitleLang==='string'?sl.hibSubtitleLang:'en';}
 $('subLang').onchange=async()=>{await browser.storage.local.set({hibSubtitleLang:$('subLang').value});say('Setting saved.');};
 // Default volume moves in 1% steps; the slider and the number box stay in step.
 const clampPct=v=>Math.min(100,Math.max(0,Math.round(Number(v)||0)));
 $('volume').oninput=()=>{$('volumePct').value=$('volume').value;};
 const saveAudio=async()=>{await browser.storage.local.set({[AUDIO_KEY]:{volume:clampPct($('volume').value)/100,muted:$('startMuted').checked,boost:clampBoostPct($('boost').value)/100}});say('Setting saved.');};
 $('volume').onchange=saveAudio;
 $('volumePct').oninput=()=>{if($('volumePct').value!=='')$('volume').value=clampPct($('volumePct').value);};
 $('volumePct').onchange=()=>{const v=clampPct($('volumePct').value);$('volumePct').value=v;$('volume').value=v;saveAudio();};
 // Default volume boost (100-400%, beyond what the native volume control can reach): Web Audio gain, applied by the player itself.
 $('boost').oninput=()=>{$('boostPct').value=$('boost').value;};
 $('boost').onchange=saveAudio;
 $('boostPct').oninput=()=>{if($('boostPct').value!=='')$('boost').value=clampBoostPct($('boostPct').value);};
 $('boostPct').onchange=()=>{const v=clampBoostPct($('boostPct').value);$('boostPct').value=v;$('boost').value=v;saveAudio();};
 $('startMuted').onchange=saveAudio;
 /* HIB 3.1.93: the badge in the corner of page videos (HIB logo + speaker / video / save arrow) can be switched off here; storage hibFormatBadgesOff (on unless switched off) */
 {const fb=await browser.storage.local.get('hibFormatBadgesOff');$('fmtBadges').checked=fb.hibFormatBadgesOff!==true;}
 $('fmtBadges').onchange=async()=>{await browser.storage.local.set({hibFormatBadgesOff:!$('fmtBadges').checked});say('HIB badge '+($('fmtBadges').checked?'on':'off')+'.');};

 /* ---------- Tools: its own page (Manage Sites, Report Issue, Save / Restore). Pick Card stays here: it needs the page you are on. ---------- */
 $('toolsBtn').onclick=()=>{location.href='tools.html'+(new URLSearchParams(location.search).get('site')?'?site='+encodeURIComponent(new URLSearchParams(location.search).get('site')):'');};
 $('picker').onclick=async()=>{
  const on=imageOn||state?.permanentVideo||state?.override;
  if(!on){say('HIB is not enabled on '+host+' yet — turn on the toggle above, then reload the page before using Pick Card.');return;}
  try{const r=await browser.tabs.sendMessage(tab.id,{type:'hib-rc186-start-picker'});if(!r?.ok)throw Error('Picker did not start');window.close();}
  catch(e){
   const msg=String(e&&e.message||e);
   if(/Receiving end does not exist/i.test(msg))say('Pick Card failed: HIB is not enabled on this page (no content script loaded). Turn HIB on for '+host+' above, then reload the page and try again.');
   else say('Pick Card failed: '+e);
  }
 };

 if(host)await sync();else{$('imageSite').disabled=true;$('videoSite').disabled=true;$('picker').disabled=true;$('siteToggle').disabled=true;$('siteText').textContent='Open a website to use HIB here.';}
})();
