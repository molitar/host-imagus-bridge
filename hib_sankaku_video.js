/* HIB 3.1.356: Sankaku video cards. The hidden-tab scan (hib-rc259-probe-video) waits ~8-12 s for the post
 * page to expose a video address and, on Sankaku, often gives up with 'unsupported-video' (the "!" mark) because the
 * signed v.sankakucomplex.com link is only handed out by Sankaku's own post API. Ask that API first (same call the
 * image resolver already makes, with the page's own accessToken when there is one). Success hands the card a verified
 * file at once through the existing __hibExternalSource hook; ANY failure returns null so the old scan runs unchanged. */
(()=>{
 if(window.__HIB_SANKAKU_VIDEO__)return;
 const host=location.hostname.toLowerCase();
 if(!/(^|\.)(?:sankakucomplex\.com|sankaku\.app|idolcomplex\.com)$/.test(host))return;
 window.__HIB_SANKAKU_VIDEO__=true;
 const TAG='[HIB 3.1.356 SANKAKU VIDEO]';
 const cache=new Map();   // post id -> {at,pick}
 const TTL=2*60*1000;
 const idOf=dest=>{try{const u=new URL(dest,location.href);if(!/(^|\.)(?:sankakucomplex\.com|sankaku\.app|idolcomplex\.com)$/i.test(u.hostname))return null;const m=/\/posts\/([A-Za-z0-9_-]+)\/?$/.exec(u.pathname);return m?{id:m[1],idol:/idolcomplex/i.test(u.hostname)}:null;}catch(_){return null;}};
 const isVideo=(url,type)=>/^video\//i.test(type||'')||/\.(?:mp4|webm|m4v|mov)(?:[?#]|$)/i.test(String(url).split('?')[0]+(String(url).includes('?')?'?':''));
 async function resolve(dest){
  const p=idOf(dest);if(!p)return null;
  const hit=cache.get(p.id);if(hit&&Date.now()-hit.at<TTL)return hit.pick;
  const headers={};
  const tok=(document.cookie.match(/accessToken=([^;]+)/)||[])[1];
  if(tok)headers.Authorization='Bearer '+tok;
  let json=null;
  try{
   const ctl=new AbortController();const t=setTimeout(()=>ctl.abort(),6000);
   const r=await fetch('https://'+(p.idol?'i.':'')+'sankakuapi.com/posts/'+p.id+'/',{headers,credentials:'omit',signal:ctl.signal});
   clearTimeout(t);
   if(!r.ok){console.info(TAG,{status:'API_HTTP',http:r.status,id:p.id,hasToken:!!tok});cache.set(p.id,{at:Date.now(),pick:null});return null;}
   json=await r.json();
  }catch(e){console.info(TAG,{status:'API_ERROR',error:String(e).slice(0,100)});return null;}
  let pick=null;
  /* 3.1.358: a pending post CAN be played by its owner on the site, so it is not marked unavailable; its status is only logged. */
  const st=String(json&&json.status||'').toLowerCase();
  const fields=[json&&json.file_url,json&&json.sample_url];
  for(const u of fields){
   if(typeof u==='string'&&/^https:\/\//i.test(u)&&isVideo(u,json&&json.file_type)){pick={url:u,format:undefined,referrer:location.origin+'/'};break;}
  }
  console.info(TAG,{status:pick?'VIDEO_SOURCE':'NO_VIDEO_IN_API',id:p.id,postStatus:st,file_type:json&&json.file_type,file_url:String(json&&json.file_url||'').slice(0,150),sample_url:String(json&&json.sample_url||'').slice(0,150),url:pick&&pick.url.slice(0,140)});
  /* Sankaku's file host serves these only with the site as Referer: ask the background to send it for this address (the player page has none). */
  if(pick){try{browser.runtime.sendMessage({type:'hib-rc297-media-hint',url:pick.url,referrer:location.origin+'/',needsReferer:true});}catch(_){}}
  cache.set(p.id,{at:Date.now(),pick});
  return pick;
 }
 const previous=window.__hibExternalSource;
 window.__hibExternalSource=async(el,destination)=>{
  try{const s=await resolve(destination);if(s)return s;}catch(_){}
  return typeof previous==='function'?previous(el,destination):null;
 };
})();
