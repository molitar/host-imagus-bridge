"use strict";
/* ===== START SECTION 1 — CARD DETECTOR AND CPCR ===== */

/* =======================================================================
 * RC159 / CARD_DETECTOR (PHASE 2: CARD RECOGNITION ONLY)
 * Contract:
 *   Input: page DOM + authoritative activation settings, read from background.
 *   Output: unique card inventory, last hovered/selected card, bounded event log.
 *   Never opens a popup, performs network requests, classifies a landing page,
 *   starts player detection, or changes permanent site registration.
 *   Disabled state removes highlighting and ignores hover/select events.
 *   A detected card is a DOM card container, not an image or every anchor.
 * ======================================================================= */
(()=>{
 const host=location.hostname.toLowerCase().replace(/^www\./,'');
 // DEVELOPMENT DIAGNOSTICS MASTER SWITCH — flip only for developer builds.
 const HIB_DEVELOPER_DIAGNOSTICS=true;
 const MAX_LOG=250, POST_LAYOUT_KEY='hibRc158CardLayouts', LEARN_KEY='hibRc161LearnedCardRules', DEDUPE_KEY='hibRc199SiteDedupe', VIDEO_BLOCK_KEY='hibRc202BlockGalleryVideo', families=[
  {type:'Featured carousel',selector:'#home-featured-tvshows article.hero-tv-slide'},
  {type:'Episode cards',selector:'article.item.se.episodes'},
  {type:'3D cards',selector:'article.item.se.porn,article.item.liked-card.porn'},
  {type:'Series/category cards',selector:'article.item.tvshows,article.item.se.tvshows'},
  {type:'Generic article cards',selector:'article.item:not(.se):not(.tvshows)'},
  {type:'Generic image/link cards',selector:'article.post, .video-item, .video-card, .thumb-item, .post-item, .videos .item, .videos .video, .item.video, .item.episode, .items .item, .items article, .grid-item, .thumb, .thumb-block, .videoBox, .video-box, .videoItem, .video-item-container, .post, .item'}
 ];
 let postFix=false,inspectMode=false, enabled=false,gate=null,inventory=[],hovered=null,lastSelected=null,events=[],serial=0,refreshTimer=null,observer=null,lastInventorySignature='';
 let pickerRememberedCardLevel=null;
 let learnedRules=[],siteDedupe=null,siteVideoBlock=false,pickerDedupeOriginal=false,pickerVideoOriginal=false,picker=null,pickTarget=null,pickLevel=0,pickMatches=[],pickCandidate=null,pickerShield=null,pickerHoverTarget=null,pickStage=0,pickThumbSelector=null,pickThumbElement=null;
 /* HIB395_RULE_IGNORES_STYLE_CLASSES: a saved card type is a CSS path copied from the card that was clicked, with every class it had at that moment. Utility-CSS
  * sites (Tailwind) mark one card - the newest episode, the one playing - with extra colour classes such as border-[#ff315e]/55, so the saved type matched
  * only the card that carried that mark, and stopped matching the card it was picked on once the mark moved to a newer one. When a saved type is matched,
  * classes with an arbitrary value ([...]), an opacity suffix (/55) or a variant prefix (hover:, sm:) are left out; those describe looks or state, not which
  * element is a card. The saved data is not changed. If leaving them out matches nothing, or an unreasonable number of elements, the full path is used. */
 const hibRelaxedRuleSel=new WeakMap();
 function hibRelaxSelector(sel){return typeof sel==='string'?sel.replace(/\.(?:\\.|[A-Za-z0-9_\-])+/g,tok=>/\\[\[\/:]/.test(tok)?'':tok):sel;}
 function hibRuleSel(rule,key){
  const orig=rule&&rule[key];if(!orig||typeof orig!=='string')return orig;
  let byKey=hibRelaxedRuleSel.get(rule);if(!byKey){byKey={};hibRelaxedRuleSel.set(rule,byKey);}
  if(byKey[key]&&byKey[key].from===orig)return byKey[key].sel;
  const relaxed=hibRelaxSelector(orig);
  if(relaxed===orig||!relaxed.trim()){byKey[key]={from:orig,sel:orig};return orig;}
  let n=0;try{n=document.querySelectorAll(relaxed).length;}catch(_){n=-1;}
  if(n<0||n>300){byKey[key]={from:orig,sel:orig};return orig;}
  if(n===0)return orig;   /* nothing on the page yet: decide again on a later scan */
  byKey[key]={from:orig,sel:relaxed};
  return relaxed;
 }
 const hibRuleCardSel=rule=>hibRuleSel(rule,'selector');
 const hibRuleThumbSel=rule=>hibRuleSel(rule,'thumbnailSelector');
 const hasCardMedia=el=>!!(el.matches('img,video,picture')||el.querySelector('img,video,picture,[style*="background-image"]')||el.matches('[style*="background-image"]'));
 const normalizedTitle=value=>String(value||'').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 /* HIB 3.1.57: a <video> card is named by its own title / label, else by its file name. Its text content is the page's "your browser doesn't support embedded videos" fallback message, which used to become the player's title. */
 const videoCardTitle=el=>{
  if(!(el instanceof HTMLVideoElement))return '';
  const own=(el.getAttribute('title')||el.getAttribute('aria-label')||el.getAttribute('alt')||'').trim();
  if(own)return own;
  try{const raw=el.currentSrc||el.getAttribute('src')||el.querySelector('source[src]')?.getAttribute('src')||'';if(raw){const base=decodeURIComponent(new URL(raw,document.baseURI).pathname.split('/').pop()||'').replace(/\.[A-Za-z0-9]{2,5}$/,'').replace(/[_]+/g,' ').trim();if(base)return base;}}catch(_){}
  return document.title||'Video';
 };
 /* HIB393_GENERIC_CARD_TITLE: when no selector above matches the real title element,
  * the final fallback (the whole card's text) concatenates every sibling badge onto
  * the title - an episode number, a view count, a short one/two-word tag, sometimes
  * a time stamp with its ":" dropped. None of that is site-specific: any card that
  * puts its title in an element this selector list doesn't know about hits the same
  * whole-card fallback (seen on two unrelated sites: "Crimson Girls Chikan Shihai -
  * EP 1 63,068 Rabbit Gate - 1" and "Futari Ecchi 15,934 - 4 - 4"). Instead of the
  * raw concatenation, collect each leaf text block separately, drop the ones that
  * are just a bare/comma-grouped number or an "EP N" badge, and keep the longest
  * survivor - the real title is reliably the longest single piece of text in a
  * card; every badge next to it is short. */
 const genericCardText=el=>{
  const blocks=[];
  const walk=node=>{
   for(const child of node.childNodes){
    if(child.nodeType===3){const t=child.textContent.trim();if(t)blocks.push(t);}
    else if(child.nodeType===1){
     if(/^(SCRIPT|STYLE|NOSCRIPT)$/.test(child.tagName))continue;
     if(!child.children.length){const t=child.textContent.trim();if(t)blocks.push(t);}
     else walk(child);
    }
   }
  };
  try{walk(el);}catch(_){return '';}
  const real=blocks.filter(t=>!/^[0-9][0-9,.]*$/.test(t)&&!/^(?:ep|episode)\.?\s*[0-9]+$/i.test(t)&&/[\p{L}\p{N}]/u.test(t));
  return real.sort((a,b)=>b.length-a.length)[0]||'';
 };
 const cardTextNoScripts=el=>{try{const c=el.cloneNode(true);c.querySelectorAll('script,style,noscript').forEach(n=>n.remove());return String(c.innerText||c.textContent||'').trim();}catch(_){return '';}};
 const cardTitle=el=>videoCardTitle(el)||titleOf(el)||el.querySelector('a[title]')?.getAttribute('title')||el.querySelector('.title,.video-title,.name,h4,h5')?.textContent?.trim()||genericCardText(el)||cardTextNoScripts(el).replace(/\s+/g,' ').slice(0,140)||'';
 // RC168: distinguish a navigable URL from a JS-activated video card.
 const isActionCard=el=>!!(el.matches('button,[role=button]')||el.querySelector('button,[role=button]'));
 const cardIsCandidate=el=>hasCardMedia(el)&&!!(urlOf(el)||el.closest('a[href]')?.href||isActionCard(el));
 let previousCardKeys=null,changeHistory=[],domIdentities=new WeakMap(),nextDomIdentity=1;
 const domId=el=>{if(!domIdentities.has(el))domIdentities.set(el,nextDomIdentity++);return domIdentities.get(el);};
 const sectionOf=el=>{const x=el.closest('section,aside,main,[role=main],.widget,.module,.sidebar,.content,.container')||el.parentElement;return x?(x.id?'#'+x.id:x.className&&typeof x.className==='string'?x.tagName.toLowerCase()+'.'+x.className.trim().split(/\s+/).slice(0,2).join('.'):x.tagName.toLowerCase()):'document';};
 function log(event,data){if(!HIB_DEVELOPER_DIAGNOSTICS)return;events.push({at:new Date().toISOString(),event,data});if(events.length>MAX_LOG)events.shift();serial++;}
/* A card that is not a link (a <button> or <div> rendered by React): its destination lives in the framework's props on the element.
  * Read-only: the element's React fiber and up to 3 parents are searched for URL-like fields (href, url, link, permalink, embedUrl, ...);
  * a destination is returned only when there is exactly ONE distinct candidate, so a list container can never be mistaken for the card. */
 function reactDestination(el){
  try{
   let node=el;try{node=el.wrappedJSObject||el;}catch(_){}
   const key=Object.keys(node).find(k=>k.startsWith('__reactFiber$'));
   let fiber=key?node[key]:null;
   if(!fiber)return '';
   const field=/^(?:href|url|link|permalink|embed_?url|watch_?url|video_?url|episode_?url|page_?url|path)$/i;
   const found=new Set();
   const take=v=>{
    if(typeof v!=='string'||v.length<2||v.length>2048)return;
    let u;try{u=new URL(v,location.href);}catch(_){return;}
    if(!/^https?:$/.test(u.protocol)||u.href===location.href)return;
    if(/\.(?:jpe?g|png|webp|gif|svg|css|js)(?:[?#]|$)/i.test(u.pathname))return;
    found.add(u.href);
   };
   const scan=props=>{
    if(!props||typeof props!=='object')return;
    for(const k of Object.keys(props)){
     let v;try{v=props[k];}catch(_){continue;}
     if(field.test(k))take(v);
     else if(v&&typeof v==='object'&&!Array.isArray(v)&&!(v instanceof Element)){
      let inner;try{inner=Object.keys(v);}catch(_){continue;}
      for(const k2 of inner.slice(0,40)){let v2;try{v2=v[k2];}catch(_){continue;}if(field.test(k2))take(v2);}
     }
    }
   };
   const startFiber=fiber;
   for(let depth=0;fiber&&depth<4;depth++,fiber=fiber.return)scan(fiber.memoizedProps);
   /* RC457: a card rendered from a LIST (rail / grid) often carries no address in its own props: the data object lives in an array prop of an ancestor
    * (items / list / episodes ...) and the card's wrapper is keyed by that object's id. When the card itself yielded nothing, the array entry whose id/slug equals
    * one of the wrapper keys of this card is read the same way (exactly one distinct address, same safety rule). */
   if(found.size===0&&startFiber){
    const keys=new Set();
    let f=startFiber;for(let d=0;f&&d<4;d++,f=f.return){if(f.key!==null&&f.key!==undefined&&String(f.key).length>=4)keys.add(String(f.key));}
    const idLike=/^(?:id|slug|key|uid|uuid|_id|wpId|titleId|episodeId|videoId)$/i;
    const matches=item=>{if(!item||typeof item!=='object')return false;
     for(const k of Object.keys(item).slice(0,30)){let v;try{v=item[k];}catch(_){continue;}
      if(idLike.test(k)&&(typeof v==='string'||typeof v==='number')&&keys.has(String(v)))return true;
      if(v&&typeof v==='object'&&!Array.isArray(v)&&!(v instanceof Element)){let ks;try{ks=Object.keys(v).slice(0,30);}catch(_){continue;}for(const k2 of ks){let v2;try{v2=v[k2];}catch(_){continue;}if(idLike.test(k2)&&(typeof v2==='string'||typeof v2==='number')&&keys.has(String(v2)))return true;}}}
     return false;};
    if(keys.size){
     f=startFiber;
     outer:for(let d=0;f&&d<9;d++,f=f.return){
      const p=f.memoizedProps;if(!p||typeof p!=='object')continue;
      for(const k of Object.keys(p)){let v;try{v=p[k];}catch(_){continue;}
       if(!Array.isArray(v)||v.length<2||v.length>400)continue;
       let hit=null;for(let i=0;i<v.length;i++){let it;try{it=v[i];}catch(_){continue;}if(matches(it)){hit=it;break;}}   // plain loop: the array belongs to the page, so no callback is handed to it
       if(hit){scan(hit);if(found.size)break outer;}
      }
     }
    }
   }
   /* 3.1.133 SHOWN SLIDE OF A CAROUSEL. A carousel (spotlight / hero slider) is one component with a LIST prop (items / slides ...) and no address of its own. The item that is being SHOWN is the one
    * whose title is written in this card's text (checked: exactly one item of the list may match, so a list that shows all its titles is never guessed). Its address fields are then read the same
    * safe way as above (exactly one distinct address). Only used when the card itself and its parents gave nothing. */
   if(found.size===0&&startFiber){
    try{
     const text=String(el.textContent||'');
     let f2=startFiber;
     outer2:for(let d=0;f2&&d<10;d++,f2=f2.return){
      const p2=f2.memoizedProps;if(!p2||typeof p2!=='object')continue;
      for(const k of Object.keys(p2)){
       let v;try{v=p2[k];}catch(_){continue;}
       if(!Array.isArray(v)||v.length<2||v.length>400)continue;
       const hits=[];
       for(let i=0;i<v.length;i++){const it=v[i];if(!it||typeof it!=='object')continue;let tt='';for(const tk of ['title','name','label']){try{if(typeof it[tk]==='string'&&it[tk].trim().length>=3){tt=it[tk].trim();break;}}catch(_){}}if(tt&&text.includes(tt))hits.push(it);}
       let pick=hits.length===1?hits[0]:null;
       if(!pick&&hits.length>1){
        /* 3.1.136: same title twice (episodes of one series): the description's start, else the episode number, must be in the card's text; exactly one item may fit */
        const byDesc=hits.filter(it=>{try{const d=String(it.description||it.synopsis||'').trim().slice(0,30);return d.length>=20&&text.includes(d);}catch(_){return false;}});
        if(byDesc.length===1)pick=byDesc[0];
        else{const byEp=hits.filter(it=>{try{return (typeof it.ep==='number'||typeof it.ep==='string')&&new RegExp('\\bEP\\s*'+String(it.ep).replace(/[^0-9a-z]/gi,'')+'\\b','i').test(text);}catch(_){return false;}});if(byEp.length===1)pick=byEp[0];}
       }
       if(pick){scan(pick);if(found.size)break outer2;}
      }
     }
    }catch(_){}
   }
   return found.size===1?[...found][0]:'';
  }catch(_){return '';}
 }
 /* HIB395: is the element rendered at all (no display:none on it or an ancestor)? Size is NOT checked: an empty <a> overlay or a
  * zero-size wrapper is still shown. */
 function hibShown(n){try{return typeof n.checkVisibility==='function'?n.checkVisibility():n.getClientRects().length>0;}catch(_){return true;}}
 function urlOf(el){const links=el.matches('a[href]')?[el]:[...el.querySelectorAll('a[href]')];// RC428: only links with a real web address count. hentai0's carousel cards start with <a href="javascript:void(0)"> around the thumbnail and keep the
 // real /movie/... link on the title; taking links[0] blindly found the javascript: link, produced no address and the whole card was dropped (no hover).
 let usable=links.filter(a=>{try{return /^https?:$/.test(new URL(a.getAttribute('href'),location.href).protocol);}catch(_){return false;}});
 /* HIB395_HIDDEN_LINK_SKIP: a link inside a part of the card that is not displayed at all (display:none - e.g. an inactive tab
  * pane holding another episode's play link) is not what the card shows; it used to win simply by being the only <a href>, so
  * the hover played the hidden tab's video. When the card itself is shown, its hidden links are ignored (the caller then falls
  * back to the card's own data-url / player iframe). A card that is itself hidden (an inactive carousel slide) keeps the old rule. */
 if(hibShown(el))usable=usable.filter(hibShown);
 const catOnly=usable.length>0&&usable.every(a=>{try{return /^[/](?:genre|genres|tag|tags|category|categories|search)(?:[/]|$)/i.test(new URL(a.getAttribute('href'),location.href).pathname);}catch(_){return false;}});
 if(catOnly){const rd=reactDestination(el);if(rd)return rd;}   /* 3.1.133: only category chips inside (a hero / spotlight card): the video address is in the page data */
 const prefer=usable.find(a=>a.matches('.hero-tv-title a[href],a.ep-bd-link[href],.data a[href],a.hero-tv-button[href],a[href*="/videos/"],a[href*="/series/"]'))||usable[0];if(!prefer)return links.length?'':reactDestination(el);try{const url=new URL(prefer.getAttribute('href'),location.href);return /^https?:$/.test(url.protocol)?url.href:'';}catch(_){return '';}}
 /* HIB395_DATA_URL_DESTINATION: a card with no <a href> at all - e.g. a server / source picker made of <button data-url="...">
  * entries - used to end with no address, and the scan then fell back to the whole page and picked whatever embed link the page
  * held elsewhere (seen: a hidden other-episode tab's play link, so the wrong episode played). The card's own data-url style
  * attributes are read instead: the entry the page marks as the current one (.active / aria-selected / aria-pressed /
  * aria-current) wins; otherwise only exactly one distinct address counts. Generic attribute names only, no site rules. */
 function dataUrlOf(el){
  try{
   const attrs=['data-url','data-href','data-link','data-embed','data-video','data-src'];
   const nodes=[el,...el.querySelectorAll(attrs.map(a=>'['+a+']').join(','))].filter(n=>n.nodeType===1&&n.tagName!=='IMG'&&n.tagName!=='SCRIPT');
   const urlFrom=n=>{for(const a of attrs){const v=n.getAttribute(a);if(!v)continue;try{const u=new URL(v,location.href);if(/^https?:$/.test(u.protocol)&&u.href!==location.href&&!/\.(?:jpe?g|png|webp|gif|svg|ico|css|js)(?:[?#]|$)/i.test(u.pathname))return u.href;}catch(_){}}return '';};
   const rows=nodes.filter(hibShown).map(n=>({n,u:urlFrom(n)})).filter(r=>r.u);   // hidden tab panes / menus do not count
   if(!rows.length)return '';
   const cur=rows.find(r=>r.n.matches('.active,.selected,.current,[aria-selected="true"],[aria-pressed="true"],[aria-current]:not([aria-current="false"])'));
   if(cur)return cur.u;
   const distinct=new Set(rows.map(r=>r.u));
   return distinct.size===1?rows[0].u:'';
  }catch(_){return '';}
 }
 function titleOf(el){return (el.querySelector('.hero-tv-title,.data h3,.data h2,h3,h2,img[alt]')?.textContent||el.querySelector('img[alt]')?.getAttribute('alt')||el.getAttribute('title')||'').trim().slice(0,140);}
 /* HIB394_IMAGE_WRAPPER_NOT_A_VIDEO_CARD: hosts the image scanner (hib_img_content.js /
  * hib_img_background.js) already owns exclusively - OUO-style shorteners, the
  * confirmed-direct-image hosts its chain resolver terminates on, and the known
  * wrapper/gallery hosts its generic resolver understands. Keep this list aligned with
  * the hosts recognized across hib_img_background.js (hibV210SupportedDestination /
  * hibV210TerminalImage) and hib_img_content.js (hib257IsImageTwist and friends); it is
  * intentionally host-based, not site-based, so it stays global/non-site-specific. */
 const HIB_IMAGE_WRAPPER_HOSTS=/(^|\.)(ouo\.io|ouo\.press|imagetwist\.com|turboimagehost\.com|turboimg\.net|imagehost\.website|orangepix\.is|imgpv\.com|pixhost\.to|pixhost\.cc|ibb\.co|shotcan\.com)$/i;
 function isHibImageWrapperDestination(href){
  try{return HIB_IMAGE_WRAPPER_HOSTS.test(new URL(href,location.href).hostname.replace(/^www\./,''));}
  catch(_){return false;}
 }
 // RC158 / POST_CARD_ADAPTER: reusable outer-container adapter. Site opt-in
 // is stored separately from registration and never modifies player settings.
 function postContainer(el){if(!(el instanceof Element))return null;const post=el.closest('[id^="post-"],.post');if(!post)return null;
  const idOk=/^post-\d+$/i.test(post.id||'');
  const structure=!!(post.querySelector('.thumb')&&post.querySelector('.clip-link,.overlay,a[href]'));
  return idOk||structure?post:null;
 }
 function postCard(el){const card=postContainer(el);if(!card)return null;
  const url=urlOf(card);if(!url)return null;
  if(isHibImageWrapperDestination(url))return null;   /* HIB394_IMAGE_WRAPPER_NOT_A_VIDEO_CARD: see note by isHibImageWrapperDestination() */
  const r=card.getBoundingClientRect();if(r.width<35||r.height<35)return null;
  // RC159: post-fix is HIT TESTING only; retain semantic classification.
  // More specific selectors take priority; unrecognized posts remain generic.
  const type=families.find(f=>f.type!=='Generic image/link cards'&&card.matches(f.selector))?.type||'Post cards (other)';
  return {el:card,type,url,title:titleOf(card),visible:!!card.getClientRects().length,clone:!!card.closest('.cloned,.owl-cloned,.slick-cloned'),rect:r,adapter:'POST_CARD_ADAPTER'};
 }
 // Store original inline style to ensure Reset returns the exact page state.
 const originalDisplay=new WeakMap();
 function restoreHiddenDuplicates(){
  for(const el of document.querySelectorAll('[data-hib-rc165-duplicate]')){
   const old=originalDisplay.get(el);
   if(old){if(old.value)el.style.setProperty('display',old.value,old.priority);else el.style.removeProperty('display');}
   else el.style.removeProperty('display');
   el.removeAttribute('data-hib-rc165-duplicate');
  }
 }
 function hideDuplicate(el){
  if(!originalDisplay.has(el))originalDisplay.set(el,{value:el.style.getPropertyValue('display'),priority:el.style.getPropertyPriority('display')});
  el.dataset.hibRc165Duplicate='1';el.style.setProperty('display','none','important');
 }
 // RC171: Compare recognized complete cards with physical peer cards missed by
 // the inventory. Never classify a missing cyan border alone as duplication.
 const candidateCardSelector='li.item-post,li.item,article.item,.item-post,.video-card,.video-item,.post-item,.grid-item';
 function cardLabel(el){
  const named=el.querySelector('.entry-title,.post-title,.video-title,.title,h2,h3,h4,h5,[itemprop="name"],a[title]');
  const value=named?.getAttribute('title')||named?.textContent||el.getAttribute('title')||'';
  return normalizedTitle(value);
 }
 function completeCard(el){
  if(!(el instanceof Element)||!el.isConnected||!hasCardMedia(el))return false;
  if(el.closest('#hib-rc161-picker,#hib-rc163-overlay-layer,#hib-rc165-shield'))return false;
  const b=el.getBoundingClientRect();
  return b.width>=65&&b.height>=65&&!!cardLabel(el)&&!!(urlOf(el)||isActionCard(el));
 }
 function duplicateCandidates(recognized){
  const keep=new Set(recognized.filter(completeCard));
  const cardPool=[...new Set([...keep,...document.querySelectorAll(candidateCardSelector)])].filter(completeCard);
  // A physical card must not merely be a descendant/ancestor of an accepted
  // one. Retain accepted inventory as authoritative representatives.
  const independent=cardPool.filter(el=>![...keep].some(k=>k!==el&&(k.contains(el)||el.contains(k))));
  const byTitle=new Map();
  for(const el of independent){const title=cardLabel(el);if(title.length<5)continue;
   const group=byTitle.get(title)||[];group.push(el);byTitle.set(title,group);
  }
  const hidden=new Set(),details=[];
  for(const [title,group] of byTitle){
   if(group.length<2)continue;
   // Never hide unmatched/unrecognized groups on the strength of a blank cyan
   // state: require at least one recognized reference with the same title.
   const anchor=group.find(el=>keep.has(el));if(!anchor)continue;
   for(const el of group){if(el===anchor)continue;
    // Whole-card alternatives only: don't hide another structural level of
    // the same card, a section container, or a nested thumbnail.
    if(group.some(other=>other!==el&&(other.contains(el)||el.contains(other))))continue;
    hidden.add(el);details.push({title,kept:domId(anchor),duplicate:domId(el),recognized:keep.has(el)});
   }
  }
  return {hidden,details,physical:cardPool.length};
 }
 // RC225: reject gallery/layout wrappers and primary-player containers.
 // Classification is based on geometry and independent media destinations,
 // not a site-specific exclusion. Individual recommendations remain eligible.
 function invalidCardContainer(el,manual){
  const r=el.getBoundingClientRect();
  if(r.width<35||r.height<35)return true;
  const imgs=el.querySelectorAll('img');
  const links=[...el.querySelectorAll('a[href]')].filter(a=>a.querySelector('img,video,picture')||a.closest('article,.item,.thumb,.video-card'));
  const destinations=new Set(links.map(a=>a.href).filter(Boolean));
  const huge=r.height>innerHeight*0.75&&r.width>innerWidth*0.30;
  const multiTile=destinations.size>=3&&imgs.length>=3;
  const manyImages=imgs.length>=4&&r.width>innerWidth*0.40;
  const player=el.querySelector('video,iframe[src]');
  const primaryPlayer=!!player&&r.width>innerWidth*0.40&&r.height>innerHeight*0.45;
  /* 3.1.135: a card chosen by the user (a saved card type) may be as big as a hero / spotlight carousel: only the 'several different videos in one block' test (multiTile) still applies to it */
  if(manual)return multiTile;
  return huge||multiTile||manyImages||primaryPlayer;
 }

 /* RC430  STRUCTURAL AUTOMATIC CARD DETECTION (oppai.stream: only 4 of ~30 identical cards were found).
  * The class-name families above only know a fixed list of theme classes (.video-item, .thumb, article.item ...). A site that calls its card
  * `a.episode` was never matched, and the generic family also drops every card whose address contains /search (oppai: /watch/X/from/search).
  * This pass needs no class names: a CARD GROUP is a set of >= 3 links that carry a picture, share one tag+class signature (and parent
  * signature), have similar sizes and lead to DIFFERENT web addresses. Each member becomes a card; the card element is grown to the largest
  * ancestor that still holds exactly one member link and is at most 2.5x the link's area (so the title under the picture is part of the card).
  * Skipped: navigation (nav / header / footer / menus), tiny links, and groups whose addresses all start with a category-like first folder
  * (/tag/, /category/, /genre/ ...: lists of topics, not videos). Existing family rows are never duplicated (overlap check). */
 /* Use the current series heading only for its own episode links.
  * Never label recommendations for other series with this heading. */
 function structuralEpisodeTitle(card,url){
   try{
     const current=new URL(location.href);
     const destination=new URL(url,current.href);
     if(destination.origin!==current.origin)return '';
     const parts=current.pathname.split('/').filter(Boolean);
     const target=destination.pathname.split('/').filter(Boolean);
     if(parts.length!==2||parts[0]!=='watch')return '';
     if(target.length!==3||target[0]!=='watch'||target[1]!==parts[1])
       return '';
     const match=/^episode-(\d+)$/i.exec(target[2]);
     if(!match)return '';
     const heading=(document.querySelector('main h1')||
                    document.querySelector('h1'))?.textContent
                    ?.trim().replace(/\s+/g,' ');
     if(!heading||heading.length>180)return '';
     return heading+' — Episode '+match[1];
   }catch(_){return '';}
 }
 function structuralCardRows(seen){
  const out=[];
  const stable=c=>c&&c.length<60&&!/^(?:has-(?:parent|children)|favou?rit(?:e|ed)|is-favou?rit(?:e|ed)|bookmarked|liked|is-liked)$/i.test(c)&&!/^(active|current|selected|hover|focus|is-|has-|js-|slick-|owl-|swiper-|show|hide|open|visible|loaded|lazy|ng-)/i.test(c)&&!/[:\[\]\/]/.test(c)&&!/^(?:bg-|border-|shadow-|ring-|outline-|opacity-|text-|from-|to-|via-)/i.test(c);
  const sig=el=>el.tagName.toLowerCase()+'.'+[...el.classList].filter(stable).sort().join('.');
  const bgOnly=a=>{for(const d of a.querySelectorAll('div,span')){const b=getComputedStyle(d).backgroundImage;if(b&&b!=='none'&&/url\(/.test(b)){const r=d.getBoundingClientRect();if(r.width>=60&&r.height>=40)return true;}}return false;};
  const groups=new Map(),taken=new Set();
  const skip=el=>el.closest('nav,header,footer,[role=navigation],.menu,.navbar,.breadcrumb,#hib-rc184-picker,#hib-rc163-overlay-layer,#hib-rc155-highlight');
  const add=(a,url,r)=>{if(taken.has(a)||isHibImageWrapperDestination(url))return;taken.add(a);const key=sig(a)+'|'+(a.parentElement?sig(a.parentElement):'');(groups.get(key)||groups.set(key,[]).get(key)).push({a,url,r});};   /* HIB394_IMAGE_WRAPPER_NOT_A_VIDEO_CARD: see note by isHibImageWrapperDestination() */
  for(const a of document.querySelectorAll('a[href]')){
   if(skip(a))continue;
   const r=a.getBoundingClientRect();if(r.width<90||r.height<60)continue;
   if(!a.querySelector('img,picture,video')&&!bgOnly(a))continue;
   const url=urlOf(a);if(!url)continue;
   add(a,url,r);
  }
  /* 3.1.129 BUTTON CARDS (animeidhentai: every card is a <button class="card"> inside a rail, no link at all; the address lives in the page's React data). The same structural rule as for links:
   * a big BUTTON / role=button with a picture whose destination can be read (urlOf falls back to reactDestination for an element without links) joins the groups, so >= 3 identical cards with
   * different destinations become cards. At most 400 buttons are examined; navigation / header / footer / menus are skipped as before. */
  const dgn={links:0,linkPic:0,linkUrl:0,buttons:0,buttonPic:0,buttonUrl:0,groups:0,smallGroups:0,fewUrls:0,widthMismatch:0,categoryOnly:0,overlap:0};
  {let examined=0;for(const a of document.querySelectorAll('button,[role=button]')){
   if(++examined>400)break;
   if(skip(a))continue;
   const r=a.getBoundingClientRect();if(r.width<90||r.height<60)continue;
   dgn.buttons++;if(!a.querySelector('img,picture,video')&&!bgOnly(a))continue;dgn.buttonPic++;
   const url=urlOf(a);if(!url)continue;dgn.buttonUrl++;
   add(a,url,r);
  }}
  /* RC445b PICTURE-FIRST: the picture is NOT inside the link (xanimeporn: <li><img><a>title</a></li>). For every big picture the highest ancestor that still holds
   * exactly ONE distinct web address and is at most 3x the picture's area is a card candidate (its link need not wrap the picture). */
  for(const img of document.querySelectorAll('img')){
   if(skip(img))continue;
   const ir=img.getBoundingClientRect();if(ir.width<90||ir.height<60||ir.bottom<-2000||ir.top>innerHeight+4000)continue;
   if(img.closest('a[href]'))continue;                       // anchor-wrapped pictures are handled above
   let best=null,bestUrl='';
   for(let el=img.parentElement,up=0;el&&el!==document.body&&el!==document.documentElement&&up<5;el=el.parentElement,up++){
    const r=el.getBoundingClientRect();if(r.width*r.height>ir.width*ir.height*3.2)break;
    const urls=new Set();for(const l of el.querySelectorAll('a[href]')){const u=urlOf(l);if(u)urls.add(u);}
    if(urls.size===1){best=el;bestUrl=[...urls][0];}else if(urls.size>1)break;
   }
   if(best)add(best,bestUrl,best.getBoundingClientRect());
  }
  for(const members of groups.values()){
   dgn.groups++;if(members.length<3){dgn.smallGroups++;continue;}
   const urls=new Set(members.map(m=>m.url));if(urls.size<3){dgn.fewUrls++;continue;}
   const widths=members.map(m=>m.r.width).sort((x,y)=>x-y),med=widths[Math.floor(widths.length/2)];
   const fit=members.filter(m=>m.r.width>=med*0.7&&m.r.width<=med*1.3);if(fit.length<3){dgn.widthMismatch++;continue;}
   const topFolders=new Set(fit.map(m=>{try{return new URL(m.url).pathname.split('/')[1]||'';}catch(_){return '';}}));
   if([...topFolders].every(f=>/^(?:categories|category|models|model|tags|tag|genres|genre|search|series|brands|brand|studios|studio|artists|artist)$/i.test(f))){dgn.categoryOnly++;continue;}
   const set=new Set(fit.map(m=>m.a));
   for(const m of fit){
    let card=m.a;
    for(let i=0;i<4;i++){
     const parent=card.parentElement;if(!parent||parent===document.body||parent===document.documentElement)break;
     if([...set].filter(x=>parent.contains(x)).length!==1)break;
     const pr=parent.getBoundingClientRect(),cr=card.getBoundingClientRect();
     if(pr.width*pr.height>cr.width*cr.height*2.5)break;
     card=parent;
    }
    if(seen.has(card)||invalidCardContainer(card))continue;
    if([...seen].some(e=>e.contains(card)||card.contains(e)))continue;
    out.push({el:card,type:'Repeated image/link cards',url:m.url,title:structuralEpisodeTitle(card,m.url)||titleOf(card)||String(card.innerText||card.textContent||'').trim().replace(/\s+/g,' ').slice(0,100),visible:!!card.getClientRects().length,clone:!!card.closest('.cloned,.owl-cloned,.slick-cloned'),rect:card.getBoundingClientRect(),adapter:'STRUCTURAL'});
   }
  }
  try{log('STRUCTURAL_SUMMARY',{...dgn,cardsFound:out.length});}catch(_){}
  return out;
 }
   /* ===== START 1A — PHYSICAL CARD SCANNING / DEDUPLICATION ===== */
function scan(){const seen=new Set(),rows=[];
  if(postFix){for(const el of document.querySelectorAll('[id^="post-"],.post')){
   const row=postCard(el);if(!row||seen.has(row.el)||invalidCardContainer(row.el))continue;
   // Nested thumbnail/post elements belong to the outer matching post.
   if(postContainer(row.el.parentElement))continue;
   seen.add(row.el);rows.push(row);
  }}
  for(const fam of families){for(const el of document.querySelectorAll(fam.selector)){
   if(seen.has(el)||el.closest('#hib-rc155-highlight')||invalidCardContainer(el))continue;
   if(postFix&&postContainer(el))continue;
   if(fam.type==='Generic image/link cards' && (el.closest('article.item')||el.querySelectorAll('img').length===0))continue;
   const href=urlOf(el);if(!href)continue;
   /* HIB394_IMAGE_WRAPPER_NOT_A_VIDEO_CARD: there are supposed to be exactly
    * two scanners in HIB - the image scanner (OUO/ImageTwist/ImgPV/XXPICS/
    * generic image-site wrapper links) and this video/card scanner - and
    * they must never both claim the same element. A generic post template
    * (pasted release HTML, reused across many sites) can wrap a single
    * image-preview link in markup that happens to match one of the broad
    * generic family selectors above (.thumb, .item, .post, etc.), even
    * though its destination is a link the image scanner already owns
    * exclusively. Recognize those destinations by host and refuse to
    * register them as a video card at all, under ANY family - this is what
    * produced the stuck, wrong-looking plain spinner on a sukebei
    * ".:VIDEO PREVIEWS:." contact-sheet image link (an OUO-style wrapper),
    * fighting with the image scanner's own hover handling for the same
    * element. */
   if(isHibImageWrapperDestination(href))continue;
   // RC230: a generic media card must lead to a media item, not category/model
   // navigation. Sidebars that reuse .item and img are not video inventory.
   // Respect different link schemes; don't require /video globally.
   if(fam.type==='Generic image/link cards'){
    let dest;try{dest=new URL(href)}catch{continue;}
    const path=dest.pathname.toLowerCase();
    if(/\/(?:categories|category|models|model|tags|tag|search|genres|genre)(?:\/|$)/.test(path))continue;
   }
   seen.add(el);rows.push({el,type:fam.type,url:href,title:titleOf(el),visible:!!(el.getClientRects().length),clone:!!el.closest('.cloned,.owl-cloned,.slick-cloned'),rect:el.getBoundingClientRect()});
  }}
  // RC430: class-independent pass for card groups the families above did not recognise (see structuralCardRows).
  try{for(const row of structuralCardRows(seen)){seen.add(row.el);rows.push(row);}}catch(e){log('STRUCTURAL_CARD_ERROR',String(e));}


   /* HIB 3.1.192: GENERIC CONSISTENT OUTER CARD LEVEL.
    * Images are immutable anchors; candidates are peer-tested wrappers.
    * Do not select picture or link elements as the physical card.
    * Do not merge neighboring thumbnails or collapse shared URLs.
    */
   try{
    const rect=el=>el.getBoundingClientRect();
    const visible=img=>{
     const r=rect(img);
     return r.width>=60&&r.height>=50;
    };
    const keyOf=el=>{
     if(!el)return '';
     const classes=[...el.classList]
      .filter(c=>c.length<60)
      .filter(c=>!/^(?:has-(?:parent|children)|favou?rit(?:e|ed)|is-favou?rit(?:e|ed)|bookmarked|liked|is-liked)$/i.test(c))
      .filter(c=>!/^(?:active|selected|hover|focus|loading|loaded)$/i.test(c))
      .filter(c=>!/\d{3,}/.test(c))
      .sort();
     const structural=classes.filter(c=>
       !/^(?:bg-|border-|shadow-|ring-|outline-|opacity-|text-|from-|to-|via-|w-|h-|min-|max-|p-|px-|py-|m-|mx-|my-)/i.test(c));
      return el.localName+'.'+structural.slice(0,2).join('.');
    };
    const approx=(x,y,tolerance)=>
     Math.abs(x-y)<=Math.max(x,y)*tolerance;
    const nearSize=(a,b)=>
     approx(a.width,b.width,0.055)
     &&approx(a.height,b.height,0.07);
    const area=r=>r.width*r.height;
    const overlap=(a,b)=>
     Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))
     *Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));

     const anchors=[];
     const usedImages=new Set();

     /* v3.1.197: automatic image families start at a general class. */
     const imageFamilyCache=new Map();
     const imageFamily=img=>{
      const tag=img.localName;
      const state=/^(?:has-|is-|active$|current$|selected$|hover$|focus$|loaded$|loading$|open$|opened$|hidden$|visible$|favou?rit(?:e|ed)$|bookmarked$|liked$)/i;
      const stable=[...img.classList].filter(c=>
       c&&c.length<120&&!state.test(c)
       &&!/\d{3,}/.test(c)&&!/[:\[\]@]/.test(c));
      if(!stable.length)return tag;

      const cacheKey=tag+'|'+stable.join('|');
      if(imageFamilyCache.has(cacheKey))
       return imageFamilyCache.get(cacheKey);

      const selected=pickerThumbnailClassLevels(img)[0]||tag;
      imageFamilyCache.set(cacheKey,selected);
      return selected;
     };


    for(const img of document.querySelectorAll('img')){
     if(!visible(img))continue;
     if(img.closest('nav,header,footer,[role="navigation"],#hib-rc184-picker,#hib-rc163-overlay-layer'))
      continue;
     const link=img.closest('a[href]');
     if(!link)continue;
     let url='';
     try{
      const u=new URL(link.getAttribute('href'),location.href);
      if(!/^https?:$/.test(u.protocol)||u.href===location.href)
       continue;
      url=u.href;
     }catch(_){continue;}
     if(usedImages.has(img))continue;
     usedImages.add(img);
     anchors.push({img,link,url,family:imageFamily(img)});
    }

    const candidates=[],cohorts=new Map();
    for(const anchor of anchors){
     const imageRect=rect(anchor.img);
     for(let node=anchor.img.parentElement,depth=1;
         node&&depth<=9&&node!==document.body
          &&node!==document.documentElement;
         node=node.parentElement,depth++){
      if(node.matches('nav,header,footer,[role="navigation"]'))
       break;

      const children=[...node.querySelectorAll('img')].filter(visible);
      if(children.length!==1||children[0]!==anchor.img)break;
      if(!node.contains(anchor.link))continue;
      if(!node.matches('div,article,li,section,[role="listitem"]'))
       continue;

      const r=rect(node);
      if(r.width<imageRect.width-2||r.height<imageRect.height-2)
       continue;
      if(invalidCardContainer(node))continue;

      const mediaDestinations=new Set();
      for(const a of node.querySelectorAll('a[href]')){
       if(!a.querySelector('img,picture,video'))continue;
       try{
        const u=new URL(a.getAttribute('href'),location.href);
        if(/^https?:$/.test(u.protocol))
         mediaDestinations.add(u.href);
       }catch(_){}
      }
      if(mediaDestinations.size!==1
         ||!mediaDestinations.has(anchor.url))continue;

      const groupKey=anchor.family+'|'+keyOf(node);
      const item={anchor,node,r,depth,groupKey};
      candidates.push(item);
      if(!cohorts.has(groupKey))cohorts.set(groupKey,[]);
      cohorts.get(groupKey).push(item);
     }
    }

    const winners=new Map();
    for(const c of candidates){
     const group=cohorts.get(c.groupKey)||[];
     const peers=group.filter(p=>{
      if(p.anchor.img===c.anchor.img)return false;
      if(!nearSize(c.r,p.r))return false;
      const smaller=Math.min(area(c.r),area(p.r));
      return overlap(c.r,p.r)<=smaller*0.01;
     });
     /* 3.1.193: physical peer identity is the thumbnail element.
      * Multiple independent cards may share the same destination URL.
      * Existing size, overlap, and cohort checks still apply. */
     const peerImages=new Set(peers.map(p=>p.anchor.img));
     const ir=rect(c.anchor.img);
      // A general-class thumbnail is a valid starting point on its own.
      // Earlier candidate checks already require one visible image,
      // one matching media destination and a valid physical wrapper.
      // Peer support improves ranking; it does not gate detection.
      const generalFallback=
       peerImages.size<2&&
       c.anchor.family.includes('.')&&
       c.depth>=2&&
       c.r.width<=ir.width*1.6&&
       area(c.r)<=area(ir)*4;
      if(peerImages.size<2&&!generalFallback)continue;

     // Prefer the consistent cohort with widest membership.
     // At equal membership, choose the nearest valid outer
     // wrapper, so an enclosing grid/section never wins.
     const score=peerImages.size>=2
       ?peerImages.size*1000-c.depth
       :100+c.depth;
     const old=winners.get(c.anchor.img);
     if(!old||score>old.score)
      winners.set(c.anchor.img,{...c,score});
    }

    let promoted=0,added=0,duplicatesAvoided=0;
    const assigned=new Set();

    for(const choice of winners.values()){
     const {anchor,node}=choice;
     if(assigned.has(node))continue;

     const matched=rows.filter(row=>{
      if(!row.el?.isConnected||row.manual)return false;
      let same=false;
      try{
       same=new URL(row.url,location.href).href===anchor.url;
      }catch(_){}
      return same&&(row.el===anchor.img
       ||row.el.contains(anchor.img)
       ||anchor.img.contains(row.el));
     });

     // Keep specialist families authoritative.
     const specialist=matched.find(row=>
      /^(?:Featured carousel|Episode cards|3D cards|Series\/category cards|Native video)$/
       .test(row.type)
     );
     if(specialist)continue;

     if(matched.length){
      const row=matched[0];
      if(row.el!==node){
       seen.delete(row.el);
       row.el=node;
       row.rect=rect(node);
       row.visible=!!node.getClientRects().length;
       row.adapter='AUTO_CONSISTENT_PEER_CARD';
       seen.add(node);
       promoted++;
      }
      // Remove only redundant automatic representations
      // of this exact image AND destination.
      for(const redundant of matched.slice(1)){
       const at=rows.indexOf(redundant);
       if(at>=0){
        rows.splice(at,1);
        seen.delete(redundant.el);
        duplicatesAvoided++;
       }
      }
     }else{
      if(rows.some(r=>r.el===node))continue;
      rows.push({
       el:node,
       type:'Repeated image/link cards',
       url:anchor.url,
       title:titleOf(node)||anchor.img.alt||'',
       visible:!!node.getClientRects().length,
       clone:!!node.closest('.cloned,.owl-cloned,.slick-cloned'),
       rect:rect(node),
       adapter:'AUTO_CONSISTENT_PEER_CARD'
      });
      seen.add(node);
      added++;
     }
     assigned.add(node);
    }

    log('AUTO_CONSISTENT_PEER_CARD_SUMMARY',{
     anchors:anchors.length,
     candidates:candidates.length,
     cohorts:cohorts.size,
     winners:winners.size,
     promoted,
     added,
     duplicatesAvoided
    });
   }catch(error){
    log('AUTO_CONSISTENT_PEER_CARD_ERROR',String(error));
   }


  /* HIB 3.1.47: a plain <video> player (not inside any card found above) whose source is a direct media file (.mp4 .m4v .webm .ogv .mov .mkv .m3u8) is a card of its own, so the hover circle
   * appears on it like on a thumbnail. Needed for pages that are just a video (test pages, file indexes, forum posts); page players without a direct file address are not touched. */
  try{
   const directExt=/\.(?:mp4|m4v|webm|ogv|mov|mkv|m3u8|mpd)$/i;
   for(const v of document.querySelectorAll('video')){
    if(rows.some(r=>r.el===v||r.el.contains(v)||v.contains(r.el)))continue;
    if(v.closest('#hib-v101-player,#hib-rc184-picker,nav,header,footer'))continue;
    const b=v.getBoundingClientRect();if(b.width<160||b.height<90)continue;
    let src='';
    /* 3.1.62: sites that load video lazily keep the address in data-src until the video scrolls into view (the HEVC demo page: <source data-src=...> becomes src later): that address counts too */
    for(const raw of [v.currentSrc,v.getAttribute('src'),v.getAttribute('data-src'),...[...v.querySelectorAll('source')].map(x=>x.getAttribute('src')||x.getAttribute('data-src'))]){
     if(!raw||/^(?:blob|data):/i.test(raw))continue;
     try{const u=new URL(raw,document.baseURI);if(/^https?:$/.test(u.protocol)&&directExt.test(u.pathname)&&u.href.length<=2048){src=u.href;break;}}catch(_){}
    }
    /* HIB 3.1.68: a video fed by a streaming library (hls.js / dash.js: a blob: address, the stream's own manifest is requested by the page) has no address of its own. The background remembers the
     * manifest the tab requested (the same lookup "Play with HIB" uses); once known, that address is the card's source, so the hover check can run on such a player too. */
    if(!src&&/^blob:/i.test(String(v.currentSrc||v.getAttribute('src')||''))){
     const mem=(window.__hibBlobMem=window.__hibBlobMem||new WeakMap());const m=mem.get(v);
     if(m&&m.url)src=m.url;
     else if(!m||Date.now()-m.at>8000){
      mem.set(v,{at:Date.now(),url:null});
      try{browser.runtime.sendMessage({type:'hib-tab-media'}).then(r=>{mem.set(v,{at:Date.now(),url:r&&r.url||null});if(r&&r.url)setTimeout(()=>{try{scan();}catch(_){}},60);}).catch(()=>{});}catch(_){}
     }
    }
    if(!src)continue;
    seen.add(v);rows.push({el:v,type:'Native video',url:src,title:v.getAttribute('title')||v.getAttribute('alt')||document.title||'Video',visible:!!v.getClientRects().length,clone:false,rect:b});
   }
  }catch(e){log('NATIVE_VIDEO_CARD_ERROR',String(e));}
  // RC188 / MANUAL + AUTOMATIC MERGE START
  // Manual rules are additive. They must NEVER clear the auto inventory or
  // remove automatically detected peers in another section of the page.
  const autoCount=rows.length, manualCandidates=[];
  for(const rule of learnedRules){try{for(const el of document.querySelectorAll(hibRuleCardSel(rule))){
   if(el.closest('#hib-rc184-picker,#hib-rc163-overlay-layer')||el.matches('#hib-rc184-selection-outline,#hib-rc157-hover-outline'))continue;
   const b=el.getBoundingClientRect();if(b.width<30||b.height<30||invalidCardContainer(el,true)||(!rule.thumbnailSelector&&!hasCardMedia(el)))continue;
   const href=urlOf(el)||el.closest('a[href]')?.href||dataUrlOf(el)||'';
    // HIB 3.1.37: A manually selected native video with one usable
    // media URL is eligible even without a hyperlink or button.
    // Ordinary image/gallery cards retain their existing requirements.
    const nativeSource=(()=>{
      if(!(el instanceof HTMLVideoElement))return '';
      const sources=[
        el.currentSrc,
        el.getAttribute('src'),
        ...[...el.querySelectorAll('source[src]')].map(s=>s.getAttribute('src'))
      ];
      for(const raw of sources){
        if(!raw)continue;
        try{
          const u=new URL(raw,document.baseURI);
          if(/^https?:$/.test(u.protocol)&&
             /\.(?:mp4|m4v|webm|ogv|mov|mkv|m3u8)$/i.test(u.pathname)&&
             u.href.length<=2048)return u.href;
        }catch(_){}
      }
      return '';
    })();
    // HIB394_MANUAL_IFRAME_CARD: a manually selected card whose only content is a cross-origin
    // (or same-origin) <iframe> embed - no href, no button, no native <video> - is eligible too,
    // using the iframe's own address as the card's destination. Without this, a card like a
    // video-grid wrapper around a third-party embed is silently dropped here and never hovers.
    /* HIB395_AD_FRAME_SKIP: a player can be covered by the page's own ad overlay holding an ad-network <iframe>
     * (seen: a full-size "click to dismiss" layer with a JuicyAds frame in its middle, sitting over the real embed).
     * The first iframe found, or an iframe matched by a broad learned rule, could be that ad frame - it then became the
     * card, got its own capture layer on top of the real player, and the hover scanned the ad. Ad-network frames
     * (same host list the scan already rejects) are never a card's frame; the largest real embed is used instead. */
    const hibAdFrame=f=>{try{return /(?:adshow|adserver|doubleclick|googlesyndication|imasdk|exoclick|trafficjunky|juicyads|jads\.co|emberglade|clickadu|adsterra|propeller|popcash|popunder|tsyndicate|realsrv|havenclick|advertis|affiliate)/i.test(String(f.getAttribute('src')||f.src||''));}catch(_){return false;}};
    const allFrames=el.matches('iframe')?[el]:[...el.querySelectorAll('iframe')];
    if(allFrames.length&&allFrames.every(hibAdFrame)&&!href&&!nativeSource)continue;   // only ad frames inside: not a video card
    const frameEl=(()=>{
      let best=null,bestArea=0;
      for(const f of allFrames){
       if(hibAdFrame(f))continue;
       try{const u=new URL(f.getAttribute('src')||f.src||'',document.baseURI);if(!/^https?:$/.test(u.protocol))continue;}catch(_){continue;}
       const r=f.getBoundingClientRect(),a=r.width*r.height;
       if(!best||a>bestArea){best=f;bestArea=a;}
      }
      return best;
    })();
    if(!href&&!isActionCard(el)&&!nativeSource&&!(el instanceof HTMLVideoElement)&&!frameEl)continue;
    const cardURL=href||nativeSource||(frameEl?frameEl.src:'');
   manualCandidates.push({el,type:rule.type||'Learned cards',url:cardURL,title:cardTitle(el),visible:!!el.getClientRects().length,clone:false,adapter:'LEARNED:'+rule.selector,thumbnailSelector:rule.thumbnailSelector||null,manual:true,dyn:true,frameEl:frameEl||null});
  }}catch(e){log('LEARNED_RULE_ERROR',{selector:rule.selector,error:String(e)});}}
  // Only collapse auto/manual matches when they demonstrably cover the same
  // card. Containment alone is insufficient: gallery ancestors and sidebar
  // layouts can include unrelated auto-detected card elements.
  const samePhysicalCard=(a,b)=>{
   if(a.el===b.el)return true;
   const x=a.el.getBoundingClientRect(),y=b.el.getBoundingClientRect();
   const intersection=Math.max(0,Math.min(x.right,y.right)-Math.max(x.left,y.left))*Math.max(0,Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top));
   const smaller=Math.min(x.width*x.height,y.width*y.height);
   if(smaller<1||intersection/smaller<0.80)return false;
   const xurl=a.url&&b.url&&a.url===b.url;
   const xt=normalizedTitle(a.title),yt=normalizedTitle(b.title);
   return !!(xurl||(xt&&yt&&xt===yt));
  };
  let overlapCount=0, manualCount=0;
  for(const m of manualCandidates){
   if(rows.some(a=>a.manual&&samePhysicalCard(a,m))){overlapCount++;continue;}
   for(let i=rows.length-1;i>=0;i--)if(!rows[i].manual&&samePhysicalCard(rows[i],m)){rows.splice(i,1);overlapCount++;}
   rows.push(m);manualCount++;
  }
  // RC188 / MANUAL + AUTOMATIC MERGE END
  // RC170: Restore previous HIB changes before each pass. Never hide
  // isolated thumbnails or unrelated cards. Only peer card containers qualify.
  restoreHiddenDuplicates();
  const duplicateMode=siteDedupe===null?learnedRules.some(r=>r.blockDuplicates===true):siteDedupe;
  // RC200: Same destination URL is NOT the same physical card. Distinct DOM
  // tiles (including episodes pointing to a common series landing page) must
  // remain separate when the user has disabled title-based duplicate blocking.
  // Preserve only the internal protection against the same element registering
  // more than once. Optional title duplicate handling runs below.
  // RC224: collapse nested representations of ONE physical card, not peer tiles.
  // A broad wrapper containing links to multiple destinations cannot be a card.
  const dedup=new Set(),accepted=[];
  const singleDestination=row=>{
   if(!row.url)return false;
   const urls=new Set([...row.el.querySelectorAll('a[href]')].map(a=>{try{return new URL(a.href,location.href).href}catch{return ''}}).filter(Boolean));
   return urls.size<=1 || [...urls].every(u=>u===row.url);
  };
   // ========================================================================
   // PROTECTED CARD COUNT CORE: CPCR (Canonical Physical Card Registry)
   // BASELINE: RC236 / v1.0.138; labeled and DOCUMENTED in RC237 / v1.0.139.
   // DO NOT MODIFY THIS BLOCK OR THE ADJACENT INVENTORY/DEDUPE PATH BY ACCIDENT.
   // Any intentional change requires a dedicated release, regression tests,
   // and an explicit review of physical-card identity versus URL duplicates.
   //
   // PURPOSE:
   //   Count one physical CYAN card, not each YELLOW thumbnail/title link.
   //   The thumbnail is a visual/preview child, not an extra inventory card.
   //   Keep separate physical cards even when their destinations are identical.
   //   Preserve specialist families (Featured/Episode/3D/Series) and manual rules.
   //
   // VERIFIED DOM CASE (2026-10-20):
   //   92 .item-post physical wrappers: 36 main + 56 sidebar tiles.
   //   Each wrapper commonly has 3 descendant links but is ONE card.
   //   RC235 counted 184 entries. RC236 counted 87 -- FIVE legitimate cards
   //   are still missing; this implementation is NOT a complete fix.
   //   The optional site-wide title-based duplicate blocker and downstream
   //   duplicateCandidates() may also hide separate cards; inspect BEFORE edits.
   //
   // LIMITATION: .item-post is a verified site structure, not a universal
   // card selector. Do not broaden it to all sites without cross-site tests.
   // REGRESSION TARGETS: 92 distinct cards on a long grid; 24 on a short one;
   // specialist classifications intact; no storage mutations.
   //
   // BEGIN CPCR PROTECTED IMPLEMENTATION (RC236 BEHAVIOR UNCHANGED)
   // ========================================================================
  const physicalGenericWrapper=row=>{
   if(row.type!=='Generic image/link cards'||row.manual)return null;
   const wrapper=row.el.closest('.item-post');
   if(!wrapper||!wrapper.isConnected||!wrapper.contains(row.el))return null;
   const r=wrapper.getBoundingClientRect();
   if(r.width<45||r.height<45||r.width>500||r.height>500)return null;
   if(wrapper.querySelectorAll('img').length<1||wrapper.querySelectorAll('img').length>3)return null;
   if(wrapper.querySelectorAll('.item-post').length>0)return null;
   const links=[...wrapper.querySelectorAll('a[href]')].map(a=>a.href);
   if(!row.url||!links.includes(row.url))return null;
   return wrapper;
  };
  const wrapperIndex=new Map();
  for(const row of rows.filter(row=>!row.clone)){
   const wrapper=physicalGenericWrapper(row);
   if(wrapper&&wrapperIndex.has(wrapper)){
    const idx=wrapperIndex.get(wrapper), existing=accepted[idx];
    // Prefer the complete outer card over an inner thumbnail/link.
    if(row.el===wrapper&&existing.el!==wrapper)accepted[idx]=row;
    continue;
   }
   if(dedup.has(row.el))continue;
   dedup.add(row.el);
   const index=accepted.findIndex(existing=>{
    if(!row.url||row.url!==existing.url)return false;
    if(!singleDestination(row)||!singleDestination(existing))return false;
    if(!(row.el.contains(existing.el)||existing.el.contains(row.el)))return false;
    const a=row.el.getBoundingClientRect(),b=existing.el.getBoundingClientRect();
    const areaA=a.width*a.height,areaB=b.width*b.height;
    return areaA>0&&areaB>0&&Math.max(areaA,areaB)/Math.min(areaA,areaB)<7;
   });
   if(index<0){if(wrapper)wrapperIndex.set(wrapper,accepted.length);accepted.push(row);continue;}
   const existing=accepted[index];
   // Prefer complete outer card when it adds title/details; retain manual rules.
   if(existing.manual&&!row.manual)continue;
   if(row.manual&&!existing.manual){accepted[index]=row;continue;}
   if(row.el.contains(existing.el)&&!existing.el.contains(row.el))accepted[index]=row;
  }
     // END CPCR PROTECTED IMPLEMENTATION -- do not change without review.
   // NOTE: Site-wide title duplicate hiding is a SEPARATE downstream stage.
   // Its behavior must be audited independently when diagnosing missing cards.
   const duplicateReview=duplicateMode?duplicateCandidates(accepted.map(r=>r.el)):{hidden:new Set(),details:[],physical:0};
  const toHide=duplicateReview.hidden;
  for(const el of toHide)hideDuplicate(el);
  inventory=accepted.filter(row=>!toHide.has(row.el));
  if(toHide.size)log('DUPLICATE_CARDS_HIDDEN',{count:toHide.size,details:duplicateReview.details.slice(0,30)});
  // Diagnostic-only DOM identity diff; no changes to the RC159 inventory.
  const current=new Map(inventory.map(r=>[domId(r.el),{type:r.type,title:r.title,url:r.url,section:sectionOf(r.el)}]));
  if(previousCardKeys){const added=[...current].filter(([k])=>!previousCardKeys.has(k)).map(([,v])=>v),removed=[...previousCardKeys].filter(([k])=>!current.has(k)).map(([,v])=>v);
   if(added.length||removed.length){changeHistory.push({at:new Date().toISOString(),added:added.length,removed:removed.length,addedSamples:added.slice(0,12),removedSamples:removed.slice(0,12)});if(changeHistory.length>35)changeHistory.shift();log('CARD_DOM_CHANGED',{added:added.length,removed:removed.length});}}
  previousCardKeys=current;
  const counts={};for(const fam of families)counts[fam.type]=inventory.filter(r=>r.type===fam.type).length;if(postFix)counts['Post cards (other)']=inventory.filter(r=>r.type==='Post cards (other)').length;counts['Learned cards']=inventory.filter(r=>r.type==='Learned cards').length;
  counts['Auto detected']=inventory.filter(r=>!r.manual).length;counts['Manual detected']=inventory.filter(r=>!!r.manual).length;counts['Auto/manual overlaps']=overlapCount;counts['Total unique cards']=inventory.length;
  const signature=JSON.stringify(counts);if(signature!==lastInventorySignature){lastInventorySignature=signature;log('CARD_COUNTS_CHANGED',{counts,total:inventory.length});}
  syncFrameCaptures();
 }
 /* HIB394_MANUAL_IFRAME_CARD / FRAME CAPTURE OVERLAY:
  * A cross-origin (or same-origin) <iframe> routes its own pointer events to its own document;
  * the parent page - and so HIB's window-level hover/right-click listeners - never see a
  * pointermove/pointerdown/contextmenu whose coordinates land inside the iframe's rect. A manual
  * card built around one (RC227's "div.tv-series-image > iframe" case) would otherwise never hover
  * or right-click no matter how correctly it is detected above.
  * Fix: lay a plain, same-document div over the iframe's own rect, kept in sync with scroll/resize/
  * rescans. Being a normal element in THIS document, the browser hit-tests and routes events to it
  * normally, so every existing window-level listener (pointerover/pointermove/pointerdown/
  * contextmenu) fires exactly as it does for any other card. relevant() is taught to treat the div
  * as the card's own element (captureDivRow). A genuine left click still has to reach the site's
  * own player beneath: on pointerdown button 0 the div goes pointer-events:none for one tick (long
  * enough for the browser to re-hit-test the matching mousedown/mouseup/click straight through to
  * the iframe), then pointer-events:auto again right after. Right-click is left alone - it should
  * open HIB, not the site's own context menu. */
 const frameCaptureLayer=document.createElement('div');frameCaptureLayer.id='hib-rc394-frame-capture-layer';
 Object.assign(frameCaptureLayer.style,{position:'fixed',inset:'0',zIndex:'999999',pointerEvents:'none'});
 const captureDivRow=new Map(); // capture div -> the manual card's own element (what relevant() must resolve to)
 const captureDivByEl=new Map(); // manual card element -> its capture div
 /* HIB395_FRAME_CARD_CLICK_THROUGH: the one-tick pointer-events toggle above never let a left click through (mousedown is aimed at the
  * div together with pointerdown, mouseup came after the div was back), so the site's own player could not be started at all.
  * The div is now only a marker of the iframe's area (pointer-events:none): every click goes to the site. Hover still works from
  * the iframe element / cardAtPoint. A right-click INSIDE the frame is reported by a small relay that the background puts into the
  * card's frames (hib395-frame-relay): the frame suppresses its own menu and posts 'rc' to the top page, which opens HIB here. */
 const hibFrameToken='hibfc-'+Math.random().toString(36).slice(2)+Date.now().toString(36);
 const hibArmedFrames=new WeakSet();let hibRelayAskedAt=0;
 function hibRowForFrameWindow(src){
  for(const row of inventory){if(!row.manual||!row.frameEl||!row.frameEl.isConnected)continue;
   let w=src;for(let i=0;w&&i<8;i++){try{if(w===row.frameEl.contentWindow)return row;if(w===w.parent)break;w=w.parent;}catch(_){break;}}}
  return null;
 }
 function hibArmFrame(frameEl,force){
  try{
   if(force||Date.now()-hibRelayAskedAt>1500){hibRelayAskedAt=Date.now();browser.runtime.sendMessage({type:'hib395-frame-relay'}).catch(()=>{});}
   const tell=()=>{try{frameEl.contentWindow&&frameEl.contentWindow.postMessage({__hibFrameCard:'on',token:hibFrameToken},'*');}catch(_){}};
   setTimeout(tell,400);setTimeout(tell,1500);
  }catch(_){}
 }
 window.addEventListener('message',e=>{
  const d=e.data;if(!d||typeof d!=='object'||!d.__hibFrameCard||!e.source)return;
  if(d.__hibFrameCard==='ask'){const row=hibRowForFrameWindow(e.source);if(row&&e.source===row.frameEl.contentWindow){try{e.source.postMessage({__hibFrameCard:'on',token:hibFrameToken},'*');}catch(_){}}return;}
  if(d.__hibFrameCard!=='rc'||d.token!==hibFrameToken)return;
  const row=hibRowForFrameWindow(e.source);if(!row)return;
  const b=row.frameEl.getBoundingClientRect();
  const fake={button:2,type:'pointerdown',ctrlKey:false,shiftKey:false,altKey:false,metaKey:false,target:row.frameEl,clientX:Math.round(b.left+b.width/2),clientY:Math.round(b.top+b.height/2),preventDefault(){},stopPropagation(){},stopImmediatePropagation(){}};
  try{window.__HIB_HOVER_VIDEO__?.peek?.(fake);}catch(_){}
  let ok=false;try{ok=!!window.__HIB_HOVER_VIDEO__?.claimRightClick?.(fake);}catch(_){}
  try{browser.runtime.sendMessage({type:'hib-rc360-log',event:'HIB395_FRAME_CARD_RIGHT_CLICK',detail:{via:d.kind||'',claimed:ok}}).catch(()=>{});}catch(_){}
 },true);
 function syncFrameCaptures(){
  if(!document.documentElement)return;
  if(!frameCaptureLayer.isConnected)document.documentElement.appendChild(frameCaptureLayer);
  const wanted=new Set(inventory.filter(r=>r.manual&&r.frameEl&&r.frameEl.isConnected).map(r=>r.el));
  for(const [el,div] of [...captureDivByEl])if(!wanted.has(el)){div.remove();captureDivRow.delete(div);captureDivByEl.delete(el);}
  for(const row of inventory){
   if(!row.manual||!row.frameEl||!row.frameEl.isConnected)continue;
   let div=captureDivByEl.get(row.el);
   if(!div){
    div=document.createElement('div');div.className='hib-rc394-frame-capture';
    Object.assign(div.style,{position:'fixed',pointerEvents:'none',background:'transparent'});
    frameCaptureLayer.appendChild(div);captureDivByEl.set(row.el,div);captureDivRow.set(div,row.el);
   }
   if(!hibArmedFrames.has(row.frameEl)){const fe=row.frameEl;hibArmedFrames.add(fe);
    fe.addEventListener('load',()=>hibArmFrame(fe,true));
    fe.addEventListener('mouseenter',()=>hibArmFrame(fe,false));   // frames the player creates later (nested embeds) get the relay too
    hibArmFrame(fe,true);}
   const b=row.frameEl.getBoundingClientRect();
   if(b.width<8||b.height<8||b.bottom<0||b.right<0||b.top>innerHeight||b.left>innerWidth){div.style.display='none';continue;}
   Object.assign(div.style,{display:'block',left:b.left+'px',top:b.top+'px',width:b.width+'px',height:b.height+'px'});
  }
 }
 function relevant(target){if(!(target instanceof Element))return null;
  if(captureDivRow.has(target))target=captureDivRow.get(target);
  // RC188: prefer configured/manual card in nested or post-fix layouts.
  let cur=target;while(cur&&cur!==document.documentElement){const row=inventory.find(r=>r.el===cur&&r.manual);if(row)return row;cur=cur.parentElement;}
  if(postFix){const post=postContainer(target);if(post){const row=inventory.find(r=>r.el===post);if(row)return row;}}
  cur=target;while(cur&&cur!==document.documentElement){const row=inventory.find(r=>r.el===cur);if(row)return row;cur=cur.parentElement;}return null;}
 // RC157 / HOVER_OUTLINE: separate fixed-position visual overlay. It never
 // intercepts site pointers; native card links retain their own click handling.
 // RC163: root-level, pointer-transparent, fixed coordinate outline layer.
 // The layer is separate from site card CSS and covers the viewport.
 const overlayLayer=document.createElement('div');overlayLayer.id='hib-rc163-overlay-layer';
 Object.assign(overlayLayer.style,{position:'fixed',inset:'0',zIndex:'1',pointerEvents:'none',overflow:'hidden'});
 const outline=document.createElement('div');outline.id='hib-rc157-hover-outline';
 Object.assign(outline.style,{position:'absolute',display:'none',pointerEvents:'none',boxSizing:'border-box',border:'2px dashed #ff0000',background:'transparent'});
 overlayLayer.appendChild(outline);
  // RC186: Optional learned thumbnail highlight; automatic hover/detection otherwise unchanged.
  const thumbnailOutline=document.createElement('div');thumbnailOutline.id='hib-rc186-thumbnail-outline';
  Object.assign(thumbnailOutline.style,{position:'absolute',display:'none',pointerEvents:'none',boxSizing:'border-box',border:'2px dashed #ff3030',background:'transparent'});
  overlayLayer.appendChild(thumbnailOutline);
  function paintedThumbnail(){
    if(!hovered)return null;
    for(const rule of learnedRules){if(!rule.thumbnailSelector||!rule.selector)continue;
      try{const cs=hibRuleCardSel(rule),ts=hibRuleThumbSel(rule);const card=hovered.el.matches(cs)?hovered.el:hovered.el.closest(cs)||hovered.el.querySelector(cs);
        if(card){const thumb=card.matches(ts)?card:card.querySelector(ts);if(thumb)return thumb;}
      }catch(_){}}
    return null;
  }

 const PREVIEW_LIMIT=250,OFFSET=5;
let pickPreviewOk=false,pickSavedReadOnly=false;
 let previewElements=[];
 function positionOverlay(el,node){ensureOverlay();const r=el.getBoundingClientRect();if(!el.isConnected||r.width<8||r.height<8||r.bottom<0||r.right<0||r.top>innerHeight||r.left>innerWidth){node.style.display='none';return;}
  Object.assign(node.style,{display:'block',left:(r.left-OFFSET)+'px',top:(r.top-OFFSET)+'px',width:(r.width+2*OFFSET)+'px',height:(r.height+2*OFFSET)+'px'});}
 /* RC434: single-page sites (React / Next, e.g. hentaihaven.xxx) rebuild <html>'s children while they hydrate and silently DELETE the overlay layer
  * that was appended at start-up, so the cyan card outline never showed even though cards were detected. The layer is re-attached whenever it is
  * needed (every paint) and whenever something removes it. */
 /* HIB v3.0.3 MENU STACKING:
   * Normal hover outlines stay below site menus. The card picker alone
   * restores the high stacking layer needed for its selection outlines.
   */
  function ensureOverlay(){
   if(!overlayLayer.isConnected&&document.documentElement)
    document.documentElement.appendChild(overlayLayer);
   /* HIB395_OUTLINE_AFTER_BODY: the layer is z-index 1 so site menus stay above it. A layer that ended up BEFORE <body> (attached
    * before the body existed) loses the tie against a page container that is also z-index 1 (seen: an opaque main#site-container),
    * and the whole hover outline is painted under the page. Keeping it after <body> makes the tie go to the outline. */
   else if(document.body&&overlayLayer.parentNode===document.documentElement&&(overlayLayer.compareDocumentPosition(document.body)&Node.DOCUMENT_POSITION_FOLLOWING))
    document.documentElement.appendChild(overlayLayer);
   overlayLayer.style.zIndex=picker?'2147483646':'1';
  }
 /* RC476: the cyan card outline / yellow thumbnail outline are working aids: shown while picking / inspecting cards, or when the user has switched Diagnostics mode ON (stored true). Plain browsing stays clean. */
 let hibOutlinesOn=false;
 try{browser.storage.local.get('hibDiagMode').then(v=>{hibOutlinesOn=v&&v.hibDiagMode===true;}).catch(()=>{});browser.storage.onChanged.addListener((ch,area)=>{if(area==='local'&&ch.hibDiagMode){hibOutlinesOn=ch.hibDiagMode.newValue===true;if(!hibOutlinesOn)inspectMode=false;paintOutline();}});}catch(_){}
 /* 3.0.1: Diagnostics mode switched OFF must bring the plain 1 px outline back at once: the inspect aid is switched off with it, and the stored value is read again whenever the page
  * regains focus (a change made in another tab / the Tools page is then never missed). */
 try{window.addEventListener('focus',()=>{browser.storage.local.get('hibDiagMode').then(v=>{const on=!!(v&&v.hibDiagMode===true);if(on!==hibOutlinesOn){hibOutlinesOn=on;if(!on)inspectMode=false;paintOutline();}}).catch(()=>{});});}catch(_){}
 function paintOutline(){ensureOverlay();
  /* HIB 3.1.25: The inline gallery owns the viewport. */
  if (document.getElementById('hib-v285-native-gallery')) {
    outline.style.display = 'none';
    thumbnailOutline.style.display = 'none';
    return;
  }

 /* RC499: the card the pointer is on always gets a dashed cyan outline, so a card can be recognised before anything is marked on it. While picking / inspecting cards or with
  * Diagnostics mode on it is the full 4 px outline (plus the yellow thumbnail outline); otherwise it is a light 1 px dash that stays out of the way. */
 /* Normal browsing uses the Imagus-style red 2px dashed hover. Cyan card and yellow thumbnail outlines are reserved for the picker. */
  const full=!!picker;outline.style.border=full?'4px dashed #00dfff':'2px dashed #ff0000';
 if(!hovered||!outline.isConnected){outline.style.display='none';return;}positionOverlay(hovered.el,outline);
 if(!full){thumbnailOutline.style.display='none';return;}
 const thumb=paintedThumbnail();if(thumb)positionOverlay(thumb,thumbnailOutline);else thumbnailOutline.style.display='none';}
 function repositionAllOutlines(){paintOutline();for(const item of previewElements)positionOverlay(item.el,item.outline);if(picker&&pickTarget)pickUpdate();syncFrameCaptures();}
 function clearHover(){hovered=null;outline.style.display='none';thumbnailOutline.style.display='none';}
 /* 3.1.395: when a manually-learned card's title/url look wrong (e.g. an ad network has overwritten
  * the saved element), diagnostics need to see what's actually inside it — so a manual row's outerHTML
  * is captured alongside its hover/snapshot data, truncated so one ad takeover can't balloon a report. */
 function manualDebugHTML(el){try{if(!el||!el.isConnected)return null;const html=String(el.outerHTML||'');return html.length>4000?html.slice(0,4000)+'…[truncated]':html;}catch(_){return null;}}
 function setHover(row){if(hovered?.el===row?.el)return;clearHover();if(!row)return;hovered=row;paintOutline();log('CARD_HOVER',{type:row.type,url:row.url,title:row.title,...(row.manual?{html:manualDebugHTML(row.el)}:{})});}
 // RC157 / POINTER_HIT_TEST: identify the *actual* card under the mouse,
 // even when a decorative site overlay is painted above its link.
 function cardAtPoint(x,y){const hit=document.elementsFromPoint(x,y);for(const el of hit){const row=relevant(el);if(row)return row;}const manual=inventory.find(r=>r.manual&&(()=>{const b=r.el.getBoundingClientRect();return b.width>12&&b.height>12&&x>=b.left&&x<=b.right&&y>=b.top&&y<=b.bottom;})());if(manual)return manual;return inventory.find(r=>{const b=r.el.getBoundingClientRect();return b.width>12&&b.height>12&&x>=b.left&&x<=b.right&&y>=b.top&&y<=b.bottom;})||null;}
 /* HIB v3.0.3 MENU OCCLUSION GUARD:
   * A menu, dialog, dropdown, or other explicit interactive surface
   * takes precedence over underlying video cards. Preserve normal
   * card recognition through non-interactive decorative overlays.
   */
  function hibMenuOccludesCard(x,y){
   const interactive='[role="menu"],[role="menuitem"],[role="listbox"],[role="option"],[role="dialog"],[aria-modal="true"],select,option,button,input,textarea,[contenteditable="true"],[data-radix-popper-content-wrapper],[data-state="open"][role]';
   for(const el of document.elementsFromPoint(x,y)){
    if(!(el instanceof Element))continue;
    if(el.closest('#hib-rc163-overlay-layer,#hib-rc184-picker,#hib-rc184-shield'))continue;
    if(el.closest(interactive))return true;
    if(relevant(el))return false;
    const r=el.getBoundingClientRect();
    if(r.width<12||r.height<12)continue;
    const style=getComputedStyle(el);
    if(style.pointerEvents==='none'||style.visibility==='hidden')continue;
    const role=el.getAttribute('role');
    if(role==='presentation'||role==='none')continue;
    if(el.matches('[aria-expanded="true"],[aria-haspopup="menu"],[aria-haspopup="listbox"]'))return true;
   }
   return false;
  }
  function onMove(e){
    if (document.getElementById('hib-v285-native-gallery')) {
      clearHover();
      return;
    }
if(picker)return;if(!enabled||inspectMode)return;
   if(hibMenuOccludesCard(e.clientX,e.clientY)){clearHover();return;}const row=cardAtPoint(e.clientX,e.clientY)||relevant(e.target);setHover(row);if(row)paintOutline();}
 // RC157 / ELEMENT_INSPECTOR: capture the actual hit target, its ancestry,
 // nearby anchors and images, and explicit unmatched reasons in Copy Diagnostics.
 function describe(el){const r=el.getBoundingClientRect();return {tag:el.tagName?.toLowerCase(),id:el.id||'',classes:String(el.className||'').slice(0,220),rect:{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)},pointerEvents:getComputedStyle(el).pointerEvents,position:getComputedStyle(el).position};}
 function onClick(e){if(picker)return;if(!enabled||e.button!==0)return;
   if(hibMenuOccludesCard(e.clientX,e.clientY))return;
  const row=cardAtPoint(e.clientX,e.clientY)||relevant(e.target);
  if(inspectMode){e.preventDefault();e.stopImmediatePropagation();const el=e.target,ancestry=[];
   for(let x=el,i=0;x&&i<9;x=x.parentElement,i++)ancestry.push(describe(x));
   const context=el.closest('article,li,.item,.post,.grid-item,.video-card,.video-item')||el.parentElement||el;
   const links=[...context.querySelectorAll('a[href]')].slice(0,15).map(a=>({href:a.href,title:(a.title||a.textContent||'').trim().slice(0,120)}));
   const images=[...context.querySelectorAll('img')].slice(0,12).map(a=>({src:a.currentSrc||a.src,alt:a.alt}));
   const candidate=postContainer(el),candidateRect=candidate?.getBoundingClientRect();
   const tests={postContainerFound:!!candidate,postLayoutEnabled:postFix,postHasDestination:!!(candidate&&urlOf(candidate)),
    matchedInventory:!!row,matchingFamilies:families.filter(f=>el.closest(f.selector)).map(f=>f.type),
    candidateSizeOk:!!(candidateRect&&candidateRect.width>=35&&candidateRect.height>=35)};
   const reason=row?'MATCHED':candidate&&!postFix?'Post container found; post-fix not enabled':
    candidate&&!urlOf(candidate)?'Post container has no usable destination':candidate?'Candidate excluded from inventory':'No recognized card boundary at click coordinates';
   lastSelected={type:row?.type||'UNMATCHED ELEMENT',url:row?.url||urlOf(candidate||context)||'',title:row?.title||titleOf(candidate||context),reason,
    target:describe(el),ancestry,links,images,selectorTests:tests,postCandidate:candidate?describe(candidate):null,
    elementHTML:el.outerHTML.slice(0,2200),candidateHTML:candidate?.outerHTML.slice(0,3500)||null,
    point:{x:e.clientX,y:e.clientY},at:new Date().toISOString()};
   log('ELEMENT_INSPECTED',lastSelected);return;
  }
  if(!row)return;lastSelected={type:row.type,url:row.url,title:row.title,at:new Date().toISOString()};log('CARD_SELECTED',lastSelected);
 }
 // RC164: Intercept the entire primary activation sequence at window capture.
 // Clicking cards in training mode must NEVER activate page links or page JS handlers.
 // The picker controls are exempt so Save, Cancel, Up/Down, Preview still function.
 const pickerGuardTypes=['pointerdown','mousedown','pointerup','mouseup','click','auxclick','touchstart','touchend'];

 /* 3.1.138 REVIEW CLICK CATCHER: while the review screen is shown, a click on a card that belongs to a saved card type selects that type (it is NOT passed to the page); every other click behaves normally. */
 let hibReviewGuardOn=false;
 function hibReviewGuard(e){
  if(!picker||pickMode!=='review')return;
  const target=e.target;
  if(!(target instanceof Element)||target.closest('#hib-rc184-picker,#hib-rc163-overlay-layer,#hib-rc184-shield'))return;
  if('button' in e&&e.button!==0)return;
  const hit=stagedRules.some(r=>{try{return !!target.closest(r.selector)||target.matches(r.selector);}catch(_){return false;}});
  /* RC auto-card inspection */
  const autoHit=inventory.some(r=>
   !r.manual&&r.el?.isConnected&&
   (r.el===target||r.el.contains(target)));
  if(!hit&&!autoHit)return;
  if(e.cancelable)e.preventDefault();
  e.stopImmediatePropagation();e.stopPropagation();
  if(e.type==='click')hibReviewSelect(target);
 }
 const hibReviewGuardTypes=['pointerdown','mousedown','pointerup','mouseup','click','auxclick'];
 function hibReviewGuardInstall(){if(hibReviewGuardOn)return;hibReviewGuardOn=true;for(const ty of hibReviewGuardTypes)window.addEventListener(ty,hibReviewGuard,{capture:true,passive:false});}
 function hibReviewGuardRemove(){if(!hibReviewGuardOn)return;hibReviewGuardOn=false;for(const ty of hibReviewGuardTypes)window.removeEventListener(ty,hibReviewGuard,{capture:true});}
 let pickerGuardsInstalled=false;
 function pickerInputGuard(e){
  if(!picker)return;
  const target=e.target;
  if(target instanceof Element && (target===picker||picker.contains(target)||!!target.closest('#hib-rc184-picker')))return;
  if(e.composedPath?.().includes(picker))return;
  if('button' in e && e.button!==0)return;
  if('isPrimary' in e && e.isPrimary===false)return;
  if(e.cancelable)e.preventDefault();
  e.stopImmediatePropagation();
  e.stopPropagation();
  if(e.type==='click' && target instanceof Element){
   /* HIB393_PICKER_UNDER_SHIELD: pickerShield is a fixed, full-viewport div sitting on
    * top of the page to catch clicks before the site's own JS sees them, so e.target on
    * a click here is always the shield itself (one level above body) - never the real
    * card the user clicked on. Hover already resolves the real element underneath via
    * pickerUnderlying(); the click path has to do the same, or every pick starts from
    * the shield and Up/Down has nothing real to step through. */
   const real=pickerUnderlying(e.clientX,e.clientY)||target;
   /* HIB394_PICK_CLICK_DIAG: temporary - log what the click actually resolved to and
    * whether chooseElement threw, so a "no Next button" report can be diagnosed from
    * Capture Diagnostics instead of guessed at from code alone. */
   const describe=el=>{try{return el?(el.tagName?.toLowerCase()||'?')+(el.id?'#'+el.id:'')+(el.className&&typeof el.className==='string'?'.'+el.className.trim().replace(/\s+/g,'.').slice(0,80):''):String(el);}catch(_){return '?';}};
   /* HIB394_PICK_CLICK_STACK_DIAG: temporary - dump the raw elementsFromPoint hit-test
    * stack (tag + rendered size) so a degenerate overlay sitting in front of the real
    * thumbnail (seen with a third-party ad script's overlay on at least one site) can be
    * confirmed from Capture Diagnostics instead of inferred. */
   try{
    const stack=document.elementsFromPoint(e.clientX,e.clientY).slice(0,8).map(el=>{
     try{const r=el.getBoundingClientRect();return describe(el)+'@'+Math.round(r.width)+'x'+Math.round(r.height);}
     catch(_){return '?';}
    });
    log('PICK_CLICK_STACK',{stack});
   }catch(_){}
   log('PICK_CLICK',{target:describe(target),real:describe(real),fellBackToTarget:real===target});
   try{chooseElement(real);}catch(err){log('PICK_CLICK_ERROR',{message:String(err&&err.message||err),stack:String(err&&err.stack||'').slice(0,500)});}
  }
 }
 function installPickerInputGuards(){
  if(pickerGuardsInstalled)return;
  pickerGuardsInstalled=true;
  for(const type of pickerGuardTypes)window.addEventListener(type,pickerInputGuard,{capture:true,passive:false});
 }
 function removePickerInputGuards(){
  if(!pickerGuardsInstalled)return;
  pickerGuardsInstalled=false;
  for(const type of pickerGuardTypes)window.removeEventListener(type,pickerInputGuard,true);
 }
 // ================== CARD PICKER START — RC186 ==================
 // Single toolbar entry; staged thumbnail -> Next -> whole card -> Save Card.
 // All rules are kept in memory until Finish & Save Site. No player modifications.
 let pickSimilar=null,pickRemoveRules=[],stagedRules=[],pickMode='idle',skippedCandidates=new WeakSet(),suggestedCandidate=null,replaceExisting=false;
 const pickOutline=document.createElement('div');pickOutline.id='hib-rc184-selection-outline';
 Object.assign(pickOutline.style,{position:'absolute',pointerEvents:'none',display:'none',border:'4px dashed #00dfff',boxSizing:'border-box'});
   /* ===== END 1A — PHYSICAL CARD SCANNING / DEDUPLICATION ===== */
  /* ===== START 1B — CARD PICKER / USER CARD RULES ===== */
function pickerHidePreview(){pickPreviewOk=false;for(const item of previewElements)item.outline.remove();previewElements=[];pickMatches=[];}
 function pickerClose(){try{hibReviewGuardRemove();}catch(_){}try{hibSimClear();}catch(_){}try{window.__HIB_TIMER_FREEZE__&&window.__HIB_TIMER_FREEZE__.set(false);}catch(_){}overlayLayer.style.zIndex='1';pickSavedReadOnly=false;pickMode='idle';pickStage=0;pickThumbSelector=null;pickThumbElement=null;pickerShield?.remove();pickerShield=null;removePickerInputGuards();pickerHidePreview();pickOutline.style.display='none';picker?.remove();picker=null;pickTarget=null;pickerHoverTarget=null;pickMatches=[];pickCandidate=null;pickLevel=0;stagedRules=[];suggestedCandidate=null;skippedCandidates=new WeakSet();replaceExisting=false;}

 /* v3.1.196: manual thumbnail CSS specificity levels. */
 let pickThumbLevels=[],pickThumbStep=0;

 function pickerThumbnailClassLevels(el){
  if(!el)return [];
  const tag=el.tagName.toLowerCase();
  const classes=[...el.classList].filter(c=>c&&c.length<120);
  if(!classes.length)return [tag];

  const state=/^(?:has-|is-|active$|selected$|hover$|focus$|loaded$|loading$|open$|opened$|hidden$|visible$|favou?rit(?:e|ed)$|bookmarked$|liked$)/i;
  const generated=c=>/\d{3,}/.test(c)||/[:\[\]@]/.test(c);
  const stable=classes.filter(c=>!state.test(c)&&!generated(c));

  const matches=c=>{
   try{return document.querySelectorAll(tag+'.'+CSS.escape(c)).length;}
   catch(_){return 0;}
  };

  const base=stable.find(c=>matches(c)>=2)||stable[0]||classes[0];
  const others=[
   ...stable.filter(c=>c!==base),
   ...classes.filter(c=>c!==base&&!stable.includes(c))
  ];

  const result=[];
  let selector=tag+'.'+CSS.escape(base);
  result.push(selector);

  for(const c of others){
   selector+='.'+CSS.escape(c);
   result.push(selector);
  }
  return result;
 }

 
 function pickerManualThumbnailLevels(anchor){
   if(!(anchor instanceof Element))return [];

   const levels=[];
   
   

   const segment=el=>{
     const tag=el.tagName.toLowerCase();
     const stable=[...el.classList].filter(c=>
       c&&c.length<80&&
       !/^(?:has-|is-|active$|selected$|hover$|focus$|loaded$|loading$)/i.test(c)&&
       !/\d{3,}/.test(c)&&
       !/[:\[\]@]/.test(c)
     );

     return tag+stable.slice(0,2)
       .map(c=>'.'+CSS.escape(c)).join('');
   };

   for(let el=anchor,depth=0;
       el&&el!==document.body&&
       el!==document.documentElement&&depth<16;
       el=el.parentElement,depth++){

     if(el.closest(
       '#hib-rc184-picker,#hib-rc163-overlay-layer,#hib-rc184-shield'
     ))break;

     const r=el.getBoundingClientRect();

     /* Manual navigation must expose physical ancestry.
        * Geometry and multi-card restrictions belong to
        * validation, not navigation.
        */

     const own=segment(el);
     const options=[];

     if(el.parentElement)
       options.push(segment(el.parentElement)+' > '+own);

     options.push(own);

     const scored=[];

     for(const selector of [...new Set(options)]){
       try{
         if(!el.matches(selector))continue;

         const matches=[...document.querySelectorAll(selector)];
         if(matches.length>5000)continue;

         let good=0,bad=0;

         for(const m of matches){
           const b=m.getBoundingClientRect();
           if(b.width<12||b.height<12)continue;

           const similar=
             b.width>=r.width*.68&&b.width<=r.width*1.47&&
             b.height>=r.height*.68&&b.height<=r.height*1.47;

           if(similar)good++;
           else bad++;
         }

         scored.push({
           selector,
           score:good*4-bad*7
         });
       }catch(_){}
     }

     scored.sort((a,b)=>b.score-a.score);

     levels.push({
       element:el,
       selector:scored[0]?.selector||own
     });
   }

   return levels;
 }

 function pickerAncestors(){const arr=[];for(let el=pickTarget;el&&el!==document.body&&arr.length<16;el=el.parentElement)arr.push(el);return arr;}
 // RC199: the automatic inventory already resolves card boundaries. Prefer that
 // exact boundary, but reject a multi-card ancestor (grid/track/section).
 function pickerCardLimit(){
  if(!pickThumbElement)return -1;
  const ancestors=pickerAncestors();
  const resolved=inventory.filter(row=>!row.manual&&row.el.contains(pickThumbElement))
   .sort((a,b)=>a.el.getBoundingClientRect().width*a.el.getBoundingClientRect().height-b.el.getBoundingClientRect().width*b.el.getBoundingClientRect().height)[0];
  if(resolved){const index=ancestors.indexOf(resolved.el);if(index>=0&&!pickerMultiCard(resolved.el))return index;}
  const possible=ancestors.findIndex((el,i)=>i>0&&pickerMultiCard(el));
  return possible>0?possible-1:ancestors.length-1;
 }
 function pickerMultiCard(el){
  if(!el)return false;
  const links=[...el.querySelectorAll('a[href]')].filter(a=>a.querySelector('img,video,picture')||a.matches('.clip-link,.video-link'));
  const distinct=new Set(links.map(a=>{try{return new URL(a.href,location.href).pathname;}catch(_){return a.href;}}));
  const thumbs=[...el.querySelectorAll('img')].filter(img=>{const r=img.getBoundingClientRect();return r.width>=45&&r.height>=40;});
  return distinct.size>=2&&thumbs.length>=2;
 }
 function pickerAllowedLevel(){const limit=pickerCardLimit();return limit<0?0:limit;}
 /* RC425: Up/Down may use EVERY ancestor of the picked thumbnail (up to 16). pickerAllowedLevel() (the automatic card boundary, RC199) is now only a
  * SUGGESTION for the starting level (pickerAutoLevel): as a hard cap it stopped Up early on sites such as HentaiHaven whose card boundary is
  * higher than the detected one. Saving still refuses a selection that contains several cards (saveCard -> pickerMultiCard). */
 function pickerMaxLevel(){return Math.max(0,pickerAncestors().length-1);}
 /* RC425: the layer the user already chose for this kind of card: the saved or staged rule whose thumbnail selector matches the picked thumbnail
  * -> the lowest ancestor that matches that rule's card selector. Null when no rule applies. */
 function pickerSavedLevel(){
  if(!pickThumbElement)return null;
  const anc=pickerAncestors();
  for(const r of [...stagedRules,...learnedRules]){
   try{if(!(pickThumbElement.matches(r.thumbnailSelector)||pickThumbElement.closest(r.thumbnailSelector)))continue;}catch(_){continue;}
   for(let i=0;i<anc.length;i++){try{if(anc[i].matches(r.selector))return i;}catch(_){}}
  }
  return null;
 }
 function pickerAutoLevel(){
  const ancestors=pickerAncestors();
  const rows=inventory.filter(row=>!row.manual&&row.el.contains(pickThumbElement)&&!pickerMultiCard(row.el));
  rows.sort((a,b)=>a.el.getBoundingClientRect().width*a.el.getBoundingClientRect().height-b.el.getBoundingClientRect().width*b.el.getBoundingClientRect().height);
  const index=rows.length?ancestors.indexOf(rows[0].el):-1;
  if(index>=0)return index;
  const limit=pickerAllowedLevel();
  for(let i=limit;i>=0;i--){const el=ancestors[i];if(el&&el.querySelector('a[href],h2,h3,h4,.title,.data')&&!pickerMultiCard(el))return i;}
  return Math.min(1,limit);
 }
 function pickerSelector(el){if(!el)return '';
  const tag=el.tagName.toLowerCase(),classes=[...el.classList].filter(x=>x&&x.length<120&&!/^(hover:|focus:|active:)/.test(x));
  const own=tag+classes.map(x=>'.'+CSS.escape(x)).join('');const parent=el.parentElement;
  const candidates=[own];if(parent){const pc=[...parent.classList].filter(x=>x&&x.length<120);const scope=parent.id?'#'+CSS.escape(parent.id):parent.tagName.toLowerCase()+pc.map(x=>'.'+CSS.escape(x)).join('');candidates.unshift(scope+' > '+own);}
  for(const candidate of candidates){try{if(document.querySelectorAll(candidate).length>=2)return candidate;}catch(_){}}
  for(const candidate of candidates.slice().reverse()){try{if(document.querySelectorAll(candidate).length)return candidate;}catch(_){}}return own;
 }
 /* RC426  CARD SELECTOR CHOICE (HentaiHaven: only 2 of 20 cards matched the chosen layer).
  * pickerSelector() returns the FIRST candidate that matches 2 or more elements. For the card layer that was "<parent classes> > <own classes>",
  * and the parent's classes include responsive utility variants (order-1 @min-[520px]:order-1 ...) that only the first two cards' parents carry,
  * so 2 matches were "enough" and the other 18 cards were silently left out. For the CARD step every candidate is now scored against the
  * thumbnail selector instead: an element is a good card when it contains exactly ONE thumbnail (or is the thumbnail), an element with none or
  * several is a miss. The candidate with the best score wins (the most specific one on a tie); utility-variant classes (names with : [ ] @) are
  * also tried in a "stable" form without them. The selected element itself must match the winner. */
 function pickerCardCandidates(el){
  const tag=el.tagName.toLowerCase(),parent=el.parentElement,out=[];
  const cls=(node,stable)=>[...node.classList].filter(x=>x&&x.length<120&&!/^(hover:|focus:|active:)/.test(x)&&(!stable||(!/[:\[\]@]/.test(x)&&!/^(?:has-(?:parent|children)|favou?rit(?:e|ed)|is-favou?rit(?:e|ed)|bookmarked|liked|is-liked)$/i.test(x)))).map(x=>'.'+CSS.escape(x)).join('');
  const scope=stable=>parent?(parent.id?'#'+CSS.escape(parent.id):parent.tagName.toLowerCase()+cls(parent,stable)):'';
  for(const stable of [false,true]){
   const own=tag+cls(el,stable);
   if(parent)out.push(scope(stable)+' > '+own);
   out.push(own);
  }
  if(parent)out.push(scope(true)+' > '+tag);
  return [...new Set(out)];
 }
 /* HIB GLOBAL THUMBNAIL SELECTOR COVERAGE:
  * Select by coverage rather than accepting the first two matches.
  * Keep the chosen thumbnail, compare dimensions/media structure,
  * and penalize unrelated elements without site-specific selectors.
  */
 function pickerBestThumbnailSelector(el){
  if(!el)return '';
  const rect=el.getBoundingClientRect();
  const width=rect.width,height=rect.height;
  if(width<12||height<12)return pickerSelector(el);

  const selectedHasMedia=
   el.matches('img,video,picture')||
   !!el.querySelector('img,video,picture');

  let best=null,bestScore=-Infinity,bestValid=0;

  for(const selector of pickerCardCandidates(el)){
   let matches;
   try{
    if(!el.matches(selector))continue;
    matches=[...document.querySelectorAll(selector)];
   }catch(_){continue;}
   if(matches.length>5000)continue;

   let valid=0,bad=0;
   for(const node of matches){
    const r=node.getBoundingClientRect();
    if(r.width<12||r.height<12)continue;

    const similar=
     r.width>=width*.68&&r.width<=width*1.47&&
     r.height>=height*.68&&r.height<=height*1.47;

    const hasMedia=
     node.matches('img,video,picture')||
     !!node.querySelector('img,video,picture');

    if(similar&&hasMedia===selectedHasMedia)valid++;
    else bad++;
   }

   if(!valid)continue;
   const score=valid*4-bad*7;
   if(score>bestScore||(score===bestScore&&valid>bestValid)){
    best=selector;bestScore=score;bestValid=valid;
   }
  }

  const result=best||pickerSelector(el);
  console.info('[HIB PICKER THUMBNAIL COVERAGE]',{
   selector:result,similarMatches:bestValid,
   selectedSize:[Math.round(width),Math.round(height)]
  });
  return result;
 }
 function pickerBestCardSelector(el){
  const thumb=pickThumbSelector;if(!el||!thumb)return pickerSelector(el);
  let best=null,bestScore=-Infinity;
  for(const sel of pickerCardCandidates(el)){
   let els;try{if(!el.matches(sel))continue;els=[...document.querySelectorAll(sel)];}catch(_){continue;}
   let valid=0,bad=0;
   for(const e of els){let n=0;try{n=(e.matches(thumb)?1:0)+e.querySelectorAll(thumb).length;}catch(_){}if(n===1)valid++;else bad++;}
   const score=valid-2*bad;
   if(valid>=1&&score>bestScore){best=sel;bestScore=score;}
  }
  return best||pickerSelector(el);
 }
 function pickerMessage(message){const n=picker?.querySelector('#hibpick-instructions');if(n)n.textContent=message;}
/* HIB PICKER WORKFLOW V303:
 * Stages are review, thumbnail, card.
 * Only Next moves thumbnail -> card; only Back reverses it.
 * Find/Add stays disabled during an active manual operation.
 */
function pickerButtons(){
 if(!picker)return;
 const show=(name,visible)=>{
  const btn=picker.querySelector('[data-act="'+name+'"]');
  if(btn)btn.style.display=visible?'inline-block':'none';
 };
 const selected=!!pickThumbElement;
 const manual=pickMode==='thumbnail'||pickMode==='card';
 const changed=
  (!!picker.querySelector('#hibpick-dedupe')?.checked!==pickerDedupeOriginal)||
  (!!picker.querySelector('#hibpick-video-block')?.checked!==pickerVideoOriginal);

 show('next',pickMode==='thumbnail'&&selected);
 show('back',pickMode==='card'||pickMode==='thumbnail');   /* 3.1.134: Back also leaves the thumbnail stage (to the review of the saved card types) */
 show('remove-type',(pickMode==='thumbnail'||pickMode==='review')&&pickRemoveRules.length>0);   /* 3.1.134: remove ONE saved card type */
 show('select-similar',pickMode==='card'&&selected);   /* 3.1.137: add every card that looks the same to this card type */
 show('undo-type',pickMode==='review'&&stagedRules.length>0);   /* 3.1.134: undo the last card type (saved or new) */
 show('save-card',pickMode==='card');
 show('up',manual&&selected);
 show('down',manual&&selected);
  const upButton=picker.querySelector('[data-act="up"]');
  const downButton=picker.querySelector('[data-act="down"]');
  if(upButton)upButton.disabled=pickMode==='thumbnail'&&
    pickThumbStep>=pickThumbLevels.length-1;
  if(downButton)downButton.disabled=pickMode==='thumbnail'&&
    pickThumbStep<=0;
 show('preview',true);
 show('add-type',true);
 show('skip',pickMode==='thumbnail'&&stagedRules.length>0);
 show('finish',pickMode==='review'&&
  (stagedRules.length>0||replaceExisting||changed));

 const add=picker.querySelector('[data-act="add-type"]');
 if(add){
  add.disabled=pickMode!=='review';
  add.style.opacity=add.disabled?'0.45':'1';
  add.style.cursor=add.disabled?'not-allowed':'pointer';
 }
}
 function pickUpdate(){

  if(pickMode==='thumbnail'){
   if(!pickThumbLevels.length)
    pickThumbLevels=pickerManualThumbnailLevels(pickThumbElement);
   if(!pickThumbLevels.length)return;

   pickThumbStep=Math.max(0,Math.min(
    pickThumbStep,pickThumbLevels.length-1
   ));
   const selectedLevel=pickThumbLevels[pickThumbStep];
    if(!selectedLevel?.element?.isConnected)return;
    pickThumbElement=selectedLevel.element;
    pickTarget=selectedLevel.element;
    pickThumbSelector=selectedLevel.selector;
    pickLevel=0;
   pickCandidate=pickThumbSelector;

   positionOverlay(pickThumbElement,pickOutline);
   picker.querySelector('#hibpick-selector').textContent=pickThumbSelector;
   picker.querySelector('#hibpick-level').textContent=
    'Thumbnail element '+(pickThumbStep+1)+' / '+
    pickThumbLevels.length+' — '+pickThumbSelector;
   return;
  }

if(!picker||!pickTarget)return;try{if(hibSimPending&&hibSimPending.key.split('|')[0]!==String(pickLevel))hibSimClear();}catch(_){}pickLevel=Math.min(pickLevel,pickerMaxLevel());const el=pickerAncestors()[pickLevel];if(!el)return;positionOverlay(el,pickOutline);if(pickSimilar&&pickMode==='card'&&pickSimilar.level===pickLevel){pickThumbSelector=pickSimilar.thumb;pickCandidate=pickSimilar.card;}else{if(pickSimilar){pickThumbSelector=pickSimilar.orig;pickSimilar=null;}pickCandidate=pickMode==='card'&&pickThumbSelector?pickerBestCardSelector(el):pickerSelector(el);}picker.querySelector('#hibpick-selector').textContent=pickCandidate;picker.querySelector('#hibpick-level').textContent='Selection '+(pickLevel+1)+' / '+pickerAncestors().length+' — '+el.tagName.toLowerCase();}
function chooseElement(el){
 if(!(el instanceof Element)||
    el.closest('#hib-rc184-picker,#hib-rc163-overlay-layer,#hib-rc184-shield')){
  log('PICK_CLICK_REJECTED',{reason:'not-an-element-or-is-picker-ui'});
  return;
 }
 if(pickMode==='review'){hibReviewSelect(el);return;}   /* 3.1.138: click a card that already exists to select its card type for removal */
 if(pickMode!=='thumbnail'){log('PICK_CLICK_REJECTED',{reason:'pickMode-not-thumbnail',pickMode});return;}
  /* RC thumbnail target normalization:
   * Use one physical image within the clicked link or poster.
   * Never substitute an entire multi-image card/container. */
  if(!el.matches('img,video,canvas,picture')){
   const link=el.closest('a[href]');
   const poster=el.closest('.poster')||
    link?.closest('.poster');
   const scope=link||poster;
   let images=scope?
    [...scope.querySelectorAll('img')]:[];
   if(!images.length&&poster)
    images=[...poster.querySelectorAll('img')];
   const usable=images.filter(img=>{
    const r=img.getBoundingClientRect();
    const cs=getComputedStyle(img);
    return r.width>=40&&r.height>=40&&
     cs.display!=='none'&&cs.visibility!=='hidden';
   });
   if(usable.length===1)el=usable[0];
  }

 // No manual rule is needed for an automatically detected card.
 const automatic=inventory.some(r=>
  !r.manual&&r.el?.isConnected&&
  (r.el===el||r.el.contains(el)));

 const staged=stagedRules.some(r=>{
  try{
   return !!el.closest(r.selector)||
    el.matches(r.selector)||
    !!el.querySelector(r.selector);
  }catch(_){return false;}
 });

 if(staged){
  /* 3.1.134: the card belongs to a SAVED / staged card type: say which one and offer to remove just that type (before, only 'Clear Site Settings' could undo it) */
  pickRemoveRules=stagedRules.filter(r=>{try{return !!el.closest(r.selector)||el.matches(r.selector)||!!el.querySelector(r.selector);}catch(_){return false;}});
  picker.querySelector('#hibpick-count').textContent=pickRemoveRules.length?
   'This card belongs to the saved card type '+pickRemoveRules.map(r=>r.selector).join(' , ').slice(0,160)+'. Press Undo card type to delete it (then Finish & Save Site), or choose a missing card type.':
   'Already detected automatically. Select a missing card type.';
  pickerButtons();
  return;
 }

 pickSavedReadOnly=false;
 pickThumbElement=el;
 pickThumbLevels=pickerManualThumbnailLevels(el);
  pickThumbStep=0;
  pickThumbSelector=pickThumbLevels[0]?.selector||
    pickerBestThumbnailSelector(el);
 pickTarget=el;
 pickerHoverTarget=el;
 pickLevel=0;
 pickStage=1;
 pickOutline.style.border='2px dashed #ff3030';
 pickUpdate();
 pickerButtons();
 previewPicker();
 pickerMessage(
  'Thumbnail selected. Red outlines mark thumbnails. '+
  'Up/Down adjusts the level; Next enters card selection.'
 );
}
 function pickerUnderlying(x,y){if(!pickerShield)return null;const oldShield=pickerShield.style.pointerEvents,oldOverlay=overlayLayer.style.pointerEvents;pickerShield.style.pointerEvents='none';overlayLayer.style.pointerEvents='none';let hit=null;
  try{
   const stack=document.elementsFromPoint(x,y).filter(el=>el instanceof Element&&!el.closest('#hib-rc184-picker,#hib-rc163-overlay-layer,#hib-rc184-shield')&&el!==document.body&&el!==document.documentElement);
   /* HIB394_PICK_SKIP_ZERO_SIZE: a third-party ad script can leave a 0-size (or
    * otherwise degenerate) overlay in front of the real card in the hit-test stack
    * even though it is not visibly blocking anything; letting it win as "the element
    * the user clicked" starts the picker on an unusable node instead of the real
    * thumbnail right underneath it. Prefer the first element with real rendered size,
    * but fall back to the old top-of-stack behavior if nothing in the stack has one. */
   hit=stack.find(el=>{const r=el.getBoundingClientRect();return r.width>=4&&r.height>=4;})||stack[0]||null;
  }
  finally{pickerShield.style.pointerEvents=oldShield;overlayLayer.style.pointerEvents=oldOverlay;}return hit;
 }
 function pickerTrack(e){if(!picker)return;const el=pickerUnderlying(e.clientX,e.clientY);if(!el)return;pickerHoverTarget=el;if(!pickTarget&&pickMode==='thumbnail')positionOverlay(el,pickOutline);}
 function pairsFor(rule){let cards=[],thumbs=[];
  try{const cs=hibRuleCardSel(rule),ts=hibRuleThumbSel(rule);
   cards=[...document.querySelectorAll(cs)].filter(card=>card.matches(ts)||!!card.querySelector(ts));
   thumbs=[...document.querySelectorAll(ts)].filter(el=>cards.some(card=>card===el||card.contains(el)));}catch(_){}
  return {cards,thumbs};
 }
/* Review: existing automatic/staged cards have both outlines.
 * Thumbnail stage: new manual type has red outlines only.
 * Card stage: new manual type has red and cyan outlines.
 */
function previewPicker(){
 if(!picker)return;
 pickerHidePreview();

 const seen=new Map();
 let nc=0,nt=0;

 function draw(el,color,width){
  if(!el?.isConnected||previewElements.length>=PREVIEW_LIMIT*4)return;
  let types=seen.get(el);
  if(!types){
   types=new Set();
   seen.set(el,types);
  }
  const key=color+':'+width;
  if(types.has(key))return;
  types.add(key);

  const o=document.createElement('div');
  o.dataset.hibRc184Preview='1';
  Object.assign(o.style,{
   position:'absolute',pointerEvents:'none',
   boxSizing:'border-box',border:width+'px dashed '+color
  });
  overlayLayer.appendChild(o);
  previewElements.push({el,outline:o});
  positionOverlay(el,o);
  if(color==='#00dfff')nc++;
  else nt++;
 }

 // Already saved or staged manual rules.
 for(const rule of stagedRules){
  if(!rule.selector||!rule.thumbnailSelector)continue;
  const matched=pairsFor(rule);
  for(const el of matched.cards.slice(0,PREVIEW_LIMIT))
   draw(el,'#00dfff',4);
  for(const el of matched.thumbs.slice(0,PREVIEW_LIMIT))
   draw(el,'#ff3030',2);
 }

 // Existing automatic detection.
 for(const row of inventory.filter(r=>!r.manual).slice(0,PREVIEW_LIMIT)){
  if(!row.el?.isConnected||pickerMultiCard(row.el))continue;
  draw(row.el,'#00dfff',4);
  const img=row.el.querySelector('img');
  if(img)draw(img,'#ff3030',2);
 }

 // The new manual type is red-only until Next is pressed.
 if(pickThumbElement&&pickThumbSelector&&
    (pickMode==='thumbnail'||pickMode==='card')){
  let thumbs=[];
  try{
   thumbs=[...document.querySelectorAll(pickThumbSelector)];
  }catch(_){}
  for(const el of thumbs.slice(0,PREVIEW_LIMIT))
   draw(el,'#ff3030',2);

  if(pickMode==='card'&&pickCandidate){
   const matched=pairsFor({
    selector:pickCandidate,
    thumbnailSelector:pickThumbSelector
   });
   for(const el of matched.cards.slice(0,PREVIEW_LIMIT))
    draw(el,'#00dfff',4);
  }
 }

 
  /* HIB 3.1.188: only red thumbnail preview borders become solid.
   * Cyan physical-card outlines retain their existing style. */
  for(const item of previewElements){
    const border=item.outline?.style?.borderColor||'';
    if(border==='#ff3030'||border==='rgb(255, 48, 48)'){
      item.outline.style.setProperty(
        'border','2px dashed #ff3030','important'
      );
    }
  }
pickPreviewOk=nt>0;
 picker.querySelector('#hibpick-count').textContent=
  'Preview: '+nt+' thumbnails (red), '+nc+' cards (cyan).';
}
function nextPicker(){
 if(pickMode!=='thumbnail'||!pickThumbElement)return;
 pickMode='card';
 pickStage=2;
 pickLevel=Math.min(1,pickerMaxLevel());
 pickOutline.style.border='4px dashed #00dfff';
 pickUpdate();
 pickerButtons();
 previewPicker();
 pickerMessage(
  'Card selection: one level outward. '+
  'Use Up/Down to adjust, then Save Card.'
 );
}
function suggestNextType(){
 pickMode='thumbnail';
 pickStage=1;
 pickTarget=null;
 pickThumbElement=null;
 pickThumbSelector=null;
 pickCandidate=null;
 pickLevel=0;
 suggestedCandidate=null;
 pickerHoverTarget=null;
 pickOutline.style.border='2px dashed #ff3030';
 pickOutline.style.display='none';
 if(pickerShield)pickerShield.style.pointerEvents='auto';
 pickerButtons();
 previewPicker();
 picker.querySelector('#hibpick-level').textContent=
  'Add card type — Select thumbnail';
 pickerMessage(
  'Choose a thumbnail, including one detected incorrectly. '+
  'Use Up/Down to adjust; press Next for the card boundary.'
 );
}

/* 3.1.137 DUPLICATE TO SIMILAR CARDS (the idea and the selector rules come from Update Scanner Reborn's picker: "Duplicate to Similar Elements").
 * After one card is chosen (card stage) the button builds ONE reusable selector from stable class names scoped to the nearest stable container (state / generated class names are ignored) for the card, and
 * one for its thumbnail. First press = PREVIEW: every matching card gets an orange outline and the count is shown. Second press = CONFIRM: the selectors replace the single-card selectors, so the rule
 * covers all similar cards; Save Card then keeps them as one card type. If no class-based selector fits, the cards are grouped by structure (same tag chain thumbnail -> card, similar size) and a selector LIST
 * (a, b) is built. Up / Down, Cancel or Back start over. */
const HIB_SIM_ATTR='data-hib-similar-preview';
let hibSimStyle=null,hibSimPending=null;
function hibSimClear(){try{document.querySelectorAll('['+HIB_SIM_ATTR+']').forEach(n=>n.removeAttribute(HIB_SIM_ATTR));}catch(_){}if(hibSimStyle){hibSimStyle.remove();hibSimStyle=null;}hibSimPending=null;const b=picker&&picker.querySelector('[data-act="select-similar"]');if(b)b.textContent='Duplicate to similar cards';}
const hibStateWords=/(^|[-_])(active|current|selected|open|opened|show|shown|hover|focus|hidden|visible|loaded|loading|collapsed|expanded|is|has)([-_]|$)/i;
const hibStableClass=n=>!!n&&n.length<=30&&!/\d{3,}/.test(n)&&!/^[a-f0-9]{8,}$/i.test(n)&&!hibStateWords.test(n);
function hibSimilarFor(element){
 if(!element||element.nodeType!==1)return null;
 const segment=node=>{const cl=[...node.classList].filter(hibStableClass).slice(0,3);return cl.length?node.tagName.toLowerCase()+cl.map(c=>'.'+CSS.escape(c)).join(''):'';};
 const leaf=segment(element);if(!leaf)return null;
 const proposals=[];
 for(let a=element.parentElement,d=0;a&&a!==document.body&&d<5;a=a.parentElement,d++){const s=segment(a);if(s&&!proposals.includes(s+' > '+leaf)){proposals.push(s+' > '+leaf);proposals.push(s+' '+leaf);}}
 proposals.push(leaf);
 for(const selector of proposals){
  try{
   const m=[...document.querySelectorAll(selector)].filter(n=>!n.closest('#hib-rc184-picker,#hib-rc163-overlay-layer,#hib-rc184-shield'));
   if(m.length<2||m.length>400||!m.includes(element))continue;
   if(m.some(a=>m.some(b=>a!==b&&a.contains(b))))continue;
   return {selector,matches:m};
  }catch(_){}
 }
 return null;
}
function hibSimilarStructural(C,T){
 const chain=[];for(let x=T;x&&x!==C;x=x.parentElement)chain.push(x.tagName);chain.push(C.tagName);
 const tr=T.getBoundingClientRect(),cr0=C.getBoundingClientRect();
 const near=(r,ref)=>r.width>=ref.width*.55&&r.width<=ref.width*1.8&&r.height>=ref.height*.55&&r.height<=ref.height*1.8;
 const cards=new Set(),thumbs=new Set();
 for(const th of document.querySelectorAll(T.tagName.toLowerCase())){
  if(th.closest('#hib-rc184-picker,#hib-rc163-overlay-layer,#hib-rc184-shield'))continue;
  const r=th.getBoundingClientRect();if(r.width<12||r.height<12||!near(r,tr))continue;
  let c=th,ok=true;
  for(let i=0;i<chain.length-1;i++){c=c.parentElement;if(!c||c===document.body||c===document.documentElement||c.tagName!==chain[i+1]){ok=false;break;}}
  if(!ok||pickerMultiCard(c))continue;
  if(!near(c.getBoundingClientRect(),cr0))continue;
  cards.add(c);thumbs.add(th);
 }
 cards.add(C);thumbs.add(T);
 const sigOf=el=>el.tagName.toLowerCase()+[...el.classList].filter(hibStableClass).map(x=>'.'+CSS.escape(x)).join('');
 const build=set=>{
  const groups=new Map();
  for(const e of set){const own=sigOf(e),par=e.parentElement?sigOf(e.parentElement):'';const k=own+'\u0001'+par;if(!groups.has(k))groups.set(k,{own,par,els:[]});groups.get(k).els.push(e);}
  const parts=[];
  for(const g of groups.values()){let chosen=g.own;for(const c of [g.par?g.par+' > '+g.own:'',g.own]){if(!c)continue;try{if(g.els.every(e=>e.matches(c))){chosen=c;break;}}catch(_){}}parts.push(chosen);}
  return [...new Set(parts)].join(', ');
 };
 return {card:build(cards),thumb:build(thumbs)};
}
function selectSimilar(){
 if(pickMode!=='card'||!pickTarget||!pickThumbElement||!picker)return;
 const msg=x=>{picker.querySelector('#hibpick-count').textContent=x;};
 const C=pickerAncestors()[pickLevel];
 if(!C||!C.contains(pickThumbElement)){msg('Select a card first.');return;}
 const T=pickThumbElement;
 const key=pickLevel+'|'+(pickCandidate||'');
 if(!hibSimPending||hibSimPending.key!==key){
  hibSimClear();
  let cardSel,thumbSel,how;
  const cs=hibSimilarFor(C),ts=hibSimilarFor(T)||(pickThumbSelector?{selector:pickThumbSelector}:null);
  if(cs&&ts&&pairsFor({selector:cs.selector,thumbnailSelector:ts.selector}).cards.length>=2){cardSel=cs.selector;thumbSel=ts.selector;how='stable classes';}
  else{const st=hibSimilarStructural(C,T);cardSel=st.card;thumbSel=st.thumb;how='structure';}
  const pr=pairsFor({selector:cardSel,thumbnailSelector:thumbSel});
  if(pr.cards.length<2){msg('No safe similar selector found for this card. Adjust the selection with Up / Down.');return;}
  hibSimStyle=document.createElement('style');
  hibSimStyle.textContent='['+HIB_SIM_ATTR+']{outline:3px solid #ffba32 !important;outline-offset:-2px !important;}';
  document.documentElement.appendChild(hibSimStyle);
  for(const n of pr.cards)n.setAttribute(HIB_SIM_ATTR,'1');
  const visible=pr.cards.filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth;}).length;
  hibSimPending={key,card:cardSel,thumb:thumbSel,count:pr.cards.length};
  const b=picker.querySelector('[data-act="select-similar"]');if(b)b.textContent='Confirm similar: '+pr.cards.length+' cards';
  msg('Highlighted '+pr.cards.length+' similar cards in orange ('+visible+' visible, by '+how+'). Press Confirm to use one rule for all of them, then Save Card. Up / Down cancels.');
  return;
 }
 const pend=hibSimPending;hibSimClear();
 pickSimilar={level:pickLevel,card:pend.card,thumb:pend.thumb,orig:pickThumbSelector};
 pickUpdate();pickerButtons();previewPicker();
 msg('Similar cards selected ('+pend.count+'). Press Save Card to keep them as one card type.');
 log('PICKER_SELECT_SIMILAR',{selector:pend.card,thumbnailSelector:pend.thumb,cards:pend.count});
}
function hibReviewSelect(el){
 /* 3.1.138: in the review screen a click on a card selects the saved card type it belongs to; the Remove button then deletes that card type from the site's saved data. */
 const msg=x=>{picker.querySelector('#hibpick-count').textContent=x;};
 const hit=stagedRules.filter(r=>{try{return !!el.closest(r.selector)||el.matches(r.selector)||!!el.querySelector(r.selector);}catch(_){return false;}});
 pickRemoveRules=hit;
  if(!hit.length){
   const auto=inventory.find(r=>
    !r.manual&&r.el?.isConnected&&
    (r.el===el||r.el.contains(el)));
   if(auto){
    const thumb=el.matches('img')?el:
     auto.el.querySelector('.poster img, img');
    const target=thumb&&auto.el.contains(thumb)?thumb:auto.el;
    pickOutline.style.border='3px solid #ff3030';
    positionOverlay(target,pickOutline);
    msg('Automatically detected: '+auto.type+
     '. Thumbnail: '+target.tagName.toLowerCase()+
     '. Inspection only; no rule saved.');
    log('PICKER_AUTO_CARD_INSPECTED',{
     type:auto.type,url:auto.url,
     thumbnail:target.tagName.toLowerCase()
    });
    pickerButtons();
    return;
   }
   msg('Not a recognized card or saved card type.');
   pickOutline.style.display='none';
   pickerButtons();
   return;
  }
 let card=null;try{card=el.closest(hit[0].selector)||(el.matches(hit[0].selector)?el:el.querySelector(hit[0].selector));}catch(_){}
 if(card){pickOutline.style.border='3px solid #ff5a5a';positionOverlay(card,pickOutline);}
 let n=0;try{n=document.querySelectorAll(hit.map(r=>r.selector).join(',')).length;}catch(_){}
 msg('Selected the saved card type '+hit.map(r=>r.selector).join(' , ').slice(0,140)+' ('+n+' cards). Press Undo card type to delete it from this site\'s saved data.');
 pickerButtons();
}
async function removeCardType(){
 if(!pickRemoveRules.length)return;
 const gone=new Set(pickRemoveRules.map(r=>r.selector));
 if(!confirm('Undo (permanently remove) the saved card type\n'+[...gone].join('\n').slice(0,300)+'\n\nfrom the saved data of '+host+'? (Cards that are detected automatically stay.)'))return;
 try{
  const data=await browser.storage.local.get([LEARN_KEY]);const all={...(data[LEARN_KEY]||{})};
  const remaining=(Array.isArray(all[host])?all[host]:[]).filter(x=>!gone.has(x.selector));
  if(remaining.length)all[host]=remaining;else delete all[host];
  await browser.storage.local.set({[LEARN_KEY]:all});
 }catch(e){picker.querySelector('#hibpick-count').textContent='Could not remove the card type: '+String(e.message||e);return;}
 stagedRules=stagedRules.filter(r=>!gone.has(r.selector));pickRemoveRules=[];
 learnedRules=learnedRules.filter(r=>!gone.has(r.selector));
 log('PICKER_RULE_REMOVED',{selectors:[...gone]});
 try{scan();}catch(_){}
 pickerReturnToReview();
 pickerMessage('Card type undone and removed from the saved site data ('+[...gone].join(' , ').slice(0,120)+').');
}
function undoCardType(){
 if(!stagedRules.length)return;
 const r=stagedRules.pop();replaceExisting=true;pickRemoveRules=[];
 log('PICKER_RULE_UNDONE',{selector:r.selector});pickerReturnToReview();
 pickerMessage('Undone: the last card type ('+String(r.selector).slice(0,120)+'). Press Finish & Save Site to keep the change.');
}
function addCardType(){
 if(pickMode!=='review')return;
 pickSavedReadOnly=false;
 suggestNextType();
}

function pickerReturnToReview(){
 pickSimilar=null;try{hibSimClear();}catch(_){}pickRemoveRules=[];pickMode='review';
 pickStage=0;
 pickSavedReadOnly=true;
 pickTarget=null;
 pickThumbElement=null;
 pickThumbSelector=null;
 pickCandidate=null;
 pickerHoverTarget=null;
 suggestedCandidate=null;
 pickLevel=0;
 pickOutline.style.display='none';
 if(pickerShield)pickerShield.style.pointerEvents='none';
 picker.querySelector('#hibpick-level').textContent=
  'Automatic card review';
 pickerButtons();
 previewPicker();
 pickerMessage(
  'Detected cards are previewed automatically. '+
  'Use Find / Add Card Type to add a missing layout.'
 );
}
 function saveCard(){if(pickMode!=='card'||!pickTarget||!pickThumbSelector)return;const full=pickerAncestors()[pickLevel];if(!full?.contains(pickThumbElement))return;
  if(pickerMultiCard(full)){picker.querySelector('#hibpick-count').textContent='Refusing multi-video carousel/grid selection. Select one individual card.';return;}
  const rule={selector:pickCandidate,thumbnailSelector:pickThumbSelector,type:'Learned cards',created:new Date().toISOString()};
  const matched=pairsFor(rule);if(!matched.cards.length||!matched.thumbs.length){picker.querySelector('#hibpick-count').textContent='No matching thumbnail/full card pairs found. Adjust the selection.';return;}
  // Same DOM element for both selectors is explicitly valid (two selectors on one card element).
  stagedRules=stagedRules.filter(r=>r.selector!==rule.selector);stagedRules.push(rule);
  pickerRememberedCardLevel=pickLevel;   // RC425: the next card type starts on the layer that was just saved (not only after Up/Down)
  log('PICKER_RULE_STAGED',{selector:rule.selector,thumbnailSelector:rule.thumbnailSelector,cards:matched.cards.length});pickerReturnToReview();
 }
 async function saveSite(){const dedupeChoice=!!picker.querySelector('#hibpick-dedupe')?.checked;const dedupeChanged=dedupeChoice!==pickerDedupeOriginal;const videoChoice=!!picker.querySelector('#hibpick-video-block')?.checked;const videoChanged=videoChoice!==pickerVideoOriginal;if(!stagedRules.length&&!replaceExisting&&!dedupeChanged&&!videoChanged){picker.querySelector('#hibpick-count').textContent='No changes to save.';return;}
  if(!stagedRules.length&&replaceExisting&&!confirm('Save zero manual card rules for this site? Automatic detection will remain active.'))return;
  const data=await browser.storage.local.get([LEARN_KEY,DEDUPE_KEY,VIDEO_BLOCK_KEY,'hibRc184IrReminder']);const all={...(data[LEARN_KEY]||{})};
  all[host]=replaceExisting?stagedRules:[...((Array.isArray(all[host])?all[host]:[]).filter(x=>!stagedRules.some(y=>x.selector===y.selector))),...stagedRules];const reminders={...(data.hibRc184IrReminder||{})};const first=!reminders[host];reminders[host]=true;
  const siteSettings={...(data[DEDUPE_KEY]||{}),[host]:dedupeChoice};const videoSettings={...(data[VIDEO_BLOCK_KEY]||{}),[host]:videoChoice};await browser.storage.local.set({[LEARN_KEY]:all,[DEDUPE_KEY]:siteSettings,[VIDEO_BLOCK_KEY]:videoSettings,hibRc184IrReminder:reminders});siteDedupe=dedupeChoice;siteVideoBlock=videoChoice;log('PICKER_SITE_SAVED',{host,types:stagedRules.length,blockDuplicates:dedupeChoice,blockGalleryVideo:videoChoice});await loadLearned();pickerClose();
  if(first)alert('Imagus Reborn may conflict with HIB on this website. Click the Imagus Reborn toolbar icon once to disable it for this site. HIB handles previews and videos here.');
 }
 let lastSiteReset=null;
 async function clearSiteSettings(){
  log('SITE_CARD_CLEAR_CLICK_RECEIVED',{host});
  const approved=await new Promise(resolve=>{
   if(!picker?.isConnected){resolve(false);return;}
   /* 3.1.121 (from 3.1.80): the confirm box used to be added at the BOTTOM of a long panel, out of sight, and every extra click on Clear removed it and made a new one. Now: one box, placed at the TOP and scrolled into view; another click just flashes it. */
   const already=picker.querySelector('#hib-reset-confirm');
   if(already){try{already.scrollIntoView({block:'center'});already.style.outline='3px solid #fff';setTimeout(()=>{already.style.outline='';},700);}catch(_){}resolve(false);return;}
   const confirmBox=document.createElement('div');confirmBox.id='hib-reset-confirm';
   Object.assign(confirmBox.style,{display:'block',padding:'10px',margin:'10px 0',background:'#253449',border:'1px solid #f5c66a',borderRadius:'5px'});
   const message=document.createElement('div');
   message.textContent='Clear ALL saved cards and card settings for '+host+'? This includes protected learned/manual rules and post-fix. Fresh automatic detection will run afterward.';
   const yes=document.createElement('button');yes.type='button';yes.textContent='Confirm Clear All';yes.style.cssText='background:#874044;color:white;padding:8px;margin:6px;cursor:pointer';
   const no=document.createElement('button');no.type='button';no.textContent='Cancel Reset';no.style.cssText='background:#34455d;color:white;padding:8px;margin:6px;cursor:pointer';
   const finish=value=>{confirmBox.remove();resolve(value);};
   yes.addEventListener('click',e=>{e.stopPropagation();finish(true)});
   no.addEventListener('click',e=>{e.stopPropagation();finish(false)});
   confirmBox.append(message,yes,no);picker.insertBefore(confirmBox,picker.firstChild);try{picker.scrollTop=0;confirmBox.scrollIntoView({block:'center'});}catch(_){}
   pickerMessage('RESET REQUESTED — choose Confirm Clear All or Cancel Reset.');
  });
  if(!approved){log('SITE_CARD_RESET_CANCELLED',{host});return;}
  log('SITE_CARD_RESET_CONFIRMED',{host});
  const button=picker?.querySelector('[data-act="reset"]');if(button){button.disabled=true;button.textContent='Clearing…';button.style.backgroundColor='#172435';}
  try{
   const keys=[LEARN_KEY,DEDUPE_KEY,VIDEO_BLOCK_KEY,POST_LAYOUT_KEY,'hibRc184IrReminder'];
   const before=await browser.storage.local.get(keys),patch={};
   for(const key of keys){const entry={...(before[key]||{})};delete entry[host];delete entry['www.'+host];
    if(key===POST_LAYOUT_KEY)entry[host]='automatic';
    patch[key]=entry;
   }
   await browser.storage.local.set(patch);
   // Verify persistence: a successful promise alone does not prove the per-site state is clean.
   const after=await browser.storage.local.get(keys);
   const leftovers=keys.filter(key=>key!==POST_LAYOUT_KEY&&(
    Object.prototype.hasOwnProperty.call(after[key]||{},host)||
    Object.prototype.hasOwnProperty.call(after[key]||{},'www.'+host)));
   if(after[POST_LAYOUT_KEY]?.[host]!=='automatic'||leftovers.length)throw Error('Stored settings verification failed: '+leftovers.join(', '));
   // Apply to this tab AND await it, rather than assuming storage events ran already.
   await Promise.all([loadLearned(),loadPostFix()]);
   if(learnedRules.length!==0||siteDedupe!==null||siteVideoBlock!==false||postFix!==false)
    throw Error('Active detector still has rules/settings after reload');
   const oldInventoryCount=inventory.length;stagedRules=[];replaceExisting=false;clearHover();restoreHiddenDuplicates();inventory=[];previousCardKeys=null;lastInventorySignature='';pickerClose();scan();
   lastSiteReset={status:'PASS',host,at:new Date().toISOString(),previousInventoryCount:oldInventoryCount,rebuiltAutomaticCount:inventory.length,rules:learnedRules.length,postFix,siteDedupe,siteVideoBlock};
   log('SITE_CARD_SETTINGS_RESET_VERIFIED',lastSiteReset);
   alert('HIB site reset VERIFIED for '+host+'.\nSaved card rules cleared: YES\nPrevious detected inventory: '+oldInventoryCount+'\nFresh automatic inventory: '+inventory.length+'\nPost-fix: OFF (Automatic)\nGallery video block: OFF');
  }catch(err){
   lastSiteReset={status:'FAIL',host,at:new Date().toISOString(),error:String(err)};
   log('SITE_CARD_SETTINGS_RESET_FAILED',lastSiteReset);
   if(picker)pickerMessage('RESET NOT VERIFIED: '+String(err));
   alert('HIB reset FAILED verification for '+host+': '+String(err));
  }finally{if(button?.isConnected){button.disabled=false;button.textContent='Clear Site Settings';button.style.backgroundColor='#34455d';}}
 }

 function pickerLoadSaved(){stagedRules=learnedRules.map(r=>({...r}));if(!stagedRules.length)return false;
  pickMode='review';pickStage=3;pickSavedReadOnly=true;pickerMessage('Existing card settings loaded ('+stagedRules.length+' type(s)). Click Preview to inspect them, Find / Add Card Type to teach a missing layout, or Clear Site Settings to replace all rules.');
  picker.querySelector('#hibpick-level').textContent='Saved site configuration';picker.querySelector('#hibpick-count').textContent='Preview is read-only. Existing rules remain unchanged.';pickerButtons();return true;
 }
 function startPicker(){if(picker)return {ok:true};try{hibReviewGuardInstall();}catch(_){}try{window.__HIB_TIMER_FREEZE__&&window.__HIB_TIMER_FREEZE__.set(true,true);}catch(_){}overlayLayer.style.zIndex='2147483646';inspectMode=false;clearHover();picker=document.createElement('div');picker.id='hib-rc184-picker';
  Object.assign(picker.style,{all:'initial',display:'block',position:'fixed',right:'15px',bottom:'15px',width:'min(390px, calc(100vw - 30px))',maxHeight:'calc(100dvh - 30px)',overflowY:'auto',overflowX:'hidden',overscrollBehavior:'contain',boxSizing:'border-box',padding:'12px',background:'#152333',color:'#fff',border:'1px solid #46dbfe',borderRadius:'8px',zIndex:'2147483647',font:'13px/1.45 system-ui,sans-serif',boxShadow:'0 3px 25px #0009'});
  picker.innerHTML='<b>HIB RC237 — Site Card Settings</b><p id="hibpick-instructions">Click a thumbnail image to begin. Existing site rules load automatically.</p><div id="hibpick-level">Stage 1 / 2 — Thumbnail</div><code id="hibpick-selector" style="display:block;white-space:normal;word-break:break-all;margin:8px 0"></code><div id="hibpick-count"></div><label style="display:block;margin:8px 0"><input type="checkbox" id="hibpick-dedupe"> Block duplicate video links automatically (match by title, site-wide)</label><label style="display:block;margin:8px 0"><input type="checkbox" id="hibpick-video-block"> Block real video playback inside gallery thumbnails (site-wide)</label><button data-act="up">Up</button> <button data-act="down">Down</button> <button data-act="back">Back</button> <button data-act="next">Next</button> <button data-act="preview">Preview Detected Cards</button> <button data-act="add-type">Find / Add Card Type</button> <button data-act="save-card">Save Card</button> <button data-act="skip">Skip This Type</button> <button data-act="finish">Finish &amp; Save Site</button> <button data-act="cancel">Cancel</button> <button data-act="select-similar" style="display:none">Duplicate to similar cards</button><button data-act="remove-type" style="display:none">Undo card type</button><button data-act="reset">Clear Site Settings</button>';
   /* 3.1.131 (from RC547 / 3.1.47): draggable Site Card Settings title bar. */
   {
    const title=picker.querySelector('b');
    if(!title)throw Error('3.1.131 (from RC547 / 3.1.47): title missing');

    title.style.setProperty('cursor','move','important');
    title.style.setProperty('user-select','none','important');
    title.style.setProperty('touch-action','none','important');
    title.title='Drag to move Site Card Settings';

    let dragging=null;
    const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));

    title.addEventListener('pointerdown',e=>{
     if(e.button!==0)return;

     const r=picker.getBoundingClientRect();

     dragging={
      id:e.pointerId,
      dx:e.clientX-r.left,
      dy:e.clientY-r.top
     };

     picker.style.setProperty('right','auto','important');
     picker.style.setProperty('bottom','auto','important');
     picker.style.setProperty('left',r.left+'px','important');
     picker.style.setProperty('top',r.top+'px','important');

     try{title.setPointerCapture(e.pointerId);}catch(_){}
     e.preventDefault();
    });

    title.addEventListener('pointermove',e=>{
     if(!dragging||e.pointerId!==dragging.id||
        !picker.isConnected)return;

     const x=clamp(
      e.clientX-dragging.dx,
      0,Math.max(0,innerWidth-picker.offsetWidth)
     );

     const y=clamp(
      e.clientY-dragging.dy,
      0,Math.max(0,innerHeight-picker.offsetHeight)
     );

     picker.style.setProperty('left',x+'px','important');
     picker.style.setProperty('top',y+'px','important');
    });

    const finish=e=>{
     if(dragging&&e.pointerId===dragging.id)
      dragging=null;
    };

    title.addEventListener('pointerup',finish);
    title.addEventListener('pointercancel',finish);
    title.addEventListener('lostpointercapture',finish);

    window.addEventListener('resize',()=>{
     if(!picker?.isConnected||!picker.style.left)return;
     const r=picker.getBoundingClientRect();

     picker.style.setProperty(
      'left',
      clamp(r.left,0,Math.max(0,innerWidth-r.width))+'px',
      'important'
     );
     picker.style.setProperty(
      'top',
      clamp(r.top,0,Math.max(0,innerHeight-r.height))+'px',
      'important'
     );
    });
   }
  // RC229: The host site's CSS must never reposition or overlap picker children.
  // Use a scoped stylesheet instead of trusting host b/p/label/button typography.
  const pickerCss=document.createElement('style');pickerCss.textContent=`
  #hib-rc184-picker, #hib-rc184-picker * {box-sizing:border-box !important;}
  #hib-rc184-picker > b {display:block !important;position:static !important;font:bold 15px/1.4 system-ui,sans-serif !important;margin:0 0 9px !important;white-space:normal !important;}
  #hib-rc184-picker > p,#hib-rc184-picker > div,#hib-rc184-picker > code,#hib-rc184-picker > label {display:block !important;position:static !important;float:none !important;clear:both !important;width:auto !important;height:auto !important;max-width:100% !important;}
  #hib-rc184-picker > p {font:13px/1.45 system-ui,sans-serif !important;margin:0 0 9px !important;padding:0 !important;color:#fff !important;}
  #hib-rc184-picker > div {font:13px/1.45 system-ui,sans-serif !important;margin:5px 0 !important;padding:0 !important;color:#fff !important;}
  #hib-rc184-picker > code {font:12px/1.4 monospace !important;overflow-wrap:anywhere !important;margin:6px 0 !important;color:#c8ecff !important;}
  #hib-rc184-picker > label {font:13px/1.45 system-ui,sans-serif !important;margin:8px 0 !important;padding:0 !important;color:#fff !important;}
  #hib-rc184-picker > button {position:static !important;float:none !important;display:inline-block;vertical-align:middle !important;width:auto !important;height:auto !important;max-width:100% !important;min-height:29px !important;line-height:1.4 !important;}
  `;picker.appendChild(pickerCss);
  // Keep selection navigation anchored to the user's chosen location in the panel.
  // Do not permit focusing a navigation button to scroll it back into view.
  // RC230: Never preventDefault on button pointerdown: it can suppress click activation.

  for(const btn of picker.querySelectorAll('button'))Object.assign(btn.style,{background:'#34455d',color:'#fff',border:'1px solid #8aa9c8',padding:'6px 9px',margin:'3px',borderRadius:'4px',cursor:'pointer',font:'bold 13px system-ui,sans-serif',transition:'background-color 80ms ease'});
  // RC228: Visible press acknowledgment; the visual state is not tied to storage success.
  // Pointer cancellation must never leave a button dark or interfere with clicks.
  function pressFeedback(e){const btn=e.target instanceof Element?e.target.closest('button[data-act]'):null;
   if(!btn||!picker?.contains(btn))return;
   if(e.type==='pointerdown'||e.type==='keydown'){
    if(e.type==='keydown'&&!['Enter',' '].includes(e.key))return;
    btn.style.backgroundColor='#172435';btn.dataset.hibPressed='1';
   }else if(btn.dataset.hibPressed){btn.style.backgroundColor='#34455d';delete btn.dataset.hibPressed;}
  }
  for(const ev of ['pointerdown','pointerup','pointercancel','pointerleave','keydown','keyup'])picker.addEventListener(ev,pressFeedback);

   /* Manual thumbnail Up/Down navigates physical DOM elements. */
   picker.addEventListener('click',e=>{
    const btn=e.target instanceof Element?
     e.target.closest('button[data-act]'):null;

    if(!btn||!picker.contains(btn)||
       pickMode!=='thumbnail'||!pickThumbElement)return;

    const action=btn.dataset.act;
    if(action!=='up'&&action!=='down')return;

    e.preventDefault();
    e.stopImmediatePropagation();

    if(btn.disabled)return;

    pickThumbStep=Math.max(0,Math.min(
     Math.max(0,pickThumbLevels.length-1),
     pickThumbStep+(action==='up'?1:-1)
    ));

    pickUpdate();
    pickerButtons();
    previewPicker();
   },true);

  picker.addEventListener('click',e=>{
   const btn=e.target instanceof Element?e.target.closest('button[data-act]'):null;
   if(btn&&picker.contains(btn)){btn.style.backgroundColor='#172435';
    setTimeout(()=>{if(btn.isConnected&&!btn.disabled){btn.style.backgroundColor='#34455d';delete btn.dataset.hibPressed;}},140);}
  },true);
  picker.addEventListener('click',e=>{const target=e.target instanceof Element?e.target.closest('button[data-act]'):null;const a=target?.dataset?.act;if(!a||!picker.contains(target))return;e.stopPropagation();const preservedScroll=picker.scrollTop;const preservePosition=['up','down','next','back','preview','add-type','remove-type','undo-type','select-similar'].includes(a);try{if(a==='cancel'){if(pickMode==='review')pickerClose();else pickerReturnToReview();}else if(a==='next')nextPicker();else if(a==='select-similar')selectSimilar();else if(a==='remove-type')removeCardType();else if(a==='undo-type')undoCardType();else if(a==='back'&&pickMode==='thumbnail'){pickerReturnToReview();}else if(a==='back'&&pickMode==='card'){pickMode='thumbnail';pickStage=1;pickOutline.style.border='2px dashed #ff3030';pickUpdate();pickerButtons();previewPicker();pickerMessage('Thumbnail stage restored. Press Next when ready.');}
   else if(a==='up'&&(pickMode==='card'||(pickMode==='thumbnail'&&pickThumbElement))){pickLevel=Math.min(pickLevel+1,pickerMaxLevel());if(!pickerMultiCard(pickerAncestors()[pickLevel]))pickerRememberedCardLevel=pickLevel;pickerHidePreview();pickUpdate();previewPicker();}
   else if(a==='down'&&(pickMode==='card'||(pickMode==='thumbnail'&&pickThumbElement))){pickLevel=Math.max(0,pickLevel-1);pickerRememberedCardLevel=pickLevel;pickerHidePreview();pickUpdate();previewPicker();}
   else if(a==='preview')previewPicker();else if(a==='add-type'&&pickMode==='review')addCardType();else if(a==='save-card')saveCard();else if(a==='skip'){if(suggestedCandidate)skippedCandidates.add(suggestedCandidate);suggestNextType();}
   else if(a==='finish')saveSite().catch(x=>picker.querySelector('#hibpick-count').textContent='Save failed: '+String(x));
   else if(a==='reset')clearSiteSettings().catch(x=>picker.querySelector('#hibpick-count').textContent='Reset failed: '+String(x));}finally{if(preservePosition&&picker?.isConnected){picker.scrollTop=preservedScroll;requestAnimationFrame(()=>{if(picker?.isConnected)picker.scrollTop=preservedScroll;});}}});
  const videoToggle=picker.querySelector('#hibpick-video-block');pickerVideoOriginal=siteVideoBlock;videoToggle.checked=pickerVideoOriginal;videoToggle.addEventListener('change',()=>{pickerMessage('Gallery video blocking is site-wide; click Finish & Save Site. No manual card selection needed.');pickerButtons();});const toggle=picker.querySelector('#hibpick-dedupe');pickerDedupeOriginal=siteDedupe===null?learnedRules.some(r=>r.blockDuplicates===true):siteDedupe;toggle.checked=pickerDedupeOriginal;toggle.addEventListener('change',()=>{pickerMessage('Duplicate blocking is a site-wide setting. Click Finish & Save Site; no manual card selection is required.');pickerButtons();});
  pickerShield=document.createElement('div');pickerShield.id='hib-rc184-shield';Object.assign(pickerShield.style,{position:'fixed',inset:'0',zIndex:'2147483646',background:'transparent',cursor:'crosshair',touchAction:'none',pointerEvents:'auto'});
  for(const type of ['pointerdown','pointerup','mousedown','mouseup','click','auxclick','dblclick','contextmenu','touchstart','touchend'])pickerShield.addEventListener(type,e=>{if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();e.stopPropagation();if(type==='click'&&(!('button'in e)||e.button===0)){const el=pickerUnderlying(e.clientX,e.clientY)||pickerHoverTarget;if(el)chooseElement(el);else picker.querySelector('#hibpick-count').textContent='No webpage element at that point';}},{capture:true,passive:false});
  pickerShield.addEventListener('pointermove',pickerTrack,{passive:true});pickerShield.addEventListener('pointerover',pickerTrack,{passive:true});
  document.documentElement.appendChild(pickerShield);document.documentElement.appendChild(picker);overlayLayer.appendChild(pickOutline);
  pickerLoadSaved();pickerReturnToReview();return {ok:true};
 }
 // ================== CARD PICKER END — RC186 ====================
   /* ===== END 1B — CARD PICKER / USER CARD RULES ===== */
  /* ===== START 1C — SITE RULES / STORAGE HANDOFF ===== */
async function loadLearned(){try{const v=await browser.storage.local.get([LEARN_KEY,DEDUPE_KEY,VIDEO_BLOCK_KEY]);siteVideoBlock=v[VIDEO_BLOCK_KEY]?.[host]===true;learnedRules=Array.isArray(v[LEARN_KEY]?.[host])?v[LEARN_KEY][host]:[];siteDedupe=typeof v[DEDUPE_KEY]?.[host]==='boolean'?v[DEDUPE_KEY][host]:null;scan();}catch(e){log('LEARNED_LOAD_ERROR',String(e));}}
 async function loadPostFix(){try{const value=await browser.storage.local.get(POST_LAYOUT_KEY);const stored=value[POST_LAYOUT_KEY]||{};const configured=Object.prototype.hasOwnProperty.call(stored,host);postFix=configured?stored[host]==='post-fix':document.querySelectorAll('[id^="post-"],.post').length>=6;scan();log('CARD_LAYOUT',{layout:postFix?'post-fix':'automatic',host,configured});}catch(e){log('LAYOUT_ERROR',String(e));}}
 /* ========================================================================
 * RC239.1 CRITICAL SAFETY FIX — CROSS-SITE POINTER EVENT ISOLATION.
 * DO NOT REMOVE OR WEAKEN THE enabled GATE.
 * RC239 called releaseDecorativeOverlays() on every website. That function
 * forcibly applies pointer-events:none !important to matching page nodes;
 * on unrelated sites (including chatgpt.com), those nodes can be essential
 * interactive menu backdrops. This gate MUST precede the DOM mutation.
 * The registration/activation state is authoritative; merely loading a
 * content script does NOT authorize page input/style modifications.
 * Protected CPCR card classification/deduplication is unchanged.
 * ======================================================================== */
   /* ===== END 1C — SITE RULES / STORAGE HANDOFF ===== */
  /* ===== START 1D — DOM UPDATES / ACTIVATION / INVENTORY ===== */
function scheduleScan(){if(!enabled)return;if(refreshTimer)return;refreshTimer=setTimeout(()=>{refreshTimer=null;if(!enabled)return;scan();releaseDecorativeOverlays();},350);}
 async function refreshGate(){try{const value=await browser.runtime.sendMessage({type:'hib-rc153-read-activation',host});const next=!!(value.effectiveVideoEnabled||value.imageEnabled);   /* HIB395_IMAGE_MODE_CARDS: the card finder also serves the image viewer */
  if(next!==enabled){enabled=next;clearHover();log('SCANNER_ACTIVATION',{enabled,source:value.activationSource});}
  gate=value;if(enabled)scheduleScan();else{clearTimeout(refreshTimer);refreshTimer=null;inventory=[];lastInventorySignature='';syncFrameCaptures();}
 }catch(e){log('ACTIVATION_ERROR',String(e));}}
 function captureInfo(){const root=document.documentElement;const h=Math.max(root.scrollHeight,document.body?.scrollHeight||0),w=Math.max(root.scrollWidth,document.body?.scrollWidth||0);
  const groups=new Map();for(const r of inventory){const section=sectionOf(r.el);groups.set(section,(groups.get(section)||0)+1);}
  return {imageQualityTraces:[...(window.__HIB_IMAGE_QUALITY_TRACES__||[])],document:{width:w,height:h,viewportWidth:innerWidth,viewportHeight:innerHeight,scrollX,scrollY,devicePixelRatio:devicePixelRatio||1},sections:[...groups].map(([name,count])=>({name,count})),changes:changeHistory,
   cards:inventory.map((r,i)=>{const b=r.el.getBoundingClientRect();return {index:i+1,type:r.type,title:r.title,url:r.url,section:sectionOf(r.el),domId:domId(r.el),rect:{x:Math.round(b.left+scrollX),y:Math.round(b.top+scrollY),width:Math.round(b.width),height:Math.round(b.height)},...(r.manual?{html:manualDebugHTML(r.el)}:{})};})};}
function snapshot(){const counts={};for(const fam of families)counts[fam.type]=inventory.filter(r=>r.type===fam.type).length;if(postFix)counts['Post cards (other)']=inventory.filter(r=>r.type==='Post cards (other)').length;counts['Learned cards']=inventory.filter(r=>r.type==='Learned cards').length;counts['Auto detected']=inventory.filter(r=>!r.manual).length;counts['Manual detected']=inventory.filter(r=>!!r.manual).length;counts['Total unique cards']=inventory.length;
  return {imageQualityTraces:[...(window.__HIB_IMAGE_QUALITY_TRACES__||[])],alive:true,version:'RC227',lastSiteReset,host,postFix,postCandidates:document.querySelectorAll('[id^="post-"],.post').length,url:location.href,enabled,gate,counts,total:inventory.length,hovered:hovered?{type:hovered.type,url:hovered.url,title:hovered.title,...(hovered.manual?{html:manualDebugHTML(hovered.el)}:{})}:null,lastSelected,serial,events:[...events],cards:inventory.map(r=>({type:r.type,url:r.url,title:r.title,visible:r.visible,...(r.manual?{html:manualDebugHTML(r.el)}:{})}))};}
 browser.runtime.onMessage.addListener(msg=>{
  if(msg?.type==='hib-rc186-start-picker')return Promise.resolve(startPicker());
  if(msg?.type==='hib-rc186-cancel-picker'){pickerClose();return Promise.resolve({ok:true});}
  if(msg?.type==='hib-rc155-card-snapshot'){scan();return Promise.resolve(snapshot());}
  if(msg?.type==='hib-rc160-capture-info'){scan();return Promise.resolve(captureInfo());}
  if(msg?.type==='hib-rc160-scroll-tile'){window.scrollTo({left:0,top:Math.max(0,Number(msg.y)||0),behavior:'instant'});return Promise.resolve({x:scrollX,y:scrollY,viewportHeight:innerHeight});}
  if(msg?.type==='hib-rc160-restore-scroll'){window.scrollTo({left:Number(msg.x)||0,top:Number(msg.y)||0,behavior:'instant'});return Promise.resolve({ok:true});}
  if(msg?.type==='hib-rc156-inspect-mode'){inspectMode=!!msg.enabled;clearHover();log('INSPECT_MODE',{enabled:inspectMode});return Promise.resolve({ok:true,inspectMode});}
  if(msg?.type==='hib-rc155-clear-card-events'){events=[];serial++;return Promise.resolve({ok:true});}
 });
 // RC202 — Site-wide suppression of genuine video playback in gallery-card thumbnails.
 // Real playback surfaces and HIB's separate player are never paused by this code.
   /* ===== END 1D — DOM UPDATES / ACTIVATION / INVENTORY ===== */
  /* ===== START 1E — VIDEO CARD CLASSIFICATION / OVERLAY GUARDS ===== */
function galleryVideoCard(video){
  if(!enabled||!siteVideoBlock||picker||!(video instanceof HTMLVideoElement))return null;
  const card=relevant(video);if(!card?.el?.contains(video)||!/^https?:/.test(card.url||''))return null;
  if(video.controls||video.closest('[controls],.jwplayer,.flowplayer,.freedomplayer,.fp-player,.plyr,.video-js,.dplayer,.art-video-player,.xgplayer,[data-player-id]'))return null;
  const r=video.getBoundingClientRect(),cr=card.el.getBoundingClientRect();
  if(r.width<45||r.height<35||!cr.width||!cr.height)return null;
  const vw=innerWidth||document.documentElement.clientWidth,vh=innerHeight||document.documentElement.clientHeight;
  if(r.width>vw*.72&&r.height>vh*.40)return null;
  // Reject media elements that clearly live in a player rather than a gallery tile.
  if(video.closest('.video-player,.responsive-player,[id*="video-player"],.player-container,.player-wrapper'))return null;
  if(card.el.querySelectorAll('video').length>2)return null;
  const target=card.el.querySelector('a[href]');
  if(!target||!/^https?:/.test(target.href)||target.href===location.href)return null;
  return card;
 }
 let lastSuppressed=null;
 function suppressGalleryVideo(video){
  const card=galleryVideoCard(video);if(!card)return false;
  if(!video.paused){video.pause();if(lastSuppressed!==video){lastSuppressed=video;log('GALLERY_VIDEO_PAUSED',{url:card.url,title:card.title});}}
  return true;
 }
 // The capture-phase play event catches autoplay, including restarts by hover scripts.
 document.addEventListener('play',e=>{if(e.target instanceof HTMLVideoElement)suppressGalleryVideo(e.target);},true);
 document.addEventListener('pointerover',e=>{const video=e.target?.closest?.('video');if(video)suppressGalleryVideo(video);},true);
 // Some players restart without new pointer events; only revisit eligible videos.
 setInterval(()=>{if(!enabled||!siteVideoBlock||document.hidden||picker)return;
  for(const video of document.querySelectorAll('video:not([controls])'))if(!video.paused)suppressGalleryVideo(video);
 },500);
/* HIB395_POPUP_PAUSES_HOVER: no hover action while HIB's toolbar panel is open over this tab (10 min safety limit) */
if(!window.__hibPopupListen){window.__hibPopupListen=true;window.__hibPopupOpenUntil=0;browser.runtime.onMessage.addListener(m=>{if(m&&m.type==='hib-popup-state')window.__hibPopupOpenUntil=m.open?Date.now()+600000:0;});}
 const onMoveUnlessPopup=e=>{if(Date.now()<window.__hibPopupOpenUntil)return;onMove(e);};
 document.addEventListener('pointerover',onMoveUnlessPopup,true);
 document.addEventListener('pointermove',onMoveUnlessPopup,true);
 document.addEventListener('click',onClick,true);
 // STAGE 1 / CARD DETECTION — FINAL VERIFIED MODULE INTERFACE.
 // Read-only access for subsequent stages; no image/network/popup logic here.
 // The card detector owns selection, layout learning, duplicates, and boundaries.
 const freshUrl=row=>{if(!row||!row.dyn||!row.el||!row.el.isConnected)return row&&row.url;try{return urlOf(row.el)||row.el.closest('a[href]')?.href||dataUrlOf(row.el)||row.url;}catch(_){return row.url;}};
 const freshTitle=row=>{if(!row||!row.dyn||!row.el||!row.el.isConnected)return row&&row.title;try{return cardTitle(row.el)||row.title;}catch(_){return row.title;}};
 window.__HIB_CARD_STAGE_1__ = Object.freeze({
  /* 3.1.135: a saved card type (e.g. a spotlight carousel) shows a different video every few seconds: its address and title are read again each time the card is used */
  cardAtPoint(x,y){if(!enabled||picker)return null;const row=cardAtPoint(x,y);return row?{element:row.el,url:freshUrl(row),title:freshTitle(row),type:row.type}:null;},
  cardFromElement(el){if(!enabled||picker)return null;const row=relevant(el);return row?{element:row.el,url:freshUrl(row),title:freshTitle(row),type:row.type}:null;},
  visibleCards(){if(!enabled||picker)return [];const out=[];for(const r of inventory){if(!r.el||!r.el.isConnected)continue;const b=r.el.getBoundingClientRect();if(b.width<40||b.height<40||b.bottom<0||b.top>innerHeight||b.right<0||b.left>innerWidth)continue;out.push({element:r.el,url:r.url,title:r.title,type:r.type});if(out.length>=400)break;}return out;},   // RC453: every card in the viewport (any thumbnail kind), for the passive mark pass
  galleryBlocked(){return siteVideoBlock===true;}   // RC432: the site's "Block real video playback inside gallery thumbnails" choice (read by preview_freeze.js)
 });
 // END STAGE 1 / CARD DETECTION — functionality frozen at RC171.
 // Root overlay shares the same viewport coordinate space as the proven console test.
 document.documentElement.appendChild(overlayLayer);
 try{new MutationObserver(()=>{if(!overlayLayer.isConnected)ensureOverlay();}).observe(document.documentElement,{childList:true});}catch(_){}   // RC434
 window.addEventListener('scroll',repositionAllOutlines,true);window.addEventListener('resize',repositionAllOutlines);
 // Decorative overlay pass-through is conservative: only pointer-blocking
 // elements with no interactive children and no image/video are eligible.
 // Do not make site overlays visually invisible; protect title/buttons.
 function releaseDecorativeOverlays(){for(const el of document.querySelectorAll('[class*="overlay"],[class*="cover"],[class*="mask"]')){
  if(el.closest('#hib-rc163-overlay-layer,#hib-rc157-hover-outline')||el.matches('a,button,input')||el.querySelector('a[href],button,input,video,iframe'))continue;
  const r=el.getBoundingClientRect();if(r.width<80||r.height<60)continue;
  const b=el.parentElement?.getBoundingClientRect();if(!b||r.width<b.width*.8||r.height<b.height*.7)continue;
  // Pass through pointer input to the card behind this decorative layer.
  if(el.dataset.hibRc157PassThrough==='1')continue;
  el.dataset.hibRc157PassThrough='1';el.style.setProperty('pointer-events','none','important');
 }}
 // RC239.1 SAFETY: no unconditional overlay mutation during startup.
 // Only scheduleScan() may run releaseDecorativeOverlays(), after activation.

 observer = new MutationObserver(() => {
    if (document.getElementById('hib-v285-native-gallery'))
      clearHover();
    scheduleScan();
  });
  observer.observe(document.documentElement,
    {subtree:true, childList:true});
 browser.storage.onChanged.addListener((change,area)=>{if(area==='local'){if(POST_LAYOUT_KEY in change)loadPostFix();if(LEARN_KEY in change||DEDUPE_KEY in change||VIDEO_BLOCK_KEY in change)loadLearned();if(['enabledSites','siteMediaModes','hibRc139ScanVideoHosts'].some(k=>k in change))refreshGate();}});
 window.addEventListener('pagehide',clearHover);loadPostFix();loadLearned();refreshGate();if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',scheduleScan,{once:true});
})();

/* ===== END 1E — VIDEO CARD CLASSIFICATION / OVERLAY GUARDS ===== */
/* ===== END SECTION 1 — CARD DETECTOR AND CPCR ===== */
