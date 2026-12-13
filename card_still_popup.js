"use strict";
/* ===== START SECTION 4 — IMAGE DISCOVERY AND POPUP ===== */

/* RC215 - RC195 still popup behaviour (right-click on card thumbnails, hi-res still probing)
 * with a centered, lockable, wheel-zoom / drag / edge-resize viewer in a shadow root. TEST only. */
/* Image-pipeline decisions (candidates, sizes, identity checks, the chosen image) are forwarded to the add-on log file. */
(()=>{
 const prefixes=['[HIB IMAGE','[HIB RC24','[HIB RC239','[HIB RC240'];
 for(const k of ['info','warn']){
  const o=console[k].bind(console);
  console[k]=(...a)=>{
   try{if(typeof a[0]==='string'&&prefixes.some(p=>a[0].startsWith(p)))browser.runtime.sendMessage({type:'hib-still-log',text:a.map(x=>typeof x==='string'?x:JSON.stringify(x)).join(' ').slice(0,3500)}).catch(()=>{});}catch(_){}
   o(...a);
  };
 }
})();
(()=>{
 const stage=()=>window.__HIB_CARD_STAGE_1__;
 let hibCyan=false;try{browser.storage.local.get('hibDiagMode').then(v=>{hibCyan=!!(v&&v.hibDiagMode===true);updateDiagButton();}).catch(()=>{});browser.storage.onChanged.addListener((c,a)=>{if(a==='local'&&c.hibDiagMode){hibCyan=c.hibDiagMode.newValue===true;updateDiagButton();}});}catch(_){}
 let host=null,photo=null,serial=0,baseW=640,baseH=360,scale=1,panX=0,panY=0,moved=false,drag=null;
  // Native viewer toolbar; existing quality pipeline is untouched.
  let hib210Bar=null,hib210Expand=null,hib210Expanded=false;
  let hib210Previous=null;
  let hib211FullscreenListener=null;
 const imagePath=/\/contents\/videos_screenshots\/(\d+)\/(\d+)\/(?:\d+x\d+\/\d+\.jpe?g|preview_720p\.mp4\.jpe?g)(?:[?#]|$)/i;
 console.info('[HIB VIEWER] RC247 guarded poster candidates loaded on',location.host);
 // RC222: extension-local trace; no requests or modifications caused by logging.
 const qualityTraces=window.__HIB_IMAGE_QUALITY_TRACES__||(window.__HIB_IMAGE_QUALITY_TRACES__=[]);
 function traceQuality(media,decision,detail={}){
  const dest=destinationOf(media.card,media.destination)||'';
  const item={at:new Date().toISOString(),cardUrl:dest,thumbnailUrl:media.src,
    thumbnailResolution:media.natural||[0,0],decision,...detail};
  const last=qualityTraces[qualityTraces.length-1];
  if(last&&last.cardUrl===item.cardUrl&&last.decision===item.decision&&last.resolvedImageUrl===item.resolvedImageUrl&&last.videoUrl===item.videoUrl)return;
  qualityTraces.push(item);if(qualityTraces.length>200)qualityTraces.shift();
 }


 function within(e,element){
  const r=element?.getBoundingClientRect();
  return !!r&&e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;
 }
 function backgroundUrl(element){
  const value=getComputedStyle(element).backgroundImage;
  const match=/url\(\s*["']?(.*?)["']?\s*\)/i.exec(value);
  if(!match)return null;
  try{const url=new URL(match[1],location.href);return /^https?:$/.test(url.protocol)?url.href:null;}
  catch{return null;}
 }
 /* RC241 IMAGE SAFETY — never let UI placeholder assets become the image.
  * RC240 selected an animated loading-c*.svg as a poster. The same
  * rule applies on EVERY enabled website, before or after DOM mutation. */
 function acceptableStill(raw){
  if(!raw)return false;
  try{const u=new URL(raw,location.href);return /^https?:$/.test(u.protocol)
   &&!/\.svg(?:$|[?#])|(?:^|[\/_-])(?:loading|spinner|placeholder|sprite|icon|logo|player)(?:[\/_-]|\.|$)/i.test(u.pathname);}
  catch{return false;}
 }
 function cardAt(e){
  const card=stage()?.cardFromElement(e.target)||stage()?.cardAtPoint(e.clientX,e.clientY);
  if(!card?.element||!card.element.isConnected)return null;
  const url=card.url||card.element.querySelector('a[href*="/video/"]')?.href||'';
  const h=location.hostname.replace(/^www\./,'');
  // RC196: Trust the scanner's validated card destination instead of a site URL shape.
  if(!/^https?:\/\//i.test(url)||url===location.href)return null;
  const img=[...card.element.querySelectorAll('img:not([data-hib-verified-image])')]
   .find(node=>node.naturalWidth>=80||Number(node.getAttribute('width'))>=80);
  if(img&&acceptableStill(img.currentSrc||img.src)&&within(e,img.parentElement||img))
   return {src:img.currentSrc||img.src,natural:[img.naturalWidth,img.naturalHeight],card:card.element,destination:url};
  for(const node of [card.element,...card.element.querySelectorAll('*')]){
   if(!within(e,node))continue;
   const src=backgroundUrl(node);
   if(acceptableStill(src)){const r=node.getBoundingClientRect();if(r.width>=80&&r.height>=60)return {src,natural:[0,0],card:card.element,destination:url};}
  }
  // RC216: whatever visual sits under the pointer (hover overlays, posters, lazy images).
  for(const node of document.elementsFromPoint(e.clientX,e.clientY)){
   if(!card.element.contains(node)&&!node.contains(card.element))continue;
   if(node instanceof HTMLVideoElement&&acceptableStill(node.poster))return {src:node.poster,natural:[0,0],card:card.element,destination:url};
   if(node instanceof HTMLImageElement){const r=node.getBoundingClientRect();
    const src=node.currentSrc||node.src||node.getAttribute('data-src');
    if(acceptableStill(src)&&r.width>=80&&r.height>=60&&!node.dataset.hibVerifiedImage)return {src,natural:[node.naturalWidth,node.naturalHeight],card:card.element,destination:url};}
   const src=backgroundUrl(node);if(acceptableStill(src))return {src,natural:[0,0],card:card.element,destination:url};
  }
  return null;
 }


 /* HIB 3.1.326: a reusable diagnostics capture for the image viewer, same approach as the video
  * player's "Capture Diagnostics" (hib101_player.js persistTrace) - the raw data (qualityTraces)
  * already records real numeric resolutions; the only thing missing was a one-click, readable
  * export of it instead of trying to copy/paste a collapsed console object by hand. Only ever
  * shown when diagnostics mode is on, and only while the viewer is open. */
 function hibImgToast(text){
  try{
   document.getElementById('hib-img-diag-toast')?.remove();
   const t=document.createElement('div');t.id='hib-img-diag-toast';t.textContent='HIB: '+text;
   t.style.cssText='all:initial!important;position:fixed!important;left:14px!important;bottom:14px!important;z-index:2147483647!important;max-width:420px!important;background:#202026!important;color:#fff!important;font:13px system-ui,sans-serif!important;padding:8px 12px!important;border-radius:6px!important;box-shadow:0 2px 8px #0008!important;';
   (document.body||document.documentElement).append(t);setTimeout(()=>t.remove(),7000);
  }catch(_){}
 }
 async function captureImageDiagnostics(){
  try{
   const report={schema:'hib-image-trace-v1',capturedAt:new Date().toISOString(),page:location.href,history:qualityTraces.slice(-120)};
   const text=JSON.stringify(report,null,1);
   let copied=false;
   try{await navigator.clipboard.writeText(text);copied=true;}
   catch(_){try{const ta=document.createElement('textarea');ta.value=text;ta.style.cssText='position:fixed;left:-9999px;top:0';document.body.appendChild(ta);ta.focus();ta.select();copied=!!document.execCommand('copy');ta.remove();}catch(_2){}}
   hibImgToast(copied?('image diagnostics copied to clipboard ('+Math.round(text.length/1024)+' KB)'):'could not copy diagnostics');
  }catch(e){hibImgToast('diagnostics capture failed: '+String(e));}
 }
 let diagButton=null;
 function updateDiagButton(){
  /* Diagnostic UI now belongs to the shared renderer.
     Existing image trace recording remains unchanged. */
  diagButton?.remove();
  diagButton=null;
 }
 // Single HIB image renderer: card detection and verified upgrades unchanged.
 let hib219Handle=null;
 function close(){
  ++serial;
  if(hib219Handle?.isCurrent())hib219Handle.close();
  hib219Handle=null;host=null;photo=null;drag=null;
  updateDiagButton();
 }
 function show(media){
  close();
  const renderer=window.__HIB_SHARED_IMAGE_VIEWER__;
  if(!renderer){
   console.warn('[HIB viewer] Shared renderer unavailable');
   return serial;
  }
  hib219Handle=renderer.open({
   mode:'card',urls:[media.src],defer:true
  });
  host=hib219Handle?.host||null;
  photo=hib219Handle?.image||null;
  updateDiagButton();
  return serial;
 }
  /* ===== START 4B — URL CANDIDATES / IMAGE PROBES ===== */
function candidates(src){
  const match=new URL(src,location.href).pathname.match(imagePath);
  if(!match)return [];
  const base=location.origin+'/contents/videos_screenshots/'+match[1]+'/'+match[2]+'/';
  return [base+'preview_720p.mp4.jpg'];
 }
 function probe(url){return new Promise(resolve=>{
  const img=new Image();let done=false;
  const finish=ok=>{if(done)return;done=true;clearTimeout(timer);img.onload=img.onerror=null;
   resolve(ok?{url,width:img.naturalWidth,height:img.naturalHeight}:null);};
  const timer=setTimeout(()=>finish(false),3000);
  img.onload=()=>finish(true);img.onerror=()=>finish(false);img.src=url;
  if(img.complete&&img.naturalWidth)queueMicrotask(()=>finish(true));
 });}
 // Quality decisions run only after the original verified high-res candidate pipeline completes.
 // The image remains the authoritative source until a decoded frame proves materially better.
 const frameCache=new Map(),pendingFrames=new Map();
 function previewSource(media){
  const api=window.__HIB_PREVIEW_FREEZE__;
  const direct=api?.previewUrlFor?.(media.card);
  if(direct&&/\.(?:mp4|webm|m4v)(?:[?#]|$)/i.test(direct))return direct;
  if(!media.card)return null;
  for(const node of [media.card,...media.card.querySelectorAll('*')]){
   for(const attr of ['data-preview','data-video','data-video-url','data-trailer','data-mp4']){
    const raw=node.getAttribute?.(attr);if(!raw)continue;
    try{const url=new URL(raw,location.href);if(/\.(?:mp4|webm|m4v)(?:[?#]|$)/i.test(url.href))return url.href;}catch{}
   }
   if(node instanceof HTMLVideoElement){
    const url=node.currentSrc||node.src||node.querySelector('source[src]')?.src;
    if(url&&/\.(?:mp4|webm|m4v)(?:[?#]|$)/i.test(url))return url;
   }
  }
  return null;
 }

 // RC221: Resolve actual video from the linked destination; no filename/domain guessing.
 const pageMediaCache=new Map(),pageMediaPending=new Map();
 const mediaSuffix=/\.(?:mp4|webm|m4v)(?:[?#]|$)/i;
 function normalizeVideo(raw,base){
  if(typeof raw!=='string'||!raw)return null;
  try{const u=new URL(raw.replace(/\\\//g,'/').replace(/&amp;/g,'&'),base);
   return /^https?:$/.test(u.protocol)&&mediaSuffix.test(u.href)?u.href:null;
  }catch{return null;}
 }
 /* ========================================================================
  * SECTION 1 -> SECTION 4: CARD DESTINATION CONTRACT (RC244).
  * The CPCR detector already validates card.url. Preserve that URL in the
  * transient media record: DOM-first-anchor guessing can select an image
  * link or unrelated control instead of the selected episode. The explicit
  * destination is preferred; legacy DOM fallback remains for older callers.
  * Same-origin restriction is mandatory; NEVER loosen it to fix image size.
  * CPCR, site data, and interaction isolation must remain unchanged.
  * ======================================================================== */
   /* ===== END 4B — URL CANDIDATES / IMAGE PROBES ===== */
  /* ===== START 4C — CARD DESTINATION / PLAYER ASSOCIATION ===== */
function destinationOf(card,explicitUrl){
  if(!card&&!explicitUrl)return null;
  const a=card?.querySelector('a[href]')||card?.closest('a[href]');
  for(const raw of [explicitUrl,a?.href]){
   if(!raw)continue;
   try{const u=new URL(raw,location.href);
    if(/^https?:$/.test(u.protocol)&&u.origin===location.origin&&u.href!==location.href)return u.href;
   }catch{}
  }
  return null;
 }
 async function destinationVideo(card,explicitUrl){
  const dest=destinationOf(card,explicitUrl);if(!dest)return null;
  if(pageMediaCache.has(dest))return pageMediaCache.get(dest);
  if(pageMediaPending.has(dest))return pageMediaPending.get(dest);
  const task=(async()=>{
   const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),9000);
   try{
    const response=await fetch(dest,{credentials:'same-origin',signal:controller.signal});
    if(!response.ok)return null;
    const type=response.headers.get('content-type')||'';
    if(type&&!/html|text\/plain/i.test(type))return null;
    const html=await response.text();if(html.length>3000000)return null;
    const doc=new DOMParser().parseFromString(html,'text/html');
    const candidates=[];
    const add=(raw)=>{const url=normalizeVideo(raw,dest);
     if(url&&!candidates.includes(url))candidates.push(url);};
    for(const el of doc.querySelectorAll('video,source,a[href],meta[content],*[data-src],*[data-video],*[data-file]')){
     for(const key of ['src','href','content','data-src','data-video','data-file'])
      if(el.hasAttribute(key))add(el.getAttribute(key));
    }
    for(const script of doc.querySelectorAll('script:not([src])')){
     const code=script.textContent||'';
     for(const match of code.matchAll(/https?:\\?\/\\?\/[^\s"'<>`]+?\.(?:mp4|webm|m4v)(?:\?[^\s"'<>`]*)?/gi))
      add(match[0].replace(/\\u002[fF]/g,'/').replace(/\\u0026/g,'&'));
    }
    console.info('[HIB RC221 DISCOVERY] DESTINATION_SCAN',{destination:dest,candidates:candidates.slice(0,10)});
    // Ambiguous references are not assigned to a card automatically.
    return candidates.length===1?candidates[0]:null;
   }catch(err){console.info('[HIB RC221 DISCOVERY] PAGE_UNAVAILABLE',{destination:dest,error:String(err)});return null;}
   finally{clearTimeout(timeout);}
  })();
  pageMediaPending.set(dest,task);
  try{const result=await task;pageMediaCache.set(dest,result);return result;}
  finally{pageMediaPending.delete(dest);}
 }
 /* ========================================================================
  * RC240 GLOBAL POSTER EXTRACTION — DO NOT SIMPLIFY TO "LARGEST IMAGE".
  * Only inspect a clicked card's SAME-ORIGIN destination, then its specifically
  * embedded player. Parse HTML read-only; never execute remote scripts.
  * Candidate categories: page og/twitter image, video poster, known player
  * preview CSS, and iframe-associated preview. Reject SVG/loading/icons,
  * arbitrary galleries, and generic Fluid site wallpaper. No domain-specific
  * CDN rewriting and NO changes to CPCR.
  * ======================================================================== */
 /* SECTION 4 — IMAGE POPUP / QUALITY CACHE (RC245)
  * Only proven resolution improvements belong in the positive cache.
  * NEVER cache null, original-image fallbacks, or an unsuccessful lookup as
  * reusable successes: those blocked future poster discovery on
  * later cards. Keep in-flight deduplication separate from completed results.
  * Cache is per document, expires, and remains keyed by destination+original.
  * CPCR, card ownership, site settings and interaction isolation are untouched.
  */
 const posterCache=new Map(),posterPending=new Map();
 const destTitleCache=new Map();   // HIB 3.1.333: dest -> {title,at}, same TTL as the poster-upgrade cache
 const POSITIVE_POSTER_TTL_MS=10*60*1000;
   /* ===== END 4C — CARD DESTINATION / PLAYER ASSOCIATION ===== */
  /* ===== START 4D — POSTER METADATA / FORMAT VARIANTS / IFRAME ADAPTERS ===== */
function posterImageUrl(raw,base){
  if(!raw||typeof raw!=='string')return null;
  try{const url=new URL(raw.replace(/&amp;/g,'&'),base);
   return acceptableStill(url.href)?url.href:null;
  }catch{return null;}
 }
 function cssImageUrls(css,base){
  if(!css)return [];
  const out=[];
  for(const m of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)){
   const url=posterImageUrl(m[1],base);if(url)out.push(url);
  }return out;
 }
 function extractPosterCandidates(doc,base,embedded){
  const results=[];
  const add=(raw,source,rank)=>{const url=posterImageUrl(raw,base);
   if(url&&!results.some(x=>x.url===url))results.push({url,source,rank});};
  for(const el of doc.querySelectorAll('meta[property="og:image"],meta[name="twitter:image"],meta[property="twitter:image"],meta[property="og:image:secure_url"]'))
   add(el.getAttribute('content'),'EPISODE_METADATA',embedded?3:10);
  for(const el of doc.querySelectorAll('video[poster]'))add(el.getAttribute('poster'),'VIDEO_POSTER',embedded?13:11);
  for(const el of doc.querySelectorAll('img[src],img[data-src]')){
   if(el.closest('.jw-preview,.backdrop,.vjs-poster,[class*="player"],[id*="player"]'))
    add(el.getAttribute('src')||el.getAttribute('data-src'),'PLAYER_IMG',14);
  }
  // Computed CSS cannot be obtained from a parsed, non-executing document.
  // Inspect inline background declarations and same-document CSS rule text.
  const rules=[...doc.querySelectorAll('style')].map(x=>x.textContent||'').join('\n');
  for(const el of doc.querySelectorAll('[style]')){
   const cl=String(el.className||'');
   if(!/(?:jw-preview|backdrop|vjs-poster|fluid_pseudo_poster|player|thumbnail|poster|preview)/i.test(cl))continue;
   const isFluid=/fluid_pseudo_poster/i.test(cl);
   for(const url of cssImageUrls(el.getAttribute('style'),base))add(url,isFluid?'FLUID_CSS':'PLAYER_CSS',isFluid?1:15);
  }
  // Static stylesheet URLs can be associated with player selectors; avoid
  // unrelated global background art and ambiguous generic CSS declarations.
  for(const m of rules.matchAll(/([^{}]+)\{([^{}]*background(?:-image)?\s*:[^{}]+)\}/gi)){
   if(!/(?:\.jw-preview|\.vjs-poster|\.backdrop)/i.test(m[1]))continue;
   for(const url of cssImageUrls(m[2],base))add(url,'PLAYER_CSS_RULE',13);
  }
  // Embed player image tag can be the actual preview, e.g. a 1080p player
  // screenshot. Only gather images specifically inside player containers.
  if(embedded){for(const img of doc.querySelectorAll('img[src]')){
   const src=img.getAttribute('src');
   if(/(?:preview|poster|thumb)/i.test(src||''))add(src,'EMBED_PREVIEW_IMG',15);
  }}
  return results;
 }
 /* SECTION 4 / RC246 — bounded, generic image-resolution variants.
  * This probes semantic preview/thumbnail directory pairs on the exact same
  * host and SAME basename, not an arbitrary different scene or site. Loading
  * and dimensions alone do not prove artwork identity; callers preserve the
  * existing name-based association rules and original-image fallback. */
 function imageVariants(original){
  try{
   const u=new URL(original,location.href);
   if(!/^https?:$/.test(u.protocol)||!acceptablestillForVariant(u.href))return [];
   const out=[];
   const semantic=[[/\/preview\//i,'/thumbnail/'],[/\/thumbnails?\//i,'/full/']];
   for(const [pattern,replacement] of semantic){
    if(!pattern.test(u.pathname))continue;
    const v=new URL(u.href);v.pathname=u.pathname.replace(pattern,replacement);
    if(v.href!==u.href&&acceptableStill(v.href))out.push({url:v.href,source:'SAME_STEM_URL_VARIANT',rank:9});
    // Same image identity, alternate encoding: several sites serve WebP
    // previews but only publish their larger version in JPEG format.
    if(/\.webp$/i.test(v.pathname)){
     const jpeg=new URL(v.href);jpeg.pathname=v.pathname.replace(/\.webp$/i,'.jpg');
     if(acceptableStill(jpeg.href))out.push({url:jpeg.href,source:'SAME_STEM_JPEG_VARIANT',rank:9});
    }
   }
   return [...new Map(out.map(x=>[x.url,x])).values()].slice(0,4);
  }catch{return [];}
 }
 function acceptablestillForVariant(url){return acceptableStill(url);}
 async function fetchPosterDocument(url,kind,parent){
  try{
   let result=null;
   try{
    const u=new URL(url);
    if(u.origin===location.origin){
     const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),9000);
     try{
      const r=await fetch(u.href,{credentials:'include',signal:ctrl.signal});
      const ct=r.headers.get('content-type')||'';
      if(r.ok&&(!ct||/text\/html|xhtml/i.test(ct))){const body=await r.text();if(body.length<=2000000)result={html:body,finalUrl:r.url};}
      console.info('[HIB IMAGE VERIFY]',{status:'PAGE_FETCHED_BY_PAGE',kind,url,http:r.status,bytes:result?result.html.length:0});
     }finally{clearTimeout(timer);}
    }
   }catch(e){console.info('[HIB IMAGE VERIFY]',{status:'PAGE_FETCH_BY_PAGE_FAILED',kind,url,error:String(e).slice(0,100)});}
   if(!result||!result.html)result=await browser.runtime.sendMessage({type:'hib-rc240-fetch-poster-document',url,kind,parent});
   if(!result?.html){console.info('[HIB IMAGE VERIFY]',{status:'PAGE_RESPONSE_UNAVAILABLE',kind,url,error:result?.error||'EMPTY_RESPONSE'});return null;}
   if(kind==='destination'&&result.finalUrl){try{const requested=new URL(url),final=new URL(result.finalUrl);if(requested.origin!==final.origin || (requested.pathname!==final.pathname && requested.pathname!=='/')){console.info('[HIB IMAGE VERIFY]',{status:'DESTINATION_REDIRECTED',requested:url,returned:result.finalUrl});return null;}}catch{}}
   const doc=new DOMParser().parseFromString(result.html,'text/html');
   console.info('[HIB IMAGE VERIFY]',{status:'PAGE_RESPONSE_INSPECTED',kind,url,finalUrl:result.finalUrl||url,htmlBytes:result.html.length,title:doc.title,metaImages:doc.querySelectorAll('meta[property="og:image"],meta[name="twitter:image"],meta[property="twitter:image"]').length,iframes:doc.querySelectorAll('iframe[src]').length});
   return {doc,base:result.finalUrl||url};
  }catch{return null;}
 }
 function parsePlayerIframes(doc,base){
  return [...doc.querySelectorAll('iframe[src]')]
   .map(el=>{try{return new URL(el.getAttribute('src'),base);}catch{return null;}})
   .filter(u=>u&&/^https?:$/.test(u.protocol))
   .filter(u=>/(?:player|embed|stream|video|\/v\/)/i.test(u.pathname))
   .slice(0,6).map(u=>u.href);
 }
 /* RC241 ARTWORK IDENTITY — poster candidates are NOT interchangeable.
  * E.g. a series cover.webp must not become another episode's poster.webp,
  * and a generic player.webp is site art. Never rank by pixels alone.
  * A matching source can be proven by a WP-sized variant of the same stem,
  * or the same thumbnail-vs-full naming variant; trusted dedicated player
  * previews still require a card-specific association. */
 function imageStem(raw){
  try{let name=decodeURIComponent(new URL(raw,location.href).pathname.split('/').pop()||'').toLowerCase();
   name=name.replace(/\.(?:jpe?g|webp|png)$/,'').replace(/-\d+x\d+$/,'').replace(/_thumb$/,'');
   return name.replace(/[^a-z0-9]+/g,'');}catch{return '';}
 }
   /* ===== END 4D — POSTER METADATA / FORMAT VARIANTS / IFRAME ADAPTERS ===== */
  /* ===== START 4E — ARTWORK IDENTITY PROTECTION ===== */
const origDims=new Map(); // original thumbnail url -> {width,height}, filled by destinationPoster
 // Sources that are the destination page's OWN statement of its artwork (not a guess from a URL pattern)
 const PAGE_ARTWORK=new Set(['EPISODE_METADATA','VIDEO_POSTER','PLAYER_IMG','PLAYER_CSS','PLAYER_CSS_RULE','FLUID_CSS','EMBED_PREVIEW_IMG']);
 const idTokens=u=>{try{return new Set((new URL(u,location.href).pathname.match(/\d{5,}/g)||[]));}catch{return new Set();}};
 function isEquivalentArt(original,candidate,source,entry){
  const a=imageStem(original),b=imageStem(candidate);
  // 1. the same file name (a larger variant of the same file)
  if(a&&b&&a===b)return true;
  // 2. the same numeric video / asset id in the path (a different file of the same item)
  const ta=idTokens(original),tb=idTokens(candidate);
  for(const t of ta)if(tb.has(t))return true;
  // 3. artwork the card's own destination page declares (og:image, video poster, player preview), with the same shape as the
  //    thumbnail and not smaller: a site logo, a series cover or an advertisement is not 16:9-like the thumbnail.
  if(PAGE_ARTWORK.has(source)||source==='RENDERED_TAB_METADATA'){
   const od=origDims.get(original);
   if(od&&od.width>0&&od.height>0&&entry&&entry.width>0&&entry.height>0){
    const ro=od.width/od.height,rc=entry.width/entry.height;
    if(Math.abs(ro-rc)/ro<=0.15&&entry.width*entry.height>=od.width*od.height)return true;
   }
  }
  return false;
 }
 /* RC242: Metadata must be resolved independently of iframe latency.
  * RC241 awaited every iframe before selecting twitter:image / og:image.
  * The 1700 ms click fallback could win that race even for a valid image.
  * DO NOT select a larger unrelated image just because it is page metadata. */
   /* ===== END 4E — ARTWORK IDENTITY PROTECTION ===== */
  /* ===== START 4F — DESTINATION DISCOVERY / RC248 FALLBACK ===== */
/* HIB 3.1.303: resolve the destination's full image via a user-IMPORTED sieve (Manage Tools > Image
 * Sieve Rules), when one matches AND a safe native resolver exists for it (today: Sankaku/Idolcomplex's
 * own post API). This is data-driven - which sites it covers depends only on what the user imports,
 * never on a hostname check written into this file - so it stays generic as more native resolvers are
 * added later. No imported sieve's own 'res' script is ever executed; see hib_sieve_compat.js. */
/* HIB 3.1.310: a static fetch() of the destination page (sieveResolve above, and the existing
 * destinationPoster heuristic below) can only ever see whatever image URL is in the page's RAW,
 * un-rendered HTML - never the URL a site's own page JS swaps in afterward (confirmed real case:
 * Sankaku's post page replaces its initial src with the true, uncompressed original only once the
 * page actually renders and runs). hib_img_background.js already has a generic (same-origin only,
 * not site-specific), proven mechanism for exactly this - hib-img-dynamic-gallery opens the
 * destination in a background tab, lets it render, and reads the real DOM via hib_img_collect.js.
 * It is slower (opens an actual tab, can take several seconds), so it is used as a late upgrade -
 * the viewer opens immediately with whatever candidate is already found, then silently swaps to
 * this one if/when it resolves something larger. */
async function dynamicGalleryResolve(dest,original){
 /* HIB395_DYNAMIC_SAME_ART: the post page also shows OTHER posts' thumbnails (related / recommended). Any picture of the page used to win when it was larger, so a
  * card could show a different post's picture. Only a picture that is the same artwork as the card (same file name / id, isEquivalentArt) is accepted now. */
 const same=u=>!original||isEquivalentArt(original,u,'DYNAMIC_GALLERY');
 try{
  if(!dest)return null;
  const r=await browser.runtime.sendMessage({type:'hib-img-dynamic-gallery',url:dest});
  if(!r||!r.ok||!Array.isArray(r.urls)||!r.urls.length){
   console.info('[HIB IMAGE VERIFY]',{status:'DYNAMIC_GALLERY_NONE',destination:dest,error:r&&r.error});
   return null;
  }
  /* HIB 3.1.330: used to probe only r.urls[0] - the collector can return more than one picture for
   * a page (e.g. the reduced <img> AND a separate "Original:" link, now that hib_img_collect.js
   * also looks for that), and the true original is not always listed first. Probe every candidate
   * and keep the largest one that actually loads, instead of trusting page order.
   * HIB 3.1.334: the real cause of a verified-but-still-tiny (392x150) result was never tab
   * visibility - it was that probing used to happen HERE, with a fresh Image() on the GRID page,
   * after hib_img_background.js had already closed the lookup tab. Some sites (Sankaku confirmed)
   * serve the true file only to the document that actually offered the link; a background script
   * now probes candidates from inside that tab itself, before closing it, and hands back already-
   * verified dimensions in r.probed. Trust those first; only fall back to probing from here (the
   * old behaviour) if the background probe couldn't run at all. */
  let bestCandidate=null;
  if(Array.isArray(r.probed)&&r.probed.length){
   for(const c of r.probed){
    if(!same(c.url)){console.info('[HIB IMAGE VERIFY]',{status:'DYNAMIC_GALLERY_OTHER_ART',destination:dest,candidate:c.url});continue;}
    console.info('[HIB IMAGE VERIFY]',{status:'DYNAMIC_GALLERY_CANDIDATE_VERIFIED',destination:dest,candidate:c.url,dimensions:[c.width,c.height]});
    if(!bestCandidate||c.width*c.height>bestCandidate.width*bestCandidate.height)bestCandidate=c;
   }
   return bestCandidate;
  }
  for(const url of r.urls.filter(same).slice(0,10)){   // a single post page rarely has more than a couple of real pictures; bounded so a large list never stalls the viewer
   const probed=await probe(url);
   console.info('[HIB IMAGE VERIFY]',{status:probed?'DYNAMIC_GALLERY_CANDIDATE_VERIFIED':'DYNAMIC_GALLERY_CANDIDATE_UNLOADABLE',destination:dest,candidate:url,dimensions:probed?[probed.width,probed.height]:null});
   if(probed&&(!bestCandidate||probed.width*probed.height>bestCandidate.width*bestCandidate.height))bestCandidate=probed;
  }
  return bestCandidate;
 }catch(error){console.info('[HIB IMAGE VERIFY]',{status:'DYNAMIC_GALLERY_ERROR',destination:dest,error:String(error)});return null;}
}
/* HIB395_SIEVE_IN_TRACE: what the sieve did (no match, API refused, each file and its size) is kept for the image diagnostics capture; it was console-only. */
let sieveInfo=null,sieveVideo=null;
const posterInfo={};
async function sieveResolve(dest,minArea=0){
 sieveInfo={step:'start'};sieveVideo=null;
 try{
  const compat=window.HIBSieveCompat;
  if(!compat){sieveInfo={step:'SIEVE_COMPAT_NOT_LOADED'};console.info('[HIB IMAGE VERIFY]',{status:'SIEVE_COMPAT_NOT_LOADED',destination:dest});return null;}
  if(!dest)return null;
  const stored=(await browser.storage.local.get('hibSieveDefinitionsV1')).hibSieveDefinitionsV1;
  if(!stored||typeof stored!=='object'||!Object.keys(stored).length){console.info('[HIB IMAGE VERIFY]',{status:'SIEVE_NONE_STORED',destination:dest});sieveInfo={step:'SIEVE_NONE_STORED'};return null;}
  const m=compat.match(compat.parse(stored),dest);
  if(!m){console.info('[HIB IMAGE VERIFY]',{status:'SIEVE_NO_MATCH',destination:dest,storedNames:Object.keys(stored)});sieveInfo={step:'SIEVE_NO_MATCH'};return null;}
  if(!compat.sankakuCaptureInfo(m.captures)){
   console.info('[HIB IMAGE VERIFY]',{status:'SIEVE_MATCHED_NO_NATIVE_RESOLVER',destination:dest,sieve:m.name});
   sieveInfo={step:'SIEVE_MATCHED_NO_NATIVE_RESOLVER',sieve:m.name};
   return null;
  }
  const cookieToken=(document.cookie.match(/accessToken=([^;]+)/)||[])[1];
  const manualToken=compat.extractManualToken(m.resolver);
  const ranked=await compat.resolveSankaku(m.captures,cookieToken||manualToken);
  if(!ranked||!ranked.length){sieveInfo={step:'SIEVE_API_FAILED',sieve:m.name,token:cookieToken?'cookie':manualToken?'sieve':'none'};console.info('[HIB IMAGE VERIFY]',{status:'SIEVE_API_FAILED',destination:dest,sieve:m.name});return null;}
  /* HIB 3.1.327/328: a real capture showed the top-ranked candidate (file_url, "original" by
   * naming convention) resolve to a 392x150 placeholder/broken image - the field NAME is not
   * proof the file behind it is actually good. Try each ranked candidate in order. 3.1.327 only
   * required >=300x150, which a SECOND real capture showed is exactly the broken placeholder's
   * own height (150>=150 is true) - it was accepted as "plausible" on that technicality and
   * sample_url never got tried at all. A candidate must now actually beat the caller's current
   * best (minArea, e.g. the thumbnail already on screen) to be accepted - "plausible" is not
   * good enough, it has to be a real upgrade - so a near-miss placeholder no longer stops the
   * loop from reaching a genuinely better candidate further down the ranked list. */
  sieveInfo={step:'SIEVE_CANDIDATES',sieve:m.name,files:[]};
  for(const candidate of ranked){
   /* a video post's 'original' is the video itself: not probed as a picture; kept for HIB395_FIRST_OR_HALF_FRAME */
   if(/\.(?:mp4|webm|m4v|mov)(?:[?#]|$)/i.test(String(candidate.url))){if(!sieveVideo)sieveVideo=candidate.url;sieveInfo.files.push({quality:candidate.quality,url:String(candidate.url).split('?')[0],size:'video file'});continue;}
   const probed=await probe(candidate.url);
   sieveInfo.files.push({quality:candidate.quality,url:String(candidate.url).split('?')[0],size:probed?[probed.width,probed.height]:'not a picture / did not load'});
   const big=probed&&probed.width>=300&&probed.height>=150&&probed.width*probed.height>minArea;
   console.info('[HIB IMAGE VERIFY]',{status:big?'SIEVE_CANDIDATE_VERIFIED':(probed?'SIEVE_CANDIDATE_TOO_SMALL':'SIEVE_CANDIDATE_UNLOADABLE'),destination:dest,sieve:m.name,quality:candidate.quality,candidate:candidate.url,dimensions:probed?[probed.width,probed.height]:null});
   if(big)return probed;
  }
  return null;
 }catch(error){console.info('[HIB IMAGE VERIFY]',{status:'SIEVE_RESOLVE_ERROR',destination:dest,error:String(error)});sieveInfo={step:'SIEVE_RESOLVE_ERROR',error:String(error).slice(0,120)};return null;}
}
async function destinationPoster(card,originalUrl,explicitUrl){
  const dest=destinationOf(card,explicitUrl);
  if(!dest){console.info('[HIB IMAGE VERIFY]',{status:'DISCOVERY_SKIPPED',reason:'NO_SAME_ORIGIN_DESTINATION',original:originalUrl});return null;}
  const key=dest+"|"+(originalUrl||"");
  if(posterCache.has(key)){
   const entry=posterCache.get(key);
   const ageMs=Math.max(0,Date.now()-entry.createdAt);
   const isUpgrade=!!entry.value?.url&&entry.value.url!==originalUrl;
   if(isUpgrade&&ageMs<POSITIVE_POSTER_TTL_MS){
    console.info('[HIB IMAGE VERIFY]',{status:'DISCOVERY_SKIPPED',reason:'VERIFIED_UPGRADE_CACHE_HIT',destination:dest,original:originalUrl,candidate:entry.value.url,dimensions:[entry.value.width,entry.value.height],cacheAgeMs:ageMs,cacheTtlMs:POSITIVE_POSTER_TTL_MS});
    return entry.value;
   }
   posterCache.delete(key);
   console.info('[HIB IMAGE VERIFY]',{status:'CACHE_INVALIDATED',reason:isUpgrade?'EXPIRED':'NOT_AN_UPGRADE',destination:dest,original:originalUrl,cacheAgeMs:ageMs});
  }
  if(posterPending.has(key)){
   console.info('[HIB IMAGE VERIFY]',{status:'DISCOVERY_PENDING',reason:'JOIN_IN_FLIGHT',destination:dest,original:originalUrl});
   return posterPending.get(key);
  }
  console.info('[HIB IMAGE VERIFY]',{status:'DISCOVERY_STARTED',destination:dest,original:originalUrl});
  const work=(async()=>{
   const started=performance.now();
   try{const od=await probe(originalUrl);if(od)origDims.set(originalUrl,{width:od.width,height:od.height});}catch{}
   console.info('[HIB IMAGE VERIFY]',{status:'PAGE_FETCH_STARTED',destination:dest});
   const page=await fetchPosterDocument(dest,'destination');
   console.info('[HIB IMAGE VERIFY]',{status:page?'PAGE_FETCH_SUCCEEDED':'PAGE_FETCH_FAILED',destination:dest,ms:Math.round(performance.now()-started)});
   if(!page){
    console.info('[HIB RC242 META]',{stage:'PAGE_UNAVAILABLE',destination:dest,ms:Math.round(performance.now()-started)});
    try{
     const result=await browser.runtime.sendMessage({type:'hib-rc248-existing-tab-poster-metadata',url:dest});
     console.info('[HIB IMAGE VERIFY]',{status:'RENDERED_TAB_LOOKUP',destination:dest,result:result?.error||'FOUND',count:result?.images?.length||0});
     if(result?.images?.length){
      const original=await probe(originalUrl);
      const entries=result.images.map(x=>({url:x.url,source:'RENDERED_TAB_METADATA',rank:12})).filter(x=>isEquivalentArt(originalUrl,x.url,x.source,x));
      for(const entry of entries.slice(0,6)){
       const tested=await probe(entry.url);
       console.info('[HIB IMAGE VERIFY]',{status:'RENDERED_TAB_CANDIDATE',url:entry.url,loaded:!!tested,dimensions:tested?[tested.width,tested.height]:null,identityMatch:true});
       if(tested&&original&&tested.width*tested.height>original.width*original.height)return {...tested,...entry};
      }
     }
    }catch(e){console.info('[HIB IMAGE VERIFY]',{status:'RENDERED_TAB_LOOKUP_FAILED',error:String(e)});}
    return null;
   }
   const verified=[];
   async function check(entries,stage){
    const unique=[...new Map(entries.map(x=>[x.url,x])).values()].slice(0,14);
    console.info('[HIB IMAGE VERIFY]',{status:'CANDIDATES_FOUND',stage,destination:dest,count:unique.length,candidates:unique.map(x=>({source:x.source,url:x.url,rank:x.rank,identityMatch:isEquivalentArt(originalUrl,x.url,x.source,x)})),ms:Math.round(performance.now()-started)});
    const found=await Promise.all(unique.map(async entry=>{
     const result=await probe(entry.url);return result?{...result,...entry}:null;
    }));
    verified.push(...found.filter(Boolean));
    /* HIB395_POSTER_IN_TRACE: what the card's own page offered (source, size, same art or not) goes into the image diagnostics capture too */
    try{(posterInfo[dest]=posterInfo[dest]||[]).push({stage,files:unique.map((entry,i)=>({source:entry.source,url:String(entry.url).split('?')[0],size:found[i]?[found[i].width,found[i].height]:'did not load',sameArt:isEquivalentArt(originalUrl,entry.url,entry.source,entry)}))});}catch(_){}
    console.info('[HIB IMAGE VERIFY]',{status:'CANDIDATES_PROBED',stage,destination:dest,results:unique.map((entry,i)=>({source:entry.source,url:entry.url,loaded:!!found[i],dimensions:found[i]?[found[i].width,found[i].height]:null,identityMatch:isEquivalentArt(originalUrl,entry.url,entry.source,entry),rank:entry.rank})),ms:Math.round(performance.now()-started)});
    const valid=found.filter(x=>x&&x.width>=300&&x.height>=150&&x.rank>=3
      &&isEquivalentArt(originalUrl,x.url,x.source,x));
    valid.sort((a,b)=>b.width*b.height-a.width*a.height || b.rank-a.rank);
    console.info('[HIB RC242 META]',{stage,destination:dest,ms:Math.round(performance.now()-started),
      candidates:unique.length,verified:found.filter(Boolean).length,matched:valid.length,
      rejected:found.filter(x=>x&&!isEquivalentArt(originalUrl,x.url,x.source,x))
       .map(x=>({source:x.source,url:x.url}))});
    return valid[0]||null;
   }
   // Page metadata first: an embedded player must never hold this result hostage.
   const pagePoster=await check(extractPosterCandidates(page.doc,page.base,false),'DESTINATION_METADATA');
   // Original-size matches must never short-circuit image upgrade discovery.
   // A genuine upgrade remains eligible for the fast metadata-first exit.
   if(pagePoster&&pagePoster.url!==originalUrl){console.info('[HIB RC240 POSTER]',{destination:dest,selected:pagePoster,seen:verified.map(x=>({source:x.source,resolution:[x.width,x.height],url:x.url}))});return pagePoster;}
   if(pagePoster)console.info('[HIB IMAGE VERIFY]',{status:'ORIGINAL_MATCH_CONTINUING',destination:dest,source:pagePoster.source});
   const variants=await check(imageVariants(originalUrl),'ORIGINAL_URL_VARIANTS');
   const originalProbe=variants?await probe(originalUrl):null;
   const largerVariant=variants&&(!originalProbe||variants.width*variants.height>originalProbe.width*originalProbe.height);
   if(variants&&!largerVariant)console.info('[HIB IMAGE VERIFY]',{status:'CANDIDATE_REJECTED',reason:'NOT_LARGER_THAN_ORIGINAL',candidate:variants.url,dimensions:[variants.width,variants.height],originalDimensions:originalProbe?[originalProbe.width,originalProbe.height]:null});
   if(largerVariant&&variants.url!==originalUrl){console.info('[HIB RC240 POSTER]',{destination:dest,selected:variants,seen:verified.map(x=>({source:x.source,resolution:[x.width,x.height],url:x.url}))});return variants;}
   const embeds=parsePlayerIframes(page.doc,page.base);
   console.info('[HIB IMAGE VERIFY]',{status:'EMBED_DISCOVERY_STARTED',destination:dest,iframeCount:embeds.length,iframes:embeds});
   const iframeCandidates=await Promise.all(embeds.map(async url=>{
    const embed=await fetchPosterDocument(url,'embed',dest);
    return embed?extractPosterCandidates(embed.doc,embed.base,true):[];
   }));
   const embedPoster=await check(iframeCandidates.flat(),'EMBED_METADATA');
   console.info('[HIB RC240 POSTER]',{destination:dest,selected:embedPoster,seen:verified.map(x=>({source:x.source,resolution:[x.width,x.height],url:x.url}))});
   return (embedPoster&&embedPoster.url!==originalUrl?embedPoster:null)||pagePoster||null;
  })();
  posterPending.set(key,work);
  try{
   const value=await work;
   // Do not let a failed discovery or the original thumbnail suppress a retry.
   const isUpgrade=!!value?.url&&value.url!==originalUrl;
   if(isUpgrade){
    posterCache.set(key,{value,createdAt:Date.now()});
    console.info('[HIB IMAGE VERIFY]',{status:'UPGRADE_CACHED',destination:dest,original:originalUrl,candidate:value.url,dimensions:[value.width,value.height],cacheTtlMs:POSITIVE_POSTER_TTL_MS});
   }else{
    posterCache.delete(key);
    console.info('[HIB IMAGE VERIFY]',{status:'FALLBACK_NOT_CACHED',reason:value?'ORIGINAL_IMAGE':'NO_MATCHING_CANDIDATE',destination:dest,original:originalUrl});
   }
   console.info('[HIB IMAGE VERIFY]',{status:value?'CANDIDATE_VALIDATED':'NO_MATCHING_CANDIDATE',destination:dest,original:originalUrl,selected:value?.url||null,dimensions:value?[value.width,value.height]:null});
   return value;
  }
  finally{posterPending.delete(key);}
 }
 // Spinner lives on the physical thumbnail while preparing, not in the full viewer.
 let pendingCard=null,pendingSpinner=null,pendingRun=0;
   /* ===== END 4F — DESTINATION DISCOVERY / RC248 FALLBACK ===== */
  /* ===== START 4G — PENDING RESOLUTION / ORIGINAL FALLBACK ===== */
function endPending(){
  pendingSpinner?.remove();pendingSpinner=null;pendingCard=null;
 }
 function beginPending(card){
  pendingCard=card||null;
  const img=card?.querySelector('img');const target=img||card;
  if(!target)return;
  const rect=target.getBoundingClientRect();
  if(rect.width<30||rect.height<30)return;
  const spinner=document.createElement('div');spinner.dataset.hibPreviewSpinner='1';
  spinner.style.cssText='position:fixed;pointer-events:none;z-index:2147483645;display:grid;place-items:center;background:#0006;border-radius:4px;';
  Object.assign(spinner.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});
  const ring=document.createElement('div');ring.style.cssText='box-sizing:border-box;width:35px;height:35px;border:4px solid #ffffff75;border-top-color:#00c8ee;border-radius:50%;animation:hib-preview-spin .65s linear infinite;';
  const style=document.createElement('style');style.textContent='@keyframes hib-preview-spin{to{transform:rotate(360deg)}}';
  spinner.append(style,ring);document.documentElement.append(spinner);pendingSpinner=spinner;
 }
 /* HIB395_FIRST_OR_HALF_FRAME: a video post has no still bigger than its card preview (Sankaku: the API's only file is the video). The user found the card
  * thumbnail is the video's FIRST frame or its HALFWAY frame. Only those two frames are compared with the card thumbnail (shrunk to 32x18); the one that
  * matches is opened at full size (max 1920 wide). Neither matches, or no answer within the time limit = null, the card preview stays. */
 function firstOrHalfFrame(videoUrl,thumbUrl,budgetMs){
  const W=32,H=18;
  const sig=src=>{const c=document.createElement('canvas');c.width=W;c.height=H;const x=c.getContext('2d',{willReadFrequently:true});x.drawImage(src,0,0,W,H);return x.getImageData(0,0,W,H).data;};
  const diff=(a,b)=>{let t=0;for(let i=0;i<a.length;i+=4)t+=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);return Math.round(t/(W*H*3)*10)/10;};
  return new Promise(resolve=>{
   const info={checked:[]};let done=false;
   const video=document.createElement('video');video.muted=true;video.preload='auto';video.playsInline=true;video.crossOrigin='anonymous';
   // a video that is not in the page may keep showing its old frame after a seek: it is placed in the page, 2x2 px, invisible, for the check
   video.style.cssText='position:fixed!important;left:0!important;top:0!important;width:2px!important;height:2px!important;opacity:0!important;pointer-events:none!important;z-index:-1!important;';
   (document.body||document.documentElement).appendChild(video);
   const finish=(frame,why)=>{if(done)return;done=true;clearTimeout(timer);try{video.pause();video.removeAttribute('src');video.load();video.remove();}catch(_){}resolve({frame,info:{...info,why}});};
   const timer=setTimeout(()=>finish(null,'time limit'),budgetMs);
   const ref=new Promise(res=>{const im=new Image();im.crossOrigin='anonymous';im.onload=()=>{try{res(sig(im));}catch(_){res(null);}};im.onerror=()=>res(null);im.src=thumbUrl;});
   /* 'seeked' can come before the new frame is shown (the old frame was read: a false 'no match'): wait for the frame itself (requestVideoFrameCallback), 400 ms at most */
   const seek=t=>new Promise(r=>{let sk=false,fr=!video.requestVideoFrameCallback;const end=()=>{if(sk&&fr)r(true);};
    if(!fr)video.requestVideoFrameCallback(()=>{fr=true;end();});
    const on=()=>{video.removeEventListener('seeked',on);sk=true;setTimeout(()=>{fr=true;end();},400);end();};video.addEventListener('seeked',on);
    try{video.currentTime=t;}catch(_){video.removeEventListener('seeked',on);r(false);}});
   const grab=()=>{const w=Math.min(1920,video.videoWidth),h=Math.round(w*video.videoHeight/video.videoWidth);const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(video,0,0,w,h);c.toBlob(b=>finish(b?{src:URL.createObjectURL(b),width:w,height:h}:null,b?'matched':'frame could not be saved'),'image/webp',.92);};
   video.addEventListener('error',()=>finish(null,'video did not load'),{once:true});
   video.addEventListener('loadeddata',async()=>{
    try{
     const r=await ref;if(!r){finish(null,'card thumbnail could not be read');return;}
     const D=Number.isFinite(video.duration)&&video.duration>0?video.duration:0;
     // first frame: the one shown now (no seek). Halfway: Firefox shows a wrong (old) picture after the FIRST seek of a freshly loaded video
     // (tested in Firefox 160: every later seek is right), so one warm-up seek just before the halfway point is made first.
     const s0=sig(video);let d=diff(s0,r);info.checked.push({frame:'first',at:0,difference:d});
     if(d<=20){grab();return;}
     if(D&&!done){
      const t=D/2;await seek(Math.max(0,t-1));if(done)return;await seek(t);const s1=sig(video);
      d=diff(s1,r);info.checked.push({frame:'half',at:Math.round(t*10)/10,difference:d});
      if(d<=20&&!done){grab();return;}
     }
     finish(null,'neither the first nor the halfway frame looks like the card thumbnail');
    }catch(e){finish(null,'error '+String(e).slice(0,80));}
   },{once:true});
   video.src=videoUrl;video.load();
  });
 }
 function extractFrame(url){
  if(frameCache.has(url))return Promise.resolve(frameCache.get(url));
  if(pendingFrames.has(url))return pendingFrames.get(url);
  const task=new Promise(resolve=>{
   const video=document.createElement('video');video.muted=true;video.preload='auto';video.playsInline=true;
   video.crossOrigin='anonymous';
   let done=false;
   const timer=setTimeout(()=>finish(null),20000);
   function finish(value){
    if(done)return;done=true;clearTimeout(timer);
    video.pause();video.removeAttribute('src');video.load();resolve(value);
   }
   video.addEventListener('error',()=>finish(null),{once:true});
   video.addEventListener('loadedmetadata',()=>{
    if(!video.videoWidth||!video.videoHeight)return finish(null);
    const d=Number.isFinite(video.duration)?video.duration:2;
    try{video.currentTime=Math.max(0,Math.min(10,d>0?d*.1:10));}catch{finish(null);}
   },{once:true});
   video.addEventListener('seeked',()=>{
    try{
     const w=Math.min(1920,video.videoWidth),h=Math.round(w*video.videoHeight/video.videoWidth);
     const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
     const ctx=canvas.getContext('2d');ctx.drawImage(video,0,0,w,h);
     canvas.toBlob(blob=>finish(blob?{src:URL.createObjectURL(blob),width:w,height:h}:null),'image/webp',.9);
    }catch{finish(null);}
   },{once:true});
   video.src=url;video.load();
  });
  pendingFrames.set(url,task);
  return task.finally(()=>pendingFrames.delete(url));
 }
 // RC239 PROTECTED VIEWER WORKFLOW (NOT CPCR): first click owns its card's
 // preparation. No additional click may start a second job until completion.
 // The original thumbnail is authoritative even if only 300px wide. Video-frame
 // fallback is permitted only for truly tiny stills (below 300px wide) and
 // must never overwrite a usable matching poster just for larger dimensions.
 async function openStill(media){
  if(!acceptableStill(media.src)||pendingCard){console.info('[HIB IMAGE VERIFY]',{status:'DISCOVERY_SKIPPED',reason:pendingCard?'BUSY':'INVALID_TARGET',original:media.src});return;}
  const run=++pendingRun;
  beginPending(media.card);
  let best={url:media.src,width:media.natural[0]||0,height:media.natural[1]||0};
  try{
   const original=await probe(media.src);
   if(original)best=original;
   console.info('[HIB IMAGE VERIFY]',{status:original?'TARGET_VERIFIED':'TARGET_DETECTED',original:media.src,dimensions:[best.width,best.height],destination:destinationOf(media.card,media.destination)});
   const dest=destinationOf(media.card,media.destination);
   const sieveResult=await Promise.race([sieveResolve(dest,best.width*best.height),new Promise(resolve=>setTimeout(()=>resolve(null),6000))]);
   traceQuality(media,'SIEVE_OUTCOME',{sieve:sieveInfo||{step:'timed out (6 s)'}});
   let posterTask=null,posterResult=null;
   const timedOut={timeout:true};
   if(sieveResult&&sieveResult.width>=300&&sieveResult.height>=150&&sieveResult.width*sieveResult.height>best.width*best.height){
    best=sieveResult;
    traceQuality(media,'SIEVE_SELECTED',{resolvedImageUrl:best.url,resolvedResolution:[best.width,best.height]});
   }else{
    // HIB 3.1.326: record WHY a sieve candidate was rejected (too small, or not an upgrade over
    // the current best) - previously this case left no trace at all in qualityTraces, which is
    // exactly the detail needed to diagnose a "sieve found something but it didn't get used" report.
    if(sieveResult)traceQuality(media,'SIEVE_REJECTED',{resolvedImageUrl:sieveResult.url,resolvedResolution:[sieveResult.width,sieveResult.height],currentBestResolution:[best.width,best.height],reason:(sieveResult.width<300||sieveResult.height<150)?'below minimum size':'not larger than current best'});
   // Protect responsiveness: use the card image if the destination takes too long.
   posterTask=destinationPoster(media.card,media.src,media.destination);
   const waitStart=performance.now();
   const sankakuPost=/^https?:\/\/[^/]*sankakucomplex\.com\/(?:en\/)?posts\/[^/?#]+/i.test(dest||'');const posterWaitMs=sankakuPost?10000:3200;posterResult=await Promise.race([posterTask,new Promise(resolve=>setTimeout(()=>resolve(timedOut),posterWaitMs))]);
   const poster=posterResult===timedOut?null:posterResult;
   traceQuality(media,'PAGE_PICTURES',{page:posterInfo[dest]||(posterResult===timedOut?'still searching':'none found')});
   console.info('[HIB IMAGE VERIFY]',{status:posterResult===timedOut?'DISCOVERY_TIMEOUT':poster?'CANDIDATE_RETURNED':'NO_MATCHING_CANDIDATE',waitMs:Math.round(performance.now()-waitStart),destination:dest,candidate:poster?.url||null,dimensions:poster?[poster.width,poster.height]:null});
   if(poster&&poster.width>=300&&poster.height>=150&&poster.width*poster.height>best.width*best.height){
    best=poster;
    traceQuality(media,'POSTER_SELECTED',{resolvedImageUrl:best.url,resolvedResolution:[best.width,best.height]});
   }else{
    // RC241 UNIVERSAL THUMB-PAIR: only same-basename _thumb image variants.
    // Carousel cards used the correct 1.jpg on fast
    // clicks, but intermittently fell back to 1_thumb.jpg after hover.
    // Probe the exact matching sibling, never unrelated screenshots.
    const sibling=/\_thumb\.(?:jpe?g|webp|png)(?:[?#]|$)/i.test(media.src)
     ?[media.src.replace(/_thumb(?=\.(?:jpe?g|webp|png)(?:[?#]|$))/i,'')]:[];
    const alternatives=await Promise.all([...sibling,...candidates(media.src)].map(probe));
    for(const alt of alternatives)
     if(alt&&alt.width*alt.height>best.width*best.height)best=alt;
   }
   }
   if(sieveVideo&&run===pendingRun&&best.width*best.height<1280*720){   // HIB395_FIRST_OR_HALF_FRAME
    const m=await firstOrHalfFrame(sieveVideo,media.src,6000);
    traceQuality(media,'VIDEO_POST_FRAME',{video:String(sieveVideo).split('?')[0],frame:m.frame?[m.frame.width,m.frame.height]:null,match:m.info});
    if(m.frame&&m.frame.width*m.frame.height>best.width*best.height)best={url:m.frame.src,width:m.frame.width,height:m.frame.height};
   }
   // Video is a last resort, not an unconditional resolution upgrade.
   if(best.width>0&&best.width<300){
    const video=previewSource(media)||await Promise.race([
     destinationVideo(media.card,media.destination),new Promise(resolve=>setTimeout(()=>resolve(null),900))
    ]);
    if(video){
     const frame=await Promise.race([extractFrame(video),new Promise(resolve=>setTimeout(()=>resolve(null),1800))]);
     if(frame&&frame.width>=300&&frame.height>=150){
      // A frame is not proven visually equivalent. Keep existing recognizable
      // imagery unless the original image is effectively unusable (<150px).
      if(best.width<150){best={url:frame.src,width:frame.width,height:frame.height};}
     }
    }
   }
   if(run!==pendingRun)return;
   console.info('[HIB IMAGE VERIFY]',{status:best.url!==media.src?'HIGH_RES_SELECTED':'ORIGINAL_VERIFIED',original:media.src,selected:best.url,dimensions:[best.width,best.height],note:'HIGH_RES_SELECTED means dimension/selection checks passed; artwork equivalence is not proven by loading alone'});
   console.info('[HIB RC239 QUALITY] PREVIEW_READY',{thumbnail:media.src,selected:best.url,dimensions:[best.width,best.height]});
   const token=show(media);
   if(token===serial&&photo){photo.src=best.url;console.info('[HIB RC239 QUALITY] POPUP_OPENED',{selected:best.url});}
   /* HIB 3.1.333: a real post title in the viewer's own title bar, independent of whichever image
    * candidate (sieve/heuristic/dynamic-gallery) ends up winning. One extra request per post,
    * cached the same way/TTL as the poster-upgrade cache so reopening the same card shortly after
    * does not repeat it; document.title (the search-grid page, not the post) is used immediately
    * as a placeholder until the real one arrives. */
   if(hib219Handle)hib219Handle.setTitle(document.title);
   if(dest){
    const cached=destTitleCache.get(dest);
    if(cached&&Date.now()-cached.at<POSITIVE_POSTER_TTL_MS){
     if(token===serial&&hib219Handle?.isCurrent?.())hib219Handle.setTitle(cached.title);
    }else{
     fetchPosterDocument(dest,'destination').then(page=>{
      const title=page?.doc?.title;
      if(!title)return;
      destTitleCache.set(dest,{title,at:Date.now()});
      if(token===serial&&hib219Handle?.isCurrent?.())hib219Handle.setTitle(title);
     }).catch(()=>{});
    }
   }
   if(posterResult===timedOut){
    // The wait ended first: the viewer is already open with the thumbnail. A larger verified image that arrives later replaces it.
    posterTask.then(late=>{
     if(late&&late.width>=300&&late.height>=150&&late.width*late.height>best.width*best.height&&photo&&token===serial&&host&&host.isConnected){
      best=late;photo.src=late.url;
      console.info('[HIB IMAGE VERIFY]',{status:'LATE_UPGRADE_APPLIED',selected:late.url,dimensions:[late.width,late.height]});
     }
    }).catch(()=>{});
   }
   // Always tried, regardless of which candidate is already shown: the dynamic-gallery check is
   // the only one of the three that can see a site's own post-render image swap, so it can still
   // find a genuine upgrade even when the sieve/heuristic candidate already looked acceptable.
   // HIB 3.1.329: this is the only step that can ever see a site's post-render true original (the
   // sieve/heuristic candidates above only ever see what a static fetch() can read, never what the
   // page's own JS swaps in afterward) - but it was never traced either way, so a diagnostics
   // capture taken before it finishes (it opens a real hidden tab, several seconds) showed nothing
   // about it at all. Both outcomes are now recorded.
   dynamicGalleryResolve(dest,media.src).then(late=>{
    if(late&&late.width>=300&&late.height>=150&&late.width*late.height>best.width*best.height&&photo&&token===serial&&host&&host.isConnected){
     best=late;photo.src=late.url;
     console.info('[HIB IMAGE VERIFY]',{status:'DYNAMIC_GALLERY_UPGRADE_APPLIED',selected:late.url,dimensions:[late.width,late.height]});
     traceQuality(media,'DYNAMIC_GALLERY_UPGRADE_APPLIED',{resolvedImageUrl:late.url,resolvedResolution:[late.width,late.height]});
    }else if(late){
     traceQuality(media,'DYNAMIC_GALLERY_NOT_BETTER',{resolvedImageUrl:late.url,resolvedResolution:[late.width,late.height],currentBestResolution:[best.width,best.height]});
    }else{
     traceQuality(media,'DYNAMIC_GALLERY_NO_RESULT',{currentBestResolution:[best.width,best.height]});
    }
   }).catch(()=>{});
   traceQuality(media,'PREVIEW_OPENED',{resolvedImageUrl:best.url,resolvedResolution:[best.width,best.height]});
  }catch(error){
   console.warn('[HIB RC239 QUALITY] PREPARE_FAILED',String(error));
   if(run===pendingRun){const token=show(media);if(token===serial&&photo)photo.src=media.src;}
  }finally{if(run===pendingRun)endPending();}
 }
 const inViewer=e=>!!host&&e.composedPath().includes(host);
 function suppress(e){
  /* HIB395_OPENING_CLICK_KEEPS_VIEWER: on Windows the contextmenu of a right-click comes when the button is RELEASED. HIB opens the viewer on button-down,
   * under the pointer, so that release landed inside the viewer and the viewer took it as "right-click on the viewer = close": it vanished as soon as
   * the button was let go. The contextmenu that ends the SAME right-click HIB opened the viewer with is swallowed; the next right-click closes as before. */
  if(e.type==='pointerdown'||e.type==='mousedown'){if(e.type==='pointerdown')openingGesture=false;}
  else if(e.type==='contextmenu'&&openingGesture){openingGesture=false;if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();e.stopPropagation();return;}
  if(e.button!==2||e.shiftKey)return;
  // HIB 3.1.324: the single shared gallery exclusively owns all input
  // occurring inside its window. Never let card/video-site interception
  // preempt gallery image reset, window-focus actions, or fullscreen rules.
  if(inViewer(e))return;
  /* HIB395_OUTSIDE_IS_WINDOW_FOCUS: while a viewer is open, a right-click outside it is the viewer's (it closes it), not a right-click on a new card */
  if(host&&hib219Handle?.isCurrent?.())return;
  // SECTION 5 / VERIFIED VIDEO HANDOFF: the video controller claims only
  // cards whose media source passed its own probe. Image fallback stays intact.
  if(window.__HIB_HOVER_VIDEO__?.claimRightClick(e)){
   claimedAt=Date.now();
   if(e.cancelable)e.preventDefault();
   e.stopImmediatePropagation();e.stopPropagation();
   return;
  }
  const hit=cardAt(e);
  if(!hit)return;
  if(pendingCard){if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();e.stopPropagation();return;}
  if(e.cancelable)e.preventDefault();
  e.stopImmediatePropagation();e.stopPropagation();
  claimedAt=Date.now();
  if(e.type==='pointerdown'){openingGesture=true;openStill(hit);}
 }
 /* HIB395_HANDLERS_FIRST: the rest of a right-click that HIB took for a card (button-up and auxclick) is not handed to the page either: an advert listening
  * to mouseup / pointerup / auxclick otherwise still sent the tab to an advert. Only within 1.5 s of HIB's own claim, only for the right button. */
 let claimedAt=0,openingGesture=false;
 function swallowRest(e){
  if(e.button!==2||Date.now()-claimedAt>1500)return;
  if(e.cancelable)e.preventDefault();
  e.stopImmediatePropagation();e.stopPropagation();
 }
 /* ========================================================================
  * RC240 CRITICAL CROSS-SITE INTERACTION ISOLATION — DO NOT REMOVE.
  * This image viewer is now packaged on <all_urls> for opt-in discovery.
  * It MUST NOT install any capturing mouse/pointer/key listener, overlay,
  * observer or DOM mutation until HIB's authoritative activation is true.
  * RC239 broke chatgpt.com Settings because globally executing scripts
  * changed unrelated sites' interaction surfaces. This guard is mandatory.
  * CPCR and RC239.1 protections remain entirely independent/unchanged.
  * ======================================================================== */
 let viewerActive=false;
 const viewerEvents=[];
   /* ===== END 4G — PENDING RESOLUTION / ORIGINAL FALLBACK ===== */
  /* ===== START 4H — SITE ACTIVATION / EVENT GATES ===== */
/* HIB395_HANDLERS_FIRST: the listeners used to be added only AFTER the activation answer came back from the background (an async round trip), so
  * the page's own scripts had already registered theirs: an advert's window-capture mousedown/pointerdown/contextmenu handler then saw the right-click
  * BEFORE HIB and either stopped it (nothing opened) or sent the tab to an advert (tab-under) the moment the viewer opened. Listeners registered at
  * document_start run before every page script's listener. They are added once, at once, and do nothing at all until the site is switched on, so the
  * RC240 rule above (no interaction change on a site that is not switched on) still holds; this script is also only injected on switched-on sites. */
 let viewerListening=false;
 function listenEarly(){
  if(viewerListening)return;viewerListening=true;
  for(const [type,handler] of viewerEvents)window.addEventListener(type,e=>{if(viewerActive)handler(e);},true);
 }
 function setViewerGate(active){
  if(active===viewerActive)return;
  viewerActive=active;
  if(!active){++pendingRun;endPending();close();}
 }
 async function refreshViewerGate(){
  try {
   const [result, stored] = await Promise.all([
    browser.runtime.sendMessage({
     type:'hib-rc153-read-activation',
     host:location.hostname
    }),
    browser.storage.local.get('hibImageSiteHosts')
   ]);
   const normalizeHost = value => String(value || '').trim()
    .toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
   const host = normalizeHost(location.hostname);
   const imageEnabled = Object.entries(stored.hibImageSiteHosts || {})
    .some(([key, value]) => value === true && normalizeHost(key) === host);
   setViewerGate(imageEnabled);
  } catch (_) {
   setViewerGate(false);
  }
 }
 viewerEvents.push(['pointerdown',suppress],['mousedown',suppress],['contextmenu',suppress],['pointerup',swallowRest],['mouseup',swallowRest],['auxclick',swallowRest],['click',swallowRest]);
 // HIB 3.1.325: HIB Gallery alone owns outside-click and keyboard dismissal.
 // Card discovery must not close the shared window through competing handlers.
 // Ctrl + Right Shift = the same as a right-click on the card under the pointer (image popup; closes the popup when it is open).
 // The video hover script sees the key first and takes it when that card's video is verified after the hover.
 let lastPtr={x:-1,y:-1,t:null};
 viewerEvents.push(['pointermove',e=>{lastPtr={x:e.clientX,y:e.clientY,t:e.target};}]);
 viewerEvents.push(['keydown',e=>{
  if(!(e.code==='ShiftRight'||(e.key==='Shift'&&e.location===2))||!e.ctrlKey||e.altKey||e.metaKey||e.repeat)return;
  if(host){return;}
  if(pendingCard)return;
  const el=document.elementFromPoint(lastPtr.x,lastPtr.y)||lastPtr.t;
  const hit=el?cardAt({target:el,clientX:lastPtr.x,clientY:lastPtr.y}):null;
  if(hit){e.preventDefault();e.stopImmediatePropagation();openStill(hit);}
 }]);
 /* HIB 3.1.303: this called fit()/size() on window resize - neither function exists anywhere in
  * this file (confirmed by search), so this has always thrown ReferenceError: size is not defined
  * and never actually resized anything. Removed rather than guessing a reimplementation. */
 viewerEvents.push(['pagehide',()=>{++pendingRun;endPending();close();}]);
 listenEarly();
 browser.storage.onChanged.addListener((change,area)=>{
  if(area==='local'&&['enabledSites','siteMediaModes','hibRc139ScanVideoHosts','hibImageSiteHosts'].some(k=>k in change))refreshViewerGate();
 });
 refreshViewerGate();

})();

/* ===== END 4H — SITE ACTIVATION / EVENT GATES ===== */
/* ===== END SECTION 4 — IMAGE DISCOVERY AND POPUP ===== */
