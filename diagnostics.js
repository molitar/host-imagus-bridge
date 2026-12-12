"use strict";
/* Diagnostics page (moved out of the main toolbar window): stream capture switch, Diagnostics mode and the support-only tools. */
(async()=>{
 const $=id=>document.getElementById(id);
 const params=new URLSearchParams(location.search);
 const keep=params.get('site')?'?site='+encodeURIComponent(params.get('site')):'';
 /* HIB 3.1.61: when this page is open in a tab of its own (not in the toolbar panel) the "current tab" is this extension page itself, and the report came out empty ("Tab: moz-extension://..."). The report is then taken for the website tab used most recently. */
 const hibWebsiteTab=async()=>{
  let t=(await browser.tabs.query({active:true,currentWindow:true}))[0];
  if(t&&/^https?:/i.test(t.url||''))return t;
  const all=(await browser.tabs.query({})).filter(x=>/^https?:/i.test(x.url||'')).sort((a,b)=>(b.lastAccessed||0)-(a.lastAccessed||0));
  return all[0]||t;
 };
 const tab=await hibWebsiteTab();
 const say=m=>{$('status').textContent=m;};
 $('back').onclick=()=>{location.href='tools.html'+keep;};
 /* RC410: Diagnostics mode (storage key hibDiagMode, default off) enables the support-only buttons. The standard flow
  * never needs them. hib_rc410_embed.js reads the same key to enable the stand-alone diagnostics player page. */
 const diagStore=await browser.storage.local.get(['hibDiagMode','hibAutoDiagnostics']);
 const applyDiag=on=>{for(const id of ['rc360copy','rc360clear'])$(id).disabled=!on;$('autodiag').disabled=!on;};
 $('diagmode').checked=diagStore.hibDiagMode===true;   /* RC510: OFF by default */
 $('autodiag').checked=diagStore.hibAutoDiagnostics===true;applyDiag($('diagmode').checked);
 $('diagmode').onchange=async()=>{const on=$('diagmode').checked;await browser.storage.local.set({hibDiagMode:on});applyDiag(on);say('Diagnostics mode '+(on?'on':'off')+'.');};$('autodiag').onchange=async()=>{const on=$('autodiag').checked;try{await browser.storage.local.set({hibAutoDiagnostics:on});say('Automatic diagnostic window '+(on?'on':'off')+'.');}catch(e){$('autodiag').checked=!on;say('Monitor setting failed: '+String(e));}};
 /* HIB_UNIFIED_QUICK_COPY_PRIVACY_V1:
  * Sanitize quick-copy diagnostics without changing media behavior. */
 const hibSafeDiagnosticCopy=raw=>String(raw)
  .replace(/(https?:\/\/[^\s"'<>?#\\]+)[?#][^\s"'<>\\]*/g,'$1?[removed]')
  .replace(/moz-extension:\/\/[0-9a-f-]{36}/gi,'moz-extension://[id]')
  .replace(/\b(fy|token|access_token|auth_token|api_key|apikey|signature|sig|sessionid|password|authorization|cookie)\s*[:=]\s*["']?[^"',\s}\]]+/gi,'$1=[redacted]')
  .replace(/(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*[A-Z])(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*[a-z])(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*\d)(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd]){20,}/g,'[token]');
 $('rc360copy').onclick=async()=>{
   const r=await browser.runtime.sendMessage({type:'hib-rc360-get',tabId:tab?.id});
   const lines=['HIB RC361b BYTE-TRANSFER ACK DIAGNOSTICS','Tab: '+(tab?.url?new URL(tab.url).origin:'unknown'),'Page: '+String(tab?.url||'').slice(0,200)];if(!(r.records||[]).length)lines.push('(no diagnostic events recorded for this tab yet: turn Diagnostics mode on, reload the page, hover and right-click the video, then copy again)');
   for(const x of (r.records||[]))lines.push(x.time+' frame='+x.frameId+' '+x.event+' '+x.detail);
   await navigator.clipboard.writeText(hibSafeDiagnosticCopy(lines.join('\n')));
   say('Copied '+(r.records||[]).length+' diagnostic events.');
 };
 $('hevcLabTest').onclick=()=>{browser.tabs.create({url:browser.runtime.getURL('hevc_rc349_lab.html')}).catch(e=>say('Unable to open the HEVC decoder test: '+String(e)));};
 $('urlPlayTest').onclick=()=>{browser.tabs.create({url:browser.runtime.getURL('hib_url_test.html')}).catch(e=>say('Unable to open the URL playback test: '+String(e)));};
 $('rc360clear').onclick=async()=>{await browser.runtime.sendMessage({type:'hib-rc360-clear',tabId:tab?.id});say('Current tab diagnostics cleared.');};

})();
