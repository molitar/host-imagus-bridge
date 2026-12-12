"use strict";
/* Tools page: Manage Sites, Submit Request / Report Issue, Save / Restore Settings. (Pick Card stays on the toolbar: it needs the page you are on.) */
(async()=>{
 const $=id=>document.getElementById(id);
 /* HIB-V295-SIEVE-JSON-MANAGER: configuration import/export only; never execute imported scripts.
  * HIB-V303: per-sieve Edit added - a sieve's token (inside its 'res' text, e.g. the Sankaku
  * accessToken variant) expires and needs updating without re-exporting a whole new file. */
 const sieveKey='hibSieveDefinitionsV1';
 const sieveStatus=m=>{$('sieveStatus').textContent=m;};
 /* HIB394_SIEVE_FIELD_ALLOWLIST: checked against a real export of 847 current Imagus Reborn
  * sieves (C:\Renamers\SMH Merger\Imagus_2026.11.15.zip) - 'loop' (105 sieves), 'useimg' (63)
  * and 'dc' (16) are genuinely used and were missing here, so importing any of those sieves
  * was rejected outright; 'use' never appears in any real sieve (0 matches) and was likely a
  * typo for 'useimg' - left in place since keeping an unused field costs nothing, but it is
  * not what real sieves actually send. */
 const sieveAllowedFields=new Set(['link','url','res','note','img','to','use','useimg','ci','off','loop','dc']);
 const getSieves=async()=>{
   const data=await browser.storage.local.get(sieveKey);
   const rules=data[sieveKey];
   return rules&&typeof rules==='object'&&!Array.isArray(rules)?rules:{};
 };
 /* Shared by file-import and the per-sieve editor: validates a {name:rule,...} object,
  * returns the validated entries, throws with a human-readable reason otherwise. */
 const validateSieveEntries=(parsed,{maxEntries=200}={})=>{
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Expected a JSON object of named sieves.');
   const entries=Object.entries(parsed);
   if(!entries.length||entries.length>maxEntries)throw Error('Expected 1–'+maxEntries+' sieve definitions.');
   const result=Object.create(null);
   for(const [name,rule] of entries){
     if(!name||name.length>160||name==='__proto__'||name==='constructor'||name==='prototype')throw Error('Invalid sieve name.');
     if(!rule||typeof rule!=='object'||Array.isArray(rule)||typeof rule.link!=='string'||!rule.link.trim()||rule.link.length>4000)throw Error('Invalid link expression in '+name);
     new RegExp(rule.link);
     for(const [key,value] of Object.entries(rule)){
       if(!sieveAllowedFields.has(key))throw Error('Unsupported sieve field '+key+' in '+name);
       if(typeof value!=='string'&&typeof value!=='number'&&typeof value!=='boolean')throw Error('Invalid sieve value in '+name);
     }
     result[name]=rule;
   }
   return result;
 };
 /* A sieve is only ever actively RESOLVED if hib_sieve_compat.js ships a native resolver for its
  * exact shape (today: Sankaku/Idolcomplex, recognized the same way card_still_popup.js does - by
  * what the sieve's own 'link' regex captures on a canary URL, not by a name or hostname check
  * here). Anything else is stored and matched, but not yet resolved - see [[hib-sieve-system]]. */
 const sieveNativelyResolved=rule=>{
   try{
     const re=new RegExp(rule.link);
     for(const host of ['sankakucomplex.com/posts/x','chan.sankakucomplex.com/posts/x','idolcomplex.com/posts/x']){
       const m=re.exec(host);
       if(m&&/^(?:(?:chan\.)?sankaku|idol)$/i.test(m[1]||''))return true;
     }
   }catch(_){}
   return false;
 };
 const renderSieves=async()=>{
   const rules=await getSieves();
   const names=Object.keys(rules).sort();
   const parent=$('sieveList'); parent.replaceChildren();
   if(!names.length){parent.textContent='No imported sieve rules.';return;}
   for(const name of names){
     const line=document.createElement('div');
     line.style.cssText='display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:4px 0;border-top:1px solid #e5e7eb';
     const label=document.createElement('span');label.style.cssText='flex:1;overflow-wrap:anywhere';
     label.textContent=name+' · stored, '+(sieveNativelyResolved(rules[name])?'resolved natively':'matched only - no native resolver yet');
     const edit=document.createElement('button');
     edit.type='button';edit.textContent='Edit';
     edit.title='Edit this sieve\'s JSON directly (e.g. to paste in a refreshed token)';
     edit.style.cssText='padding:3px 6px;cursor:pointer';
     const remove=document.createElement('button');
     remove.type='button';remove.textContent='Remove';
     remove.title='Remove only this imported sieve definition';
     remove.style.cssText='padding:3px 6px;cursor:pointer';
     remove.onclick=async()=>{
       if(!confirm('Remove imported sieve '+name+'? This does not remove Managed Sites or site rules.'))return;
       const current=await getSieves();delete current[name];
       await browser.storage.local.set({[sieveKey]:current});
       await renderSieves();sieveStatus('Removed '+name+'. Existing resolvers unchanged.');
     };
     edit.onclick=()=>{
       if(line.querySelector('textarea'))return;   // already open
       const box=document.createElement('div');box.style.cssText='flex-basis:100%;margin-top:6px';
       const area=document.createElement('textarea');
       area.value=JSON.stringify({[name]:rules[name]},null,2);
       area.style.cssText='width:100%;min-height:160px;font:11px monospace;box-sizing:border-box';
       const save=document.createElement('button');save.type='button';save.textContent='Save';save.style.cssText='padding:3px 6px;cursor:pointer;margin-top:4px';
       const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel';cancel.style.cssText='padding:3px 6px;cursor:pointer;margin-top:4px;margin-left:4px';
       save.onclick=async()=>{
         try{
           const parsed=JSON.parse(area.value);
           const validated=validateSieveEntries(parsed,{maxEntries:1});
           const current=await getSieves();
           delete current[name];   // a rename in the edited JSON drops the old key
           Object.assign(current,validated);
           if(Object.keys(current).length>200)throw Error('Total rule limit exceeded.');
           await browser.storage.local.set({[sieveKey]:current});
           await renderSieves();
           sieveStatus('Saved '+Object.keys(validated).join(', ')+'.');
         }catch(error){sieveStatus('Edit failed: '+String(error.message||error)+'. No sieve rules changed.');}
       };
       cancel.onclick=()=>box.remove();
       box.append(area,document.createElement('br'),save,cancel);line.append(box);
     };
     line.append(label,edit,remove);parent.append(line);
   }
 };
 $('sieveOpenTab').onclick=e=>{e.preventDefault();browser.tabs.create({url:browser.runtime.getURL('tools.html')});};
 /* HIB394_SIEVE_IMPORT_POPUP_REDIRECT: a toolbar popup is not a tracked tab, so
  * browser.tabs.getCurrent() resolves to undefined there (and only there - a real
  * tab always resolves). Several browsers close an extension's popup the instant
  * its native file-picker dialog opens, silently dropping the click with nothing
  * for the user to see - the inline hint above this button already explained the
  * workaround, but required noticing and clicking a separate link first. Detect
  * the popup case here and do the tab-open + re-import automatically instead. */
 $('sieveImport').onclick=async()=>{
   let inTab=true;
   try{inTab=!!(await browser.tabs.getCurrent());}catch(_){inTab=false;}
   if(!inTab){
    sieveStatus('Opening this page in its own tab - the file picker cannot reliably open from a popup.');
    await browser.tabs.create({url:browser.runtime.getURL('tools.html')+'#sieveAutoImport'});
    return;
   }
   $('sieveFile').value='';$('sieveFile').click();
 };
 if(location.hash==='#sieveAutoImport'){
  history.replaceState(null,'',location.pathname+location.search);
  $('sievePanel').hidden=false;
  setTimeout(()=>{$('sieveFile').value='';$('sieveFile').click();},50);
 }
 $('sieveFile').onchange=async()=>{
   const file=$('sieveFile').files?.[0];if(!file)return;
   if(file.size>1024*1024){sieveStatus('File exceeds 1 MiB limit.');return;}
   try{
     const parsed=JSON.parse(await file.text());
     const imported=validateSieveEntries(parsed);
     const current=await getSieves();
     const merged={...current,...imported};
     if(Object.keys(merged).length>200)throw Error('Total rule limit exceeded.');
     await browser.storage.local.set({[sieveKey]:merged});
     await renderSieves();
     sieveStatus('Imported '+Object.keys(imported).length+' sieve(s) from '+file.name+'. Definitions saved; Sankaku/Idolcomplex sieves are resolved natively, others are matched only.');
   }catch(error){sieveStatus('Import failed: '+String(error.message||error)+'. No sieve rules changed.');}
 };
 $('sieveExport').onclick=async()=>{
   const rules=await getSieves();
   if(!Object.keys(rules).length){sieveStatus('No sieves to export.');return;}
   const blob=new Blob([JSON.stringify(rules,null,2)+'\n'],{type:'application/json'});
   const url=URL.createObjectURL(blob);
   const a=document.createElement('a');a.href=url;a.download='HIB_Imagus_Sieve_Rules.json';
   document.body.append(a);a.click();a.remove();
   setTimeout(()=>URL.revokeObjectURL(url),10000);
   sieveStatus('Exported '+Object.keys(rules).length+' sieve definition(s).');
 };
 renderSieves().catch(e=>sieveStatus('Sieve list unavailable: '+String(e)));
 const params=new URLSearchParams(location.search);
 const keep=params.get('site')?'?site='+encodeURIComponent(params.get('site')):'';
 const say=m=>{$('status').textContent=m;};
 $('back').onclick=()=>{location.href='activation_popup.html'+keep;};
 $('manage').onclick=()=>{location.href='manage_sites.html'+keep;};
 /* Developer section (hidden): 5 clicks on the "Tools" title within 2.5 s show / hide it. It holds Diagnostics mode (hibDiagMode, OFF by default) and the way to the Diagnostics tools. */
 const devStore=await browser.storage.local.get(['hibDevUnlocked','hibDiagMode']);
 $('diagBtn').hidden=devStore.hibDevUnlocked!==true;
 /* 3.0.1: Diagnostics mode only exists while the Developer section is shown. Hidden = off (also repairs a value left on by an earlier hide). */
 if(devStore.hibDevUnlocked!==true&&devStore.hibDiagMode===true){devStore.hibDiagMode=false;await browser.storage.local.set({hibDiagMode:false});}
 $('devDiag').checked=devStore.hibDiagMode===true;
 $('devDiag').onchange=async()=>{await browser.storage.local.set({hibDiagMode:$('devDiag').checked});say('Diagnostics mode '+($('devDiag').checked?'on':'off')+'. Reload open pages to apply.');};

 $('diagBtn').onclick=()=>{$('diagPanel').hidden=!$('diagPanel').hidden;};
 /* HIB 3.1.371: the Diagnostics page tools live here now (moved from diagnostics.html). */
 {
  const hibWebsiteTab=async()=>{
   let tb=(await browser.tabs.query({active:true,currentWindow:true}))[0];
   if(tb&&/^https?:/i.test(tb.url||''))return tb;
   const all=(await browser.tabs.query({})).filter(x=>/^https?:/i.test(x.url||'')).sort((x,y)=>(y.lastAccessed||0)-(x.lastAccessed||0));
   return all[0]||tb;
  };
  const dtab=await hibWebsiteTab();
  const dstore=await browser.storage.local.get(['hibDiagMode','hibAutoDiagnostics']);
  const applyDiag=on=>{for(const id of ['rc360copy','rc360clear','autodiag'])$(id).disabled=!on;};
  $('autodiag').checked=dstore.hibAutoDiagnostics===true;applyDiag($('devDiag').checked);
  $('devDiag').addEventListener('change',()=>applyDiag($('devDiag').checked));
  $('autodiag').onchange=async()=>{await browser.storage.local.set({hibAutoDiagnostics:$('autodiag').checked});say('Automatic diagnostic window '+($('autodiag').checked?'on':'off')+'.');};
  /* HIB_UNIFIED_QUICK_COPY_PRIVACY_V1:
   * Sanitize quick-copy diagnostics without changing media behavior. */
  const hibSafeDiagnosticCopy=raw=>String(raw)
   .replace(/(https?:\/\/[^\s"'<>?#\\]+)[?#][^\s"'<>\\]*/g,'$1?[removed]')
   .replace(/moz-extension:\/\/[0-9a-f-]{36}/gi,'moz-extension://[id]')
   .replace(/\b(fy|token|access_token|auth_token|api_key|apikey|signature|sig|sessionid|password|authorization|cookie)\s*[:=]\s*["']?[^"',\s}\]]+/gi,'$1=[redacted]')
   .replace(/(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*[A-Z])(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*[a-z])(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*\d)(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd]){20,}/g,'[token]');
  $('rc360copy').onclick=async()=>{
   const r=await browser.runtime.sendMessage({type:'hib-rc360-get',tabId:dtab?.id});
   const lines=['HIB BYTE-TRANSFER ACK DIAGNOSTICS','Tab: '+(dtab?.url?new URL(dtab.url).origin:'unknown'),'Page: '+String(dtab?.url||'').slice(0,200)];
   if(!(r.records||[]).length)lines.push('(no diagnostic events recorded for this tab yet: turn Diagnostics mode on, reload the page and try again)');
   for(const x of (r.records||[]))lines.push(x.time+' frame='+x.frameId+' '+x.event+' '+x.detail);
   await navigator.clipboard.writeText(hibSafeDiagnosticCopy(lines.join('\n')));say('Copied '+(r.records||[]).length+' diagnostic events.');
  };
  $('rc360clear').onclick=async()=>{await browser.runtime.sendMessage({type:'hib-rc360-clear',tabId:dtab?.id});say('Current tab diagnostics cleared.');};
  $('hevcLabTest').onclick=()=>{browser.tabs.create({url:browser.runtime.getURL('hevc_rc349_lab.html')}).catch(e=>say('Unable to open the HEVC decoder test: '+String(e)));};
  $('urlPlayTest').onclick=()=>{browser.tabs.create({url:browser.runtime.getURL('hib_url_test.html')}).catch(e=>say('Unable to open the URL playback test: '+String(e)));};
 }
 /* Two ways to show / hide the Developer section: click the "Tools" title 5 times within 2.5 s, or press Alt+Shift+D while this page is open. */
 const toggleDev=async()=>{
  const show=$('diagBtn').hidden;
  await browser.storage.local.set({hibDevUnlocked:show});$('diagBtn').hidden=!show;if(!show){$('diagPanel').hidden=true;await browser.storage.local.set({hibDiagMode:false});$('devDiag').checked=false;}
  say(show?'Developer section shown.':'Developer section hidden.');
 };
 {let taps=0,tapTimer=null;
  document.querySelector('.top h1').addEventListener('click',()=>{
   taps++;clearTimeout(tapTimer);tapTimer=setTimeout(()=>{taps=0;},2500);
   if(taps<5)return;
   taps=0;void toggleDev();
  });}
 document.addEventListener('keydown',e=>{if(e.altKey&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&(e.code==='KeyD'||String(e.key).toLowerCase()==='d')){e.preventDefault();void toggleDev();}});
 /* GitHub issue forms (repo molitar/host-imagus-bridge). The add-on only OPENS the form: GitHub cannot take a file through the address, so the report is saved as a
  * .txt file in the Downloads folder and the form asks the user to drag it into the box (an attachment keeps the long log out of the issue text). The user then presses Submit.
  * Titles start with a tag so reports that came through HIB, and carry a diagnostic file, are easy to spot. */
 const HIB_ISSUES_URL='https://github.com/molitar/host-imagus-bridge/issues/new';
 let lastReportVideoHost='',lastReportHost='',lastReportVersion='',lastReportPage='',lastReportFile='',lastReportOnClipboard=false;
 const openIssue=kind=>{
  const bug=kind==='bug',feature=kind==='feature';
  const title=feature?'[Feature Request] ':(bug?'[Auto Bug Report] ':'[Auto Site Request] ')+(lastReportHost||'site')+(lastReportVideoHost?' (video from '+lastReportVideoHost+')':'');
  const NL=String.fromCharCode(10),FENCE=String.fromCharCode(96).repeat(3);
  const attach=lastReportFile
   ?['**Diagnostic log:** drag the file **'+lastReportFile+'** (saved in your Downloads folder) into this box to attach it.','']
   :['**Diagnostic report** (it is on your clipboard; paste with Ctrl+V):','',FENCE,'',FENCE,''];
  const body=feature
   ?['**What would you like HIB to do?**','','','**Why would it help?**','','','Add-on version: '+browser.runtime.getManifest().version,''].join(NL)
   :[bug?'**What went wrong?**':'**Which site, and what should HIB do there (video, images, both)?**','','',bug?'**What did you expect?**':'','','',
   'Add-on version: '+lastReportVersion,'Page: '+lastReportPage,lastReportVideoHost?'Video site: '+lastReportVideoHost:'',''].concat(attach).join(NL);
  const url=HIB_ISSUES_URL+'?title='+encodeURIComponent(title)+'&body='+encodeURIComponent(body)+'&labels='+encodeURIComponent(bug?'bug':feature?'enhancement':'site request');
  browser.tabs.create({url});
 };
 /* ===== START Capture Diagnostics =====
  * One plain-text report of the page you are on, copied to the clipboard, for bug reports and "please support this site" requests. It holds:
  *   1 add-on + browser versions, time, page address / title
  *   2 HIB settings for this site (video enabled, media mode, image site, scan host)
  *   3 what the page contains: links to other hosts (with HIB's own resolve state), cards found by the card detector, video elements, iframes
  *   4 HIB trace events, stream-capture records, and the add-on's recent log lines
  * No cookies, passwords or page text beyond short link labels are included. Each part is guarded: a failing part writes its error and the rest still run. */
 /* One line per entry: a trace of 150 events as pretty JSON is 1800 lines, as one-liners it is 150. */
 const hhmmss=ms=>{try{return new Date(ms).toISOString().slice(11,23);}catch(e){return '';}};
 const oneLine=v=>{try{return JSON.stringify(v);}catch(e){return String(v);}};
 const diagPart=async(out,title,fn)=>{
  out.push('','===== '+title+' =====');
  try{const v=await fn();out.push(typeof v==='string'?v:JSON.stringify(v,null,1));}
  catch(e){out.push('(unavailable: '+String(e&&e.message||e)+')');}
 };
 const PAGE_PROBE='(function(){try{'+
  'var hosts={},links=[],ex=location.hostname;'+
  'var as=[].slice.call(document.querySelectorAll("a[href]"));'+
  'as.forEach(function(a){var h="";try{h=new URL(a.href).hostname}catch(e){}if(!/^https?:/.test(a.protocol)||!h||h===ex)return;hosts[h]=(hosts[h]||0)+1;'+
  'if(links.length>=60)return;var d={};for(var k in a.dataset)if(/^(hib|tih)/i.test(k))d[k]=String(a.dataset[k]).slice(0,160);'+
  'var im=a.querySelector("img");links.push({href:a.href.slice(0,220),text:(a.textContent||"").trim().slice(0,40),img:im?(im.currentSrc||im.src||"").slice(0,200):"",imgSize:im?[im.naturalWidth,im.naturalHeight,Math.round(im.getBoundingClientRect().width),Math.round(im.getBoundingClientRect().height)]:null,hib:d,nextTag:a.nextElementSibling&&a.nextElementSibling.dataset&&a.nextElementSibling.dataset.hibSiteDownTag?a.nextElementSibling.textContent:""});});'+
  'var vids=[].slice.call(document.querySelectorAll("video")).slice(0,12).map(function(v){var r=v.getBoundingClientRect();return {src:(v.currentSrc||v.src||"").slice(0,200),ready:v.readyState,paused:v.paused,err:v.error?v.error.code:0,size:[Math.round(r.width),Math.round(r.height)],natural:[v.videoWidth,v.videoHeight],dur:isFinite(v.duration)?Math.round(v.duration):null,mse:/^blob:/.test(v.currentSrc||v.src||"")};});'+
  'var ifr=[].slice.call(document.querySelectorAll("iframe")).slice(0,15).map(function(f){var r=f.getBoundingClientRect();return {src:(f.src||"").slice(0,200),size:[Math.round(r.width),Math.round(r.height)]};});'+
  'return JSON.stringify({url:location.href,title:document.title.slice(0,160),ready:document.readyState,lang:document.documentElement.lang,viewport:[innerWidth,innerHeight],'+
  'counts:{links:as.length,externalLinks:Object.keys(hosts).reduce(function(n,k){return n+hosts[k]},0),images:document.images.length,videos:document.querySelectorAll("video").length,iframes:document.querySelectorAll("iframe").length},'+
  'externalHosts:hosts,hibMarkers:{style:!!document.getElementById("hib-v208-style"),spinners:document.querySelectorAll("[data-hib-key]").length,resolvedLinks:document.querySelectorAll("a[data-hib-v2-chain-ready=\\"1\\"],a[data-hib-v2-ready=\\"1\\"],a[data-tih-full-image]").length,siteDownTags:document.querySelectorAll("[data-hib-site-down-tag]").length},'+
  'links:links,videos:vids,iframes:ifr});}catch(e){return JSON.stringify({error:String(e)});}})()';
 /* Report Issue / Request Site capture the report, copy it, then open their GitHub issue form (kind = 'bug' | 'site'). Request Feature needs no report. */
 const captureAndOpen=async kind=>{
  const out=[];let counts={};
  try{
   /* The toolbar popup reports the tab you are on. "?reportUrl=<address prefix>" (used only by developer test scripts) reports the first tab whose address starts with it. */
   const forced=params.get('reportUrl');
   const tab=forced?(await browser.tabs.query({})).find(t=>String(t.url).startsWith(forced)):(await (async()=>{let a=(await browser.tabs.query({active:true,currentWindow:true}))[0];if(a&&/^https?:/i.test(a.url||''))return a;const all=(await browser.tabs.query({})).filter(x=>/^https?:/i.test(x.url||'')).sort((x,y)=>(y.lastAccessed||0)-(x.lastAccessed||0));return all[0]||a;})());
   if(!tab)throw Error('No page tab to report on');
   const man=browser.runtime.getManifest();
   let host='';try{host=new URL(tab.url).hostname;}catch(e){}
   out.push('HIB DIAGNOSTIC REPORT','Add-on: '+man.name+' '+man.version,'Browser: '+navigator.userAgent,'Captured: '+new Date().toISOString(),'Page: '+(tab&&tab.url||'unknown'),'Host: '+host);
   /* Where the video really comes from. The page you are on is often not the video's site (animeid page -> nhplayer.com page -> media file on another host), so the
    * report names all three: the card's video page (from the current card trace), the media file / player engine of the last discovery. */
   const video={page:'',media:'',engine:''};
   const hostOf=u=>{try{return new URL(u).hostname;}catch(e){return '';}};
   let discoveryNote='';
   try{
    const tr0=await browser.runtime.sendMessage({type:'hib-rc360-get',tabId:tab.id});
    const keys=((tr0&&tr0.trace386)||[]).map(x=>x&&x.d&&x.d.key).filter(k=>/^url:https?:/.test(k||''));
    if(keys.length)video.page=String(keys[keys.length-1]).slice(4);
    const st0=await browser.storage.local.get('hibRc75LastDiscovery');const d0=st0.hibRc75LastDiscovery;
    if(d0){
     /* 3.1.162: hibRc75LastDiscovery is a single GLOBAL slot, not per-page - a stale entry from an earlier, unrelated site (e.g. a different video opened
      * hours ago) used to be shown here as if it belonged to the page being reported, which is actively misleading in a bug report. Only trust it when it
      * is both recent and for a host this report actually involves (the page itself, or the video page HIB found on it); otherwise call it out as stale. */
     const ageMin=Number.isFinite(d0.at)?Math.round((Date.now()-d0.at)/60000):null;
     const discHost=hostOf(d0.pageHref||'');
     const relevant=!!discHost&&(discHost===host||discHost===hostOf(video.page));
     const stale=ageMin===null||ageMin>10;
     if(relevant&&!stale){
      video.media=String(d0.url||d0.candidateUrl||'');video.engine=[d0.mediaFormat,d0.rc150DetectedEngine].filter(Boolean).join(' / ');
      discoveryNote='   (captured '+ageMin+' min ago on this page)';
     }else{
      discoveryNote=ageMin===null?' (age unknown, pre-3.1.162 data)':' ('+ageMin+' min ago'+(discHost?' on '+discHost:'')+')';
     }
    }
   }catch(e){}
   out.push('Video page: '+(video.page||'(none seen on this page)')+(hostOf(video.page)&&hostOf(video.page)!==host?'   [different site from the page you are on]':''),
    'Video file: '+(video.media||'(none for this page'+(discoveryNote?' - last HIB discovery was elsewhere/stale'+discoveryNote:'')+')')+(video.engine?'   engine: '+video.engine:'')+(video.media?discoveryNote:''));
   lastReportVideoHost=hostOf(video.page)&&hostOf(video.page)!==host?hostOf(video.page):'';

   await diagPart(out,'HIB SETTINGS FOR THIS SITE',async()=>{
    const st=await browser.storage.local.get(['enabledSites','siteMediaModes','hibImageSiteHosts','hibRc139ScanVideoHosts','hibDiagMode','hibRC360CaptureEnabled','hibVideoPreferredSource','hibV210VideoDisplaySize','hibV210GalleryDisplaySize','hibHoverVideoDelaySeconds']);
    const pick=o=>o&&typeof o==='object'?(Array.isArray(o)?o.filter(x=>String(x).includes(host)):Object.fromEntries(Object.entries(o).filter(([k])=>k===host||k==='www.'+host||('www.'+k)===host))):o;
    return {videoEnabled:pick(st.enabledSites),mediaMode:pick(st.siteMediaModes),imageSite:pick(st.hibImageSiteHosts),scanVideoHost:pick(st.hibRc139ScanVideoHosts),diagnosticsMode:st.hibDiagMode,captureStreams:st.hibRC360CaptureEnabled===true,preferredSource:st.hibVideoPreferredSource,videoSize:st.hibV210VideoDisplaySize,gallerySize:st.hibV210GalleryDisplaySize,
      hoverDelaySeconds:Number.isInteger(Number(st.hibHoverVideoDelaySeconds))&&
       Number(st.hibHoverVideoDelaySeconds)>=1&&
       Number(st.hibHoverVideoDelaySeconds)<=10
        ?Number(st.hibHoverVideoDelaySeconds):3};
   });
   /* 3.1.161: site-gated injection (LOST-FEATURES item 5) means the video/card scripts are not on a page at all unless its host is enabled - this
    * answers "is HIB even loaded here", the first question for "it does nothing on this site". */
   await diagPart(out,'SITE-GATED SCRIPT INJECTION (is HIB even loaded on this page)',async()=>{
    const r=await browser.runtime.sendMessage({type:'hib-rc161-injection-state',host}).catch(()=>null);
    if(!r)return '(hib_site_injection.js did not answer)';
    return {registered:r.registered,filesInjected:r.files,activation:r.activation};
   });
   let pageLinksRaw=[];
   await diagPart(out,'PAGE CONTENT (links to other hosts with HIB state, videos, iframes)',async()=>{
    const r=await browser.tabs.executeScript(tab.id,{code:PAGE_PROBE});
    const o=JSON.parse(r&&r[0]||'{}');counts={links:(o.links||[]).length,videos:(o.videos||[]).length,iframes:(o.iframes||[]).length};pageLinksRaw=o.links||[];o.links=(o.links||[]).map(l=>l.href+' | "'+l.text+'"'+(l.img?' | img '+l.img+' '+oneLine(l.imgSize):'')+(l.hib&&Object.keys(l.hib).length?' | '+oneLine(l.hib):'')+(l.nextTag?' | tag: '+l.nextTag:''));o.videos=(o.videos||[]).map(oneLine);o.iframes=(o.iframes||[]).map(f=>f.src+' '+oneLine(f.size));return o;
   });
   /* 3.1.162: a report on an image-wrapper site (e.g. sukebei.nyaa.si -> imagetwist.com) previously had NO dedicated section at all - only the video/card
    * sections above, which are empty and irrelevant on a page that has no video and no HIB cards. This answers "is HIB even set up for the image side
    * here" and summarizes what the wrapper-link resolver has done with the links PAGE CONTENT already found. */
   await diagPart(out,'IMAGE WRAPPER STATE (imgpv/ouo/imagetwist/xxpics/DLsite-style wrapper links)',async()=>{
    const inj=await browser.runtime.sendMessage({type:'hib-rc162-image-injection-state',host}).catch(()=>null);
    const wrapperLinks=pageLinksRaw.filter(l=>l.hib&&Object.keys(l.hib).length);
    const resolved=wrapperLinks.filter(l=>Object.keys(l.hib).some(k=>/ready$/i.test(k)));
    const siteDown=pageLinksRaw.filter(l=>l.nextTag);
    return {
     imageSiteRegistered:inj?inj.imageSite:'(hib_img_background.js did not answer)',
     wrapperLinksFound:wrapperLinks.length,
     resolved:resolved.length,
     siteDownTagged:siteDown.length,
     sample:wrapperLinks.slice(0,8).map(l=>l.href+' | '+oneLine(l.hib))
    };
   });
   await diagPart(out,'CARDS FOUND BY THE CARD DETECTOR',async()=>{
    const info=await browser.tabs.sendMessage(tab.id,{type:'hib-rc160-capture-info'});
    const cards=(info&&info.cards||[]).slice(0,12).map(c=>c.index+' '+c.type+' | "'+String(c.title||'').slice(0,60)+'" | '+String(c.url||'').slice(0,160)+' | '+c.section+' | '+oneLine(c.rect));
    counts.cards=(info&&info.cards||[]).length;return {total:counts.cards,document:info&&info.document,first12:cards,imageQualityTraces:(info&&info.imageQualityTraces||[]).slice(-12)};
   });
   /* The same data the developer diagnostic window shows: the site's activation state, whether HIB's page script is alive, and the page's own event log (what HIB
    * detected, marked, selected and opened on this page, in order). */
   await diagPart(out,'WHAT HAPPENED ON THIS PAGE (activation state + page event log)',async()=>{
    const h2=host.replace(/^www\./,'').toLowerCase();
    let gate=null,gateErr='',probe=null,probeErr='',cards=null,cardErr='';
    try{const g=await browser.runtime.sendMessage({type:'hib-rc153-read-activation',host:h2});gate=g&&{registered:g.registered,permanentVideo:g.permanentVideo,override:g.override,effectiveVideoEnabled:g.effectiveVideoEnabled,activationSource:g.activationSource};}catch(e){gateErr=String(e&&e.message||e);}
    try{probe=await browser.tabs.sendMessage(tab.id,{type:'hib-rc153-activation-ping'});}catch(e){probeErr=String(e&&e.message||e);}
    try{cards=await browser.tabs.sendMessage(tab.id,{type:'hib-rc155-card-snapshot'});}catch(e){cardErr=String(e&&e.message||e);}
    const events=(cards&&cards.events||[]);counts.pageEvents=events.length;
    return {activation:gate,activationError:gateErr||undefined,pageScript:probe,pageScriptError:probeErr||undefined,cardDetectorError:cardErr||undefined,
     cardCounts:cards&&cards.counts,totalCards:cards&&cards.total,postFix:cards&&cards.postFix,lastSelected:cards&&cards.lastSelected,lastSiteReset:cards&&cards.lastSiteReset,
     events:events.slice(-200).map(x=>String(x.at||'').slice(11,23)+' '+x.event+' '+oneLine(x.data))};
   });
   /* The player's own trace. If the HIB player is open on this page it is asked for its live trace (nothing is saved or downloaded); otherwise the trace the player
    * saved when it last failed (or was asked for one) is shown, with its age. */
   await diagPart(out,'HIB PLAYER TRACE',async()=>{
    let live=null;
    try{live=await Promise.race([browser.tabs.sendMessage(tab.id,{type:'hib-report-player-trace'},{frameId:0}),new Promise(res=>setTimeout(()=>res(null),3500))]);}catch(e){live=null;}
    if(live&&live.history){counts.playerTrace=live.history.length;return {source:'LIVE: the HIB player is open on this page',session:live.session,capturedAt:live.capturedAt,engine:live.engine,started:live.started,history:live.history.slice(-150).map(h=>h.seq+' +'+h.elapsedMs+'ms '+h.type+' '+oneLine(h.data))};}
    const v=await browser.storage.local.get('hibRc90LastPlayerTrace');const t=v&&v.hibRc90LastPlayerTrace;
    if(!t)return '(the HIB player is not open and no earlier trace was saved: it saves one only when it fails)';
    counts.playerTrace=(t.history||[]).length;
    return {source:'SAVED: the player is not open on this page; this is its last saved trace',session:t.session,reason:t.reason,capturedAt:t.capturedAt,savedMinutesBeforeThisReport:(()=>{const ms=Date.now()-Date.parse(t.capturedAt);return Number.isFinite(ms)?Math.round(ms/60000):null;})(),note:'Saved by the player at the moment it failed (or was asked for a trace); later events are not in it. If the number above is large, this is an EARLIER playback, not the current one.',history:(t.history||[]).slice(-120).map(h=>h.seq+' +'+h.elapsedMs+'ms '+h.type+' '+oneLine(h.data))};
   });
   /* The subtitle tracks the player is offered for this video: kind, label, the language HIB detected, script, and the (query-free) address. This is what a "wrong subtitle
    * language" report needs. The lookup is the same one the player makes, with a 12 s limit; the subtitle text itself is NOT included. */
   await diagPart(out,'SUBTITLE TRACKS (what the player is offered for this video)',async()=>{
    if(!video.media)return '(no video source seen on this page)';
    const r=await Promise.race([browser.runtime.sendMessage({type:'hib-rc332-get-subs',url:video.media,page:video.page||tab.url}),new Promise(res=>setTimeout(()=>res({timeout:true}),12000))]);
    if(r&&r.timeout)return '(the subtitle lookup took longer than 12 s)';
    const list=(r&&r.tracks)||[];counts.subtitleTracks=list.length;
    return {tracks:list.map(t=>({kind:t.kind||t.format,label:t.label,detectedLanguage:t.lang,latinScript:t.latin,url:t.url}))};
   });
   await diagPart(out,'PAGE QUALITY-MENU PROBE (why a resolution list did or did not appear)',async()=>{
    if(!video.page&&!video.media)return '(no video page seen on this page)';
    const r=await browser.runtime.sendMessage({type:'hib-rc161-quality-probe-state',page:video.page||tab.url}).catch(()=>null);
    if(!r||!r.ok)return '(background did not answer)';
    return {probeState:r.state,qualitiesFound:r.found};
   });
   /* UNIFIED MEDIA DIAGNOSTIC TIMELINE
    * Diagnostic-only summary; media detection and playback stay untouched. */
   await diagPart(out,'UNIFIED MEDIA DIAGNOSTICS (VIDEO / IMAGE / GALLERY)',async()=>{
    const result=await browser.runtime.sendMessage({
     type:'hib-rc360-get',tabId:tab.id
    });
    const records=result&&result.records||[];
    const relevant=records.filter(x=>
     /^RC386_|^RC411_|^RC268|^RC279|^RC280|^RC285|^RC297|^RC346|^HIB_/.test(String(x.event||''))
    );
    const kind=event=>
     /^RC386_IMG_GALLERY_/.test(event)?'GALLERY':
     /^RC386_IMG_/.test(event)?'IMAGE':
     /^RC386_VIDEO_|^RC386_TAG_|^RC386_OPEN_|^RC268|^RC279|^RC280|^RC285|^RC297|^RC346/.test(event)?'VIDEO':
     /^RC411_/.test(event)?'PLAYER_POINTER':'GENERAL';
    const countsByType={VIDEO:0,IMAGE:0,GALLERY:0,PLAYER_POINTER:0,GENERAL:0};
    for(const x of relevant)countsByType[kind(String(x.event||''))]++;
    counts.unifiedMediaEvents=relevant.length;
    return {
     schema:'hib-unified-media-diagnostics-v1',
     eventsInTab:relevant.length,
     countsByType,
     timeline:relevant.slice(-150).map(x=>({
      time:x.time,
      frame:x.frameId,
      media:kind(String(x.event||'')),
      event:x.event,
      detail:x.detail
     })),
     note:'A missing event does not establish success or failure.'
    };
   });
   await diagPart(out,'CURRENT CARD TRACE (video marks / open steps, image resolve + gallery steps) + STREAM RECORDS',async()=>{
    const r=await browser.runtime.sendMessage({type:'hib-rc360-get',tabId:tab.id});
    counts.records=(r&&r.records||[]).length;
    return {trace:(r&&r.trace386||[]).slice(-150).map(x=>hhmmss(x.t)+' '+x.e+' '+oneLine(x.d)),records:(()=>{let hook=false;return (r&&r.records||[]).filter(x=>{const ev=String(x.event);if(/^RC386_/.test(ev)||ev==='RC411_MOVE')return false;if(ev==='HOOK_INSTALLED'){if(hook)return false;hook=true;}return true;}).slice(-80).map(x=>x.time+' frame='+x.frameId+' '+x.event+' '+x.detail);})(),observers:(r&&r.observerStates||[]).slice(0,10)};
   });
   await diagPart(out,'ADD-ON LOG (most recent lines)',async()=>{
    const r=await browser.runtime.sendMessage({type:'hib-diag-get-log'});
    /* PRIVACY: the log names every site the user has registered or enabled, which says what they use HIB on. Those list lines are dropped. The other lines
     * name only hosts involved in the page being reported (page, player, media host); they are kept because a site request needs them. */
    const lines=(r&&r.lines||[])
     .filter(l=>!/\[HIB [^\]]*sites\]|image sites:|enabled source sites/i.test(l));
    counts.log=lines.length;return lines.join(String.fromCharCode(10))||'(empty)';
   });
   let text=out.join(String.fromCharCode(10));
   /* PRIVACY: the report may be pasted into a public issue. Every address loses its query string and fragment (signed video links carry access tokens there);
    * host and path stay because compatibility work needs them. Cookies, passwords, logins and form values are never collected in the first place. */
   text=text.replace(/(https?:\/\/[^\s"'<>?#\\]+)[?#][^\s"'<>\\]*/g,'$1?[removed]');
   /* Access tokens that are not part of an address (e.g. 'fy=1793435904-<signature>' or a long mixed-case id): masked as [token]. */
   /* Access tokens that are not part of an address, masked as [token]: 'fy=<expiry>-<signature>', a long mixed-case run (percent-encoded + / = signs count as part of it, %20 does not),
    * a 'src' value that is not an address, and the per-profile id inside moz-extension:// addresses. */
   text=text.replace(/\bfy=[^"&\s,}\\]+/g,'fy=[token]').replace(/(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*[A-Z])(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*[a-z])(?=(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd])*\d)(?:[A-Za-z0-9_]|%2[FBfb]|%3[Dd]){20,}/g,'[token]').replace(/"src":\s*"(?![a-z-]+:\/\/)[^"]{8,}"/g,'"src":"[token]"').replace(/moz-extension:\/\/[0-9a-f-]{36}/g,'moz-extension://[id]');
   document.body.dataset.lastReport=text;   /* kept in the page only, so developer test scripts can read what was copied */
   if(text.length>400000)text=text.slice(0,400000)+'\n(report cut at 400000 characters)';
   /* Save the report as a .txt file in Downloads (the user drags it into the issue). If the download is refused, fall back to the clipboard. */
   lastReportFile='';
   try{
    const stamp=new Date().toISOString().replace(/[:T]/g,'-').slice(0,16);
    const fileName='HIB-report-'+(host||'page').replace(/[^a-z0-9.-]/gi,'_')+'-'+stamp+'.txt';
    const blobUrl=URL.createObjectURL(new Blob([text],{type:'text/plain'}));
    await browser.downloads.download({url:blobUrl,filename:fileName,saveAs:false,conflictAction:'uniquify'});
    setTimeout(()=>URL.revokeObjectURL(blobUrl),60000);
    lastReportFile=fileName;
   }catch(e){lastReportFile='';await navigator.clipboard.writeText(text);}
   /* Nothing is posted by the add-on: the issue form opens pre-filled and the user pastes the report (Ctrl+V) and presses Submit. */
   lastReportHost=host;lastReportVersion=man.version;lastReportPage=(tab.url||'').replace(/[?#].*$/,'');
   say((lastReportFile?'Report saved as '+lastReportFile+' in your Downloads folder':'Report copied to the clipboard')+' ('+Math.round(text.length/1024)+' KB: '+Object.entries(counts).map(([k,v])=>v+' '+k).join(', ')+'). In the GitHub form that just opened, '+(lastReportFile?'drag that file into the box':'paste it (Ctrl+V)')+' and press Submit. GitHub issues are public, so attached files can be opened by anyone with the link: no cookies, logins or passwords are collected and web addresses have their query part removed.');
   openIssue(kind);
  }catch(e){say('Capture failed: '+String(e.message||e));}
 };
 $('reportBug').onclick=()=>captureAndOpen('bug');
 $('reportSite').onclick=()=>captureAndOpen('site');
 $('reportFeature').onclick=()=>{openIssue('feature');say('The GitHub feature request form opened: describe your idea and press Submit. GitHub issues are public.');};
 $('requestBtn').onclick=()=>{$('requestChoice').hidden=!$('requestChoice').hidden;};
 /* HIB 3.1.368: the Beta button opens / closes the beta controls under the button row. */
 $('betaBtn').onclick=()=>{$('betaPanel').hidden=!$('betaPanel').hidden;};
 $('sieveBtn').onclick=()=>{$('sievePanel').hidden=!$('sievePanel').hidden;};
 /* ===== END Capture Diagnostics ===== */
 /* HEVC video support (Beta features). Firefox plays HEVC (H.265) through a decoder that is already on the computer; on Windows that is Microsoft's "HEVC Video Extensions"
  * from the Microsoft Store. Turning this on makes HIB check for one and, if there is none, points to the Store. HIB does not install anything. */
 const HEVC_STORE_URL='https://apps.microsoft.com/detail/9nmzlz57r3t7';
 const hevcSupported=()=>{
  const v=document.createElement('video');
  const types=['video/mp4; codecs="hvc1.1.6.L93.B0"','video/mp4; codecs="hev1.1.6.L93.B0"'];
  try{if(types.some(t=>v.canPlayType(t)!==''))return true;}catch(e){}
  try{if(typeof MediaSource!=='undefined'&&types.some(t=>MediaSource.isTypeSupported(t)))return true;}catch(e){}
  return false;
 };
 const isWindows=/Windows/i.test(navigator.userAgent);
 const hevcRefresh=async(announce)=>{
  const on=(await browser.storage.local.get('hibHevcEnabled')).hibHevcEnabled===true;
  $('hevcToggle').checked=on;
  const box=$('hevcStatus'),btn=$('hevcStore');
  if(!on){box.hidden=true;btn.hidden=true;return;}
  box.hidden=false;
  if(hevcSupported()){box.textContent='HEVC decoder found: Firefox can play HEVC videos on this computer.';box.style.color='#1f6b3a';btn.hidden=true;return;}
  box.style.color='#9a3412';btn.hidden=!isWindows;
  box.textContent=isWindows
   ?'No HEVC decoder found. Install "HEVC Video Extensions" from the Microsoft Store, then restart Firefox.'
   :'No HEVC decoder found. Install an HEVC (H.265) decoder for your system, then restart Firefox.';
  if(announce)say(box.textContent);
 };
 $('hevcToggle').onchange=async()=>{await browser.storage.local.set({hibHevcEnabled:$('hevcToggle').checked});await hevcRefresh(true);};
 $('hevcStore').onclick=()=>{browser.tabs.create({url:HEVC_STORE_URL});};
 await hevcRefresh(false);
 /* Beta features: stream capture switch (moved here from the Diagnostics page). Same storage key as before. */
 const betaV=await browser.storage.local.get('hibRC360CaptureEnabled');
 $('rc360toggle').checked=betaV.hibRC360CaptureEnabled===true;
 const dlV=await browser.storage.local.get('hibDownloadEnabled');
 {const fsV=await browser.storage.local.get('hibFastScan');$('fastScanToggle').checked=fsV.hibFastScan!==false;$('fastScanToggle').onchange=async()=>{await browser.storage.local.set({hibFastScan:$('fastScanToggle').checked});say('Fast scan on HTML5 pages '+($('fastScanToggle').checked?'on':'off')+'.');};}
 $('dlToggle').checked=dlV.hibDownloadEnabled===true;
 $('dlToggle').onchange=async()=>{await browser.storage.local.set({hibDownloadEnabled:$('dlToggle').checked});say('Player download button '+($('dlToggle').checked?'on':'off')+'.');};
 /* HIB 3.1.97: optional FFmpeg companion */
 {
  const FCK={on:'hibFfmpegCompanionEnabled',dir:'hibFfmpegDir',h:'hibFfmpegMaxH',enc:'hibFfmpegEncoder'};
  const fs=await browser.storage.local.get(Object.values(FCK));
  const fcSt=t=>{$('fcStatus').textContent=t;};
  const fcStep=(n,ok)=>{const e=$('fcS'+n);if(e){e.textContent=ok?'✔':'○';e.style.color=ok?'#1a8f3c':'';}};
  $('fcToggle').checked=fs[FCK.on]===true;$('fcBox').style.display=$('fcToggle').checked?'':'none';
  $('fcDir').value=fs[FCK.dir]||'';$('fcMaxH').value=String(fs[FCK.h]===undefined?1080:fs[FCK.h]);$('fcEnc').value=fs[FCK.enc]||'auto';
  const fcCheck=async()=>{
   fcSt('Checking…');fcStep(1,false);fcStep(2,false);fcStep(3,false);
   const r=await browser.runtime.sendMessage({type:'hib-fc-status'}).catch(e=>({ok:false,error:String(e)}));
   if(!r||!r.ok){
    const e=String((r&&r.error)||'no answer');
    if(r&&r.needPermission){}else if(!/no such native|not found|exist|postMessage|not available/i.test(e))fcStep(1,true);
    fcSt(r&&r.needPermission?'The browser has not granted the native messaging permission: switch the option off and on again and accept it.':'Not ready: '+e+(/no such native|not found|exist|postMessage|not available/i.test(e)?'  -  run install_companion.bat in the companion folder first, then press Check.':''));
    return;
   }
   const f=r.ffmpeg||{};fcStep(1,true);fcStep(2,!!f.found);fcStep(3,!!f.found);
   const fcOld=!(Array.isArray(r.features)&&r.features.includes('styled-subs'))?'  (This companion is older than 1.2.0: downloads still work, but their subtitles are plain SRT. Copy the new ffmpeg-companion folder over the old one and restart the browser for styled subtitles.)':'';
   fcSt('Companion '+r.version+' is ready.'+fcOld+' '+(f.found?'FFmpeg found: '+String(f.version||'').replace(/^ffmpeg version\s*/,'').slice(0,50)+'  -  encoders: '+(f.encoders||[]).join(', ')+'.  Everything is ready: nothing more to set up. A video HIB cannot play (for example 4:2:2 / 4:4:4 / 12-bit HEVC) is now converted automatically when you open it.':'FFmpeg was NOT found: type the folder that holds ffmpeg.exe and ffprobe.exe, then press Check.'));
  };
  $('fcToggle').onchange=async()=>{
   if($('fcToggle').checked){
    let ok=false;try{ok=await browser.permissions.request({permissions:['nativeMessaging']});}catch(_){ok=false;}
    if(!ok){$('fcToggle').checked=false;fcSt('The permission was not granted: the companion stays off.');return;}
   }
   await browser.storage.local.set({[FCK.on]:$('fcToggle').checked});
   $('fcBox').style.display=$('fcToggle').checked?'':'none';
   say('FFmpeg companion '+($('fcToggle').checked?'on':'off')+'.');
   if($('fcToggle').checked)void fcCheck();
   else{try{await browser.permissions.remove({permissions:['nativeMessaging']});}catch(_){}}
  };
  $('fcDir').onchange=async()=>{await browser.storage.local.set({[FCK.dir]:$('fcDir').value.trim().replace(/^"|"$/g,'')});void fcCheck();};
  $('fcMaxH').onchange=async()=>{await browser.storage.local.set({[FCK.h]:Number($('fcMaxH').value)});say('Setting saved.');};
  $('fcEnc').onchange=async()=>{await browser.storage.local.set({[FCK.enc]:$('fcEnc').value});say('Setting saved.');};
  $('fcCheck').onclick=()=>void fcCheck();
  if($('fcToggle').checked)void fcCheck();
 }
 $('rc360toggle').onchange=async()=>{
  await browser.storage.local.set({hibRC360CaptureEnabled:$('rc360toggle').checked});
  say('Stream capture '+($('rc360toggle').checked?'on':'off')+'. Reload the video page to apply.');
 };

 const config=['hibHoverVideoDelaySeconds','hibV210VideoDisplaySize','hibV210GalleryDisplaySize','hibTestVideoPlaybackDefaults','hibVideoPreferredSource','hibTestVideoQualityPreference','hibFastScan','hibPlayerBarOpacity','hibPlayerJumpSeconds','hibPlayerHideSeconds'];
 const keys=['enabledSites','siteMediaModes','hibRc139ScanVideoHosts','hibImageSiteHosts','hibRc161LearnedCardRules','hibRc158CardLayouts','hibRc199SiteDedupe','hibRc202BlockGalleryVideo','hibRc78VideoProfiles','hibRc133VerifiedSiteRules','hibRc284KnownPlayerEngines','hibGalleryDisplaySize','hibVolumeStep','hibVideoQualityBySite','hibSubtitleSizeSites','hib101CaptionPreferences','hibAssScale',sieveKey,...config];
 const sensitive=/token|secret|password|credential|auth|cookie|api.?key/i;
 /* ===== START Save / Restore settings (bookmarks; everything stays inside the toolbar popup) =====
  * A file chooser cannot be used in the toolbar popup (Firefox closes the popup when it opens) and an add-on cannot read a file or folder from disk, so the backups live
  * where the BROWSER keeps data an add-on may read: a BOOKMARKS FOLDER that you choose. The chosen folder is remembered (hibBackupFolderId).
  *   Save Settings  writes a dated bookmark "HIB settings YYYY-MM-DD HH:MM" into that folder (the newest 14 are kept) and also saves the dated .json file to Downloads.
  *   Restore        lists the backups in that folder, newest first; you pick one and press Confirm.
  * The bookmark's address holds the (compressed) settings; it touches only bookmarks whose title starts with "HIB settings ". */
 const BK_PREFIX='HIB settings ';
 const BK_DEFAULT_NAME='Host Imagus Bridge Backups';
 const toB64=u8=>{let t='';for(let i=0;i<u8.length;i+=0x8000)t+=String.fromCharCode.apply(null,u8.subarray(i,i+0x8000));return btoa(t);};
 const fromB64=b=>Uint8Array.from(atob(b),c=>c.charCodeAt(0));
 const gzipText=async text=>{const cs=new CompressionStream('gzip');const w=cs.writable.getWriter();w.write(new TextEncoder().encode(text));w.close();return new Uint8Array(await new Response(cs.readable).arrayBuffer());};
 const gunzipBytes=async u8=>{const ds=new DecompressionStream('gzip');const w=ds.writable.getWriter();w.write(u8);w.close();return new TextDecoder().decode(await new Response(ds.readable).arrayBuffer());};
 const GZ='data:application/gzip;base64,',JS='data:application/json;charset=utf-8,';
 const readRecord=async url=>{
  let json;
  if(String(url).startsWith(GZ))json=await gunzipBytes(fromB64(url.slice(GZ.length)));
  else if(String(url).startsWith(JS))json=decodeURIComponent(url.slice(JS.length));
  else throw Error('not a HIB backup');
  const d=JSON.parse(json);
  if(!d||d.format!=='HIB-settings'||!d.settings||typeof d.settings!=='object'||Array.isArray(d.settings))throw Error('not a HIB backup');
  return d;
 };
 /* how many sites a backup holds: the same count Manage Sites uses (video list + scan-mode list + image list, every site once) */
 const siteTotal=st=>{
  const set=new Set();
  for(const x of Array.isArray(st.enabledSites)?st.enabledSites:[])set.add(String(typeof x==='string'?x:(x&&(x.host||x.domain))||'').toLowerCase());
  for(const k of Object.keys(st.hibRc139ScanVideoHosts||{}))set.add(String(k).toLowerCase());
  for(const k of Object.keys(st.hibImageSiteHosts||{}))set.add(String(k).toLowerCase());
  set.delete('');return set.size;
 };
 const flatFolders=(node,trail,out)=>{
  for(const c of node.children||[]){
   if(c.url!==undefined)continue;                       // a bookmark, not a folder
   const label=trail.concat(c.title||'(untitled)').join(' / ');
   out.push({id:c.id,label});flatFolders(c,trail.concat(c.title||'(untitled)'),out);
  }
 };
 const folderExists=async id=>{try{const [n]=await browser.bookmarks.get(id);return !!n&&n.url===undefined;}catch(e){return false;}};
 const ensureDefaultFolder=async()=>{
  const tree=await browser.bookmarks.getTree();
  const other=tree[0].children.find(c=>c.id==='unfiled_____'||/other bookmarks/i.test(c.title))||tree[0].children[0];
  const kids=await browser.bookmarks.getChildren(other.id);
  return kids.find(x=>x.url===undefined&&x.title===BK_DEFAULT_NAME)||browser.bookmarks.create({parentId:other.id,title:BK_DEFAULT_NAME});
 };
 const currentFolderId=async(create)=>{
  const saved=(await browser.storage.local.get('hibBackupFolderId')).hibBackupFolderId;
  if(saved&&await folderExists(saved))return saved;
  if(!create)return null;
  const f=await ensureDefaultFolder();await browser.storage.local.set({hibBackupFolderId:f.id});return f.id;
 };
 /* Folder pull-down: ONLY HIB folders (the default backup folder, folders that already hold HIB backups, folders with "HIB" / "Host Imagus Bridge" in the name, and the one
  * chosen earlier). Ordinary bookmark folders are never listed; the old test-build backup folders are left out too, because Restore lists those backups by itself.
  * To keep a backup somewhere else, make a bookmark folder with HIB in its name. */
 const fillFolderList=async()=>{
  const sel=$('backupFolder');sel.replaceChildren();
  const tree=await browser.bookmarks.getTree();const out=[];flatFolders(tree[0],[],out);
  const saved=await currentFolderId(false);
  const withBackups=new Set();
  try{for(const b of await browser.bookmarks.search({query:'HIB settings'}))if(b.url&&b.title.startsWith(BK_PREFIX))withBackups.add(b.parentId);}catch(e){}
  const shown=out.filter(f=>f.id===saved||(!/Host Imagus Bridge TEST/i.test(f.label)&&(withBackups.has(f.id)||/(^|[^A-Za-z])(HIB|Host Imagus Bridge)([^A-Za-z]|$)/i.test(f.label))));
  const seen=new Set();
  for(const f of shown){if(seen.has(f.label))continue;seen.add(f.label);const o=document.createElement('option');o.value=f.id;o.textContent=f.label;sel.append(o);}
  if(!shown.some(f=>f.label.endsWith(BK_DEFAULT_NAME))){const d=document.createElement('option');d.value='__default__';d.textContent=BK_DEFAULT_NAME+' (will be created in Other Bookmarks)';sel.append(d);}
  if(saved&&[...sel.options].some(o=>o.value===saved))sel.value=saved;
  else{const hit=shown.find(f=>f.label.endsWith(BK_DEFAULT_NAME));sel.value=hit?hit.id:(sel.options[0]?sel.options[0].value:'__default__');}
 };
 /* the backups to offer: ONLY the HIB backups in the chosen folder (the old test-build backups are deliberately not listed) */
 const collectBackups=async()=>{
  const list=[];
  const id=await currentFolderId(false)||(()=>null)();
  const folderId=id||($('backupFolder').value&&$('backupFolder').value!=='__default__'?$('backupFolder').value:null);
  if(folderId){
   for(const b of await browser.bookmarks.getChildren(folderId))if(b.url&&b.title.startsWith(BK_PREFIX))list.push({b,source:'',when:b.dateAdded});
  }
  /* A backup packaged inside this install (hib_seed_backup.json). Only a personal build has one; the public builds have none, so nothing extra is listed there. */
  try{
   const r=await fetch(browser.runtime.getURL('hib_seed_backup.json'));
   if(r.ok){
    const rec=await r.json();
    if(rec&&rec.format==='HIB-settings'&&rec.settings&&typeof rec.settings==='object')
     list.push({b:{id:'seed:1',title:BK_PREFIX+String(rec.title||'included backup'),url:null},seed:rec,source:'',when:Date.parse(rec.createdAt)||0,note:'  (included with this install)'});
   }
  }catch(e){}
  return list.sort((x,y)=>y.when-x.when);
 };
 const fillBackupList=async()=>{
  const sel=$('backupList');sel.replaceChildren();
  let items=[];try{items=await collectBackups();}catch(e){}
  const rows=[];
  for(const it of items){
   try{
    const rec=it.seed||await readRecord(it.b.url);const n=siteTotal(rec.settings);
    const old=!!it.source;
    rows.push({id:it.b.id,old,v:n,when:it.when,label:it.source+it.b.title.replace(BK_PREFIX,'')+'  -  '+n+' site'+(n===1?'':'s')+(n<=1?'  (almost empty)':'')+(it.note||'')});
   }catch(e){}
  }
  /* new HIB backups first (newest first), then the old test-build ones (newest first); the fullest sensible one is pre-selected */
  rows.sort((x,y)=>(x.old-y.old)||(y.when-x.when));
  if(!rows.length){const o=document.createElement('option');o.value='';o.textContent='(no backups in this folder yet: use Save Settings)';sel.append(o);$('restoreFromList').disabled=true;return;}
  for(const r of rows){const o=document.createElement('option');o.value=r.id;o.textContent=r.label;sel.append(o);}
  const firstNew=rows.find(r=>!r.old&&r.v>1);
  const best=firstNew||rows.filter(r=>r.old).sort((x,y)=>(y.v-x.v)||(y.when-x.when))[0];
  if(best)sel.value=best.id;
  $('restoreFromList').disabled=false;
 };
 const doSave=async()=>{
  const storage=await browser.storage.local.get(keys);
  const safe=Object.fromEntries(Object.entries(storage).filter(([k])=>!sensitive.test(k)));
  const d=new Date(),pad=n=>String(n).padStart(2,'0');
  const day=d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
  const stamp=day+' '+pad(d.getHours())+':'+pad(d.getMinutes());
  const exportedAt=d.toISOString();
  const fileName='HIB-settings-backup-'+day+'.json';
  let note='';
  try{                                                                  // 1) the bookmark backup (this is what Restore reads)
   const sel=$('backupFolder').value;
   if(sel&&sel!=='__default__')await browser.storage.local.set({hibBackupFolderId:sel});
   const folderId=await currentFolderId(true);
   const record=JSON.stringify({format:'HIB-settings',schemaVersion:1,createdAt:exportedAt,trackedKeys:keys,settings:safe});
   const url=GZ+toB64(await gzipText(record));
   if(url.length>60000)throw Error('settings are too large for a bookmark');
   const kids=await browser.bookmarks.getChildren(folderId);
   const same=kids.find(x=>x.url&&x.title===BK_PREFIX+stamp);
   if(same)await browser.bookmarks.update(same.id,{url});else await browser.bookmarks.create({parentId:folderId,title:BK_PREFIX+stamp,url});
   const mine=(await browser.bookmarks.getChildren(folderId)).filter(x=>x.url&&x.title.startsWith(BK_PREFIX)).sort((x,y)=>y.dateAdded-x.dateAdded);
   for(const old of mine.slice(40))await browser.bookmarks.remove(old.id);   // keep the newest 40 (3.1.126: the automatic daily backup writes the same kind of bookmark)
   note='Saved to your bookmarks folder.';
  }catch(e){note='Bookmark backup failed ('+String(e.message||e)+').';}
  try{                                                                  // 2) the dated .json file in Downloads (kept as an extra copy)
   const payload=JSON.stringify({format:'HIB Settings',version:1,exportedAt,trackedKeys:keys,settings:safe},null,2);
   const u=URL.createObjectURL(new Blob([payload],{type:'application/json'}));
   const a=document.createElement('a');a.href=u;a.download=fileName;a.click();setTimeout(()=>URL.revokeObjectURL(u),3000);
   note+=' File: '+fileName+'.';
  }catch(e){}
  say(note);void fillBackupList();
 };
 $('save').onclick=doSave;

 let pending=null;   // the backup waiting for Confirm: {entries}
 const stageRestore=(settings,trackedKeys)=>{
  const allowed=new Set(keys);
  const entries=Object.entries(settings||{}).filter(([k])=>allowed.has(k));
  if(!entries.length)throw Error('The backup has no supported settings.');
  const n=siteTotal(settings);
  pending={entries,sites:n,trackedKeys:Array.isArray(trackedKeys)?trackedKeys:null};
  $('confirmText').textContent='Restore the '+n+' site'+(n===1?'':'s')+' in this backup? A copy of your CURRENT settings is saved first (a bookmark ending in "before restore"), so nothing is lost.';
  $('confirmBox').hidden=false;
 };
 $('restoreButton').onclick=async()=>{
  $('restoreInline').hidden=!$('restoreInline').hidden;$('confirmBox').hidden=true;pending=null;
  if(!$('restoreInline').hidden){try{await fillFolderList();await fillBackupList();}catch(e){say('Could not read your bookmarks: '+String(e.message||e));}}
 };
 $('backupFolder').onchange=async()=>{
  const v=$('backupFolder').value;
  if(v==='__default__')await browser.storage.local.remove('hibBackupFolderId');else await browser.storage.local.set({hibBackupFolderId:v});
  $('confirmBox').hidden=true;pending=null;await fillBackupList();
 };
 $('restoreFromList').onclick=async()=>{
  try{
   const id=$('backupList').value;if(!id)throw Error('Choose a saved backup first.');
   let rec;
   if(id.startsWith('seed:')){rec=await (await fetch(browser.runtime.getURL('hib_seed_backup.json'))).json();}
   else{const [b]=await browser.bookmarks.get(id);rec=await readRecord(b.url);}
   stageRestore(rec.settings,rec.trackedKeys);
  }catch(e){say('Restore: '+String(e.message||e));}
 };
 $('confirmNo').onclick=()=>{pending=null;$('confirmBox').hidden=true;say('Restore cancelled.');};
 $('confirmYes').onclick=async()=>{
  if(!pending)return;
  try{
   /* Restore = the state the backup describes. A setting that this backup COVERS (it is in the backup's own trackedKeys list) but has no value in it (it did not
    * exist when the backup was made) is removed, so an obsolete value cannot survive. Only HIB's own tracked keys can ever be touched, and a backup without a
    * trackedKeys list (made by an older build, or a hand-made file) removes nothing: it only writes what it contains. */
   /* 3.1.127 SAFE RESTORE. (1) The current state is saved first as a bookmark "HIB settings <date> before restore" (it shows in the Restore list, so a restore can be undone).
    * (2) MERGE (the box is ticked by default): nothing the current settings have is lost. Lists (enabled sites) are joined; maps (scan modes, image sites, card rules, layouts) keep every current entry
    * and add the ones only the backup has; a single setting that exists now is kept. Untick the box for the old behaviour: the backup replaces everything. */
   try{
    const cur0=await browser.storage.local.get(keys);const safe0=Object.fromEntries(Object.entries(cur0).filter(([k])=>!sensitive.test(k)));
    if(Object.keys(safe0).length){const d0=new Date(),p2=n=>String(n).padStart(2,'0');const st0=d0.getFullYear()+'-'+p2(d0.getMonth()+1)+'-'+p2(d0.getDate())+' '+p2(d0.getHours())+':'+p2(d0.getMinutes())+' before restore';
     const rec0=JSON.stringify({format:'HIB-settings',schemaVersion:1,createdAt:d0.toISOString(),trackedKeys:keys,settings:safe0,auto:'before-restore'});
     const url0=GZ+toB64(await gzipText(rec0));if(url0.length<=60000){const fid0=await currentFolderId(true);await browser.bookmarks.create({parentId:fid0,title:BK_PREFIX+st0,url:url0});}}
   }catch(e){say('Could not save a copy of the current settings first ('+String(e.message||e)+'). Restore stopped.');return;}
   const mergeMode=$('restoreMerge')&&$('restoreMerge').checked;
   let writeEntries=pending.entries;
   if(mergeMode){
    const cur=await browser.storage.local.get(keys);
    const isObj=v=>v&&typeof v==='object'&&!Array.isArray(v);
    const idOf=x=>typeof x==='string'?x.toLowerCase():JSON.stringify(x);
    writeEntries=pending.entries.map(([k,bv])=>{const cv=cur[k];
     if(cv===undefined||cv===null)return [k,bv];
     if(Array.isArray(cv)&&Array.isArray(bv)){const seen=new Set(cv.map(idOf));return [k,cv.concat(bv.filter(x=>!seen.has(idOf(x))))];}
     if(isObj(cv)&&isObj(bv))return [k,{...bv,...cv}];
     return [k,cv];});
   }else{
    const present=new Set(pending.entries.map(([k])=>k));
    const absent=(pending.trackedKeys||[]).filter(k=>keys.includes(k)&&!present.has(k));
    if(absent.length)await browser.storage.local.remove(absent);
   }
   await browser.storage.local.set(Object.fromEntries(writeEntries));
   const sites=pending.sites;pending=null;$('confirmBox').hidden=true;
   say('Backup '+(mergeMode?'merged':'restored')+': '+sites+' site'+(sites===1?'':'s')+' in the backup. A copy of the previous settings was saved first. Reload open pages to use them.');
  }catch(e){say('Restore failed: '+String(e.message||e));}
 };
 /* ===== END Save / Restore settings ===== */

 /* ---------- display sizes + preferred source (moved here from the old Settings page, which no longer exists) ---------- */
 const GALLERY_KEY='hibV210GalleryDisplaySize';
  const VIDEO_KEY='hibV210VideoDisplaySize';   // read by the player: {preset,width,height}
 const QUALITY_KEY='hibTestVideoQualityPreference';   // read by the player (hib101_player.js hibQualityLoad); the per-site map hibVideoQualityBySite wins over it
 const presets=[['auto','Automatic (fit screen)'],['640x360','360p · 640 × 360'],['854x480','480p · 854 × 480'],['960x540','960 × 540 (qHD)'],['1024x576','1024 × 576'],['1280x720','720p (HD) · 1280 × 720'],['1366x768','1366 × 768 (laptop)'],['1536x864','1536 × 864 (laptop)'],['1600x900','1600 × 900'],['1920x1080','1080p (Full HD) · 1920 × 1080'],['2560x1440','2K (1440p) · 2560 × 1440'],['3840x2160','4K (2160p) · 3840 × 2160'],['custom','Custom size…']];
 const size=$('mediaSize');for(const [value,label] of presets){const o=document.createElement('option');o.value=value;o.textContent=label;size.append(o);}
  const gallerySize=$('gallerySize');
  for(const [value,label] of [...presets,['original','Original (natural image size)']]){
   const option=document.createElement('option');
   option.value=value;
   option.textContent=label;
   gallerySize.append(option);
  }

 const prefs=await browser.storage.local.get([VIDEO_KEY,GALLERY_KEY,QUALITY_KEY,'hibGalleryDisplaySize']);
 const savedGallery=prefs[GALLERY_KEY]&&typeof prefs[GALLERY_KEY]==='object'
   ?prefs[GALLERY_KEY]:{};
  const legacyGallery=prefs.hibGalleryDisplaySize;
  gallerySize.value=presets.some(item=>item[0]===savedGallery.preset)
   ?savedGallery.preset
   :savedGallery.preset==='original'||legacyGallery==='original'
    ?'original':'auto';
  $('galleryCustomW').value=savedGallery.width||960;
  $('galleryCustomH').value=savedGallery.height||540;
  const showGalleryCustom=()=>{
   $('galleryCustomRow').style.display=
    gallerySize.value==='custom'?'flex':'none';
  };
  showGalleryCustom();
 const savedSize=prefs[VIDEO_KEY]&&typeof prefs[VIDEO_KEY]==='object'?prefs[VIDEO_KEY]:{};
 size.value=presets.some(x=>x[0]===savedSize.preset)?savedSize.preset:'auto';
 if(savedSize.width)$('customW').value=savedSize.width;if(savedSize.height)$('customH').value=savedSize.height;
 const showCustom=()=>{$('customRow').style.display=size.value==='custom'?'flex':'none';};showCustom();
 $('quality').value=['highest','auto','2160','1440','1080','720','480','360','240'].includes(prefs[QUALITY_KEY])?prefs[QUALITY_KEY]:'highest';
 // Saved as the player expects it. A custom size is checked (160-7680 x 90-4320); the player keeps the shape of the video inside it.
 async function saveVideoSize(){
  showCustom();
  const w=Number($('customW').value),h=Number($('customH').value);
  if(size.value==='custom'&&(!Number.isInteger(w)||!Number.isInteger(h)||w<160||w>7680||h<90||h>4320)){say('Custom size must be 160–7680 × 90–4320.');return;}
  await browser.storage.local.set({[VIDEO_KEY]:{preset:size.value,width:w,height:h}});
  say(size.value==='custom'?'Custom video size saved: '+w+' × '+h+'.':'Video size saved.');
 }
 async function saveGallerySize(){
   const preset=gallerySize.value;
   const width=Number($('galleryCustomW').value);
   const height=Number($('galleryCustomH').value);
   if(preset==='custom'&&(
    !Number.isInteger(width)||!Number.isInteger(height)||
    width<160||width>7680||height<90||height>4320
   )){
    say('Gallery custom size must be 160–7680 × 90–4320.');
    return;
   }
   await browser.storage.local.set({
    [GALLERY_KEY]:{preset,width,height}
   });
   showGalleryCustom();
   say('Gallery window size saved. Applies on next opening.');
  }
  gallerySize.onchange=saveGallerySize;
  $('galleryCustomW').onchange=saveGallerySize;
  $('galleryCustomH').onchange=saveGallerySize;
 size.onchange=saveVideoSize;$('customW').onchange=saveVideoSize;$('customH').onchange=saveVideoSize;
 $('quality').onchange=async()=>{await browser.storage.local.set({[QUALITY_KEY]:$('quality').value});say('Preferred quality saved. It applies to the next video you open.');};
 $('resetSizes').onclick=async()=>{
  gallerySize.value='auto';showGalleryCustom();
   size.value='auto';showCustom();
  await browser.storage.local.set({
    hibGalleryDisplaySize:'legacy',
    [GALLERY_KEY]:{preset:'auto',width:960,height:540},
    [VIDEO_KEY]:{preset:'auto',width:1280,height:720}
   });say('Display sizes reset to defaults.');
 };
})();
