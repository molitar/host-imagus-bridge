/* HIB 3.1.72: Dolby Vision profile 5 colours.
 * Profile 5 stores the picture in Dolby's own IPTPQc2 colour space with no HDR10 fallback, so every ordinary player shows it with green / purple colours. The graphics card decodes the file
 * (hevc_soft.js passthrough); this module lays a WebGL canvas over the video and, for every frame, undoes what the browser did to the picture (YCbCr -> RGB, BT.709 full range), applies the frame's
 * own Dolby reshaping curves (sent by the worker, one set per frame), IPT -> LMS -> BT.2020 RGB (PQ), tone maps to a normal screen and draws it.
 * API: HibDv.add(list) / HibDv.attach(video,trace) -> bool / HibDv.detach() / HibDv.active() / HibDv.snapshot(w,h) */
(function(){
 'use strict';
 const FRAG=`#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uFit;            // fraction of the canvas the picture covers
uniform int uN[3];
uniform float uPiv[27];
uniform vec3 uCoef[24];
uniform int uMmr[3];          // 0 = polynomial, else MMR order
uniform float uMmrC[3];
uniform float uMmrK[63];
uniform mat3 uM;              // IPT -> LMS'
uniform vec3 uOff;
uniform mat3 uK;              // linear LMS -> BT.2020 RGB
uniform float uPeak;
uniform float uLimited;       // 1 = the browser expanded limited-range video
in vec2 vUv; out vec4 o;
float poly(int c,float x){
  float r=0.0; int n=uN[c];
  for(int i=0;i<8;i++){
    if(i>=n)break;
    float lo=uPiv[c*9+i],hi=uPiv[c*9+i+1];
    if(x>=lo&&(x<hi||i==n-1)){vec3 k=uCoef[c*8+i];r=k.x+x*(k.y+x*k.z);}
  }
  return clamp(r,0.0,1.0);
}
float mmr(int c,float y,float cb,float cr){
  float t[7]; t[0]=y;t[1]=cb;t[2]=cr;t[3]=y*cb;t[4]=y*cr;t[5]=cb*cr;t[6]=y*cb*cr;
  float r=uMmrC[c];
  for(int k=0;k<3;k++){
    if(k>=uMmr[c])break;
    for(int j=0;j<7;j++){float v=t[j];float p=v;if(k>=1)p*=v;if(k>=2)p*=v;r+=uMmrK[c*21+k*7+j]*p;}
  }
  return clamp(r,0.0,1.0);
}
vec3 pqEotf(vec3 e){vec3 p=pow(clamp(e,0.0,1.0),vec3(1.0/78.84375));vec3 n=max(p-0.8359375,0.0);vec3 d=18.8515625-18.6875*p;return 10000.0*pow(n/d,vec3(1.0/0.1593017578125));}
void main(){
  vec2 uv=(vUv-0.5)/uFit+0.5;
  if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0){o=vec4(0.0,0.0,0.0,1.0);return;}
  vec3 rgb=texture(uTex,vec2(uv.x,1.0-uv.y)).rgb;
  // undo the browser's BT.709 full-range YCbCr -> RGB
  float y=dot(rgb,vec3(0.2126,0.7152,0.0722));
  float cb=(rgb.b-y)/1.8556, cr=(rgb.r-y)/1.5748;
  if(uLimited>0.5){y=(y*876.0+64.0)/1023.0;cb=(cb*896.0+512.0)/1023.0;cr=(cr*896.0+512.0)/1023.0;}else{cb+=0.5;cr+=0.5;}
  float yr=poly(0,y);
  float pr=uMmr[1]>0?mmr(1,y,cb,cr):poly(1,cb);
  float tr=uMmr[2]>0?mmr(2,y,cb,cr):poly(2,cr);
  vec3 lmsP=clamp(uM*(vec3(yr,pr,tr)-uOff),0.0,1.0);
  vec3 rgb2020=max(uK*pqEotf(lmsP),0.0);
  vec3 lin=vec3(1.6605*rgb2020.r-0.5876*rgb2020.g-0.0728*rgb2020.b,-0.1246*rgb2020.r+1.1329*rgb2020.g-0.0083*rgb2020.b,-0.0182*rgb2020.r-0.1006*rgb2020.g+1.1187*rgb2020.b);
  vec3 x=max(lin,0.0)/68.0; float w=uPeak/68.0;
  float lum=dot(x,vec3(0.2126,0.7152,0.0722));
  x=clamp(x*((1.0+lum/(w*w))/(1.0+lum)),0.0,1.0);
  vec3 s=mix(12.92*x,1.055*pow(x,vec3(1.0/2.4))-0.055,step(0.0031308,x));
  o=vec4(s,1.0);
}`;
 const VERT=`#version 300 es
in vec2 aPos; out vec2 vUv; void main(){vUv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}`;

 let lastMode='',stat={calls:0,noParams:0,texFail:0,small:0,texMs:0,drawMs:0,first:null},store=new Map(),keys=[],video=null,canvas=null,gl=null,prog=null,tex=null,U={},trace=()=>{},rvfc=0,on=false,lastP=null,drawn=0,styleSave=null,listeners=[],noParams=0,kCache=new WeakMap();
 const key=t=>Math.round(t*1000);
 function add(list){
  if(!list)return;
  (stat.adds=stat.adds||[]).length<4&&stat.adds.push([list.length,+list[0].t.toFixed(3),+list[list.length-1].t.toFixed(3)]);
  for(const e of list){const k=key(e.t);if(!store.has(k))keys.push(k);store.set(k,e.p);}
  if(store.size>40000&&video){const ct=key(video.currentTime||0);for(const k of keys.slice()){if(Math.abs(k-ct)>240000){store.delete(k);}}keys=[...store.keys()];}
 }
 function lookup(t){
  const k=key(t);let p=store.get(k);if(p)return p;
  for(let d=1;d<=40;d++){p=store.get(k+d)||store.get(k-d);if(p)return p;}
  return null;
 }
 const inv3=m=>{const [a,b,c,d,e,f,g,h,i]=m;const A=e*i-f*h,B=-(d*i-f*g),C=d*h-e*g;const det=a*A+b*B+c*C;return [A/det,-(b*i-c*h)/det,(b*f-c*e)/det,B/det,(a*i-c*g)/det,-(a*f-c*d)/det,C/det,-(a*h-b*g)/det,(a*e-b*d)/det];};
 const mul3=(x,y)=>{const o=new Array(9);for(let r=0;r<3;r++)for(let c=0;c<3;c++){let s=0;for(let k=0;k<3;k++)s+=x[r*3+k]*y[k*3+c];o[r*3+c]=s;}return o;};
 const colMajor=m=>[m[0],m[3],m[6],m[1],m[4],m[7],m[2],m[5],m[8]];
 // BT.2100 RGB(2020) -> LMS (ICtCp), the Dolby c2 cross-talk matrix is applied on top of its inverse
 const A_ICTCP=[1688/4096,2146/4096,262/4096,683/4096,2951/4096,462/4096,99/4096,309/4096,3688/4096];
 const A_INV=inv3(A_ICTCP);
 const DEF_DM={ycc:[1,799/8192,1681/8192,1,-933/8192,1091/8192,1,267/8192,-5545/8192],off:[0,0.5,0.5],cs:2,lms:[17081/16384,-349/16384,-349/16384,-349/16384,17081/16384,-349/16384,-349/16384,-349/16384,17081/16384]};
 function compile(g,type,src){const s=g.createShader(type);g.shaderSource(s,src);g.compileShader(s);if(!g.getShaderParameter(s,g.COMPILE_STATUS))throw new Error('shader: '+g.getShaderInfoLog(s));return s;}
 function setup(){
  canvas=document.createElement('canvas');canvas.id='hib-dv-canvas';
  canvas.style.cssText='position:absolute;left:0;top:0;width:100%;height:calc(100% - 42px);pointer-events:none;background:#000;';
  video.parentNode.insertBefore(canvas,video.nextSibling);
  gl=canvas.getContext('webgl2',{antialias:false,alpha:false,preserveDrawingBuffer:true,powerPreference:'high-performance'});
  if(!gl)throw new Error('NO_WEBGL2');
  prog=gl.createProgram();gl.attachShader(prog,compile(gl,gl.VERTEX_SHADER,VERT));gl.attachShader(prog,compile(gl,gl.FRAGMENT_SHADER,FRAG));gl.linkProgram(prog);
  if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw new Error('link: '+gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
  const loc=gl.getAttribLocation(prog,'aPos');gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,2,gl.FLOAT,false,0,0);
  for(const n of ['uTex','uFit','uN','uPiv','uCoef','uMmr','uMmrC','uMmrK','uM','uOff','uK','uPeak','uLimited'])U[n]=gl.getUniformLocation(prog,n);
  tex=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,tex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.NONE);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
  gl.uniform1i(U.uTex,0);gl.uniform1f(U.uPeak,800);
 }
 function sizeCanvas(){
  const r=video.getBoundingClientRect();const dpr=Math.min(2,window.devicePixelRatio||1);
  const w=Math.max(2,Math.min(3840,Math.round(r.width*dpr))),h=Math.max(2,Math.min(2160,Math.round(r.height*dpr)));
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  const va=(video.videoWidth||16)/(video.videoHeight||9),ba=r.width/Math.max(1,r.height);
  return ba>va?[va/ba,1]:[1,ba/va];
 }
 function upload(p){
  const comps=p.cm;const N=new Int32Array(3),piv=new Float32Array(27),co=new Float32Array(72),mm=new Int32Array(3),mc=new Float32Array(3),mk=new Float32Array(63);
  for(let c=0;c<3;c++){
   const cm=comps[c],segs=cm.seg;
   if(segs.length&&segs[0].mmr){mm[c]=segs[0].mmr.length;mc[c]=segs[0].cst;for(let k=0;k<segs[0].mmr.length;k++)for(let j=0;j<7;j++)mk[c*21+k*7+j]=segs[0].mmr[k][j];N[c]=0;}
   else{
    N[c]=Math.min(8,segs.length);
    for(let i=0;i<=N[c];i++)piv[c*9+i]=cm.piv[i];
    for(let i=0;i<N[c];i++){const q=segs[i].poly||[0,0,0];co[(c*8+i)*3]=q[0]||0;co[(c*8+i)*3+1]=q[1]||0;co[(c*8+i)*3+2]=q[2]||0;}
   }
  }
  gl.uniform1iv(U.uN,N);gl.uniform1fv(U.uPiv,piv);gl.uniform3fv(U.uCoef,co);gl.uniform1iv(U.uMmr,mm);gl.uniform1fv(U.uMmrC,mc);gl.uniform1fv(U.uMmrK,mk);
  const dm=p.dm||DEF_DM;
  {const mode=[dm.cs,dm.off[0]>0.03?'limited':'full',comps[0].seg.length,comps[1].seg[0]&&comps[1].seg[0].mmr?'mmr'+comps[1].seg[0].mmr.length:'poly'].join('|');if(mode!==lastMode){lastMode=mode;trace('HEVC_DV_MODE',{signalColorSpace:dm.cs,path:dm.cs===0?'plain YCbCr (BT.2020 PQ)':'IPT (Dolby IPTPQc2)',range:dm.off[0]>0.03?'limited':'full',lumaPieces:comps[0].seg.length,chroma:comps[1].seg[0]&&comps[1].seg[0].mmr?'MMR order '+comps[1].seg[0].mmr.length:'polynomial',dmFromStream:!!p.dm});}}
  let K=kCache.get(dm);if(!K){K=dm.cs===0?[1,0,0,0,1,0,0,0,1]:colMajor(mul3(inv3(dm.lms),A_INV));kCache.set(dm,K);}
  gl.uniform1f(U.uLimited,dm.off[0]>0.03?1:0);
  gl.uniformMatrix3fv(U.uM,false,colMajor(dm.ycc));gl.uniform3fv(U.uOff,dm.off);gl.uniformMatrix3fv(U.uK,false,K);
 }
 function draw(t){
  stat.calls++;if(!on||!gl||video.videoWidth<2){stat.small++;return false;}
  const T0=performance.now();let p=lookup(t);
  if(!p){p=lastP;if(!p){stat.noParams++;(stat.miss=stat.miss||[]).length<6&&stat.miss.push(+t.toFixed(3));if(++noParams>30&&canvas)canvas.style.visibility='hidden',video.style.opacity=styleSave;return false;}}
  else{lastP=p;noParams=0;canvas.style.visibility='visible';video.style.opacity='0';}
  const fit=sizeCanvas();
  gl.viewport(0,0,canvas.width,canvas.height);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tex);
  const T1=performance.now();try{gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video);}catch(e){stat.texFail++;return false;}stat.texMs+=performance.now()-T1;
  gl.uniform2f(U.uFit,fit[0],fit[1]);upload(p);
  gl.drawArrays(gl.TRIANGLE_STRIP,0,4);drawn++;stat.drawMs+=performance.now()-T0;return true;
 }
 /* Firefox delivers video-frame callbacks for this kind of video only about 25 times a second, so drawing runs on the page's own animation frames and redraws when the browser reports a newly presented
  * frame. The callback's media time is used when it is fresh; otherwise the playback position (within a frame of the picture). */
 let metaT=null,metaAt=0,lastN=-1,raf=0;
 function onMeta(now,meta){if(!on)return;metaT=meta&&meta.mediaTime!=null?meta.mediaTime:null;metaAt=performance.now();rvfc=video.requestVideoFrameCallback(onMeta);}
 function tick(){
  if(!on)return;
  try{
   const n=video.mozPresentedFrames;
   if(n===undefined||n!==lastN||video.paused){
    const fresh=metaT!==null&&performance.now()-metaAt<60;
    if(draw(fresh?metaT:video.currentTime))lastN=n;
   }
  }catch(e){trace('HEVC_DV_DRAW_ERROR',{error:String(e&&e.message||e)});}
  raf=requestAnimationFrame(tick);
 }
 const ev=(t,f)=>{video.addEventListener(t,f);listeners.push([t,f]);};
 function attach(v,tr){
  detach(true);video=v;trace=tr||(()=>{});
  try{
   if(typeof v.requestVideoFrameCallback!=='function')throw new Error('NO_RVFC');
   setup();on=true;styleSave=video.style.opacity||'';
   ev('seeked',()=>draw(video.currentTime));ev('loadeddata',()=>draw(video.currentTime));ev('pause',()=>draw(video.currentTime));
   window.addEventListener('resize',onResize);
   rvfc=video.requestVideoFrameCallback(onMeta);raf=requestAnimationFrame(tick);
   trace('HEVC_DV_START',{gl:gl.getParameter(gl.VERSION)});
   return true;
  }catch(e){trace('HEVC_DV_UNAVAILABLE',{reason:String(e&&e.message||e)});detach(true);return false;}
 }
 const onResize=()=>{try{draw(video.currentTime);}catch(_){}};
 function detach(keep){
  on=false;try{if(raf)cancelAnimationFrame(raf);}catch(_){}raf=0;
  if(video){try{if(rvfc)video.cancelVideoFrameCallback(rvfc);}catch(_){}for(const [t,f] of listeners){try{video.removeEventListener(t,f);}catch(_){}}try{video.style.opacity=styleSave||'';}catch(_){}}
  listeners=[];rvfc=0;window.removeEventListener('resize',onResize);
  if(canvas&&canvas.parentNode)canvas.parentNode.removeChild(canvas);
  canvas=null;gl=null;prog=null;tex=null;video=null;lastP=null;noParams=0;if(!keep){store=new Map();keys=[];}
 }
 function snapshot(w,h){
  if(!on||!canvas)return null;
  draw(video.currentTime);
  const c=document.createElement('canvas');c.width=w;c.height=h;c.getContext('2d').drawImage(canvas,0,0,w,h);
  return c.toDataURL('image/png');
 }
 window.HibDv={add,attach,detach,active:()=>on&&drawn>0,drawn:()=>drawn,known:()=>store.size,keyRange:()=>{const k=[...store.keys()].sort((a,b)=>a-b);return [k[0],k[1],k[2],k[k.length-1]];},stats:()=>({...stat,avgTex:+(stat.texMs/Math.max(1,drawn)).toFixed(1),avgDraw:+(stat.drawMs/Math.max(1,drawn)).toFixed(1),drawn}),snapshot,lookup};
})();
