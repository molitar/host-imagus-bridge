"use strict";
/* RC306: source-tab temporary IndexedDB cache for direct-file pieces and
 * prefetched HLS/DASH segments. Bounded storage, no persistence after tab
 * navigation/reload/close or browser restart. Never caches passwords or pages. */
(() => {
 const DB='hib-rc306-tab-media',STORE='chunks',MAX_TAB=768*1024*1024,MAX_TOTAL=1536*1024*1024,MAX_ENTRY=8*1024*1024;
 const meta=new Map();let total=0,dbp=null,serial=Promise.resolve();
 function open(){if(dbp)return dbp;dbp=new Promise((resolve,reject)=>{const q=indexedDB.open(DB,1);q.onupgradeneeded=()=>{if(!q.result.objectStoreNames.contains(STORE))q.result.createObjectStore(STORE);};q.onsuccess=()=>{q.result.onclose=()=>{dbp=null;};resolve(q.result);};q.onerror=()=>{dbp=null;reject(q.error);};});return dbp;}
 function txn(db,mode,run){return new Promise((resolve,reject)=>{const t=db.transaction(STORE,mode),s=t.objectStore(STORE);let q;try{q=run(s);}catch(e){reject(e);return;}t.oncomplete=()=>resolve(q?.result);t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error);});}
 const startup=(async()=>{const db=await open();await txn(db,'readwrite',s=>s.clear());})().catch(e=>console.warn('[HIB RC306] cache disabled:',String(e)));
 function id(tab,key,part){return JSON.stringify([tab,key,part]);}
 function enqueue(fn){const next=serial.then(fn,fn);serial=next.catch(()=>{});return next;}
 async function forget(idKey){const x=meta.get(idKey);if(!x)return;const db=await open();await txn(db,'readwrite',s=>s.delete(idKey));meta.delete(idKey);total-=x.size;}
 async function dropTab(tab){await startup;return enqueue(async()=>{for(const [k,v] of [...meta])if(v.tab===tab)await forget(k);});}
 async function put(tab,key,part,b){await startup;return enqueue(async()=>{
  if(!(b instanceof ArrayBuffer)||b.byteLength<1||b.byteLength>MAX_ENTRY)return {ok:false,reason:'size'};
  const k=id(tab,key,part),now=Date.now();if(meta.has(k))return {ok:true,cached:true};
  let used=()=>[...meta.values()].reduce((n,x)=>n+(x.tab===tab?x.size:0),0);
  /* HIB395_CACHE_FITS_EPISODE: 192 MB per tab held only part of a 294 MB episode; the oldest pieces (piece 0 = the file's start and index first) were thrown out, so
   * reopening the video started from nothing. Now 768 MB per tab / 1.5 GB in all (still dropped when the tab closes or reloads), and piece 0 of a file goes last. */
  for(const [old,x] of [...meta].sort((a,b)=>((a[1].part===0)-(b[1].part===0))||(a[1].at-b[1].at))){
   if(total+b.byteLength<=MAX_TOTAL&&used()+b.byteLength<=MAX_TAB)break;
   if(x.tab===tab||total+b.byteLength>MAX_TOTAL)await forget(old);
  }
  if(total+b.byteLength>MAX_TOTAL||used()+b.byteLength>MAX_TAB)return {ok:false,reason:'limit'};
  const db=await open();await txn(db,'readwrite',s=>s.put(b,k));meta.set(k,{tab,size:b.byteLength,at:now,part});total+=b.byteLength;return {ok:true};
 });}
 async function get(tab,key,part){await startup;await serial;const k=id(tab,key,part),x=meta.get(k);if(!x)return {ok:false};
  const db=await open();const bytes=await txn(db,'readonly',s=>s.get(k));if(!(bytes instanceof ArrayBuffer))return {ok:false};x.at=Date.now();return {ok:true,bytes};}
 browser.runtime.onMessage.addListener((m,sender)=>{
  if(!m||!/^hib-rc306-cache-(?:get|put)$/.test(m.type))return undefined;
  const tab=sender?.tab?.id,key=m.key,part=m.part;
  if(!Number.isInteger(tab)||typeof key!=='string'||key.length>4096||!(typeof part==='number'&&Number.isInteger(part)&&part>=0&&part<100000))return Promise.resolve({ok:false,reason:'owner'});
  if(m.type==='hib-rc306-cache-put')return put(tab,key,part,m.bytes).catch(e=>({ok:false,reason:String(e)}));
  return get(tab,key,part).catch(e=>({ok:false,reason:String(e)}));
 });
 browser.tabs.onRemoved.addListener(tab=>{void dropTab(tab).catch(()=>{});});
 browser.tabs.onUpdated.addListener((tab,change)=>{if(change.url||change.status==='loading')void dropTab(tab).catch(()=>{});});
})();
