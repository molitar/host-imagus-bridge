/* HIB 3.1.208 - visible active-popup test reset
 * HIB395_CLEAR_ALL_SITE_DATA (user rule 2026-12-12): this is a diagnostic reset, so EVERY record HIB keeps for the site is removed (landing and
 * verified results, learned scan results, verified rules, player profiles, known engines, saved resolution, subtitle size, ...). Kept: card rules
 * and layouts (the card picker has its own Clear), the site's registration (enabled + media mode + image opt-in), image sieves, secrets, and
 * global settings (plain values). Generic: every stored per-site map or host list is swept, no list of keys to keep up to date. */
(()=>{
 "use strict";
 const button=document.getElementById("hibRc208ClearSiteTestData");
 const output=document.getElementById("hibRc208ResetMessage");
 if(!button||!output)return;

 const hostname=value=>{
  try{
   const u=new URL(String(value||"").replace(/^url:/,""));
   return /^https?:$/.test(u.protocol)
    ?u.hostname.toLowerCase().replace(/^www\./,""):"";
  }catch(_){return "";}
 };

 const KEEP=new Set(["enabledSites","siteMediaModes","hibImageSiteHosts","hibBackupFolderId",
  /* the card picker's own data (its Clear All removes these): learned/manual card rules, include/exclude, dedupe, gallery-video block, layouts */
  "hibRc161LearnedCardRules","hibRc158CardLayouts","hibRc199SiteDedupe","hibRc202BlockGalleryVideo","hibRc184IrReminder"]);
 const keepKey=k=>KEEP.has(k)||/card/i.test(k)||/sieve/i.test(k)||
  /token|secret|password|credential|auth|cookie|api.?key/i.test(k);
 const FIELDS=["host","site","url","destination","origin","cacheKey","page"];

 button.addEventListener("click",async()=>{
  button.disabled=true;
  try{
   const active=(await browser.tabs.query({
    active:true,currentWindow:true
   }))[0];
   const host=hostname(active?.url);
   if(!host){
    output.textContent="Select the site tab, then reopen HIB.";
    return;
   }

   if(!confirm(
    "Clear everything HIB saved for "+host+"?\n\n"+
    "Removes all of this site's saved HIB data (scan and landing results, "+
    "learned rules, player profiles, saved resolution, subtitle size, video cache and marks) "+
    "and reloads its open tabs.\n\n"+
    "Kept: card data and the card picker's include/exclude choices (the picker has its own Clear), the site being enabled, "+
    "website cookies/login, global settings, and all other sites."
   )){
    output.textContent="Reset cancelled.";
    return;
   }

   const isHost=v=>{
    if(typeof v!=="string"||!v)return false;
    const t=v.trim().toLowerCase().replace(/^www\./,"");
    return t===host||hostname(v)===host||
     (!/^[a-z]+:/.test(t)&&hostname("https://"+t)===host);
   };
   const hit=(k,v)=>isHost(k)||
    (v&&typeof v==="object"&&!Array.isArray(v)&&FIELDS.some(f=>isHost(v[f])));

   const sweep=all=>{
    const out={},per={};let removed=0;
    for(const [k,v] of Object.entries(all)){
     if(keepKey(k)||!v||typeof v!=="object")continue;
     if(Array.isArray(v)){
      const nv=v.filter(e=>!(isHost(e)||hit("",e)));
      if(nv.length!==v.length){out[k]=nv;per[k]=v.length-nv.length;removed+=per[k];}
      continue;
     }
     const nv={...v};let n=0;
     for(const [ek,ev] of Object.entries(v))if(hit(ek,ev)){delete nv[ek];n++;}
     if(n){out[k]=nv;per[k]=n;removed+=n;}
    }
    return {out,per,removed};
   };

   const first=sweep(await browser.storage.local.get(null));
   if(Object.keys(first.out).length)await browser.storage.local.set(first.out);
   const left=sweep(await browser.storage.local.get(null));
   if(left.removed)throw Error("Some saved site data remained: "+Object.keys(left.per).join(", "));

   /* cache and marks: the background's in-memory lists for this site (quality lists, probe state, scan results), and in each open tab of the site the
    * page-side markers (saved-video mark in localStorage + cookie, tab mark, resume positions). The tab's video cache is emptied by the reload below. */
   const mem=await browser.runtime.sendMessage({type:"hib-clear-site-memory",host}).catch(()=>null);
   const PAGE_CLEAR="(()=>{for(const k of ['hibVideoCacheMark'])try{localStorage.removeItem(k);}catch(_){}for(const k of ['hibVideoCacheTab','hibResumePositions.v2'])try{sessionStorage.removeItem(k);}catch(_){}try{document.cookie='hibVideoCacheMark=; max-age=0; path=/';}catch(_){}return true;})()";
   let reloaded=0,failed=0;
   for(const tab of await browser.tabs.query({})){
    if(tab.id==null||hostname(tab.url)!==host)continue;
    try{await browser.tabs.executeScript(tab.id,{code:PAGE_CLEAR,allFrames:true});}catch(_){}
    try{
     await browser.tabs.reload(tab.id);
     reloaded++;
    }catch(_){failed++;}
   }

   output.textContent=
    "Cleared "+first.removed+" saved record(s) for "+host+
    (first.per.hibVideoQualityBySite?" (resolution reset)":"")+
    ", "+((mem&&mem.removed)||0)+" in memory, page marks cleared; "+
    reloaded+" tab(s) reloaded"+
    (failed?"; "+failed+" reload failures":"")+
    ". Card rules, site enable, login and global settings kept.";

   console.info("[HIB 3.2.395]",{
    status:"SITE_DATA_RESET_ALL",host,
    removed:first.per,reloaded,failed
   });
  }catch(error){
   output.textContent="Reset failed: "+String(error);
  }finally{
   button.disabled=false;
  }
 });
})();
