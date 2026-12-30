"use strict";
/* ===== START SECTION 5 — HOVER VIDEO PLAYER / RC250 STAGE 1 =====
 * Authority: opt-in HIB video activation only. Uses Stage 1 CPCR read-only.
 * The card detector, image resolver, Imagus handoff and navigation are untouched.
 * RC256 Stage 2 extracts card destinations.
 * The original Imagus spinner is shown during extraction; leave cancels pending
 * hover. No video can be marked READY without Stage 3 verification.
 * No tabs, page navigation, remote HTML crawling, or automatic playback.
 * This is a conservative first stage: player adapters will be reintroduced
 * in later TEST builds after their existing behavior is verified.
 */
/* VIDEO FINAL (RC507) - what this file does besides the original hover flow: marks (minus / apostrophe, hidden when a fixed bar covers them, RC487), cached-card right-click
 * open (hibOpenVerified, spinner lock RC469, open breadcrumbs RC504), stale / dead address refresh (fast refresh via the background scan, hibKnownSource), fresh-link relay for a
 * playing video (hib-need-fresh-source, RC486/RC498), address expiry rules (hibUrlExpired: unix stamps in query / path, signing-time stamps RC469/RC471), page-video right-click gate. */
(async()=>{
 const act=await browser.runtime.sendMessage({type:'hib-rc153-read-activation',host:location.hostname}).catch(()=>null);
 if(!act?.effectiveVideoEnabled)return;
 /* Prevent duplicate timers and listeners from reinjection. */
 if(window.__hibHoverVideoInitV394)return;
 window.__hibHoverVideoInitV394=true;
 const DELAY_KEY='hibHoverVideoDelaySeconds';
 let delay=3;   // HIB 3.1.91: default hover time 3 s (was 2); a value the user saved in the toolbar popup always wins
 try{const values=await browser.storage.local.get(DELAY_KEY);const v=Number(values[DELAY_KEY]);if(Number.isInteger(v)&&v>=1&&v<=10)delay=v;}catch{}
 /* HIB 3.1.56: how a verified plain video file opens. 'rightclick' (default, the same gesture as the user's Imagus Reborn setting) or 'hover' (opens by itself once verified). Set in Tools. */
 const TRIGGER_KEY='hibDirectOpenTrigger';
 let directOpenTrigger='rightclick';
 /* 3.1.142: the Tools option was removed; plain videos open on right-click (the stored hover value is ignored) */
 browser.storage.onChanged.addListener(()=>{});
 browser.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes[DELAY_KEY]){const v=Number(changes[DELAY_KEY].newValue);delay=Number.isInteger(v)&&v>=1&&v<=10?v:3;if(hovered?.element?.isConnected)enter(hovered);}
 });
 const mediaPattern=/\.(?:mp4|m4v|webm|ogv|mov|mkv|m3u8)(?:[?#]|$)/i;
 const validURL=(raw)=>{try{const u=new URL(raw,document.baseURI);return /^https?:$/.test(u.protocol)&&mediaPattern.test(u.pathname)?u.href:null;}catch{return null;}};
 const stage=()=>window.__HIB_CARD_STAGE_1__;
 // RC281: image-viewer interaction has priority over video-card hover.
 /* HIB 3.0.7.7: the HIB VIDEO PLAYER window counts as "a viewer is open" too (it used to be only the image viewer): while it is open - or still opening, its window exists
 * from the first moment - hovering cards behind it starts nothing, so no scans or auto-opens pile up to fire when it is closed. */
 const hibViewerOpen=()=>!!document.querySelector('[data-hib-rc215-viewer="1"],#hib-v101-player');

 // RC253: resolve a destination only when it is actually represented by this
 // physical card. Do not follow unrelated page, sidebar, or recommendation links.
 function destinationOf(card){
  if(card?.url)return card.url;
  const root=card?.element;if(!(root instanceof Element))return '';
  const links=[...(root.matches('a[href]')?[root]:root.querySelectorAll('a[href]'))];
  if(!links.length){const parent=root.closest('a[href]');if(parent)links.push(parent);}
  const normalized=new Set();
  for(const link of links){try{const url=new URL(link.getAttribute('href'),location.href);if(/^https?:$/.test(url.protocol))normalized.add(url.href);}catch{}}
  return normalized.size===1?[...normalized][0]:'';
 }

 let hovered=null,hoverTimer=null,requestID=0,ready=null,indicator=null,spinner=null;
  // Verified media survives hover departure, window blur and indicator changes.
  const verifiedCards=new WeakMap();
 const verifiedDestinations=new Map();
 const landingDestinations=new Map(); // RC297: cards whose page is a landing page (shown with an apostrophe)
  // RC291: Firefox-managed persistence, isolated from verified playback state.
  // Never rely on persistence to mark a card verified in its current page.
  const RC291_KEY='hibRc291VerifiedEpisodeMedia';
  let rc291Loaded=false;
  let rc291CacheWrite=Promise.resolve();
  /* The cache lives in the extension's storage, which the browser's "clear cookies and site data" does not touch. Each saved entry
   * therefore carries a MARKER that is also kept in the site's own localStorage and in a cookie. Clearing site data or cookies removes the
   * marker, and every entry of that site stops matching: it is not loaded, not tagged, not played, and is deleted on the next write. */
  const HIB_MARK='hibVideoCacheMark',RC291_MAX_AGE=12*3600*1000,RC291_MAX_ENTRIES=150;
  function hibMarkRead(){
    let l=null,c=null;
    try{l=localStorage.getItem(HIB_MARK);}catch{}
    try{const m=document.cookie.match(new RegExp('(?:^|;\\s*)'+HIB_MARK+'=([^;]+)'));c=m&&m[1];}catch{}
    /* RC464: the marker ties saved videos to this site's stored data. The page-storage copy is the key; the cookie copy only has to AGREE when it is present.
     * A site or browser that deletes cookies (pornhub, 'clear cookies on close') used to make every saved video 'foreign' at once: marks vanished and the right-click fell through to the image popup. A missing cookie is simply written again. */
    if(l&&!c){try{document.cookie=HIB_MARK+'='+l+'; max-age=31536000; path=/; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');}catch{}return l;}
    return l&&c&&l===c?l:null;
  }
  const HIB_TAB_MARK='hibVideoCacheTab';
  function hibTabMarkRead(){try{return sessionStorage.getItem(HIB_TAB_MARK);}catch{return null;}}
  function hibTabMarkEnsure(){
    let m=hibTabMarkRead();
    if(m)return m;
    m=Date.now().toString(36)+Math.random().toString(36).slice(2,10);
    try{sessionStorage.setItem(HIB_TAB_MARK,m);}catch{}
    return hibTabMarkRead();
  }
  function hibMarkEnsure(){
    let m=hibMarkRead();
    if(m)return m;
    m=Date.now().toString(36)+Math.random().toString(36).slice(2,10);
    try{localStorage.setItem(HIB_MARK,m);}catch{}
    try{document.cookie=HIB_MARK+'='+m+'; max-age=31536000; path=/; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');}catch{}
    return hibMarkRead();
  }
  const rc291Stale=item=>!Number.isFinite(item.cachedAt)||Date.now()-item.cachedAt>RC291_MAX_AGE||item.cachedAt>Date.now()+60000;   // RC465: an address that ran out is 'stale', not 'bad': the episode stays known (see liveVerified)
  // 'ok' = usable on this page, 'foreign' = another site's entry (left alone unless old), 'bad' = to be deleted
  /* 3.0.7.19: a saved address in an advertising / sponsor folder (…/partners/x.mp4) is never the episode: it is dropped when the cache loads and again when it is about to open */
  const hibAdLikeSource=u=>{try{return /(?:^|[\/_-])(?:ads?|adverts?|advertis(?:e|es|ing|ements?)|promos?|promotions?|preroll|partners?|sponsors?|sponsored|affiliates?)(?:[\/_-]|$)/i.test(new URL(u).pathname);}catch(_){return false;}};
  const rc291State=(key,item)=>{
    if(!key||!item||typeof item!=='object'||typeof item.source!=='string'||item.cacheKey!==key)return 'bad';
    if(hibAdLikeSource(item.source))return 'bad';
    if(rc291Stale(item))return 'bad';
    try{const url=new URL(item.source);if(!(/^https?:$/.test(url.protocol)&&!!item.destination))return 'bad';}catch{return 'bad';}
    if(typeof item.origin!=='string')return 'bad';
    if(item.origin!==location.origin)return 'foreign';
    const m=hibMarkRead();
    const tm=hibTabMarkRead();
    return m&&item.marker===m?'ok':'bad';   // RC449: no per-tab marker - detected videos survive closing the tab (the site-data marker still ties them to the site's cookies/storage)
  };
  const rc291IsValid=(key,item)=>rc291State(key,item)==='ok';
  async function rc291Load(){
    try{
      const data=await browser.storage.local.get(RC291_KEY);
      const entries=data[RC291_KEY];
      if(entries&&typeof entries==='object'&&!Array.isArray(entries)){
        let loaded=0,dropped=0;
        for(const [key,item] of Object.entries(entries)){
          const st=rc291State(key,item);
          if(st==='ok'){verifiedDestinations.set(key,item);loaded++;}
          else if(st==='bad'){delete entries[key];dropped++;}
        }
        if(dropped)await browser.storage.local.set({[RC291_KEY]:entries});
        console.info('[HIB RC291]',{status:'PERSISTENT_CACHE_LOADED',count:loaded,dropped});
      }
    }catch(e){console.warn('[HIB RC291]',{status:'CACHE_READ_FAILED',error:String(e)});}
    finally{rc291Loaded=true;}
  }
  const rc291Loading=rc291Load();
  function rc291Persist(key,record){
    // Serialized read-modify-write avoids two near-simultaneous episodes overwriting one another.
    rc291CacheWrite=rc291CacheWrite.catch(()=>{}).then(async()=>{
      const stored=await browser.storage.local.get(RC291_KEY);
      const entries=stored[RC291_KEY]&&typeof stored[RC291_KEY]==='object'&&!Array.isArray(stored[RC291_KEY])?stored[RC291_KEY]:{};
      entries[key]={...record,origin:location.origin,marker:hibMarkEnsure(),tabMarker:hibTabMarkEnsure()};
      for(const [k,item] of Object.entries(entries))if(rc291State(k,item)==='bad')delete entries[k];
      const keys=Object.keys(entries);
      if(keys.length>RC291_MAX_ENTRIES)for(const k of keys.sort((x,y)=>(entries[x].cachedAt||0)-(entries[y].cachedAt||0)).slice(0,keys.length-RC291_MAX_ENTRIES))delete entries[k];
      await browser.storage.local.set({[RC291_KEY]:entries});
      console.info('[HIB RC291]',{status:'EPISODE_PERSISTED',cacheKey:key});
    }).catch(e=>console.warn('[HIB RC291]',{status:'CACHE_WRITE_FAILED',cacheKey:key,error:String(e)}));
  }

  // RC285: a cache key must identify ONE episode, never a shared collection URL.
  function verifiedDestinationKey(card){
   if(!card?.element)return null;
   try{
    const u=new URL(destinationOf(card),location.href);
     if(!/^https?:$/.test(u.protocol))return null;
     if(u.href===location.href){
      /* WatchHentai current-page episode only; media verification remains mandatory. */
      const root=card.element;
      const episodeLink=root.matches('a.tv-ep-card-link[href]')
       ?root:root.querySelector('a.tv-ep-card-link[href]');
      if(!/^(?:www\.)?watchhentai\.net$/i.test(location.hostname)
         ||!episodeLink||episodeLink.href!==u.href
         ||!/^\/videos\/[^/]+-episode-\d+(?:-[^/]*)?\/?$/i.test(u.pathname))
       return null;
     }
    return 'url:'+u.href;
   }catch{return null;}
  }
  /* RC435  CATEGORY LANDING (row/section aware).
   * When a whole ROW of cards leads to landing pages (no video on any of them), every card of that row must carry the same apostrophe at once,
   * not one card per hover/scan. A category = the cards of one layout (card type + element tag/class signature) that live in the same CONTAINER:
   * the nearest ancestor holding at least HIB_CATEGORY_MIN such cards (a carousel track, a grid). A different row (e.g. a "videos" strip below an
   * "episodes" strip) is another container and is never affected, even when its cards look alike. Once HIB_CATEGORY_MIN different cards of one
   * container were found to be landing pages for the same reason and none of the container's cards is a verified video, the other cards of that
   * container are marked landing too (the same 10-minute entry the single-card mark uses, flagged category:<id>). The marks are withdrawn as soon as
   * one card of the container is verified as a video, or the user clears them. Reasons specific to one card or to the browser (source-down,
   * autoplay-blocked, unsupported-video) never spread. */
  const HIB_CATEGORY_MIN=3,HIB_CATEGORY_HITS=2,hibCategoryIds=new WeakMap();   // >=3 same-layout cards in the container; spread after 2 landing resultslet hibCategoryHits=new WeakMap();   // container -> id ; container -> Map(destination key -> reason)
  let hibCategoryNext=1;
  const hibCategorySig=card=>{
   try{const el=card.element;return String(card.type||'')+'|'+el.tagName.toLowerCase()+'.'+[...el.classList].filter(c=>c&&c.length<60&&!/^(active|current|selected|hover|focus|is-|has-|js-|slick-|owl-|swiper-)/i.test(c)).sort().join('.');}catch(_){return '';}
  };
  function hibCategoryOf(card){
   const sig=hibCategorySig(card);if(!sig||!card?.element)return null;
   for(let a=card.element.parentElement,up=0;a&&a!==document.body&&a!==document.documentElement&&up<8;a=a.parentElement,up++){
    const members=[];
    for(const img of a.querySelectorAll('img')){
     const c=stage()?.cardFromElement(img);
     if(!c?.element||hibCategorySig(c)!==sig||members.some(m=>m.element===c.element))continue;
     members.push(c);if(members.length>400)break;
    }
    if(members.length>=HIB_CATEGORY_MIN){
     if(!hibCategoryIds.has(a))hibCategoryIds.set(a,'c'+(hibCategoryNext++));
     return {container:a,id:hibCategoryIds.get(a),members};
    }
   }
   return null;
  }
  function hibCategoryLanding(card,reason,key,markReason){
   if(!card?.element||!key||/^(?:source-down|autoplay-blocked|unsupported-video)$/.test(reason||''))return;
   const cat=hibCategoryOf(card);
   //try{browser.runtime.sendMessage({type:'hib-rc360-log',event:'RC435_LANDING',detail:{reason,container:cat?cat.id:null,members:cat?cat.members.length:0,sig:hibCategorySig(card)}}).catch(()=>{});}catch(_){}   // breadcrumb for diagnostics
   if(!cat)return;
   const hits=hibCategoryHits.get(cat.container)||hibCategoryHits.set(cat.container,new Map()).get(cat.container);
   hits.set(key,reason||'landing');
   if([...hits.values()].filter(r=>r===(reason||'landing')).length<HIB_CATEGORY_HITS)return;
   for(const c of cat.members){const k=verifiedDestinationKey(c);if(k&&liveVerified(k))return;}   // one real video in the row: not a landing-only category
   let marked=0;
   for(const c of cat.members){
    const k=verifiedDestinationKey(c);if(!k||landingDestinations.has(k))continue;
    landingDestinations.set(k,{at:Date.now(),reason:markReason||reason||'landing',category:cat.id});marked++;
   }
   if(marked)console.info('[HIB RC435]',{status:'CATEGORY_MARKED_LANDING',container:cat.id,reason,marked,total:cat.members.length});
   if(marked)try{hibPassiveScan();}catch(_){}   // draw the new marks at once instead of waiting for the next passive pass
  }
  /* RC436: the same rule evaluated from what is ALREADY marked (cached marks, marks from earlier scans, any code path that records a landing):
   * every passive pass looks at the visible cards, and a container with >= HIB_CATEGORY_HITS landing cards of one reason and no verified video
   * gets all its other cards marked. Containers already handled in this pass are skipped. */
  function hibCategorySweep(){
   const done=new Set();let n=0;
   for(const img of document.querySelectorAll('img')){
    const r=img.getBoundingClientRect();
    if(r.width<60||r.height<60||r.bottom<0||r.top>innerHeight||r.right<0||r.left>innerWidth)continue;
    if(++n>400)break;
    const card=stage()?.cardFromElement(img);if(!card?.element)continue;
    const key=verifiedDestinationKey(card);const entry=key&&landingDestinations.get(key);
    if(!entry||entry.category||Date.now()-entry.at>=10*60*1000||/^(?:autoplay-blocked|unsupported-video|image-metadata)$/.test(entry.reason||''))continue;
    const cat=hibCategoryOf(card);
    if(!cat||done.has(cat.container))continue;done.add(cat.container);
    let same=0,verified=false;
    for(const c of cat.members){const k=verifiedDestinationKey(c);if(!k)continue;if(liveVerified(k)){verified=true;break;}const e=landingDestinations.get(k);if(e&&!e.category&&e.reason===entry.reason)same++;}
    if(verified||same<HIB_CATEGORY_HITS)continue;
    let marked=0;
    for(const c of cat.members){const k=verifiedDestinationKey(c);if(!k||landingDestinations.has(k))continue;landingDestinations.set(k,{at:Date.now(),reason:entry.reason,category:cat.id});marked++;}
    if(marked)console.info('[HIB RC436]',{status:'CATEGORY_SWEPT_LANDING',container:cat.id,reason:entry.reason,marked,total:cat.members.length});
   }
  }
  window.__HIB_CAT_DEBUG={of:hibCategoryOf,sig:hibCategorySig,sweep:hibCategorySweep,landing:()=>[...landingDestinations.entries()].map(([k,v])=>k+' '+JSON.stringify(v)),set:(k,v)=>landingDestinations.set(k,v)};   // RC436 diagnostics handle (content-script world only)
  function hibCategoryClear(card){
   const cat=hibCategoryOf(card);if(!cat)return;
   hibCategoryHits.delete(cat.container);
   for(const [k,v] of [...landingDestinations])if(v&&v.category===cat.id)landingDestinations.delete(k);
   for(const el of [...document.querySelectorAll('[data-hib-passive]')])if(el.textContent==="'"||el.textContent==='!')el.remove();   // the passive pass re-draws what is still marked
  }
  function cacheMediaForCard(card,media){
   const key=verifiedDestinationKey(card);
   if(!key)return false;
    const own={...media,cacheKey:key,cachedAt:Date.now(),marker:hibMarkEnsure(),tabMarker:hibTabMarkEnsure()};
    verifiedCards.set(card.element,own);
    verifiedDestinations.set(key,own);
    try{hibCategoryClear(card);}catch(_){}   // RC435: a verified video in the category ends the category-wide landing mark
    ready=own;
    // Storage is best effort. Failure cannot demote verified media or block player launch.
    rc291Persist(key,{cacheKey:key,cachedAt:own.cachedAt,destination:own.destination,source:own.source,referrer:own.referrer||'',kind:own.kind,engine:own.engine||null,episodeId:own.episodeId||null});
    return true;
  }
 /* RC297: has this verified address (or the cache entry made from it) run out?
  * Signed addresses carry their own lifetime: s=<start>&e=<seconds>, e=<unix time>, expires=<unix time>, or a unix time after
  * a comma/equals (secure=...,1792688460). Unknown signatures are trusted for 30 minutes, everything else for 2 hours. */
 function hibUrlExpired(url,cachedAt){
  let exp=cachedAt+12*3600*1000;
  try{
   const u=new URL(url);const p=u.searchParams;
   const num=k=>{const v=Number(p.get(k));return Number.isFinite(v)&&v>0?v:null;};
   const s=num('s'),e=num('e'),ex=num('expires')||num('exp')||num('Expires')||num('validto')||num('valid_until')||num('validuntil')||num('expiry')||num('expire');
   let known=false;
   if(s&&e&&s>1e9&&e<1e7){exp=Math.min(exp,(s+e)*1000);known=true;}
   else if(e&&e>1e9){exp=Math.min(exp,e*1000);known=true;}
   if(ex&&ex>1e9){exp=Math.min(exp,ex*1000);known=true;}
   const m=/[,](1[6-9][0-9]{8})(?:$|[&,._-])/.exec(u.search); // unix time after a comma; never a stray number inside a token
   if(m){exp=Math.min(exp,Number(m[1])*1000);known=true;}
   const m2=/=(1[6-9][0-9]{8})[-|:][A-Za-z0-9%_+\/=.-]{8,}/.exec(u.search); // RC459: <unix expiry>-<signature> inside one value (verify=1793238732-xxxx): about 5 minutes on the real file
   if(m2){const t2=Number(m2[1])*1000;exp=Math.min(exp,t2-cachedAt<=60000?t2+300000:t2);known=true;}   // RC469: a stamp at (or just after) the moment the address was found is its signing time, not its end: the real file lives 5 minutes from it (measured on the real file); a stamp far ahead is the end
   const m3=/\/(1[6-9][0-9]{8})\//.exec(u.pathname);   // RC471: a unix time as a path segment (/<token>/1793328376/videos/x.mp4) is when the address ends (measured: about 1.5 h from when it was made, dead by 2.7 h)
   if(m3){const t3=Number(m3[1])*1000;exp=Math.min(exp,t3-cachedAt<=60000?t3+300000:t3);known=true;}
   if(!known&&u.search)exp=Math.min(exp,cachedAt+30*60*1000);   // RC454: an address with an unknown signature (token / IP bound) is trusted 30 minutes, as you asked; plain addresses keep 12 h
  }catch(_){}
  /* RC465: the safety margin is a share of the address's own lifetime (at most the old 60 s): a 10-second address was 'expired' the moment it was found, which made every fresh result stale. */
  return Date.now()>=exp-Math.max(0,Math.min(60000,(exp-cachedAt)*0.3));
 }
 function liveVerified(key){
  const v=key?verifiedDestinations.get(key):null;
  if(!v)return null;
  if(Date.now()-v.cachedAt>RC291_MAX_AGE||(v.marker&&v.marker!==hibMarkRead())){verifiedDestinations.delete(key);return null;}
  /* RC465: some sites hand out video addresses that live only seconds (animeid: ?verify=<unix>-<sig>, about 10 s). Such an entry keeps its mark - the episode IS playable -
   * but is flagged stale: opening it scans the card again for a fresh address instead of loading a dead one (hibOpenVerified). */
  v.stale=hibUrlExpired(v.source,v.cachedAt);
  return v;
 }
 /* RC297: keep the spinner / minus / apostrophe on its own card. They are drawn above the page (fixed position) so the
  * site's layout is untouched; a frame loop moves them with the card (carousel slides, scrolling) and hides them while the
  * card is clipped or covered. */
  /* RC453: the mark belongs to the card's PERMANENT thumbnail, never to a hover-only layer. Candidates are the card's visible pictures; a picture
   * that is hidden or transparent is skipped, and the first good choice is remembered per card, so a hover preview that appears later cannot take
   * the mark over. Cards whose thumbnail is a CSS background (no <img>) anchor on the largest element with a background picture, else on the card. */
  const hibAnchorOf=new WeakMap();
  function hibCardAnchor(card){
   const el=card?.element;
   if(!el)return null;
   const kept=hibAnchorOf.get(el);
   if(kept&&kept.isConnected&&el.contains(kept)){const r=kept.getBoundingClientRect();if(r.width>=20&&r.height>=20)return kept;}
   const usable=c=>{const r=c.getBoundingClientRect();if(r.width<20||r.height<20)return 0;const cs=getComputedStyle(c);if(cs.visibility==='hidden'||cs.display==='none')return 0;if(Number(cs.opacity)<0.05&&c.tagName!=='IMG')return 0;return r.width*r.height;};   /* RC460: a still picture that a hover preview fades out is still THE thumbnail */
   let pick=null;
   for(const sel of ['img','video,canvas']){
    let best=null,area=0;
    for(const c of el.querySelectorAll(sel)){if(c.dataset&&(c.dataset.hibVideoStage||c.dataset.hibPassive))continue;const a=usable(c);if(a>area){best=c;area=a;}}
    if(best){pick=best;break;}
   }
   if(!pick){let area=0;for(const c of el.querySelectorAll('*')){const bg=getComputedStyle(c).backgroundImage;if(!bg||bg==='none'||bg.indexOf('url(')<0)continue;const a=usable(c);if(a>area){pick=c;area=a;}}}
   /* HIB395_FRAME_ANCHOR: a card built around an embedded player (<iframe>) may hold no picture but small icons (host / server
    * buttons next to the player); the mark then sat on a 20 px icon. A real (non-ad) player iframe that is clearly bigger than
    * the picked picture is the card's visual, so the mark goes on it. Ad-network frames never count. */
   {let fb=null,fa=0;for(const f of el.querySelectorAll('iframe')){if(/(?:adshow|adserver|doubleclick|googlesyndication|exoclick|trafficjunky|juicyads|jads\.co|clickadu|adsterra|propeller|popcash|popunder|tsyndicate|realsrv|advertis|affiliate)/i.test(String(f.getAttribute('src')||'')))continue;const a=usable(f);if(a>fa){fb=f;fa=a;}}
    if(fb&&(!pick||fa>4*usable(pick)))pick=fb;}
   if(pick){if(pick.tagName!=='VIDEO'&&pick.tagName!=='CANVAS')hibAnchorOf.set(el,pick);return pick;}   // RC460: a video / canvas is usually the hover preview layer: used while nothing better exists, never remembered
   return el;
  }
 const hibTracked=new Set();let hibTrackRaf=0;
 /* RC461: every reason a mark disappears is written to the diagnostic trace (shows in "Capture report", RC386_ events). Only changes are logged, never per frame. */
 function hibTagWhy(entry,why,extra){
  try{
   if(entry&&entry.__why===why)return;
   if(entry)entry.__why=why;
   browser.runtime.sendMessage({type:'hib-rc360-log',event:'RC386_TAG_'+why,detail:{symbol:entry?.symbol||null,t:Math.round(performance.now()),key:String(entry&&entry.card?verifiedDestinationKey(entry.card)||'':'').slice(-60),...(extra||{})}}).catch(()=>{});
  }catch(_){}
 }
 // places one mark on its card; hides it for a gone / covered / clipped card
 function hibPlace(entry){
  const {el,card,dx,dy}=entry;
  if(!card?.element?.isConnected){hibTagWhy(entry,'CARD_DISCONNECTED');el.style.display='none';return;}
  // The tag must not outlive what it stands for: a minus needs a verified address that is still valid (liveVerified drops
  // expired ones, and a player error removes the entry); an apostrophe for a down source goes after ten minutes.
  if(entry.symbol==='\u2212'){
   if(!liveVerified(verifiedDestinationKey(card))){hibTagWhy(entry,'REMOVED_NOT_VERIFIED_ANY_MORE',(()=>{try{const v=verifiedDestinations.get(verifiedDestinationKey(card));return v?{expired:hibUrlExpired(v.source,v.cachedAt),ageMin:Math.round((Date.now()-v.cachedAt)/60000),marker:!v.marker||v.marker===hibMarkRead()}:{noEntry:true};}catch(_){return {};}})());el.remove();hibTracked.delete(entry);return;}
  }else if(entry.symbol==="'"||entry.symbol==='!'){
   const land=landingDestinations.get(verifiedDestinationKey(card));
   if(!land||Date.now()-land.at>=10*60*1000){el.remove();hibTracked.delete(entry);return;}
  }
  const anchor=hibCardAnchor(card);
  /* RC453: the tag always lives on the document root (fixed position) and is placed from the permanent thumbnail's coordinates, so nothing the site does
   * to a hover layer / offsetParent can remove it; the frame loop keeps it on its thumbnail while scrolling, resizing and sliding carousels. */
  if(el.parentElement!==document.documentElement){el.style.setProperty('position','fixed','important');document.documentElement.appendChild(el);}
  const r=anchor.getBoundingClientRect();
  let visible=r.width>=20&&r.height>=20;
  if(visible){
   const cx=r.left+r.width/2,cy=r.top+r.height/2;
   visible=cx>=0&&cy>=0&&cx<=innerWidth&&cy<=innerHeight;
   if(visible){
    // clipped by a carousel / scroll container? (a site's hover overlay covering the card must NOT hide the tag)
    for(let p=card.element.parentElement;p&&p!==document.documentElement;p=p.parentElement){
     const cs=getComputedStyle(p);
     const clipX=/(hidden|auto|scroll|clip)/.test(cs.overflowX);
     const clipY=/(hidden|auto|scroll|clip)/.test(cs.overflowY);
     if(clipX||clipY){
      const pr=p.getBoundingClientRect();
      if(pr.width>0&&pr.height>0&&
         ((clipX&&(cx<pr.left||cx>pr.right))||
          (clipY&&(cy<pr.top||cy>pr.bottom)))){visible=false;break;}
     }
    }
   }
  }
  /* RC487: a card scrolled up UNDER a fixed / sticky bar (site menu, header) must not keep its tag on top of that bar: look at what is really drawn at the tag's spot; if it is a fixed or
   * sticky element that is not part of the card, the tag is hidden (checked a few times a second; a site's hover overlay that is not fixed/sticky does not count). */
  if(visible){const now=performance.now();if(!(now-(entry.__occAt||0)<150)){entry.__occAt=now;let occ=false;try{
    const tx=Math.min(innerWidth-1,Math.max(0,r.right-dx+15)),ty=Math.min(innerHeight-1,Math.max(0,r.top+dy+15));const top=document.elementsFromPoint(tx,ty).find(x=>!x.closest('#hib-rc394-frame-capture-layer'));   /* HIB395: HIB's own fixed capture layer over an iframe card is not a site bar covering the mark */
    if(top&&!card.element.contains(top)&&!top.contains(card.element)&&top!==document.documentElement&&top!==document.body){for(let q=top;q&&q!==document.documentElement;q=q.parentElement){if(q.dataset&&(q.dataset.hibVideoStage||q.dataset.hibRc215Viewer))break;const pos=getComputedStyle(q).position;if(pos==='fixed'||pos==='sticky'){occ=true;break;}}}
   }catch(_){}entry.__occ=occ;}if(entry.__occ)visible=false;}
  hibTagWhy(entry,visible?'SHOWN':'HIDDEN',visible?{}:{w:Math.round(r.width),h:Math.round(r.height),anchor:anchor.tagName});el.style.setProperty('display',visible?'':'none','important');
  el.style.left=Math.max(0,r.right-dx)+'px';
  el.style.top=Math.max(0,r.top+dy)+'px';
 }
 function hibTrackTick(){
  hibTrackRaf=0;
  for(const entry of [...hibTracked]){
   if(!entry.el.isConnected){hibTracked.delete(entry);continue;}
   hibPlace(entry);
  }
  if(hibTracked.size)hibTrackRaf=requestAnimationFrame(hibTrackTick);
 }
 // registers a mark so the frame loop keeps it on its card
 function hibTrack(el,card,dx,dy,symbol){
  hibTracked.add({el,card,dx,dy,symbol});
  if(!hibTrackRaf)hibTrackRaf=requestAnimationFrame(hibTrackTick);
 }

 /* RC346: cards already in the cache (verified / landing) carry their tag without a hover. */
 const hibPassive=new WeakMap();
 function hibPassiveScan(){
  try{
   if(!rc291Loaded||!stage()||hibViewerOpen())return;
   try{hibCategorySweep();}catch(e){if(!window.__hibCatErr){window.__hibCatErr=1;try{browser.runtime.sendMessage({type:'hib-rc360-log',event:'RC436_SWEEP_ERROR',detail:String(e&&e.stack||e).slice(0,300)}).catch(()=>{});}catch(_){}}}   // RC436
   /* RC453: walk the CARDS in view (any thumbnail kind, incl. CSS-background thumbnails that have no <img>); the old picture walk stays as the fallback. */
   let list=null;try{list=stage().visibleCards?stage().visibleCards():null;}catch(_){}
   if(!list){list=[];let n=0;for(const img of document.querySelectorAll('img')){const r=img.getBoundingClientRect();if(r.width<60||r.height<60||r.bottom<0||r.top>innerHeight||r.right<0||r.left>innerWidth)continue;if(++n>400)break;const cd=stage().cardFromElement(img);if(cd)list.push(cd);}}
   for(const card of list){
    if(!card?.element||hovered?.element===card.element)continue;
    const old=hibPassive.get(card.element);
    if(old&&old.isConnected)continue;
    if([...hibTracked].some(t=>t.card?.element===card.element&&t.el.isConnected))continue;
    const key=verifiedDestinationKey(card);if(!key)continue;
    let symbol=null,label='';
    if(liveVerified(key)){symbol='−';label='Verified media - right-click to open HIB player';}
    else{const l=landingDestinations.get(key);
     if(l&&Date.now()-l.at<10*60*1000){symbol=hibFailMark(l.reason);label=l.reason==='source-down'?'Source is down right now - image popup only; will be tried again later':'Landing page - no video ready to play; image popup only';}}
    if(!symbol)continue;
    const el=document.createElement('span');el.dataset.hibVideoStage='1';el.dataset.hibPassive='1';
    el.textContent=symbol;el.title=label;
    el.style.cssText='position:fixed;pointer-events:none;z-index:2147483643;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:#111d;color:white;border:2px solid #fff;font:bold 20px sans-serif;';
    document.documentElement.appendChild(el);
    hibPassive.set(card.element,el);
    hibTrack(el,card,36,6,symbol);
   }
   /* 3.1.155: a plain <video> of the page that a hover has verified keeps its minus after the pointer has left (the cards of other sites do; a <video> is not in the list of cards) */
   for(const v of document.querySelectorAll('video')){
    const r=v.getBoundingClientRect();if(r.width<120||r.height<80||r.bottom<0||r.top>innerHeight||r.right<0||r.left>innerWidth)continue;
    const card=(stage().cardFromElement&&stage().cardFromElement(v))||{element:v};
    const ce=card.element||v;
    if(hovered?.element===v||hovered?.element===ce)continue;
    let okV=!!(verifiedCards.get(v)||verifiedCards.get(ce));
    if(!okV){try{const k=verifiedDestinationKey(card);okV=!!(k&&liveVerified(k));}catch(_){}}
    if(!okV)continue;
    const old=hibPassive.get(ce);if(old&&old.isConnected)continue;
    if([...hibTracked].some(t=>(t.card?.element===v||t.card?.element===ce)&&t.el.isConnected&&!/^hibfmt:/.test(String(t.symbol||''))))continue;   /* the format pill of the same video does not count */
    const el=document.createElement('span');el.dataset.hibVideoStage='1';el.dataset.hibPassive='1';
    el.textContent='−';el.title='Verified media - right-click to open HIB player';
    el.style.cssText='position:fixed;pointer-events:none;z-index:2147483643;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:#111d;color:white;border:2px solid #fff;font:bold 20px sans-serif;';
    document.documentElement.appendChild(el);
    hibPassive.set(ce,el);
    hibTrack(el,card,36,6,'plainvideo');   /* not the minus symbol key: a plain video has no cached destination, so the minus rule that drops a mark without one must not apply */
   }
  }catch(_){}
 }
 setInterval(hibPassiveScan,1000);

 /* HIB 3.1.89: PAGE-LOAD FORMAT LABELS. Only on a site that is switched on for video in HIB (this whole module does not run elsewhere). The page's OWN <video> elements are watched; nothing extra is
  * downloaded for a video that plays fine. A video is looked at in two cases:
  *   - the browser itself cannot open it (the "No video with supported format and MIME type found" picture = media error 4, or a load that never gets its metadata for 8 s);
  *   - it opens, but the browser reports no sound (mozHasAudio false).
  * Then the background reads the file's head / tail once (HEVC settings, sound format) and a small label is drawn on the video, left of the card's own mark:
  *   "Save video"     the browser cannot play it and neither can HIB (4:2:2 / 4:4:4 / 12-bit HEVC, or another format): open it with HIB to save it;
  *   "Play in HIB"    the browser cannot play the picture (HEVC without a decoder) or the sound (E-AC-3 / AC-3 / PCM) but the HIB player can.
  * Two checks at a time; the hover / right-click behaviour of the cards is not touched. A long list of videos (all on one page, loaded as they scroll into view) is handled as it is scrolled. */
 let hibFmtVid=new WeakMap(),hibFmtMarks=new WeakMap(),hibFmtFail=0,hibFmtNoSound=0,hibFmtBusy=0,hibFmtOff=false,hibFmtStartLogged=false,hibFmtCompanion=false,hibFmtRate=0;
 try{browser.storage.local.get('hibFfmpegCompanionEnabled').then(v=>{hibFmtCompanion=v.hibFfmpegCompanionEnabled===true;}).catch(()=>{});browser.storage.onChanged.addListener((c,a)=>{if(a==='local'&&c.hibFfmpegCompanionEnabled)hibFmtCompanion=c.hibFfmpegCompanionEnabled.newValue===true;});}catch(_){}
 const hibFmtLog=(event,detail)=>{try{browser.runtime.sendMessage({type:'hib-rc360-log',event,detail}).catch(()=>{});}catch(_){}};   // shows in Tab Diagnostics
 /* HIB 3.1.93: toolbar popup > Video Playback Settings > "Show HIB Badge" (storage hibFormatBadgesOff; on unless switched off). Switching it off removes the badges at once and stops all checking; switching it on starts over on this page. */
 const HIB_FMT_KEY='hibFormatBadgesOff';
 try{
  browser.storage.local.get(HIB_FMT_KEY).then(v=>{hibFmtOff=v[HIB_FMT_KEY]===true;}).catch(()=>{});
  browser.storage.onChanged.addListener((c,a)=>{
   if(a!=='local'||!c[HIB_FMT_KEY])return;
   hibFmtOff=c[HIB_FMT_KEY].newValue===true;
   if(hibFmtOff){for(const e of document.querySelectorAll('[data-hib-format-mark]'))e.remove();}
   else{hibFmtVid=new WeakMap();hibFmtMarks=new WeakMap();hibFmtFail=0;hibFmtNoSound=0;hibFmtRate=0;}
  });
 }catch(_){}
 const hibVidUrl=v=>{const raw=v.currentSrc||v.getAttribute('src')||((v.querySelector('source[src]')||{}).src)||'';try{const u=new URL(raw,document.baseURI);return u.protocol==='https:'&&/\.(?:mp4|m4v|mov|mkv)$/i.test(u.pathname)?u.href:'';}catch(_){return '';}};
 /* The badge is the HIB logo plus small symbols: audio = the sound needs HIB; video (+ audio when the file has sound) = the picture needs HIB; save arrow = neither the browser nor HIB can play it, but it can be saved. */
 const HIB_LOGO='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAAEJsAABCbAXSJnEsAAAxQSURBVFhHrZZpVBVntoa/nCan6dNhEBAQEREOMk8qswPCYRIBBQIIIqPILIMHQUFFZIoKzoIzEREioAhxIhFxxBEHBFHU0ImaTmJjcvV2qPejvi6F1avX7Xt7pXvd58/5UbX289auXft85N/ElBDdGKLqXEEMfOqJid8JMsW7nig7VJA/2EYL110UNJyKfEKzriVmlv5paUbJoCwwvZMoWsqFa6ofKvwH/J4Q7aUqNqFXfZcW0fKNB1lrVS27XnWQ3a3ax25WH2QtOw6wCVaBLCqxkH116gI7fvwU21/XxGrqGllT82nW0NTO/EIyngu1XEdL/mYkn05wiOwr2lLHXtQeZGzVMsYvmAHeUQu8pQS8uVj4FSNfaoKth9vosea2EZtVu+j4Xe0waevFvI5+yE92YMP2/bSjo4vFpq7/VSjqMFr7XyMhYttDMat3sxcnGhi/VEa/liqANyWArYjjnD/hOE91jp+nxtVIP0HS2h3YebCBkoS9IHvegNS947TOcpzsPo/CH3j0DVMU7P4c59ovM9f58f1CfaGr/zdaH+t53Dhw5DTjP1s+wjsS9NspwMvRDsO77DHS4sdxqyxBvSTcsI+YC3Gag7rWDkgiNoPkfo/Upu/h/uVPUKp/zVU8G6Zud4bR9hMFx1NavK+W7jnQzMhHOovHXP+EqqK+5/3zrV8xPtMDNFoFfLMzSlLcEJ61FRdqFoDvjQXXGQF+70xcDdbAstQCbKg+CrLoNEjQbW7h9meYvG0QYWd/wtAw6Nybwwi6N4zb73ia8VUXjtS3MquZoU1jvv/BuBlnTzadYU8Xz6U/WBJuJFIDb0OVMdXYBTGrq5HibQdergQuXBl8jgYO+ShhTVk1kjfXgfiehcjzLGeYegebvv6B8vwI5Uc4OgRK8x9zcLxBYd/xHPu+OMlCIzPvjxn/EfXsnPIaxpdF0Fh9PVyS6YAPItwFewI9a3/UdT5Bfqwv+DIxh+RPOD73E67aXxHrNx9A3q4TIK5NEDk2cCbxV7GwrBc3Hv8shOBpVddral7zCuoNQ5xGwxNUHWtjEdHZj8akf0d3qnvCO661il2TEnhE5mKtlz2aA6YiYXkhnTIrBqeu9iM8NJwObpJw/CY1jt+gzLUmSRCbVkTPXOgCcTkIYlrNpW/thm9hDwzir6O9+7UwmHehV/kNSNlLkNJLqG/+kjm5R1wa846hYLijbv8XjE83QqWZIpzCC5C+ajMNytxK9RwWY05ACi7ceoTMgip6dI01+HoVji+VcD9WKcFmxky8fPk97OP2UWJVy0lmbOMUZx+BRNYMp5ROeOZex/FrP4BkDMAmv44eq29hRGJYOmb+wDipS9TQ8JNGxhdrY4eLFqLXH4F/cjnEipMwzUBK09ZV05MX7mBZehHNz82gPzVoYKTJFvxVa6T5KCMqcyf988tvqZbXLkosajlitm1YZFnJie2qONHMBk5x8U2ohn9OjzScYK6+sX8RnIaj6g98FJKzbifjX31G35yVYeXyZJq18RgmGs9GsasYFWtyqbksES0XHyEvwQvZGVm0cX885b9NBB1Ixi9fT4eh3kRatOMkHXj6BAvSaqh4rvA67PeDOB+CwryjdE76YVpT30Irdh1hhGg+HBOP8XuLqvb6OsbL1XA4ehY8I/Opd3wxjM0ckJuWRpfHLISO6Vw0X3yOqsL5kEdZ0Zz8UvpNnTr4i3rg75riWa06jIwNqNeSUpxo70LzqfPYcqgN5XuOY+veL+jy/C2Izd2GzdX1NDRGzn6nJM0ZsxOiZBZwZejLrawjXB/ZK4vpTHMpNZ+XjYzccmSnxiNkuhhmTn5ovfIUiXEh2LtCAetyk+im4jhKu7RB708Hf1OD+69uKbIjVWFmbQ+bufGYtTAHM7zTYGA7Dya6ulDWcYBovAPytxwdySvcJnTi44APAaQzFjxtPbCbyTPktNBXB3FzpAhPq6A5qXE4skwZTiaa0LHxx6lrA4iNXoSV0ZrYvlKfZucW0y/3uIH/dhq4Hk/wr0vAvwrD0A0zdGxSw7ENk9BQoIOHJarg941HYYgpiGQWxDrCYttzkkUuy3sr6G2I5hSXF0ER6SzOazrdmBxAk1Jy6ILUSshcHHE5Qw2xs94HCEBz5wBK88OxNlkfJRlSemiTI2ITc+jdK8XC9/6WCuuecu+Xz8vN4PsM8OCE0JmuCVxP5SR0N4SC/y4NLm4y+j6EmqEb5Ot3M6mF2wOiZTj7xf6aRravppEmpa2is+xnYZrfCnjMckV1oArmG0voBOsFOH75KXJTgvHVZl1UrbXCqjQzuqXEG0nZu2hvf/+HEBzeUEp/pkMPIxAcKMPpah/EJS7B2qX+4HfrcP3p46EwzoGqGM/HTI9FTKJm9YIoTnAYmB+7jvlG59OFCYWIytpI47PLaMKKcpokL6eLo9PoZPswtFx+hLjIJbQ0aiqa1kzFjkxDYUCNULLGA8tXFNIbt7uFEO8+bL+H5+Mwb3E2prnHYm7YKqxOjsF/HxXW+O1Q7Eyxo2oGriNEyeKv5GNDYQ5ULK6Jp/gwom4HojYD4skyEA07KJsGQEXqSXVsgjFxWiDOXO1BQEQm9Y0ponGZpVi1Zh0yMlKRlBhMV2e608jopbShsYn291SjsCCeOvhlwU9mi+y8Ihovr8D1TXPA1zqDP2CBrppCpmrk0/dhCMkfzQ8omy5gYuMQiKaGQWweBWWzIEx0jIKKeRDEhn7QsvRH+/VeuAYkgeh4Q2L6KdWyj6U2/nnwXFJMY1Z8hiT5WqTKS2jemhIaGhoBn+AEmhQTSheEhGOZvBRF4R6U36DI8TUa6OuoYyI1l7bRAGLdOAvnEJYR4UIzAnSRHqwPS0tziFTtoSm1oRqTTKm2TRBOXXkIj4BYqJu4Q8U6CApGgSC6gZSM96Rkog/G2S6BlXc6Pk0qo/KiahqXvp5mh5rT+f7ByEuPxdIwGT0XZgV+pR02VuwXPkPlFaMBCJnkGJD2K7u4nvGLCPh4MdIcjaDskILzyzRxPlECVYsg1Lb3YNmSIPRuVsGtSj2c3mGOfTtnCn/HeViSvhHOfqlU0yZCCOULBcMAajk3Gm4hcjpvSS5SUzKQ62KABDcf2r2tbMTRN54KXqNR/XuUzVrO7T/K+Gm6HD9ZxIVMnIrJgatx2VETnVZioeX+qGy8iEAXN/w6RwQ+WDgL5gpnwnNS8D8WgOeagXfn8Or2ctzaZ45YL2MoaLtBR9+aTnePhG9MAYycF1NPv3i4h2Uzomh0asz8d5x8ghNZef3jETOzJEzUs8NkpwgYTbKFuYkrpjiEwW1hKnJyipFiYYduDyf0hLpjMMkNf62YjpHW+eAvxWC4YQ5ebXFF/mwz6DjH4bC3MhJ8PeDtEwUfbX3oOEWNfKztIrRf23nM+4+Mr9UuOcNI6HaIdGRQmOQjDJwniFEQFE2CITIJgmm4HOM94yHZ8hBaF4ZhfucXFD8fwJtf+jD0cw9SBp5DfOJHKM5civEOSyCZ5AFlk0BI3aNgnHwIf0h4/+4n1IwJ/wk1omb1HdlwhZEV94UjVj1EXocgcq2GguwgxDldULw9DJXKXihlXYNG1TNMaBvEysf38OztAK697oPfg0EotA5hXFk3xBEtEMkOccS3AaT8GYj8HCOqls8Ej8qo7n/Hiei5DpMVl5h4xT0YpJyFW1YbAvLOIWR7N4Ibv4F07U2Q9CuYsKUXXq09yLzXj6aX36DsyVM4nB+EUtVzeHx2G/MLOuEi/xrqBb0gMccZ0Zjxi3DysRnz/CsU/YnObI4Ef8GIXytHXPZwxL0GIt9jEIe1QZJ9BWpl92C9sw/5F7rR9qf76B4aRMvgIzgcfgTR8qtwKriEqRkdIEl3QfwPCEtu2hth4cwaE/wWJDIh8Z+JeyUTRXRS9axbmJ57ASHFF5FQeQMeay6DhJ+BUv41xHXcQdbtxzCp6oEkrRMKIW2wSLvETU69xD7yLGFE2bxXeCjrscL/FvpEcUorMYlkxEMYHt8TI8SriSOBZyHOugmvXfex7sxV1D1+gG19T5Fx+jE8P38JpdLHjATWMKIlEwZOa6dQR2m03H/MHwOIinkHMQxixHEdI7K9jPg3MhLezsxLr7DA+utMZ9MNRhYdZWRmPiNTfN4SicFRwWs3VuD/DVsi1swjKmYtRNPpAdF1+45M9PpeeNJBomZ/iyga1grSBOE+/dHbfwuE/A0upSYiRGXixQAAAABJRU5ErkJggg==';
 /* every symbol is drawn in the same 24 x 24 box as the logo */
 const HIB_ICON={
  get audioNo(){return this.audio+this.slash;},   /* 3.1.380: crossed-out sound = the sound cannot be played here at all (not by the browser, not by HIB): the video plays silent */
  video:'<svg viewBox="0 0 24 24"><rect x="1.5" y="4.5" width="21" height="15" rx="3.5" fill="none" stroke="#fff" stroke-width="2"/><path d="M9.5 8.5l6 3.5-6 3.5z" fill="#fff"/></svg>',
  audio:'<svg viewBox="0 0 24 24"><path d="M2 9v6h4.5l6 5V4l-6 5H2z" fill="#fff"/><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9.5 9.5 0 010 13" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>',
  save:'<svg viewBox="0 0 24 24"><path d="M12 2.5v13m0 0l-5-5m5 5l5-5M3.5 21h17" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  broken:'<svg viewBox="0 0 24 24"><rect x="1.5" y="4.5" width="21" height="15" rx="3.5" fill="none" stroke="#fff" stroke-width="2"/><path d="M8.2 8.7l7.6 6.6M15.8 8.7l-7.6 6.6" stroke="#ff6b6b" stroke-width="2.4" stroke-linecap="round"/></svg>',
  slash:'<svg viewBox="0 0 24 24" style="position:absolute;left:0;top:0"><circle cx="12" cy="12" r="10.6" fill="none" stroke="#ff3b3b" stroke-width="2.4"/><path d="M4.8 19.2L19.2 4.8" stroke="#ff3b3b" stroke-width="2.8" stroke-linecap="round"/></svg>'
 };
 function hibFmtDraw(v,kind,fmt,audio,withAudio){
  {const old=hibFmtMarks.get(v);if(old&&old.isConnected&&v.__hibRate&&old.dataset.hibFormatKind==='sound'){old.remove();hibFmtMarks.delete(v);}}   /* 3.1.384: 'needs HIB for the video' wins over a sound-only mark */
  if(!v.isConnected||(hibFmtMarks.get(v)&&hibFmtMarks.get(v).isConnected))return;
  const card=(stage()&&stage().cardFromElement&&stage().cardFromElement(v))||{element:v};
  /* slots, left to right: the HIB logo (slashed in red = HIB cannot play it either), then what HIB takes over: video, audio, or the save arrow */
  /* 3.1.379 (user's rules): video symbol = the browser cannot play the PICTURE; audio symbol = the browser cannot play the SOUND (both when both); save arrow = download only (nothing can play it, or HIB would need a long conversion) */
  const icons=kind==='save'?['save']:kind==='broken'?['broken']:kind==='sound'?[fmt==='nohib'?'audioNo':'audio']:(withAudio?['video','audio']:['video']);   /* 3.1.381: a video the browser cannot play has no sound in the browser either: its sound gets a symbol too (crossed out when HIB cannot play that sound) */
  const el=document.createElement('span');el.dataset.hibVideoStage='1';el.dataset.hibFormatMark='1';el.dataset.hibFormatKind=kind;
  try{el.dataset.hibFormatFor=String(v.currentSrc||v.getAttribute('src')||'').split('/').pop().slice(0,80);}catch(_){}
  /* the drawing lives in a shadow root: the page's own CSS (img / span / svg rules of the site) cannot change its layout */
  const root=el.attachShadow({mode:'closed'});
  /* the logo <img> is made with createElement (below), not parsed from this text: a picture that comes out of innerHTML is loaded under the PAGE's rules and does not show */
  const slots=['<span class="s" id="lg"></span>'].concat(icons.map(k=>'<span class="s">'+HIB_ICON[k]+'</span>')).join('');
  root.innerHTML='<style>.pill{box-sizing:border-box;display:flex;flex-wrap:nowrap;align-items:center;justify-content:flex-start;gap:6px;width:100%;height:100%;padding:0 6px 0 4px;margin:0;border:2px solid #fff;border-radius:16px;background:'+(kind==='save'?'#8a2d2d':kind==='broken'?'#4a4a55':'#14203a')+';overflow:hidden}'
   +'.s{position:relative;display:block;flex:0 0 24px;width:24px;height:24px;margin:0;padding:0}.s img{display:block;width:24px;height:24px;max-width:none;margin:0;padding:0;border:0;border-radius:50%}.s svg{display:block;width:24px;height:24px;max-width:none;margin:0;padding:0}</style><div class="pill">'+slots+'</div>';
  try{const lg=document.createElement('img');lg.alt='HIB';lg.width=24;lg.height=24;lg.src=HIB_LOGO;const slot=root.getElementById?root.getElementById('lg'):root.querySelector('#lg');slot.insertBefore(lg,slot.firstChild);}catch(_){}
  el.title=kind==='broken'?'HIB: this video link is broken: the file cannot be read ('+(fmt||'no video found at the address')+').'
   :kind==='save'?'HIB: download only. The browser cannot play '+(fmt||'this format')+(hibFmtCompanion?' and the HIB player would need a long conversion (slower than real time)':' and the HIB player cannot (it needs the FFmpeg companion)')+'. Open it with HIB (right-click) to save the video.'
   :kind==='sound'?(fmt==='nohib'?'HIB: no playable sound. This video’s sound ('+audio+') cannot be played by the browser or by the HIB player, so it plays silent. Save it (right-click > HIB) and use VLC / mpv for sound.':'HIB: the browser cannot play this video’s sound ('+audio+'). Open it in the HIB player (right-click) to play it with sound.')
   :v.__hibRate?'HIB: '+fmt+'. The browser’s own player stops and starts with this video; the HIB player plays it smoothly from a local copy'+(withAudio?', with its sound':'')+'. Open it with HIB (right-click).'
   :'HIB: the browser cannot play this video ('+(fmt||'HEVC')+'), the HIB player can'+(withAudio?', with its sound'+(audio?' ('+audio+')':''):'')+'. Open it with HIB (right-click).';
  const n=3,w=4+4+6+n*24+(n-1)*6;   // always three slots wide (HIB + two symbols): the pill keeps one size, whatever it shows   // 2 px border + 4 px left padding, slots of 24 px with 6 px gaps, 6 px right padding, 2 px border
  el.style.cssText='position:fixed!important;pointer-events:none!important;z-index:2147483643!important;box-sizing:border-box!important;width:'+w+'px!important;height:34px!important;margin:0!important;padding:0!important;border:0!important;background:none!important;float:none!important;transform:none!important;line-height:0!important;opacity:1!important;overflow:visible!important;';
  document.documentElement.appendChild(el);hibFmtMarks.set(v,el);
  hibTrack(el,card,36+8+w,4,'hibfmt:'+kind);
 }
 async function hibFmtDecide(v,url,why){
  let kind=null,fmt=null,audio=null,r=null;
  try{
   r=await browser.runtime.sendMessage({type:'hib-format-sniff',url});
   if(r&&r.container){
    audio=r.hibAudio||null;
    /* 3.1.379: which HEVC the HIB player can show. Main / Main 10 4:2:0 (incl. Dolby Vision, MV-HEVC base layer): always (hardware or the built-in software decoder).
     * Range Extensions (4:0:0 / 4:2:2 / 4:4:4, 12-bit, profile 4) only through the FFmpeg companion, which converts while it plays: up to about 1080p that keeps up;
     * above it (4K 4:4:4 12-bit converted at 0.95x real time on the user's PC and stuttered) the file is "download only". Without the companion they are download only. */
    const hevcFmt=()=>['HEVC',['4:0:0','4:2:0','4:2:2','4:4:4'][r.chroma]||null,r.bitDepth?r.bitDepth+'-bit':null,(r.width&&r.height)?r.width+'x'+r.height:null].filter(Boolean).join(' ');
    const rext=r.hevc&&(r.chroma===0||r.chroma>=2||r.profile===4||r.bitDepth>10);
    const px=(r.width&&r.height)?r.width*r.height:(v.videoWidth*v.videoHeight)||0;
    const quickConvert=hibFmtCompanion&&px>0&&px<=1920*1088;
    if(why==='nopicture'){   // the file opens (its size is known) but no picture is ever shown
     if(r.hevc){fmt=hevcFmt();kind=(rext&&!quickConvert)?'save':'play';}
    }else if(why==='nosound'){if(r.hibAudio)kind='sound';}   /* 3.1.382 user rules: picture plays, sound only HIB can play -> HIB + audio; sound nobody can play -> no badge (HIB cannot help) */   // the picture plays; the sound does not
    else if(r.hevc&&why!=='rate'&&why!=='stall'){   /* 3.1.383: a video that opens fine is only checked for its bit rate */
     fmt=hevcFmt();
     kind=(rext&&!quickConvert)?'save':'play';
    }else if(why==='failed'&&((v.error&&v.error.code===4)||v.networkState===3)){kind='save';fmt='this format';}   // the browser refuses it and it is not HEVC: HIB cannot play it either
   }else if(r&&!r.container&&!r.reason&&why==='failed'&&((v.error&&v.error.code===4)||v.networkState===3)&&(!r.error||/^HTTP [45][0-9][0-9]/.test(r.error))){
    kind='broken';fmt=r.error||'not a video file';   // the browser says there is no usable video and the address does not deliver one (HTTP error, or something that is not a video)
   }
  }catch(_){}
  if(kind&&kind!=='sound'&&!v.__hibRate&&v.readyState>=2&&v.videoWidth>0&&!v.error)kind=null;   /* 3.1.154: the browser shows a picture now (it was only slow to start): nothing is marked, however the file is classified */
  /* 3.1.382 user rules: video not playable in the browser, HIB plays it -> HIB + video, plus audio when the file has sound HIB can play (no symbol for sound nobody can play) */
  const withAudio=!!(r&&(r.hibAudio||(r.audioTrack&&!r.audioUnplayable)));
  /* 3.1.383: a file whose bit rate is too high for the browser to stream reliably (camera masters, e.g. 141 MB for 6.5 s = 170 Mbit/s: the page's player stops and starts and often does not start at all)
   * needs HIB, which plays it from a local copy. Measured from the file size and the length the browser reports; 50 Mbit/s: on the HEVC demo page every file is either at most 31 Mbit/s (plays) or at least 63 Mbit/s (the user saw 64 and 173 Mbit/s stop and start). */
  let rate=0;try{if(r&&r.size>0&&isFinite(v.duration)&&v.duration>0.5)rate=r.size*8/v.duration;}catch(_){}
  if(rate>50e6&&(!kind||kind==='sound'||kind==='play')){kind='play';fmt='very high bit rate: '+Math.round(rate/1e6)+' Mbit/s';v.__hibRate=true;}
  else if(why==='stall'&&(!kind||kind==='sound'||kind==='play')){kind='play';fmt='unreliable playback';v.__hibRate=true;}
  if(kind)hibFmtDraw(v,kind,fmt,audio,withAudio);   /* 3.1.379: the audio symbol only when the sound itself is one the browser cannot play (E-AC-3 / AC-3 / PCM) */
  hibFmtLog('HIB_FORMAT_CHECK',{why,kind,fmt,audio,container:!!(r&&r.container),hevc:!!(r&&r.hevc),profile:r&&r.profile,chroma:r&&r.chroma,bitDepth:r&&r.bitDepth,error:(r&&r.error)||(r?null:'no answer from the background'),reason:(r&&r.reason)||null,drawn:!!kind,url:url.slice(-60)});
 }
 function hibFmtScan(){
  try{
   if(hibFmtOff||hibViewerOpen())return;
   if(!hibFmtStartLogged){hibFmtStartLogged=true;hibFmtLog('HIB_FMT_SCAN_RUNNING',{videos:document.querySelectorAll('video').length,version:browser.runtime.getManifest().version});}
   let n=0;
   for(const v of document.querySelectorAll('video')){
    if(++n>60)break;
    let st=hibFmtVid.get(v);if(!st){st={since:Date.now(),done:false};hibFmtVid.set(v,st);}
    {const mk=hibFmtMarks.get(v);if(mk&&mk.isConnected&&!v.__hibRate&&/^(?:save|broken|play)$/.test(mk.dataset.hibFormatKind||'')&&v.readyState>=2&&v.videoWidth>0&&!v.error&&v.currentTime>0){mk.remove();hibFmtMarks.delete(v);}}   /* 3.1.154: a mark put on a slow-starting video goes away once the browser plays it */
    /* 3.1.384: the browser's own player is meant to be playing but the time stands still for 3 s (decoder freeze or a download that can't keep up: seen with 4K60 Dolby Vision 8.1 at 15 Mbit/s,
     * and with 64-173 Mbit/s files): this video needs HIB, which plays from a local copy. Judged on what happens, for any file type. */
    if(!st.stallDone&&!v.paused&&!v.ended&&!v.error&&document.visibilityState==='visible'){
     if(st.stallT!==v.currentTime){st.stallT=v.currentTime;st.stallSince=Date.now();}
     else if(st.stallSince&&Date.now()-st.stallSince>3000&&hibFmtBusy<4){const u=hibVidUrl(v);st.stallDone=true;if(u){hibFmtBusy++;hibFmtLog('HIB_FMT_STALL',{t:v.currentTime,rs:v.readyState,ns:v.networkState,url:u.slice(-60)});hibFmtDecide(v,u,'stall').finally(()=>{hibFmtBusy--;});}}
    }else st.stallSince=0,st.stallT=undefined;
    if(st.done)continue;
    const r=v.getBoundingClientRect();
    if(r.width<120||r.height<80||r.bottom<-innerHeight||r.top>2*innerHeight||r.right<0||r.left>innerWidth)continue;   /* 3.1.379: one screen above / below too, so the badge is there when it is scrolled to */
    /* a video whose address comes from <source> children never gets video.error: the browser sets networkState 3 (NETWORK_NO_SOURCE, the "No video with supported format and MIME type found" picture) instead */
    if(v.networkState===2){if(!st.loadSince)st.loadSince=Date.now();}else st.loadSince=0;
    /* metadata read (the size is known) but the browser never shows a first picture: it cannot decode it (seen with 8-bit 4:0:0 / 4:2:2 HEVC); judged after 4 s, only for a visible page */
    if(v.readyState===1&&v.networkState===1&&!v.error&&v.videoWidth>0){if(!st.metaSince)st.metaSince=Date.now();}else st.metaSince=0;
    let why=null;
    if((v.error&&v.error.code===4)||(v.networkState===3&&v.readyState===0))why='failed';
    else if(v.error&&v.error.code===3&&v.readyState>=1)why='nopicture';   /* 3.1.384: the size was read but the browser says "Failed to decode media" (MEDIA_ERR_DECODE, e.g. 4K 4:2:2 RExt): same as no picture */
    else if(st.metaSince&&Date.now()-st.metaSince>4000&&document.visibilityState==='visible')why='nopicture';
    else if(v.readyState===0&&v.networkState===2&&st.loadSince&&Date.now()-st.loadSince>8000)why='failed';
    else if(v.readyState>=1&&!v.error&&v.mozHasAudio===false)why='nosound';
    else if(!st.rateDone&&v.readyState>=1&&!v.error&&isFinite(v.duration)&&v.duration>0.5)why='rate';   /* 3.1.383: opens fine: only the bit-rate check (one small read) */
    if(!why)continue;
    const url=hibVidUrl(v);
    if(!st.logged){st.logged=true;hibFmtLog('HIB_FMT_SEEN',{why,ns:v.networkState,rs:v.readyState,err:v.error?v.error.code:null,hasUrl:!!url,src:String(v.currentSrc||v.getAttribute('src')||((v.querySelector('source')||{}).src)||'').slice(-60),busy:hibFmtBusy,fail:hibFmtFail,noSound:hibFmtNoSound});}
    if(!url){if(why==='rate')st.rateDone=true;else if(why!=='failed'||v.error)st.done=true;continue;}
    /* a video the browser FAILED on is always worth a look (up to 300 per page); the "no sound" look reads the head of every silent clip too, so it has its own smaller budget (80 per page) */
    if(hibFmtBusy>=4||(why==='failed'?hibFmtFail>=300:why==='rate'?hibFmtRate>=120:hibFmtNoSound>=80))continue;   /* 3.1.379: four checks at a time (was one: a screen of failing videos took 1.5 s each) */
    if(why==='rate')st.rateDone=true;else st.done=true;   /* 3.1.383: the bit-rate look does not end the watch: a picture that never comes is still judged after 4 s */
    hibFmtBusy++;if(why==='failed')hibFmtFail++;else if(why==='rate')hibFmtRate++;else hibFmtNoSound++;
    hibFmtDecide(v,url,why).finally(()=>{hibFmtBusy--;setTimeout(hibFmtScan,50);});
   }
  }catch(_){}
 }
 setInterval(hibFmtScan,1000);

 /* RC346: right-click on a tagged card: (1) is the cached address still alive? (2) yes: spinner while the player loads and starts;
  * (3) no: forget it, the minus goes away and the card is scanned again at once (and opened when found, if the pointer is still there). */
 function rc291Drop(key){
  verifiedDestinations.delete(key);
  rc291CacheWrite=rc291CacheWrite.catch(()=>{}).then(async()=>{
   const st=await browser.storage.local.get(RC291_KEY);
   const e=st[RC291_KEY]&&typeof st[RC291_KEY]==='object'&&!Array.isArray(st[RC291_KEY])?st[RC291_KEY]:{};
   if(key in e){delete e[key];await browser.storage.local.set({[RC291_KEY]:e});}
  }).catch(()=>{});
 }
 const hibKnownSource=new Map();   // episode key -> the address that ran out (see hibOpenVerified)
 let hibOpening=false,hibOpeningAt=0,hibAutoOpenEl=null,hibAutoOpenAt=0;
 /* RC504: short breadcrumbs of the open path (kept in the page trace, read with Capture report): where a right-click on a marked card stops when the player does not appear. */
 const hibOpenTrace=(ev,detail)=>{try{browser.runtime.sendMessage({type:'hib-rc360-log',event:'RC386_OPEN_'+ev,detail:{t:Math.round(performance.now()),...detail}}).catch(()=>{});}catch(_){}};
  /* HIB 3.1.56 (idea from the R6 test build): a verified direct media file opens in the HIB player by itself, but ONLY when Tools > "Open plain videos" is set to "on hover". The default is the
   * right-click gesture. One request per card every 5 s; it never starts another scan. */
  const hibDirectAutoOpenTimes=new Map();
  function hibDirectAutoOpen(card,media,reason){
   if(directOpenTrigger!=='hover')return;
   if(!card?.element?.isConnected||!media?.source||!/\.(?:mp4|m4v|webm|ogv|mov|mkv)(?:[?#]|$)/i.test(String(media.source).split('#')[0].split('?')[0]))return;
   const key=media.cacheKey||verifiedDestinationKey(card);
   const prev=hibDirectAutoOpenTimes.get(key)||0;
   if(hibOpening||hibViewerOpen()||Date.now()-prev<5000)return;
   hibDirectAutoOpenTimes.set(key,Date.now());
   if(hibDirectAutoOpenTimes.size>80)hibDirectAutoOpenTimes.delete(hibDirectAutoOpenTimes.keys().next().value);
   console.info('[HIB 3.1.56]',{status:'HOVER_AUTO_OPEN',reason,source:media.source});
   setTimeout(()=>{if(!card.element.isConnected||hibViewerOpen()||hibOpening)return;void hibOpenVerified({media,format:undefined,card}).catch(e=>console.warn('[HIB 3.1.56]',{status:'HOVER_AUTO_OPEN_FAILED',error:String(e)}));},0);
  }
 /* HIB 3.1.53: a small on-page message at each step of "right-click a verified card -> player", so a click that does nothing says why (it used to fail without any sign). */
 function hibToast(text){
  try{
   document.getElementById('hib-open-toast')?.remove();
   const t=document.createElement('div');t.id='hib-open-toast';t.textContent='HIB: '+text;
   t.style.cssText='all:initial!important;position:fixed!important;left:14px!important;bottom:14px!important;z-index:2147483646!important;max-width:420px!important;background:#202026!important;color:#fff!important;font:13px system-ui,sans-serif!important;padding:8px 12px!important;border-radius:6px!important;box-shadow:0 2px 8px #0008!important;';
   (document.body||document.documentElement).append(t);setTimeout(()=>t.remove(),7000);
  }catch(_){}
 }
 async function hibOpenVerified({media,format,card}){
  if(hibOpening&&Date.now()-hibOpeningAt<6000){hibOpenTrace('OPEN_BUSY',{});hibToast('still busy with the previous open - try again in a few seconds');return;}
  hibToast('right-click received: checking the video address');
  hibOpenTrace('OPEN_START',{stale:!!media.stale,src:String(media.source).slice(-60)});
  hibOpening=true;hibOpeningAt=Date.now();
  spinnerLock=false;clearSpinner(true);
  if(card?.element?.isConnected){spinner=stage2Spinner(card);spinnerLock=!!spinner;}
  let alive=true;
  const subs={};
  const subsTask=Promise.race([browser.runtime.sendMessage({type:'hib-rc332-get-subs',url:media.source,page:media.destination}),new Promise(r=>setTimeout(()=>r(null),25000))]).then(r=>{if(r&&r.ok&&(r.text||r.url||(r.tracks&&r.tracks.length))){Object.assign(subs,{text:r.text,label:r.label,format:r.format,url:r.url,tracks:r.tracks||[],fonts:r.fonts||[]});window.dispatchEvent(new CustomEvent('hib-animeid-subtitles-ready',{detail:{media:new URL(media.source).href}}));}}).catch(()=>{});
  let deadWhy='',checkHttp=null;
  if(media.stale||hibAdLikeSource(media.source)){alive=false;if(hibAdLikeSource(media.source))hibOpenTrace('OPEN_AD_SOURCE_DROPPED',{src:String(media.source).slice(-80)});}   // RC465: its address has run out (short-lived signature): go straight to the fresh scan below
  else try{const r=await browser.runtime.sendMessage({type:'hib-rc326-verify-url',url:media.source,referrer:media.referrer||media.destination});alive=!(r&&r.alive===false);deadWhy=(r&&r.reason)||'';checkHttp=r&&r.status!=null?r.status:null;if(!alive&&!deadWhy&&checkHttp)deadWhy='HTTP '+checkHttp;if(r&&r.alive===null)hibToast('could not check the address in time - opening it anyway');}catch(_){alive=false;}   /* 3.1.53: an inconclusive check (slow answer, no reply) is NOT a dead address (the background says so itself, RC450); it used to drop the saved entry and the minus and start a rescan that never opened */
  void subsTask;
  hibOpenTrace('OPEN_VERIFIED',{alive,http:checkHttp,why:deadWhy||undefined});
  hibOpening=false;
  if(!alive)hibToast('the saved address did not answer'+(deadWhy?' ('+deadWhy+')':'')+' - looking for the video again');
  if(!card?.element?.isConnected){spinnerLock=false;clearSpinner(true);return;}
  if(alive){
   if(window.__hibRescans)window.__hibRescans.delete(media.cacheKey);
   openPlayer({url:media.source,format,referrer:media.referrer||media.destination,cacheKey:media.cacheKey,destination:media.destination,card,subtitles:subs});
   const stop=()=>{window.removeEventListener('message',on,true);clearTimeout(timer);spinnerLock=false;clearSpinner(true);};
   const on=e=>{const d=e.data;if(d&&d.bridge==='hib-unified-v101'&&((d.type==='status'&&d.code==='PLAYBACK_CONFIRMED')||d.type==='error'))stop();};
   const timer=setTimeout(stop,30000);
   window.addEventListener('message',on,true);
   return;
  }
  hibOpenTrace('OPEN_DEAD_RESCAN',{});
  console.info('[HIB RC346]',{status:'CACHED_URL_DEAD_RESCAN',url:media.source});
  /* 3.0.1: an address whose manifest is a web page (one broken mirror host of a streaming site) must NOT be remembered as the known file: the rescan would accept the same bad host again. At most 3 rescans per card. */
  const hibRescans=(window.__hibRescans=window.__hibRescans||new Map());const hibRescanN=(hibRescans.get(media.cacheKey)||0)+1;hibRescans.set(media.cacheKey,hibRescanN);
  if(hibRescanN>3){
    hibRescans.delete(media.cacheKey);
    hibKnownSource.delete(media.cacheKey);
    rc291Drop(media.cacheKey);
    verifiedCards.delete(card.element);
    ready=null;
    hibAutoOpenEl=null;
    spinnerLock=false;
    clearSpinner(true);
    showIndicator(card,'!','Media verification failed after recovery attempts');
    console.warn('[HIB RC541]',{
     status:'DEAD_SOURCE_RETRY_LIMIT',
     cacheKey:media.cacheKey
    });
    return;
   }   // enough rescans: open it and let the player's own retry take over
  if(deadWhy!=='not-a-manifest'&&!hibAdLikeSource(media.source))hibKnownSource.set(media.cacheKey,media.source);   // RC467: the refresh scan may accept the same file with a new signature at once
  rc291Drop(media.cacheKey);verifiedCards.delete(card.element);ready=null;
  /* RC469: the spinner keeps turning from the right-click until the refreshed video is open (the scan below replaces it, it is never removed in between) */
  hibAutoOpenEl=card.element;hibAutoOpenAt=Date.now();
  const d0=delay;delay=0.05;hovered=null;enter(card);delay=d0;
  if(!spinner&&card.element.isConnected)spinner=stage2Spinner(card);
  spinnerLock=!!spinner;setTimeout(()=>{if(spinnerLock&&!hibOpening&&!window.__hibHoverScanBusy){spinnerLock=false;clearSpinner(true);}},20000);
 }

 /* Autoplay still blocked after the permission module ran: the card keeps the apostrophe and the page shows this notice (no tab is opened here). */
 let hibNoticeEl=null;
 /* 3.0.2: the mark of a card that has no playable video: an EXCLAMATION mark when the source is dead (dead link, site down, video format / player not supported), an APOSTROPHE only for a landing page. */
 function hibFailMark(reason){return (reason==='source-down'||reason==='unsupported-video')?'!':"'";}
 let hibApOkAt=0;
 function hibAutoplayBlockedNow(){return new Promise(res=>{try{
  const a=document.createElement('audio');a.src='data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';a.style.display='none';(document.body||document.documentElement).appendChild(a);
  const done=v=>{try{a.pause();}catch(_){}try{a.remove();}catch(_){}res(v);};
  const p=a.play();if(p&&p.then)p.then(()=>done(false)).catch(e=>done(!!(e&&e.name==='NotAllowedError')));else done(false);
  setTimeout(()=>done(false),1500);
 }catch(_){res(false);}});}
 /* HIB394_AUTOPLAY_RECHECK: shared by the background's RC423 broadcast (a different tab of the same site allowed autoplay) and the notice's own
  * "I allowed it" button (this tab, right now): forget every landing/apostrophe mark so the next hover scans each card again, instead of making
  * the viewer wait for a fresh page load or remember to re-hover once more per card. */
 function hibClearAutoplayMarks(){
  landingDestinations.clear();hibCategoryHits=new WeakMap();
  let removed=0;
  for(const entry of [...hibTracked]){if(entry?.symbol==="'"){try{entry.el?.remove();}catch(_){}hibTracked.delete(entry);removed++;}}
  for(const el of [...document.querySelectorAll('[data-hib-passive]')]){if(el.textContent==="'"){el.remove();removed++;}}
  return removed;
 }
 function hibAutoplayNotice(card){
  if(hibNoticeEl&&hibNoticeEl.isConnected)return;
  // RC419: attempt a real play() right now so Firefox/Floorp shows its blocked-autoplay icon in the address bar (it only does so after a play attempt on this page).
  try{const a=document.createElement('audio');a.src='data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';a.style.display='none';(document.body||document.documentElement).appendChild(a);const p=a.play();if(p&&p.catch)p.catch(()=>{});setTimeout(()=>a.remove(),3000);}catch(_){}
  const box=document.createElement('div');box.dataset.hibAutoplayNotice='1';
  box.style.cssText='position:fixed;right:15px;top:15px;z-index:2147483645;max-width:360px;background:#151b2b;color:#fff;border:1px solid #60a5fa;border-radius:8px;padding:10px 12px;font:13px/1.4 sans-serif;box-shadow:0 4px 18px #0008;';
  const t=document.createElement('div');t.textContent='HIB: Autoplay is still blocked for this site. Click the blocked-autoplay icon at the left of the address bar and choose "Allow Audio and Video" (or Page Info > Permissions > Autoplay), then hover the card again.';
  const x=document.createElement('button');x.textContent='Dismiss';x.style.cssText='margin-top:8px;padding:4px 10px;cursor:pointer;';
  x.onclick=()=>{clearInterval(pollTimer);box.remove();};
  /* HIB394_AUTOPLAY_RECHECK: a page whose own click handling hijacks the first real click (redirects to an ad) hijacks a click on THIS banner's
   * button exactly the same as a click on the page's own controls - adding an "I allowed it, recheck" button made that worse, not better (every
   * extra button is one more click the page can steal). Recovery instead POLLS silently (no click, nothing of the user's to steal) until the
   * permission really is granted, then clears the stale marks and resumes the hover that was interrupted - same effect, no exposure. */
  let polls=0;const pollTimer=setInterval(async()=>{
   if(++polls>40||!document.body.contains(box)){clearInterval(pollTimer);return;}   // 2 min cap
   if(await hibAutoplayBlockedNow())return;
   clearInterval(pollTimer);box.remove();hibApOkAt=Date.now();hibClearAutoplayMarks();
   console.info('[HIB 394]',{status:'AUTOPLAY_ALLOWED_AUTO_RECOVERED'});
   if(card?.element?.isConnected){hovered=null;enter(card);}
  },3000);
  box.append(t,x);document.documentElement.appendChild(box);hibNoticeEl=box;
  setTimeout(()=>{clearInterval(pollTimer);box.remove();},120000);   // matches the poll's own 2-minute cap: the banner stays up as long as the poll is still watching
 }

 /* RC423: the user allowed autoplay and pressed Dismiss on the permission tab. Every card that was left with an APOSTROPHE (landing page / blocked
  * source) must be forgotten so the next hover scans it again for an active video: the landing entries are dropped, the apostrophe tags (tracked
  * and passive) are removed, and the autoplay notice is closed. Minus tags (verified video) are NOT touched. Sent by the background
  * (hibRc108 permission flow) to every tab of the site. */
 browser.runtime.onMessage.addListener(m=>{
  if(m?.type!=='hib-rc423-clear-autoplay-marks')return undefined;
  const removed=hibClearAutoplayMarks();
  for(const el of [...document.querySelectorAll('[data-hib-autoplay-notice]')])el.remove();
  try{hibNoticeEl=null;}catch(_){}
  console.info('[HIB RC423]',{status:'AUTOPLAY_MARKS_CLEARED',removed});
  return Promise.resolve({ok:true,removed});
 });

 /* RC346: "Clear HIB video cache" (toolbar) empties the in-page cache and removes every tag */
 browser.runtime.onMessage.addListener(m=>{
  if(m?.type!=='hib-rc346-clear-cache-page')return undefined;
  verifiedDestinations.clear();landingDestinations.clear();try{localStorage.removeItem(HIB_MARK);}catch{}
  for(const el of [...document.querySelectorAll('[data-hib-video-stage],[data-hib-video-stage2-spinner]')])el.remove();
  hibTracked.clear();hovered=null;ready=null;
  return Promise.resolve({ok:true});
 });
 // the spinner shown on a card while a video is looked for or opened
 function stage2Spinner(card){
  if(!card?.element?.isConnected)return null;
  const anchor=hibCardAnchor(card);
  const rect=anchor.getBoundingClientRect();
  if(rect.width<20||rect.height<20)return null;
  const el=document.createElement('span');
  el.dataset.hibVideoStage2Spinner='1';
  el.title='Host Imagus Bridge is discovering video destination';
  el.style.cssText='position:fixed!important;pointer-events:none!important;z-index:2147483643!important;width:24px!important;height:24px!important;border-radius:50%!important;background:rgba(12,12,12,.9)!important;border:3px solid rgba(170,170,170,.7)!important;border-top-color:#fff!important;box-sizing:border-box!important;animation:hib-v208-spin .65s linear infinite!important;';
  el.style.left=Math.max(0,rect.right-32)+'px';el.style.top=Math.max(0,rect.top+8)+'px';
  if(!document.getElementById('hib-rc256-spin-css')){
   const css=document.createElement('style');css.id='hib-rc256-spin-css';
   css.textContent='@keyframes hib-v208-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}';
   (document.head||document.documentElement).append(css);
  }
  document.documentElement.append(el);
  hibTrack(el,card,32,8);
  return el;
 }
 // RC258 TEST-only hover-extraction overlay: reports what was ACTUALLY extracted.
 // A watch-page or embed URL is not mislabeled as verified playable media.
 let statusPanel=null,statusHideTimer=null;
 const safeText=value=>String(value??'').slice(0,1200);
 function extractionPanel(result){
  try{console.info('[HIB EXTRACTION]',{verified:!!(result&&result.verified),destination:result&&result.destination,error:(result&&result.error)||null});}catch(_){}
  return;
  if(statusHideTimer){clearTimeout(statusHideTimer);statusHideTimer=null;}
  statusPanel?.remove();statusPanel=null;
  const panel=document.createElement('aside');statusPanel=panel;
  panel.dataset.hibExtractionStatus='1';
  panel.style.cssText='position:fixed!important;top:14px!important;right:14px!important;z-index:2147483645!important;width:min(460px,calc(100vw - 28px))!important;max-height:45vh!important;overflow:auto!important;box-sizing:border-box!important;background:#101218!important;color:#f5f5f5!important;border:1px solid #98a1af!important;border-radius:8px!important;box-shadow:0 5px 24px #000b!important;padding:12px 14px!important;font:13px/1.5 system-ui,sans-serif!important;overflow-wrap:anywhere!important;pointer-events:none!important;';
  const heading=document.createElement('div');heading.textContent='HIB TEST — Extracted URL · RC346';heading.style.cssText='font-weight:700!important;font-size:14px!important;margin-bottom:6px!important;';
  const outcome=document.createElement('div');
  const found=!!result.destination;
  const level=result.playerVerified?'PLAYER VERIFIED':result.verified?'MEDIA VERIFIED':result.direct?'MEDIA CANDIDATE FOUND':result.probeFailed?'NO MEDIA SOURCE DETECTED':result.episode?'EMBED URL':found?'WATCH/PAGE URL':'NOT DETECTED';
  outcome.textContent=(result.episode&&!result.verified?'PLAYER EMBED — STREAM NOT VERIFIED':level)+(result.error&&!result.episode?' · ERROR':'');
  outcome.style.cssText='font-weight:700!important;color:'+(result.verified||result.direct?'#90efb0':result.probeFailed?'#ff9292':found?'#ffd680':'#ff9292')+'!important;margin-bottom:5px!important;';
  const detail=document.createElement('div');
  detail.textContent=found?result.destination:'No destination extracted for this card';
  detail.style.cssText='user-select:text!important;font:12px/1.5 ui-monospace,Consolas,monospace!important;';
  const title=document.createElement('div');title.textContent=safeText(result.title);title.style.cssText='font-size:12px!important;color:#b9c3d1!important;margin-top:6px!important;';
  const note=document.createElement('div');note.textContent=result.verified?'Verified URL delivered to HIB; resolver can close':result.direct?'Media candidate found; playback NOT yet verified':result.probeFailed?'Rendered-page probe completed without a usable MP4/HLS/DASH URL; the page URL is NOT media.':result.episode?'Player embed identified; underlying stream NOT yet verified':found?'This is a page URL, NOT the direct video stream':'No supported destination found';note.style.cssText='color:#d0d0d0!important;font-size:11px!important;margin-top:6px!important;';
  panel.append(heading,outcome,detail,title,note);
  if(result.error){const error=document.createElement('div');error.textContent='Error: '+safeText(result.error);panel.append(error);}
  document.documentElement.append(panel);
  statusHideTimer=setTimeout(()=>{if(statusPanel===panel){panel.remove();statusPanel=null;}statusHideTimer=null;},15000);
 }
 // RC295: the spinner and the minus/! indicator are separate elements. Extraction can finish (or fail, or be
 // dropped) at any point and the spinner must go with it; the result indicator stays.
 let spinnerLock=false;   // RC469: while a verified/cached video is opening, only the opener may remove the spinner
 function clearSpinner(force){if(spinnerLock&&force!==true)return;spinner?.remove();spinner=null;}
 let playerHost=null,playerVideo=null,playerToken=0;
 const clearIndicator=()=>{if(indicator){try{hibTagWhy({symbol:indicator.textContent,card:null},'HOVER_TAG_CLEARED',{by:String(new Error().stack).split(String.fromCharCode(10)).slice(1,4).map(s=>s.trim().split('@')[0]).join('<')});}catch(_){}}indicator?.remove();indicator=null;if(!window.__hibHoverScanBusy)clearSpinner();};
 const hibFz=on=>{try{if(window.__HIB_TIMER_FREEZE__)window.__HIB_TIMER_FREEZE__.set(on);}catch(_){}};   /* 3.1.132: hold the page's new timers while a hover waits for its time */
 /* RC386_VIDEO_TIMER_CANCEL_V1:
         * Only an unexpired initial hover timer counts as cancellation. */
 let hibVideoPendingSince=0;
 let hibVideoPendingDelayMs=0;
 const stopWait=(reason='reset')=>{
  if(hoverTimer!==null&&hibVideoPendingSince>0){
   hibVideoDiag('TIMER_CANCELLED',{
    reason,
    waitedMs:Date.now()-hibVideoPendingSince,
    delayMs:hibVideoPendingDelayMs
   });
  }
  hibVideoPendingSince=0;
  hibVideoPendingDelayMs=0;
  clearTimeout(hoverTimer);hoverTimer=null;++requestID;clearIndicator();hibFz(false);
 };
 // The viewer is injected after pointerdown. Cancel any pending hover immediately.
 const hibViewerObserver=new MutationObserver(()=>{
  if(hibViewerOpen() && (hoverTimer!==null || hovered!==null)){
   stopWait('viewer-open');hovered=null;
   console.info('[HIB RC281]',{status:'HOVER_SUPPRESSED_VIEWER_OPEN'});
  }
 });
 hibViewerObserver.observe(document.documentElement,{childList:true,subtree:true});

 function cardOf(e){return stage()?.cardFromElement(e.target)||stage()?.cardAtPoint(e.clientX,e.clientY)||null;}
 function candidates(card){
  const result=[],seen=new Set();
  const add=(url,kind)=>{const normalized=validURL(url);if(normalized&&!seen.has(normalized)){seen.add(normalized);result.push({url:normalized,kind});}};
  for(const video of (card.element.matches('video')?[card.element]:[...card.element.querySelectorAll('video')])){
   add(video.currentSrc,'VIDEO_CURRENT_SRC');add(video.getAttribute('src'),'VIDEO_SRC');
   for(const source of video.querySelectorAll('source[src]'))add(source.getAttribute('src'),'SOURCE_SRC');
  }
  for(const element of card.element.querySelectorAll('[data-video-src],[data-mp4],[data-hls],[data-video-url]')){
   for(const key of ['data-video-src','data-mp4','data-hls','data-video-url'])add(element.getAttribute(key),'CARD_MEDIA_ATTRIBUTE');
  }
  return result.slice(0,8);
 }
 const verify=(url)=>new Promise(resolve=>{
  const video=document.createElement('video');let ended=false;
  video.preload='metadata';video.muted=true;video.playsInline=true;
  const finish=(ok)=>{if(ended)return;ended=true;video.removeAttribute('src');video.load();resolve(ok);};
  video.onloadedmetadata=()=>finish(true);
  video.onerror=()=>finish(false);
  const t=setTimeout(()=>finish(false),3200);
  const old=finish;
  /* HIB 3.1.50: a file Firefox cannot open (HEVC without a system decoder) is still playable in the HIB player, which decodes it in software. When the native check fails for an .mp4 / .mov / .mkv
   * address, the background looks at the file's codec; an HEVC file counts as verified. */
  let tried=false;
  const fail=()=>{
   clearTimeout(t);
   if(tried||!/\.(?:mp4|m4v|mov|mkv)(?:[?#]|$)/i.test(String(url).split('#')[0].split('?')[0]+'')){old(false);return;}
   tried=true;
   browser.runtime.sendMessage({type:'hib-hevc-sniff',url}).then(r=>old(!!(r&&r.hevc))).catch(()=>old(false));
  };
  // Cleanup timer without keeping the media element alive.
  video.onloadedmetadata=()=>{clearTimeout(t);old(true);};
  video.onerror=fail;
  video.src=url;
 });
 function showIndicator(card,symbol,label){
  clearIndicator();if(!card?.element?.isConnected)return;
  {const p=hibPassive.get(card.element);if(p){p.remove();hibPassive.delete(card.element);}}
  const anchor=hibCardAnchor(card);
  const rect=anchor.getBoundingClientRect();if(rect.width<20||rect.height<20)return;
  indicator=document.createElement('span');indicator.dataset.hibVideoStage='1';
  indicator.textContent=symbol;indicator.title=label;
  indicator.style.cssText='position:fixed;pointer-events:none;z-index:2147483643;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;background:#111d;color:white;border:2px solid #fff;font:bold 20px sans-serif;';
  indicator.style.left=Math.max(0,rect.right-36)+'px';indicator.style.top=Math.max(0,rect.top+6)+'px';
  document.documentElement.appendChild(indicator);
  hibTrack(indicator,card,36,6,symbol);
 }
 async function scan(card,token){
  if(!card?.element?.isConnected||hovered?.element!==card.element||token!==requestID)return;
  const destination=destinationOf(card);
  const urls=candidates(card);
  
  if(!urls.length){showIndicator(card,'!','Card recognized; no playable media source on thumbnail');return;}
  showIndicator(card,'◌','Checking media source');
  for(const entry of urls){
   const ok=await verify(entry.url);
   if(token!==requestID||hovered?.element!==card.element)return;
   if(ok){ready={card:card.element,destination,source:entry.url,kind:entry.kind};verifiedCards.set(card.element,ready);showIndicator(card,'−','Video verified — right-click to open HIB player');
    return;}
  }
  showIndicator(card,'!','Media unavailable');
  
 }

  // HIB 3.1.206: Sankaku-only conservative metadata bypass.
  function hib206StillEvidence(card){
   try{
    const host=location.hostname;
    if(host!=='sankakucomplex.com'&&
       !host.endsWith('.sankakucomplex.com'))return false;

    const root=card?.element;
    if(!(root instanceof Element))return false;

    const article=root.matches('article.post-preview')
     ?root:root.closest('article.post-preview');
    if(!article||!article.isConnected)return false;

    const raw=article.getAttribute('data-tags');
    if(!raw||!raw.trim())return false;
    const tags=raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if(tags.length<5)return false;

    const motion=new Set([
     'video','animated','animated_gif','animated_png',
     'gif','webm','mp4','animation','sound','audio',
     'ugoira','animated_webp'
    ]);
    if(tags.some(tag=>motion.has(tag)))return false;

    if(article.querySelector(
     'video,video-js,source[type^="video/"],'+
     '[data-video-src],[data-video-url],[data-mp4],'+
     '[data-hls],[data-post-type="video"],'+
     '[data-type="video"],[class*="video-duration"]'
    ))return false;

    if(/\b\d{1,2}:\d{2}(?::\d{2})?\b/.test(
      String(article.textContent||'').slice(0,1200)
    ))return false;

    // A real Sankaku thumbnail plus populated still-image
    // metadata is required. Unknown cards use the old scanner.
    return !!article.querySelector('img.post-preview-image');
   }catch(_){return false;}
  }
  /* HIB373_GENERIC_STILL_EVIDENCE: hib206StillEvidence above only ever
   * fired on sankakucomplex.com (a hardcoded hostname check), so every
   * other site - even a card whose link is already a direct, full-size
   * static image with no video anywhere near it - paid the full hover
   * delay plus the hidden-tab video scan for nothing. This is the same
   * check in spirit, done from the data (the link's own file extension
   * and the absence of any video markup) instead of from the hostname,
   * so it applies to any site a card's destination can be resolved for. */
  function hibGenericStillEvidence(card){
   try{
    const root=card?.element;
    if(!(root instanceof Element))return false;
    const destination=destinationOf(card);
    if(!destination)return false;
    let url;
    try{url=new URL(destination);}catch(_){return false;}
    if(!/^https?:$/.test(url.protocol))return false;
    if(!/\.(?:jpe?g|png|gif|webp|avif|bmp)(?:[?#]|$)/i.test(url.pathname))return false;
    const scope=root.matches('a[href]')?root:(root.closest('a[href]')||root);
    if(scope.querySelector(
     'video,video-js,source[type^="video/"],'+
     '[data-video-src],[data-video-url],[data-mp4],[data-hls]'
    ))return false;
    return true;
   }catch(_){return false;}
  }
 /* RC386_VIDEO_DIAGNOSTICS_V1: reporting only. */
/* 3.2.400: DOES THE CARD SAY IT IS A PREVIEW? A small label such as PREVIEW, TRAILER or SAMPLE on the card itself. The scan is then allowed to take a short clip, which without the label counts as an advert.
 * The search stays inside the hovered card: it climbs only while the surrounding box still links to a single page, so a neighbour's label or a section heading is never read. */
function hibPreviewBadge(el){
 try{
  const word=/^(?:preview|preview only|preview episode|trailer|teaser|sample|sneak peek)$/i;
  const links=box=>new Set([...box.querySelectorAll('a[href]'),...(box.matches('a[href]')?[box]:[])].map(a=>a.href.split('#')[0])).size;
  let box=el;
  for(let i=0;i<3&&box.parentElement&&box.parentElement!==document.body&&links(box.parentElement)<=1;i++)box=box.parentElement;
  for(const n of [box,...box.querySelectorAll('span,div,b,i,em,small,strong,label,p')]){
   if(n.childElementCount===0&&word.test((n.textContent||'').trim()))return true;
  }
 }catch(_){}
 return false;
}
const hibVideoDiag=(event,detail={})=>{
 try{
  browser.runtime.sendMessage({
   type:'hib-rc360-log',
   event:'RC386_VIDEO_'+event,
   detail
  }).catch(()=>{});
 }catch(_){}
};
 function enter(card){
  if(hibViewerOpen()){if(hoverTimer!==null)stopWait('viewer-open');hovered=null;return;}
  if(hovered?.element===card?.element)return;
  stopWait(card?.element?'card-changed':'pointer-left');hovered=card;ready=null;
  if(!card?.element)return;
   const cacheKey=verifiedDestinationKey(card);
   if(!rc291Loaded){
     rc291Loading.finally(()=>{if(card.element.isConnected&&hovered?.element===card.element) {hovered=null;enter(card);}});
     return;
   }
   const priorVerified=liveVerified(cacheKey);
  if(priorVerified){
   verifiedCards.set(card.element,priorVerified);
   ready=priorVerified;
   showIndicator(card,'−','Verified media — right click for restored unified player');
   console.info('[HIB RC279]',{status:'CACHED_VERIFIED_CARD_REUSED',url:priorVerified.source});
   hibDirectAutoOpen(card,priorVerified,'cached');
   return;
  }
   if(cacheKey&&(hib206StillEvidence(card)||hibGenericStillEvidence(card))){
    // Verified still-image metadata: do not start a video scan,
    // draw a video-status indicator, or record a landing failure.
    console.info('[HIB 3.1.209]',{
     status:'STILL_IMAGE_SILENTLY_SKIPPED',
     destination:destinationOf(card)
    });
    return;
   }
  const landed=cacheKey?landingDestinations.get(cacheKey):null;
  // A down source may come back: retry after ten minutes. A landing page stays marked for the session.
  if(landed&&Date.now()-landed.at<10*60*1000){
   showIndicator(card,hibFailMark(landed.reason),landed.reason==='source-down'?'Source is down right now - image popup only; will be tried again later':'Landing page - no video ready to play; image popup only');
   /* RC449: hovering an apostrophe card again for the full hover time scans it again (a scan can fail by chance; no page refresh needed).
    * A card that is only waiting for the autoplay permission is left alone. */
   if(landed.reason!=='autoplay-blocked'&&landed.reason!=='image-metadata'){
    const tok=requestID,el=card.element;
    hoverTimer=setTimeout(()=>{
     hoverTimer=null;
     if(tok!==requestID||hovered?.element!==el||!el.isConnected||hibViewerOpen()||window.__hibHoverScanBusy)return;
     landingDestinations.delete(cacheKey);
     try{hibCategoryClear(card);}catch(_){}
     console.info('[HIB RC449]',{status:'RESCAN_ON_REHOVER',key:cacheKey});
     hovered=null;enter(card);
    },delay*1000);
   }
   return;
  }
  if(landed)landingDestinations.delete(cacheKey);
  const hoverStartedAt=Date.now();
  const hoverCardKey=String(cacheKey||'').split(/[/?#]/).filter(Boolean).pop()?.slice(0,90)||'unknown';
  const hoverConfiguredMs=Math.round(delay*1000);
  hibVideoDiag('TIMER_STARTED',{key:hoverCardKey,delayMs:hoverConfiguredMs});
  hibVideoPendingSince=hoverStartedAt;
  hibVideoPendingDelayMs=hoverConfiguredMs;
  const token=requestID;
  hibFz(true);   /* 3.1.132: the page's carousel stops swapping cards while this hover waits */
  hoverTimer=setTimeout(async()=>{
   hoverTimer=null;hibVideoPendingSince=0;hibVideoPendingDelayMs=0;hibFz(false);
   if(hibViewerOpen()||token!==requestID||hovered?.element!==card.element||!card.element.isConnected)return;
   
   if(window.__hibHoverScanBusy){
     console.info('[HIB RC346]',{status:'HOVER_SKIPPED_SCAN_ACTIVE'});
     /* WatchHentai: keep a confirmed hover queued while another
      * episode scans. Never launch simultaneous probes or bypass verification. */
     if(/^(?:www\.)?watchhentai\.net$/i.test(location.hostname)){
      const waitEl=card.element,waitToken=token;
      const retryBusyHover=()=>{
       if(waitToken!==requestID||hovered?.element!==waitEl||
          !waitEl.isConnected||hibViewerOpen())return;
       if(window.__hibHoverScanBusy){
        hoverTimer=setTimeout(retryBusyHover,300);
        return;
       }
       hoverTimer=null;
       hibVideoDiag('BUSY_RETRY',{key:hoverCardKey,waitMs:Date.now()-hoverStartedAt});
       console.info('[HIB RC346]',{status:'BUSY_HOVER_RETRY',destination:destinationOf(card)});
       const previousDelay=delay;
       delay=0.05;
       hovered=null;
       try{enter(card);}finally{delay=previousDelay;}
      };
      hoverTimer=setTimeout(retryBusyHover,300);
     }
     return;
    }
   /* 3.0.2 AUTOPLAY CHECK FIRST: the scan runs in a hidden tab that has no user activation, so it is blocked exactly when this page has neither the site permission nor an activation.
    * A real play() attempt here (the same silent test sound HIB already uses for the notice) tells at once, so the warning shows when the hover is confirmed instead of after the scan
    * window has opened, probed and closed (about 5 s later). Allowed answers are remembered for 10 minutes; any other answer falls through to the normal scan. */
   if(!(hibApOkAt&&Date.now()-hibApOkAt<600000)){
    const blocked=await hibAutoplayBlockedNow();
    if(hibViewerOpen()||token!==requestID||hovered?.element!==card.element||!card.element.isConnected)return;
    if(blocked){hibVideoDiag('AUTOPLAY_BLOCKED',{key:hoverCardKey,elapsedMs:Date.now()-hoverStartedAt});console.info('[HIB RC346]',{status:'AUTOPLAY_BLOCKED_AT_HOVER'});try{showIndicator(card,"'",'Autoplay is blocked for this site - allow it (address bar icon), then hover the card again');}catch(_){}hibAutoplayNotice(card);return;}
    hibApOkAt=Date.now();
   }
   window.__hibHoverScanBusy=true;window.__hibHoverScanStart=Date.now();
   hibVideoDiag('SCAN_STARTED',{key:hoverCardKey,delayMs:hoverConfiguredMs,waitMs:Date.now()-hoverStartedAt});
   spinnerLock=false;clearSpinner(true);spinner=stage2Spinner(card);
   
   // Yield a rendering opportunity so the spinner is observable during extraction.
   const runExtraction=async()=>{
    if(hibViewerOpen()||token!==requestID||hovered?.element!==card.element||!card.element.isConnected)return;
    let error=null;
    const destination=destinationOf(card);
    const direct=validURL(destination);
    const status=direct?'STAGE2_DIRECT_URL_EXTRACTED':destination?'STAGE2_PAGE_URL_EXTRACTED':'STAGE2_DESTINATION_UNAVAILABLE';
    
    // Stage 3 candidate discovery: inspect the rendered destination and its frames.
    // A watch URL is NOT a verified media URL. No player launch in this build.
    const requestedEpisodeKey=verifiedDestinationKey(card);
    let result=null;
    /* 3.0.7.29: a page script (Reddit video, hib_reddit_video.js) may already know the video file of this card (Reddit's own post data, a RedGIFs link): then no hidden scan tab is needed */
    if(destination&&requestedEpisodeKey&&typeof window.__hibExternalSource==='function'){
     let pre=null;try{pre=await window.__hibExternalSource(card.element,destination);}catch(_){}
     /* HIB395_EXTERNAL_SOURCE_MUST_ANSWER: an address handed over by a page's own data (a site API, a post's JSON) was marked '−' without ever being asked; a server that is
      * down (Sankaku's s. host) still got the mark and the player then waited forever. It must answer now (same check as a saved address; no answer within 2.5 s or
      * refused = not verified). Not answering = the normal scan of the card's page runs instead (it finds the address the page itself plays). */
     if(pre&&pre.url){let ans=null;try{ans=await browser.runtime.sendMessage({type:'hib-rc326-verify-url',url:pre.url,referrer:pre.referrer||destination});}catch(_){}
      if(!(ans&&ans.alive===true)){console.info('[HIB 3.2.395]',{status:'EXTERNAL_SOURCE_NOT_ANSWERING',host:(()=>{try{return new URL(pre.url).hostname;}catch(_){return '';}})(),http:ans&&ans.status!=null?ans.status:null,why:ans&&(ans.reason||ans.error)||''});pre=null;}}
     if(pre&&pre.url&&card.element.isConnected&&verifiedDestinationKey(card)===requestedEpisodeKey&&cacheMediaForCard(card,{card:card.element,destination,source:pre.url,referrer:pre.referrer||'',kind:pre.format||'mp4',engine:null,episodeId:null})){
      clearSpinner();showIndicator(card,'\u2212','Verified media \u2014 right click to play (HIB player)');
      console.info('[HIB Reddit video]',{status:'EXTERNAL_SOURCE_READY',destination,source:pre.url});
      return;
     }
    }
    /* HIB 3.1.50: the card's own address is a media FILE (a plain video player on the page, or a thumbnail linking straight to an .mp4 / .mkv / .mov): there is no page to scan. The file is checked
     * directly (Firefox opens it, or - for HEVC that Firefox cannot decode - the background sees the HEVC codec, which the HIB player plays in software) and, when it passes, the card is ready for the
     * HIB player exactly like a scanned one. Before this the hover spinner ran and ended with nothing. */
    if(destination&&direct&&/\.(?:m3u8|mpd)(?:[?#]|$)/i.test(String(destination).split('#')[0].split('?')[0])){
     /* 3.1.68: a card whose address is a stream manifest (HLS / DASH): the background checks that it answers; the HIB player plays it (hls.js / dash.js) */
     let okStream=false;
     try{const r=await browser.runtime.sendMessage({type:'hib-rc326-verify-url',url:destination,referrer:location.href});okStream=!(r&&r.alive===false);}catch(_){okStream=false;}
     if(!card.element.isConnected||!requestedEpisodeKey||verifiedDestinationKey(card)!==requestedEpisodeKey)return;
     const kindS=/\.mpd(?:[?#]|$)/i.test(String(destination).split('#')[0].split('?')[0])?'dash':'hls';
     if(okStream&&cacheMediaForCard(card,{card:card.element,destination,source:destination,referrer:'',kind:kindS,engine:null,episodeId:null})){
      hibVideoDiag('DIRECT_VERIFIED',{key:hoverCardKey,kind:kindS,elapsedMs:Date.now()-hoverStartedAt});
      clearSpinner();showIndicator(card,'−','Verified stream — right click to play (HIB player)');
      if(directOpenTrigger==='hover'){const mS=liveVerified(verifiedDestinationKey(card));if(mS)setTimeout(()=>{if(card.element.isConnected&&!hibViewerOpen()&&!hibOpening)void hibOpenVerified({media:mS,format:kindS,card});},0);}
      return;
     }
     hibVideoDiag('DIRECT_FAILED',{key:hoverCardKey,kind:'stream',elapsedMs:Date.now()-hoverStartedAt});
     clearSpinner();showIndicator(card,'!','Stream could not be verified');
     return;
    }
    if(destination&&direct&&/\.(?:mp4|m4v|webm|ogv|mov|mkv)(?:[?#]|$)/i.test(String(destination).split('#')[0].split('?')[0])){
     const okFile=await verify(destination);
     if(!card.element.isConnected||!requestedEpisodeKey||verifiedDestinationKey(card)!==requestedEpisodeKey)return;
     if(okFile&&cacheMediaForCard(card,{card:card.element,destination,source:destination,referrer:'',kind:'direct',engine:null,episodeId:null})){
      hibVideoDiag('DIRECT_VERIFIED',{key:hoverCardKey,kind:'file',elapsedMs:Date.now()-hoverStartedAt});
      clearSpinner();showIndicator(card,'−','Verified media — right click to play (HIB player)');
      console.info('[HIB 3.1.50]',{status:'DIRECT_FILE_VERIFIED',source:destination});
      if(directOpenTrigger==='hover'&&hibAutoOpenEl!==card.element){const mAuto=liveVerified(verifiedDestinationKey(card));if(mAuto)hibDirectAutoOpen(card,mAuto,'verified');}
      /* 3.1.53: a right-click on a card whose saved entry was stale (after a page reload) starts this fresh check and waits for it to open the player (hibAutoOpenEl); the check used to end here, so the player never opened */
      if(hibAutoOpenEl===card.element){hibAutoOpenEl=null;if(!hibViewerOpen()&&hovered?.element===card.element){const m2=liveVerified(verifiedDestinationKey(card));if(m2)hibOpenVerified({media:m2,format:undefined,card});}}
      return;
     }
     hibVideoDiag('DIRECT_FAILED',{key:hoverCardKey,kind:'file',elapsedMs:Date.now()-hoverStartedAt});
     clearSpinner();showIndicator(card,'!','Media file could not be verified');
     console.info('[HIB 3.1.50]',{status:'DIRECT_FILE_NOT_VERIFIED',source:destination});
     return;
    }
    if(destination&&!direct){
     
     try{result=await browser.runtime.sendMessage({type:'hib-rc259-probe-video',pageUrl:destination,knownSource:hibKnownSource.get(requestedEpisodeKey)||undefined,previewCard:hibPreviewBadge(card.element)});}
     catch(e){error=String(e);}
    }
    // RC263: committed discovery survives pointer departure; only navigation/disconnection invalidates delivery.
     if(!card.element.isConnected || !requestedEpisodeKey || verifiedDestinationKey(card)!==requestedEpisodeKey){hibVideoDiag('STALE_RESULT',{key:hoverCardKey,elapsedMs:Date.now()-hoverStartedAt,connected:!!card.element.isConnected,episodeKeyPresent:!!requestedEpisodeKey});console.warn('[HIB RC285]',{status:'STALE_OR_AMBIGUOUS_EPISODE_RESULT_DROPPED'});return;}
    if(result?.landing){
     hibVideoDiag('LANDING',{key:hoverCardKey,elapsedMs:Date.now()-hoverStartedAt,reason:String(result.reason||'landing').slice(0,70),...(result.landingDiag?{diag:result.landingDiag}:{})});
     if(hibAutoOpenEl===card.element)hibAutoOpenEl=null;
     if(requestedEpisodeKey)landingDestinations.set(requestedEpisodeKey,{at:Date.now(),reason:result.reason||'landing'});
     try{hibCategoryLanding(card,result.reason||'landing',requestedEpisodeKey);}catch(_){}   // RC435
     clearSpinner();showIndicator(card,hibFailMark(result.reason),result.reason==='source-down'?'Source is down right now - image popup only; will be tried again later':result.reason==='unsupported-video'?'This video format is not supported by this browser and no source could be read - image popup only':'Landing page - no video ready to play; image popup only');
     if(result.reason==='autoplay-blocked')hibAutoplayNotice(card);
     console.info('[HIB RC297]',{status:'LANDING_PAGE_MARKED',reason:result.reason||'landing',destination});
     return;
    }
    const source=(result?.sourceVerified===true||result?.playbackVerified===true)?result?.sources?.[0]||null:null;
    if(source&&result?.resultToken){
      console.info('[HIB RC268]',{status:'VERIFIED_URL_DELIVERED',url:source.url,engine:result.detectedEngine,elapsedMs:result.elapsedMs});
      extractionPanel({destination:source.url,direct:true,verified:true,title:card.title||''});
      if(!cacheMediaForCard(card,{card:card.element,destination,source:source.url,referrer:source.frame||'',kind:source.format||source.kind||'verified-media',engine:result.detectedEngine||null,episodeId:null}))return;
     /* RC386_VIDEO_VERIFIED_AFTER_CACHE_V1: only report committed media. */
     hibVideoDiag('VERIFIED',{key:hoverCardKey,elapsedMs:Date.now()-hoverStartedAt,scanMs:Date.now()-(window.__hibHoverScanStart||Date.now()),engine:String(result.detectedEngine||'unknown').slice(0,60),format:String(source.format||source.kind||'unknown').slice(0,30)});
      clearSpinner();showIndicator(card,'−','Verified '+(String(result.detectedEngine||'')&&result.detectedEngine!=='custom'?result.detectedEngine+(/^(?:dash|hls)$/i.test(String(source.format||''))?' / '+String(source.format).toUpperCase():'')+' ':(/^(?:dash|hls)$/i.test(String(source.format||''))?String(source.format).toUpperCase()+' ':''))+'media — right click to play (player type is saved for this site)');   // HIB 3.0.9: the tag names the player type, whatever it is
      if(hibAutoOpenEl===card.element){hibAutoOpenEl=null;if(!hibViewerOpen()&&hovered?.element===card.element){const m2=liveVerified(verifiedDestinationKey(card));if(m2)hibOpenVerified({media:m2,format:undefined,card});}}
      try{const ack=await browser.runtime.sendMessage({type:'hib-rc268-source-received',token:result.resultToken,url:source.url});
       console.info('[HIB RC279]',{status:'SOURCE_ACK_RESULT',ok:!!ack?.ok,closed:ack?.closed||0,error:ack?.error||null});}catch(e){console.warn('[HIB RC268] ACK_FAILED',String(e));}
    }
    
    /* RC386_VIDEO_OUTCOME_DIAGNOSTICS_V1: outcome evidence only. */
    if(!source&&!result?.busy&&!result?.landing){
     hibVideoDiag('NO_SOURCE',{key:hoverCardKey,elapsedMs:Date.now()-hoverStartedAt,probeReturned:!!result,hadError:!!(error||result?.error)});
    }
    if(!source && !result?.busy)extractionPanel({destination:destination,direct:false,probeFailed:!!destination&&!direct,title:card.title||'',error:error||result?.error||null});
    if(!source&&!result?.busy&&!result?.landing&&requestedEpisodeKey&&result&&/exhausted/i.test(String(result.error||''))&&Date.now()-(window.__hibHoverScanStart||0)>15000&&card.element.isConnected){
     landingDestinations.set(requestedEpisodeKey,{at:Date.now(),reason:'source-down'});
     try{hibCategoryLanding(card,'no-video',requestedEpisodeKey,'source-down');}catch(_){}   // RC435: two such cards in one row mark the whole row (same 10-minute "no playable video" entry)
     showIndicator(card,'!','No playable video found right now - image popup only; will be tried again later');
    }
    if(result?.busy){
     hibVideoDiag('BACKGROUND_BUSY',{key:hoverCardKey,elapsedMs:Date.now()-hoverStartedAt});
     console.info('[HIB RC280]',{status:'DEFERRED_OTHER_DISCOVERY_ACTIVE',destination});
    }
    clearSpinner();
   };
   setTimeout(()=>{const guard=setTimeout(()=>{clearSpinner();window.__hibHoverScanBusy=false;},50000);runExtraction().catch(e=>{/* RC386_VIDEO_FINAL_FAILURES_V1: no raw exception text in event. */hibVideoDiag('EXTRACTION_ERROR',{key:hoverCardKey,elapsedMs:Date.now()-hoverStartedAt,errorType:e instanceof Error?String(e.name).slice(0,40):'non-error'});console.warn('[HIB RC295]',{status:'EXTRACTION_FAILED',error:String(e)});}).finally(()=>{clearTimeout(guard);clearSpinner();window.__hibHoverScanBusy=false;});},100);

  },delay*1000);
 }
/* HIB395_POPUP_PAUSES_HOVER: no hover action while HIB's toolbar panel is open over this tab (10 min safety limit) */
if(!window.__hibPopupListen){window.__hibPopupListen=true;window.__hibPopupOpenUntil=0;browser.runtime.onMessage.addListener(m=>{if(m&&m.type==='hib-popup-state')window.__hibPopupOpenUntil=m.open?Date.now()+600000:0;});}
 window.addEventListener('pointerover',e=>{if(Date.now()<window.__hibPopupOpenUntil)return;const card=cardOf(e);if(card)enter(card);},true);
 window.addEventListener('pointermove',e=>{if(Date.now()<window.__hibPopupOpenUntil)return;const card=cardOf(e);if(card?.element!==hovered?.element)enter(card);},true);
 window.addEventListener('pointerout',e=>{if(!hovered?.element||hovered.element.contains(e.relatedTarget))return;
  /* RC453: a site's own hover layer (info card / preview inserted outside the card's element) takes the pointer without the pointer having left the card: only leave when no card is under the pointer any more */
  try{const under=stage()?.cardAtPoint(e.clientX,e.clientY);if(under?.element&&under.element===hovered.element)return;}catch(_){}
  enter(null);},true);
 window.addEventListener('blur',()=>{
  if(window.__hibHoverScanBusy)return;
  /* HIB394_BLUR_POPUP_GUARD: a page's own ad script can open a popup/new tab from the hover itself - the window blurs the
   * instant the card is hovered, well before the hover delay elapses (seen on kitsux: the ad window opens, the spinner
   * never does). Cancelling on blur unconditionally meant that ad-opened blur always won the race. A blur alone cannot
   * tell "an ad just stole focus" from "the user switched away": both leave the pointer where it was, so wait a moment
   * and only cancel if the pointer is no longer over the same card (the same re-check RC453 below already does for
   * pointerout, applied here to blur too). */
  const card=hovered;
  setTimeout(()=>{
   if(hovered!==card)return;   // something else already changed the hover state
   try{const under=stage()?.cardAtPoint(hibLastPtr.x,hibLastPtr.y);if(under?.element&&under.element===card?.element)return;}catch(_){}
   enter(null);
  },250);
 },true);   // RC457: HIB's own scan window takes the focus when the hover scan starts; that blur must not cancel the hover it belongs to
 window.addEventListener('pagehide',()=>{enter(null);closePlayer();},true);
 function closePlayer(){++playerToken;try{playerVideo?.pause();playerVideo?.removeAttribute('src');playerVideo?.load();}catch{}playerHost?.remove();playerHost=null;playerVideo=null;}
 /* RC486: what is playing now, so that a player whose address ran out can ask for a fresh one (same scan as the right-click refresh of a stale card). */
 let hibLiveOpen=null,hibFreshBusy=false;
 window.addEventListener('hib-need-fresh-source',async()=>{
  if(hibFreshBusy||!hibLiveOpen||!hibLiveOpen.destination)return;hibFreshBusy=true;
  try{
   const r=await browser.runtime.sendMessage({type:'hib-rc259-probe-video',pageUrl:hibLiveOpen.destination,knownSource:hibLiveOpen.url});
   let src=r&&(r.sourceVerified===true||r.playbackVerified===true)&&r.sources&&r.sources[0]&&r.sources[0].url;
   if(src&&src===hibLiveOpen.url){
    console.warn('[HIB RC541]',{
     status:'REFRESH_RETURNED_UNCHANGED_SOURCE'
    });
    src=null;
   }
   if(src){
    const checked=await browser.runtime.sendMessage({
     type:'hib-rc326-verify-url',
     url:src,
     referrer:hibLiveOpen.destination
    }).catch(e=>({alive:null,error:String(e)}));
    if(checked?.alive!==true){
     console.warn('[HIB RC541]',{
      status:'REFRESH_SOURCE_NOT_VERIFIED',
      http:checked?.status||null,
      reason:checked?.reason||'inconclusive'
     });
     src=null;
    }
   }
   if(src){hibLiveOpen.url=src;window.dispatchEvent(new CustomEvent('hib-fresh-source',{detail:{url:src}}));
    // the saved address of this episode is replaced too, so the next open uses the fresh one
    try{const k=hibLiveOpen.cacheKey,old=k&&verifiedDestinations.get(k);if(old){const own={...old,source:src,cachedAt:Date.now()};verifiedDestinations.set(k,own);rc291Persist(k,{cacheKey:k,cachedAt:own.cachedAt,destination:own.destination,source:src,referrer:own.referrer||'',kind:own.kind,engine:own.engine||null,episodeId:own.episodeId||null});}}catch(_){}console.info('[HIB RC486]',{status:'FRESH_SOURCE_DELIVERED'});
    if(r.resultToken){try{await browser.runtime.sendMessage({type:'hib-rc268-source-received',token:r.resultToken,url:src});}catch(_){}}}
   else console.info('[HIB RC486]',{status:'FRESH_SOURCE_NOT_FOUND',landing:!!(r&&r.landing)});
  }catch(e){console.warn('[HIB RC486]',{status:'FRESH_SOURCE_FAILED',error:String(e)});}
  finally{hibFreshBusy=false;}
 });
 // opens the unified HIB player for an address (the only player UI)
 function openPlayer(source){
  closePlayer();
  const spec=typeof source==='string'?{url:source}:source;
  let url;try{url=new URL(spec.url);}catch{return;}
  hibLiveOpen=spec.destination?{url:url.href,destination:spec.destination,cacheKey:spec.cacheKey||''}:null;
  if(url.protocol!=='https:')return;
  try{browser.runtime.sendMessage({type:'hib-rc297-media-hint',url:url.href,referrer:spec.referrer||location.href});}catch(_){}
  // The unified HIB player is the only player UI. If it cannot open (already open, bad address) nothing else is shown in its place.
  if(!window.__hibUnifiedPlayerOpen){console.warn('[HIB RC346]',{status:'UNIFIED_PLAYER_MISSING'});hibToast('the player script is not loaded on this page - reload the page');return;}
  const ok=window.__hibUnifiedPlayerOpen({url:url.href,format:spec.format,title:(spec.card&&spec.card.title)||document.title,site:location.hostname,observedSource:true,subtitles:spec.subtitles||undefined,destination:spec.destination||undefined,referrer:spec.referrer||undefined});
  hibOpenTrace('OPEN_PLAYER',{ok:!!ok});
  hibToast(ok?'opening the player':'the player could not open (it is already open, or the address is not https)');
  console.info('[HIB RC346]',{status:ok?'UNIFIED_PLAYER_OPENED':'UNIFIED_PLAYER_REJECTED',url:url.href.slice(0,120)});
 }

  let claimedUntil=0,claimedCard=null;
  function verifiedForEvent(e) {
    let card=cardOf(e);
    let media=card?.element?.isConnected?liveVerified(verifiedDestinationKey(card)):null;
    if(!media&&hovered?.element?.isConnected){
     const hr=hovered.element.getBoundingClientRect();
     if(e.clientX>=hr.left&&e.clientX<=hr.right&&e.clientY>=hr.top&&e.clientY<=hr.bottom){
      const m=liveVerified(verifiedDestinationKey(hovered));
      if(m){card=hovered;media=m;}
     }
    }
    if(!media){
     for(const t of hibTracked){
      if(t.symbol!=='\u2212'||!t.card?.element?.isConnected||!t.el.isConnected)continue;
      const tr=hibCardAnchor(t.card).getBoundingClientRect();
      if(e.clientX>=tr.left&&e.clientX<=tr.right&&e.clientY>=tr.top&&e.clientY<=tr.bottom){
       const m2=liveVerified(verifiedDestinationKey(t.card));
       if(m2){card=t.card;media=m2;break;}
      }
     }
    }
    if (!card?.element?.isConnected) return {card:null, media:null};
    return {card,media};
  }
  // A <video> playing in the page itself (not a card): right-click hands it to the HIB player. A blob: address is replaced by the
  // manifest / file the tab actually requested (background keeps those); the page's own player is paused.
  /* RC462: the page-video right-click only exists on sites in the user's list (it used to answer on every website). */
  let hibSiteActive=false;
  const hibSiteActiveSync=()=>browser.runtime.sendMessage({type:'hib-rc462-site-active'}).then(r=>{hibSiteActive=!!(r&&r.active);}).catch(()=>{});
  hibSiteActiveSync();try{browser.storage.onChanged.addListener((ch,area)=>{if(area==='local'&&(ch.enabledSites||ch.siteMediaModes||ch.hibRc139ScanVideoHosts))hibSiteActiveSync();});}catch(_){}
  function pageVideoAt(e){
   if(!hibSiteActive)return null;
   const direct=e.target instanceof Element?e.target.closest('video'):null;
   const list=direct?[direct]:(document.elementsFromPoint?document.elementsFromPoint(e.clientX,e.clientY):[]);
   for(const el of list){
    if(!(el instanceof HTMLVideoElement)||!el.isConnected)continue;
    const r=el.getBoundingClientRect();
    if(r.width>=200&&r.height>=120)return el;
   }
   return null;
  }
  async function openPageVideo(video){
   let url='',format;
   let src=video.currentSrc||video.src||'';
   /* HIB 3.1.91: a video whose address is in a <source> child that the browser could not open has no currentSrc / src at all (networkState 3, the "No video with supported format" picture): the address is read from the <source> so HIB can still open it (and play it, or offer to save it) */
   if(!src){const sc=video.querySelector('source[src]');if(sc&&sc.src)src=sc.src;}
   if(/^https:/i.test(src)){url=src;format=/\.m3u8(?:[?#]|$)/i.test(src)?'hls':/\.mpd(?:[?#]|$)/i.test(src)?'dash':undefined;}
   else{const m=await browser.runtime.sendMessage({type:'hib-tab-media'}).catch(()=>null);if(m&&m.url){url=m.url;format=m.format;}}
   // RC424: a REAL stream manifest (HLS / DASH) always goes to the normal HIB URL player (time display, subtitles, quality...). The captured-stream
   // window (RC411, for MediaSource pages without any address, e.g. Mega / Google Drive) is only used when no manifest address is known: before
   // this rule hstream.moe (DASH manifest + ASS subtitles) was hijacked by the captured player, which has neither the time nor the subtitles.
   const manifest=!!url&&(format==='hls'||format==='dash');
   if(!manifest&&!/^https:/i.test(src)&&window.__hibUnifiedPlayerOpenCapturedHere&&await window.__hibUnifiedPlayerOpenCapturedHere({wait:true})){console.info('[HIB PAGE VIDEO]',{status:'OPENED_CAPTURED'});return true;}
   if(!url||!window.__hibUnifiedPlayerOpen){console.info('[HIB PAGE VIDEO]',{status:'NO_SOURCE',src:src.slice(0,60)});return false;}
   try{video.pause();}catch(_){}
   const ok=window.__hibUnifiedPlayerOpen({url,format,title:document.title,site:location.hostname,observedSource:true});
   console.info('[HIB PAGE VIDEO]',{status:ok?'OPENED':'REJECTED',url:url.slice(0,120)});
   return !!ok;
  }
  window.__HIB_HOVER_VIDEO__=Object.freeze({
    noRecentClaim(){return !(performance.now()<claimedUntil);},
    /* HIB 3.1.55: right-click on a card that carries the minus: say what HIB saw (on the page and in the console), so a click that does not open the player is no longer silent. */
    peek(e){
     try{
      let over=null;
      for(const t of hibTracked){
       if(t.symbol!=='−'||!t.card?.element?.isConnected||!t.el.isConnected)continue;
       const tr=hibCardAnchor(t.card).getBoundingClientRect();
       if(e.clientX>=tr.left&&e.clientX<=tr.right&&e.clientY>=tr.top&&e.clientY<=tr.bottom){over=t.card;break;}
      }
      if(!over)return;
      const {card,media}=verifiedForEvent(e);
      const info={event:e.type,button:e.button,mods:[e.ctrlKey&&'ctrl',e.shiftKey&&'shift',e.altKey&&'alt',e.metaKey&&'meta'].filter(Boolean).join('+')||'none',target:(e.target&&e.target.tagName)||'?',card:!!card,media:!!media,verifiedEntry:!!(card&&liveVerified(verifiedDestinationKey(card))),playerOpen:!!window.__hibUnifiedPlayerIsOpen?.(),playerFn:typeof window.__hibUnifiedPlayerOpen};
      console.info('[HIB 3.1.55 RIGHT-CLICK]',info);
      if(e.type==='contextmenu'||e.type==='pointerdown')hibToast('right-click seen: '+e.type+' on '+info.target+', card='+info.card+', verified='+info.verifiedEntry+', player open='+info.playerOpen+', player script='+info.playerFn);
     }catch(err){console.info('[HIB 3.1.55 RIGHT-CLICK] peek failed',String(err));}
    },
    claimRightClick(e) {
      /* HIB395_RC_CONTEXTMENU_AFTER_OPEN: on Windows the contextmenu event comes on button-UP, after the pointerdown of the same click already opened the
       * player. The playerHost check below then answered "not mine", the event went on to the image gallery handler and a gallery opened over the player.
       * The contextmenu that belongs to a click claimed a moment ago stays claimed. */
      if(e.type==='contextmenu'&&e.button===2&&performance.now()<claimedUntil)return true;
      if(e.button!==2||e.ctrlKey||e.shiftKey||e.altKey||e.metaKey||playerHost||window.__hibUnifiedPlayerIsOpen?.())return false;
      /* HIB 3.1.56: a right-click opens the player on its pointerdown. On a page's own <video controls> Firefox sends no pointerdown (the native controls take it), only the contextmenu event - and the
       * image-popup script (card_still_popup.js) handles that event FIRST and ends it, so the click was claimed here without ever opening anything. A contextmenu that no pointerdown claimed a moment ago now
       * opens like a pointerdown would. (Which of the two scripts reaches the event first depends on load order, so this has to hold on either path.) */
      const opensNow=e.type==='pointerdown'||(e.type==='contextmenu'&&!(performance.now()<claimedUntil));
      const {card,media}=verifiedForEvent(e);
      if(!media&&!card){
       const pv=pageVideoAt(e);
       if(pv){if(opensNow)openPageVideo(pv);return true;}
      }
      /* RC468: the 'contextmenu' event that follows this click's pointerdown must not cancel what pointerdown just started (a refresh scan of a stale card runs from a hover timer that this branch used to clear) */
      if(!media&&claimedCard&&claimedCard===card?.element&&performance.now()<claimedUntil)return true;
      if(!media){
       /* RC470: a card that carries the minus (cached video) never gets the image popup from a right-click: while its refresh scan runs the click is only absorbed, and a minus whose cache entry has gone starts the refresh now */
       let mc=(card?.element&&hibAutoOpenEl===card.element&&Date.now()-hibAutoOpenAt<45000)?card:null;
       if(!mc){for(const t of hibTracked){
        if(t.symbol!=='−'||!t.card?.element?.isConnected||!t.el.isConnected)continue;
        const tr=hibCardAnchor(t.card).getBoundingClientRect();
        if(e.clientX>=tr.left&&e.clientX<=tr.right&&e.clientY>=tr.top&&e.clientY<=tr.bottom){mc=t.card;break;}
       }}
       if(mc){
        if(opensNow){
         claimedUntil=performance.now()+1400;claimedCard=mc.element;
         if(!(hibAutoOpenEl===mc.element&&Date.now()-hibAutoOpenAt<45000)){
          verifiedCards.delete(mc.element);ready=null;
          hibAutoOpenEl=mc.element;hibAutoOpenAt=Date.now();
          const d0=delay;delay=0.05;hovered=null;enter(mc);delay=d0;
          if(!spinner&&mc.element.isConnected)spinner=stage2Spinner(mc);
          spinnerLock=!!spinner;setTimeout(()=>{if(spinnerLock&&!hibOpening&&!window.__hibHoverScanBusy){spinnerLock=false;clearSpinner(true);}},20000);
          console.info('[HIB RC470]',{status:'MINUS_WITHOUT_CACHE_REFRESH'});
         }
        }
        return true;
       }
      }
      if (!media) {
        // Not a cached video: this right-click is the image popup. A hover timer that has not fired yet is cancelled so no video scan starts.
        if(hoverTimer!==null){clearTimeout(hoverTimer);hoverTimer=null;hovered=null;}
        if(opensNow)hibOpenTrace('RC_NOT_VERIFIED',{card:!!card});
        
        return claimedCard===card?.element&&performance.now()<claimedUntil;
      }
      if(opensNow){
        claimedUntil=performance.now()+1400;
        claimedCard=card.element;
        const format=media.kind==='hls'||/mpegurl|hls/i.test(media.kind||'')?'hls':media.kind==='dash'?'dash':undefined;
        hibOpenTrace('RC_CLAIM',{});
        
        // Do not invalidate persistent verification as the mouse leaves the thumbnail.
        enter(null);
        try {
          hibOpenVerified({media,format,card});
        }
        catch(err){console.error('[HIB RC278]',{status:'PLAYER_OPEN_ERROR',error:String(err),stack:err?.stack});}
      }
      return true;
    },
    getState(){return {delay,ready:!!ready,source:ready?.source||null,hoveredCardVerified:!!(hovered?.element&&verifiedCards.has(hovered.element))};}
  });
  function hibRC278RightClick(event) {
    if(event.button!==2)return;
    /* HIB395_VIEWER_OWNS_RIGHT_CLICK: while HIB's image viewer is open every right-click is the viewer's (reset zoom / close). The card under the pointer is
     * found by screen position, so the card BEHIND the viewer used to match and its video opened in place of the zoom reset. */
    if(document.querySelector('[data-hib-shared-viewer="1"]'))return;
    try{window.__HIB_HOVER_VIDEO__?.peek?.(event);}catch(_){}
    /* HIB 3.1.54: on a page's own <video controls> player Firefox does not send the pointerdown / mousedown of a right-click (the built-in controls take it); only the contextmenu event arrives. The open
     * is started from that event when no pointerdown claimed the click a moment ago, so a right-click on a verified plain video opens the HIB player like one on a thumbnail. */
    if(event.type==='contextmenu'&&window.__HIB_HOVER_VIDEO__?.noRecentClaim?.()){
     const fake={button:2,type:'pointerdown',ctrlKey:event.ctrlKey,shiftKey:event.shiftKey,altKey:event.altKey,metaKey:event.metaKey,target:event.target,clientX:event.clientX,clientY:event.clientY};
     if(window.__HIB_HOVER_VIDEO__.claimRightClick(fake)){event.preventDefault();event.stopImmediatePropagation();return;}
    }
    const claimed=window.__HIB_HOVER_VIDEO__?.claimRightClick(event);
    if(!claimed)return;
    event.preventDefault();event.stopImmediatePropagation();
    
  }
  // Ctrl + Right Shift = a right-click on the card under the pointer: the video when it is verified after the hover (or its scan is running),
  // otherwise the key falls through to the image popup.
  let hibLastPtr={x:-1,y:-1,t:null};
  window.addEventListener('pointermove',e=>{hibLastPtr={x:e.clientX,y:e.clientY,t:e.target};},true);
  window.addEventListener('keydown',e=>{
    if(!(e.code==='ShiftRight'||(e.key==='Shift'&&e.location===2))||!e.ctrlKey||e.altKey||e.metaKey||e.repeat)return;
    const el=document.elementFromPoint(hibLastPtr.x,hibLastPtr.y)||hibLastPtr.t;
    if(!el)return;
    const fake={button:2,type:'pointerdown',ctrlKey:false,shiftKey:false,altKey:false,metaKey:false,target:el,clientX:hibLastPtr.x,clientY:hibLastPtr.y};
    if(window.__HIB_HOVER_VIDEO__?.claimRightClick(fake)){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  window.addEventListener('pointerdown',hibRC278RightClick,true);
  window.addEventListener('contextmenu',hibRC278RightClick,true);

})();
/* ===== END SECTION 5 — HOVER VIDEO PLAYER / RC250 STAGE 1 ===== */
