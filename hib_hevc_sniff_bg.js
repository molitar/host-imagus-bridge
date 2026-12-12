"use strict";
/* HIB 3.1.50: "is this media address HEVC?" for the hover check. Firefox cannot open HEVC files on many computers, so the hover check (a hidden <video> that must load the metadata) reports
 * "media unavailable" for them even though the HIB player plays them in software. The content script asks here, only after the native check failed. Only the first / last megabyte of the file is
 * read (HTTP Range), only for https media addresses, and only for a tab whose site is switched on for video in HIB. Nothing is stored. */
(()=>{
 const MEDIA=/\.(?:mp4|m4v|mov|mkv)$/i;
 const find=(bytes,text)=>{const t=[...text].map(c=>c.charCodeAt(0));outer:for(let i=0;i+t.length<=bytes.length;i++){for(let j=0;j<t.length;j++)if(bytes[i+j]!==t[j])continue outer;return true;}return false;};
 async function range(url,spec){
  /* HIB394_SNIFF_FETCH_TIMEOUT: a bare fetch() has no deadline of its own; a CDN that never answers this Range
   * request (seen stalling the whole HEVC software-decode fallback on a hotlink-protected host) used to leave
   * rc355TryHevcFallback() waiting forever with no error and no "Save this video" card ever shown. */
  const ac=new AbortController();const t=setTimeout(()=>ac.abort(),10000);
  let r;try{r=await fetch(url,{headers:{Range:'bytes='+spec},credentials:'omit',cache:'no-store',signal:ac.signal});}
  finally{clearTimeout(t);}
  if(r.status!==206&&r.status!==200)throw Error('HTTP '+r.status);
  const buf=new Uint8Array(await r.arrayBuffer());
  /* 3.1.383: whole file size (Content-Range total, or Content-Length of a full answer) for the bit-rate check */
  let total=0;try{const cr=r.headers.get('Content-Range')||'';const m=cr.match(/\/(\d+)\s*$/);total=m?Number(m[1]):(r.status===200?Number(r.headers.get('Content-Length')||0):0);}catch(_){}
  const out=r.status===200?(spec.startsWith('-')?buf.subarray(Math.max(0,buf.length-1048576)):buf.subarray(0,1048576)):buf;
  out.total=total;return out;
 }
 async function sniff(url){
  const head=await range(url,'0-1048575');
  if(head[0]===0x1A&&head[1]===0x45&&head[2]===0xDF&&head[3]===0xA3)return find(head,'V_MPEGH/ISO/HEVC');
  if(find(head.subarray(0,16),'ftyp')){
   if(find(head,'hvc1')||find(head,'hev1')||find(head,'dvh1')||find(head,'dvhe'))return true;   // dvh1 / dvhe: Dolby Vision (an HEVC stream with Dolby metadata)
   const tail=await range(url,'-1048576');return find(tail,'hvc1')||find(tail,'hev1')||find(tail,'dvh1')||find(tail,'dvhe');   // moov at the end of the file
  }
  return false;
 }
 /* HIB 3.1.89: "what is in this file?" for the page-load check (hover_video_player.js, hibFmtScan). Same reading as above (first / last megabyte, https only, only for a site that is switched on
  * for video in HIB), but it reports the HEVC settings (profile, chroma format, bit depth) and whether the file has sound that the HIB player can add (E-AC-3, AC-3, uncompressed PCM).
  * `container` is true when the file really is an MP4 / MOV (its 'moov' box was found) or a Matroska file. For an MP4 only the bytes of 'moov' are searched, so picture data cannot cause false hits. */
 const u32=(b,i)=>((b[i]<<24)|(b[i+1]<<16)|(b[i+2]<<8)|b[i+3])>>>0;
 const idx=(b,tok,from,to)=>{const t=[...tok].map(c=>c.charCodeAt(0));const end=(to===undefined?b.length:Math.min(to,b.length));outer:for(let i=from||0;i+t.length<=end;i++){for(let j=0;j<t.length;j++)if(b[i+j]!==t[j])continue outer;return i;}return -1;};
 const HIB_AUDIO=['ec-3','ac-3','lpcm','sowt','twos','ipcm','in24','in32','fl32','fl64'];
 // the HEVC decoder configuration record (hvcC): [1] profile, [16] chroma format, [17] luma bit depth - 8
 const hvcRecord=(b,p)=>({profile:b[p+1]&31,chroma:b[p+16]&3,bitDepth:(b[p+17]&7)+8});
 function inspectMoov(b,s,e){   // b[s..e) = the inside of a 'moov' box
  const r={container:true,hevc:false,hibAudio:null,audioTrack:false};
  const h=idx(b,'hvcC',s,e);
  if(h>=0&&h+4+18<=b.length){r.hevc=true;Object.assign(r,hvcRecord(b,h+4));}
  else if(['hvc1','hev1','dvh1','dvhe'].some(t=>idx(b,t,s,e)>=0))r.hevc=true;
  /* 3.1.379: frame size from the video sample entry (type, then 6+2+2+2+12 bytes, then width / height as 16-bit numbers): the badge uses it to tell a quick conversion from a long one */
  for(const t of ['hvc1','hev1','dvh1','dvhe']){const p=idx(b,t,s,e);if(p>=0&&p+32<=b.length){const w=(b[p+28]<<8)|b[p+29],hh=(b[p+30]<<8)|b[p+31];if(w>=16&&w<=16384&&hh>=16&&hh<=16384){r.width=w;r.height=hh;break;}}}
  for(const t of HIB_AUDIO)if(idx(b,t,s,e)>=0){r.hibAudio=t;break;}
  r.audioTrack=idx(b,'soun',s,e)>=0;
  /* 'mp4a' with an object type that is not AAC / MP3 (Vorbis 0xDD, DTS 0xA9-0xAC ...): the file has sound, but neither the browser nor HIB can play it */
  const es=idx(b,'esds',s,e);
  if(r.audioTrack&&!r.hibAudio&&es>=0){for(let q=es+8;q<Math.min(es+44,b.length-8);q++){if(b[q]===0x04){let k=q+1;while(k<q+5&&(b[k]&0x80))k++;r.oti=b[k+1];break;}}if(r.oti>=0xA9&&r.oti<=0xAB)r.hibAudio='dts';else if(r.oti===0xDD||r.oti===0xA8||r.oti===0xAC)r.audioUnplayable=true;}   /* 3.1.385: DTS (0xA9-0xAB) is decoded by HIB (libdca); Vorbis 0xDD and the rest still are not */
  if(!r.hibAudio&&r.audioTrack&&['dtsc','dtsh','dtsl','dtse'].some(t=>idx(b,t,s,e)>=0))r.hibAudio='dts';
  return r;
 }
 /* walks the top-level boxes: the 'moov' is read from the first megabyte when it is there, otherwise (index at the end of the file) its place is found with a few 16-byte reads and it is read whole (up to 8 MB) */
 async function mp4Meta(url,head){
  let o=0;
  for(let n=0;n<12;n++){
   const inHead=o+16<=head.length;
   const hdr=inHead?head.subarray(o,o+16):await range(url,o+'-'+(o+15));
   if(hdr.length<8)return null;
   let sz=u32(hdr,0),hl=8;const type=String.fromCharCode(hdr[4],hdr[5],hdr[6],hdr[7]);
   if(sz===1&&hdr.length>=16){sz=u32(hdr,8)*4294967296+u32(hdr,12);hl=16;}
   if(type==='moov'){
    const want=Math.min(sz,8*1024*1024);
    const mb=(o+want<=head.length)?head.subarray(o,o+want):await range(url,o+'-'+(o+want-1));
    return inspectMoov(mb,hl,mb.length);
   }
   if(sz<8)return null;
   o+=sz;
  }
  return null;
 }
 function mkvMeta(head){   // Matroska: track codec names are plain text; the HEVC record is the track's CodecPrivate (element 63A2)
  const r={container:true,hevc:false,hibAudio:null};
  const i=idx(head,'V_MPEGH/ISO/HEVC');
  if(i>=0){
   r.hevc=true;
   for(let j=Math.max(0,i-300);j<Math.min(head.length-24,i+500);j++){
    if(head[j]!==0x63||head[j+1]!==0xA2)continue;
    let l=1,m=0x80;const b0=head[j+2];while(l<=8&&!(b0&m)){l++;m>>=1;}
    const p=j+2+l;
    if(head[p]===1&&(head[p+1]&31)>=1&&(head[p+1]&31)<=11&&(head[p+16]&0xFC)===0xFC){Object.assign(r,hvcRecord(head,p));break;}
   }
  }
  /* 3.1.379: frame size (Matroska PixelWidth B0 / PixelHeight BA, 1-2 byte values) near the HEVC track entry */
  if(i>=0){const num=(id)=>{for(let j=i;j<Math.min(head.length-4,i+600);j++){if(head[j]!==id)continue;const sz=head[j+1];if(sz===0x82)return (head[j+2]<<8)|head[j+3];if(sz===0x81)return head[j+2];}return 0;};const w=num(0xB0),hh=num(0xBA);if(w>=16&&w<=16384&&hh>=16&&hh<=16384){r.width=w;r.height=hh;}}
  if(idx(head,'A_EAC3')>=0)r.hibAudio='ec-3';else if(idx(head,'A_AC3')>=0)r.hibAudio='ac-3';else if(idx(head,'A_PCM/')>=0)r.hibAudio='lpcm';else if(idx(head,'A_DTS')>=0)r.hibAudio='dts';
  r.audioTrack=!!r.hibAudio||['A_AAC','A_OPUS','A_VORBIS','A_FLAC','A_MPEG','A_DTS','A_TRUEHD'].some(t=>idx(head,t)>=0);
  if(!r.hibAudio&&r.audioTrack&&(idx(head,'A_TRUEHD')>=0||idx(head,'A_VORBIS')>=0))r.audioUnplayable=true;
  return r;
 }
 async function sniffFormat(url){
  const head=await range(url,'0-1048575');
  if(head[0]===0x1A&&head[1]===0x45&&head[2]===0xDF&&head[3]===0xA3)return Object.assign(mkvMeta(head),{size:head.total||0});
  if(idx(head,'ftyp',0,16)>=0){const m=await mp4Meta(url,head);return m?Object.assign(m,{size:head.total||0}):{container:false,hevc:false,hibAudio:null};}
  return {container:false,hevc:false,hibAudio:null};
 }
 browser.runtime.onMessage.addListener((msg,sender)=>{
  if(!msg||msg.type!=='hib-format-sniff')return undefined;
  return (async()=>{
   try{
    const u=new URL(String(msg.url||''));
    if(u.protocol!=='https:'||!MEDIA.test(u.pathname))return {container:false,hevc:false,hibAudio:null};
    const host=new URL(sender?.tab?.url||'').hostname;
    if(typeof state==='function'&&!(await state(host)).effectiveVideoEnabled)return {container:false,hevc:false,hibAudio:null,reason:'inactive-site'};
    return await sniffFormat(u.href);
   }catch(e){return {container:false,hevc:false,hibAudio:null,error:String(e&&e.message||e).slice(0,80)};}
  })();
 });
 browser.runtime.onMessage.addListener((msg,sender)=>{
  if(!msg||msg.type!=='hib-hevc-sniff')return undefined;
  return (async()=>{
   try{
    const u=new URL(String(msg.url||''));
    if(u.protocol!=='https:'||!MEDIA.test(u.pathname))return {hevc:false};
    const host=new URL(sender?.tab?.url||'').hostname;
    if(typeof state==='function'&&!(await state(host)).effectiveVideoEnabled)return {hevc:false,reason:'inactive-site'};
    return {hevc:await sniff(u.href)};
   }catch(e){return {hevc:false,error:String(e&&e.message||e).slice(0,80)};}
  })();
 });
})();
