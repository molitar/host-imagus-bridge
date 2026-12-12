/* HIB 3.1.51: sound for the software HEVC player when the file's audio is one Firefox cannot play (AC-3 / E-AC-3 / Dolby Digital).
 * Packets come from the worker with every video fragment. They are decoded here with FFmpeg's AC-3 / E-AC-3 decoder (eac3/decode-eac3.js, LGPL-2.1+, see eac3/LICENSE.ffmpeg), mixed down to stereo,
 * resampled to 48 kHz, encoded to Opus with the browser's AudioEncoder and handed over as small fMP4 fragments for a separate audio SourceBuffer ("audio/mp4; codecs=opus").
 * API: HibHevcAudio.create({trace,onInit(bytes),onSegment(bytes)}) -> {prepare(), feed(x), reset(), finish(), close()}; prepare() rejects when this browser cannot do it (the video then plays without sound). */
(function(){
 'use strict';
 const RATE=48000,FRAME_US=20000;
 const u32=n=>{const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n>>>0);return b;};
 const u16=n=>new Uint8Array([(n>>8)&255,n&255]);
 const str=s=>new Uint8Array([...s].map(c=>c.charCodeAt(0)));
 const z=n=>new Uint8Array(n);
 const box=(type,...parts)=>{let len=8;for(const p of parts)len+=p.byteLength;const out=new Uint8Array(len);new DataView(out.buffer).setUint32(0,len);for(let i=0;i<4;i++)out[4+i]=type.charCodeAt(i);let o=8;for(const p of parts){out.set(p,o);o+=p.byteLength;}return out;};
 const full=(type,ver,flags,...parts)=>box(type,new Uint8Array([ver,(flags>>16)&255,(flags>>8)&255,flags&255]),...parts);
 const matrix=()=>{const m=new Uint8Array(36);const dv=new DataView(m.buffer);dv.setUint32(0,0x10000);dv.setUint32(16,0x10000);dv.setUint32(32,0x40000000);return m;};
 function opusInit(channels,preSkip){
  const dops=new Uint8Array(11);const dv=new DataView(dops.buffer);dops[0]=0;dops[1]=channels;dv.setUint16(2,preSkip);dv.setUint32(4,RATE);dv.setInt16(8,0);dops[10]=0;
  const head=new Uint8Array(28);const h=new DataView(head.buffer);h.setUint16(6,1);h.setUint16(16,channels);h.setUint16(18,16);h.setUint32(24,RATE*65536);
  const entry=box('Opus',head,box('dOps',dops));
  const tk=new Uint8Array(80);const td=new DataView(tk.buffer);td.setUint32(8,1);td.setUint16(32,0x0100);tk.set(matrix(),36);
  const mdhdBody=new Uint8Array(20);new DataView(mdhdBody.buffer).setUint32(8,RATE);new DataView(mdhdBody.buffer).setUint16(16,0x55C4);
  const stbl=box('stbl',full('stsd',0,0,u32(1),entry),full('stts',0,0,u32(0)),full('stsc',0,0,u32(0)),full('stsz',0,0,u32(0),u32(0)),full('stco',0,0,u32(0)));
  const trak=box('trak',full('tkhd',0,3,tk),box('mdia',full('mdhd',0,0,mdhdBody),full('hdlr',0,0,z(4),str('soun'),z(12),z(1)),box('minf',full('smhd',0,0,z(4)),box('dinf',full('dref',0,0,u32(1),full('url ',0,1))),stbl)));
  const mv=new Uint8Array(96);const mdv=new DataView(mv.buffer);mdv.setUint32(8,1000);mdv.setUint32(16,0x10000);mdv.setUint16(20,0x0100);mv.set(matrix(),32);mdv.setUint32(92,2);
  const moov=box('moov',full('mvhd',0,0,mv),trak,box('mvex',full('trex',0,0,u32(1),u32(1),u32(0),u32(0),u32(0))));
  return new Uint8Array([...box('ftyp',str('isom'),u32(512),str('isomiso2')),...moov]);
 }
 function opusFragment(seq,baseTicks,samples){
  const n=samples.length;
  const tb=new Uint8Array(8);const tdv=new DataView(tb.buffer);tdv.setUint32(0,Math.floor(baseTicks/4294967296));tdv.setUint32(4,baseTicks>>>0);
  const mk=off=>{
   const body=new Uint8Array(8+n*8);const dv=new DataView(body.buffer);dv.setUint32(0,n);dv.setInt32(4,off);
   samples.forEach((s,i)=>{dv.setUint32(8+i*8,s.dur);dv.setUint32(12+i*8,s.data.byteLength);});
   return box('moof',full('mfhd',0,0,u32(seq)),box('traf',full('tfhd',0,0x020000,u32(1)),full('tfdt',1,0,tb),full('trun',0,0x000301,body)));
  };
  const m0=mk(0);const moof=mk(m0.byteLength+8);
  const mdat=box('mdat',...samples.map(s=>s.data));
  const out=new Uint8Array(moof.byteLength+mdat.byteLength);out.set(moof,0);out.set(mdat,moof.byteLength);return out;
 }
 // channel counts as FFmpeg returns them (WAV order): 1 C | 2 L R | 3 L R C | 4 L R Ls Rs | 5 L R C Ls Rs | 6 L R C LFE Ls Rs (LFE is left out of a stereo mix)
 function mix(ch){
  const n=ch[0].length,L=new Float32Array(n),R=new Float32Array(n),k=Math.SQRT1_2;
  const c=ch.length;
  if(c===1){L.set(ch[0]);R.set(ch[0]);return [L,R];}
  if(c===2)return [ch[0],ch[1]];
  let norm,fc=null,ls=null,rs=null;
  if(c===3){fc=ch[2];norm=1/(1+k);}
  else if(c===4){ls=ch[2];rs=ch[3];norm=1/(1+k);}
  else if(c===5){fc=ch[2];ls=ch[3];rs=ch[4];norm=1/(1+2*k);}
  else{fc=ch[2];ls=ch[4];rs=ch[5];norm=1/(1+2*k);}
  for(let i=0;i<n;i++){
   let l=ch[0][i],r=ch[1][i];
   if(fc){l+=k*fc[i];r+=k*fc[i];}
   if(ls){l+=k*ls[i];r+=k*rs[i];}
   L[i]=l*norm;R[i]=r*norm;
  }
  return [L,R];
 }
 function create(opts){
  const trace=opts.trace||(()=>{});
  let dec=null,decDts=null,enc=null,primed=false,outBuf=[],nextUs=null,seq=0,initSent=false,closed=false,err=null,chain=Promise.resolve(),srcRate=0,rsPhase=0,rsLast=[0,0];
  const PRESKIP=312;
  function sendInit(){if(initSent)return;initSent=true;opts.onInit(opusInit(2,PRESKIP));}
  function emit(){
   if(!outBuf.length)return;
   sendInit();
   const list=outBuf;outBuf=[];
   const base=Math.round(list[0].ts*RATE/1e6);
   opts.onSegment(opusFragment(++seq,base,list.map(s=>({dur:Math.round((s.dur||FRAME_US)*RATE/1e6),data:s.data}))));
  }
  async function prepare(){
   if(typeof AudioEncoder!=='function'||typeof AudioData!=='function')throw Error('AUDIO_ENCODER_MISSING');
   const sup=await AudioEncoder.isConfigSupported({codec:'opus',sampleRate:RATE,numberOfChannels:2,bitrate:160000});
   if(!sup||!sup.supported)throw Error('OPUS_ENCODER_UNSUPPORTED');
   if(!MediaSource.isTypeSupported('audio/mp4; codecs="opus"'))throw Error('OPUS_MSE_UNSUPPORTED');
   newEncoder();
   sendInit();   // the audio SourceBuffer is created together with the video one, so its init segment is ready before any packet arrives
  }
  function newEncoder(){
   if(enc){try{enc.close();}catch(_){}}
   enc=new AudioEncoder({output:chunk=>{const d=new Uint8Array(chunk.byteLength);chunk.copyTo(d);outBuf.push({ts:chunk.timestamp,dur:chunk.duration||FRAME_US,data:d});},error:e=>{err=e;trace('HEVC_AUDIO_ENCODER_ERROR',{error:String(e)});}});
   enc.configure({codec:'opus',sampleRate:RATE,numberOfChannels:2,bitrate:160000});
  }
  // linear resampler to 48 kHz for 44.1 / 32 kHz sources (stateful across packets)
  function resample(l,r,sr){
   if(sr===RATE)return [l,r];
   if(sr!==srcRate){srcRate=sr;rsPhase=0;}
   const step=sr/RATE,outL=[],outR=[];
   let p=rsPhase;
   while(true){
    const i=Math.floor(p),f=p-i;
    if(i+1>=l.length)break;
    outL.push(l[i]*(1-f)+l[i+1]*f);outR.push(r[i]*(1-f)+r[i+1]*f);
    p+=step;
   }
   rsPhase=p-l.length;if(rsPhase<0)rsPhase=0;
   return [Float32Array.from(outL),Float32Array.from(outR)];
  }
  async function flushEnc(){try{await enc.flush();}catch(_){}emit();}
  // uncompressed sound: bytes -> one Float32Array per channel (16 / 24 / 32-bit integer, little or big endian, or 32-bit float)
  function pcmToChannels(buf,pcm,ch){
   const bytes=new Uint8Array(buf),bps=Math.max(1,Math.round((pcm.bits||16)/8)),flt=/^(fl32|fl64|flt)$/.test(pcm.fmt),be=/^(twos|be)$/.test(pcm.fmt);
   const frames=Math.floor(bytes.length/(bps*ch));const out=Array.from({length:ch},()=>new Float32Array(frames));
   const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let o=0;
   for(let i=0;i<frames;i++)for(let c=0;c<ch;c++){
    let v;
    if(flt)v=bps===8?dv.getFloat64(o,!be):dv.getFloat32(o,!be);
    else if(bps===2)v=dv.getInt16(o,!be)/32768;
    else if(bps===3){const b0=bytes[o],b1=bytes[o+1],b2=bytes[o+2];let n=be?((b0<<16)|(b1<<8)|b2):((b2<<16)|(b1<<8)|b0);if(n&0x800000)n-=0x1000000;v=n/8388608;}
    else if(bps===4)v=dv.getInt32(o,!be)/2147483648;
    else v=(bytes[o]-128)/128;
    out[c][i]=v;o+=bps;
   }
   return out;
  }
  async function process(x){
   if(closed||err)return;
   /* 3.1.385: DTS sound (mp4a.a9, dtsc..., A_DTS) goes to libdca (dts/decode-dts.js); AC-3 / E-AC-3 to FFmpeg's decoder. Each is loaded only when such sound exists */
   const isDts=/^(mp4a\.a[9ab]|dts[cehl]|A_DTS)/i.test(String(x.codec||''));
   if(!x.pcm&&isDts&&!decDts){const mod=await import(browser.runtime.getURL('dts/decode-dts.js'));decDts=await mod.decoder();trace('HEVC_AUDIO_DTS_DECODER',{codec:x.codec});}
   if(!x.pcm&&!isDts&&!dec){const mod=await import(browser.runtime.getURL('eac3/decode-eac3.js'));dec=await mod.decoder();}
   const use=isDts?decDts:dec;
   for(const p of x.packets){
    const r=x.pcm?{channelData:pcmToChannels(p.data,x.pcm,x.ch||2),sampleRate:x.sr||48000}:use.decode(new Uint8Array(p.data));
    if(!r||!r.channelData||!r.channelData.length)continue;
    let [l,rr]=mix(r.channelData);
    [l,rr]=resample(l,rr,r.sampleRate||RATE);
    const n=l.length;if(!n)continue;
    const tsUs=Math.round(p.ns/1000);
    if(nextUs===null||Math.abs(tsUs-nextUs)>10000){   // first packet, or a jump (seek): finish what the encoder holds, then start the new position
     if(nextUs!==null){await flushEnc();newEncoder();}
     nextUs=tsUs;
    }
    const data=new Float32Array(n*2);data.set(l,0);data.set(rr,n);
    const ad=new AudioData({format:'f32-planar',sampleRate:RATE,numberOfFrames:n,numberOfChannels:2,timestamp:Math.round(nextUs),data});
    enc.encode(ad);ad.close();
    nextUs+=n*1e6/RATE;
   }
   if(!primed){primed=true;await flushEnc();}   /* the first packets of a run are pushed out of the encoder at once, so the sound can start without waiting for the next fragment */
   else{await new Promise(res=>setTimeout(res,40));emit();}
  }
  return {
   prepare,
   feed(x){chain=chain.then(()=>process(x)).catch(e=>{err=e;trace('HEVC_AUDIO_FAILED',{error:String(e&&e.message||e)});});return chain;},
   reset(){chain=chain.then(async()=>{if(enc&&nextUs!==null){await flushEnc();newEncoder();}nextUs=null;primed=false;}).catch(()=>{});return chain;},
   async finish(){await chain;if(enc&&!closed)await flushEnc();},
   close(){closed=true;try{enc&&enc.close();}catch(_){}try{dec&&dec.free();}catch(_){}try{decDts&&decDts.free();}catch(_){}enc=null;dec=null;decDts=null;},
   get failed(){return err;}
  };
 }
 window.HibHevcAudio={create};
})();
