"use strict";
/* HIB 3.1.323: all image openings use one framed gallery interaction model.
   HIB 3.1.219: sole renderer for HIB-owned images.
   Discovery, site activation, Imagus fallbacks and video remain separate. */
(()=>{
 if(window.__HIB_SHARED_IMAGE_VIEWER__)return;
 
 let state=null;

 /* GLOBAL SHARED IMAGE DIAGNOSTICS
  * Diagnostics only. No media discovery, resolution,
  * playback, navigation or image selection changes.
  */
 let hibImageDiagEnabled=false;
 let hibImageDiagButton=null;
 let hibImageDiagSession=null;
 let hibImageDiagRevision=0;

 function hibImageDiagRemove(){
   hibImageDiagButton?.remove();
   hibImageDiagButton=null;
 }

 function hibImageDiagToast(message){
   try{
     document.getElementById('hib-img-diag-toast')?.remove();
     const t=document.createElement('div');
     t.id='hib-img-diag-toast';
     t.textContent='HIB: '+message;
     t.style.cssText=
       'all:initial!important;position:fixed!important;'+
       'left:14px!important;bottom:14px!important;'+
       'z-index:2147483647!important;max-width:420px!important;'+
       'background:#202026!important;color:#fff!important;'+
       'font:13px system-ui,sans-serif!important;'+
       'padding:8px 12px!important;border-radius:6px!important;';
     (document.fullscreenElement||document.documentElement).append(t);
     setTimeout(()=>t.remove(),5000);
   }catch(_){}
 }

 async function hibImageDiagCapture(){
   const session=hibImageDiagSession;
   if(!session||!session.host?.isConnected)return;

   try{
     const image=session.image;
     const displayed=image?.getBoundingClientRect();
     const visibleMedia=[...session.host.querySelectorAll('img,video')]
       .filter(el=>{
         const r=el.getBoundingClientRect();
         const cs=getComputedStyle(el);
         return r.width>0&&r.height>0&&
           cs.display!=='none'&&cs.visibility!=='hidden';
       })
       .map(el=>({
         type:el.tagName.toLowerCase(),
         source:el.currentSrc||el.src||'',
         resolution:[
           el.naturalWidth||el.videoWidth||0,
           el.naturalHeight||el.videoHeight||0
         ]
       }));

     const report={
       schema:'hib-image-trace-v1',
       capturedAt:new Date().toISOString(),
       page:location.href,
       viewer:{
         renderer:'shared',
         mode:session.mode,
         openedAt:session.openedAt,
         initialIndex:session.initialIndex,
         imageCount:session.imageCount,
         currentSource:image?.currentSrc||image?.src||'',
         naturalResolution:[
           image?.naturalWidth||0,
           image?.naturalHeight||0
         ],
         displayResolution:[
           Math.round(displayed?.width||0),
           Math.round(displayed?.height||0)
         ],
         visibleMedia
       },
       history:[
         ...(window.__HIB_IMAGE_QUALITY_TRACES__||[])
       ].slice(-120)
     };

     const text=JSON.stringify(report,null,2);
     let copied=false;

     try{
       await navigator.clipboard.writeText(text);
       copied=true;
     }catch(_){
       const ta=document.createElement('textarea');
       try{
         ta.value=text;
         ta.style.cssText='position:fixed;left:-9999px;top:0';
         (document.fullscreenElement||document.documentElement).append(ta);
         ta.focus();
         ta.select();
         copied=!!document.execCommand('copy');
       }finally{ta.remove();}
     }

     hibImageDiagToast(
       copied?'Image diagnostics copied':'Could not copy image diagnostics'
     );
   }catch(error){
     hibImageDiagToast('Image diagnostics failed: '+String(error));
   }
 }

 function hibImageDiagUpdate(){
   if(!hibImageDiagEnabled||
      !hibImageDiagSession?.host?.isConnected){
     hibImageDiagRemove();
     return;
   }

   if(!hibImageDiagButton){
     const button=document.createElement('button');
     button.id='hib-shared-image-diagnostics';
     button.type='button';
     button.textContent='Capture image diagnostics';
     button.style.cssText=
       'all:initial!important;position:fixed!important;'+
       'left:8px!important;bottom:8px!important;'+
       'z-index:2147483647!important;'+
       'display:block!important;padding:6px 10px!important;'+
       'background:#222!important;border:1px solid #505050!important;'+
       'border-radius:4px!important;color:#fff!important;'+
       'font:12px system-ui,sans-serif!important;'+
       'cursor:pointer!important;pointer-events:auto!important;';

     for(const type of ['pointerdown','mousedown','pointerup','mouseup']){
       button.addEventListener(type,e=>e.stopPropagation());
     }

     button.addEventListener('click',e=>{
       e.preventDefault();
       e.stopPropagation();
       void hibImageDiagCapture();
     });

     hibImageDiagButton=button;
   }

   const parent=
     document.fullscreenElement||document.documentElement;

   if(hibImageDiagButton.parentElement!==parent)
     parent.append(hibImageDiagButton);
 }

 try{
   const revision=hibImageDiagRevision;
   browser.storage.local.get('hibDiagMode').then(v=>{
     if(revision!==hibImageDiagRevision)return;
     hibImageDiagEnabled=v?.hibDiagMode===true;
     hibImageDiagUpdate();
   }).catch(()=>{});

   browser.storage.onChanged.addListener((changes,area)=>{
     if(area!=='local'||!changes.hibDiagMode)return;
     hibImageDiagRevision++;
     hibImageDiagEnabled=changes.hibDiagMode.newValue===true;
     hibImageDiagUpdate();
   });

   document.addEventListener('fullscreenchange',hibImageDiagUpdate);
 }catch(_){}

 const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
 const valid=u=>typeof u==="string"&&/^https?:\/\//i.test(u);
 function close(force=false){
  const s=state;if(!s)return;
  // Fullscreen right-click belongs to image reset, never viewer dismissal.
  // Protect the close entry point even if another listener calls it first.
  if(!force&&(s.fullscreen||document.fullscreenElement===s.host)&&
     performance.now()-(s.lastFullscreenRightDown||-Infinity)<1500)return;
  state=null;s.closed=true;
  clearInterval(s.imagusTimer);
  for(const [el,[v,pr]] of (s.imagusSaved||new Map())){try{if(v)el.style.setProperty("display",v,pr);else el.style.removeProperty("display");}catch(_){}}
  hibImageDiagSession=null;
  hibImageDiagRemove();
  document.removeEventListener("fullscreenchange",s.fullListener);
  if(s.galleryWheelListener)
   window.removeEventListener("wheel",s.galleryWheelListener,true);
  document.removeEventListener("keydown",s.keyListener,true);
  if(s.pageFocusListener)
   document.removeEventListener("pointerdown",s.pageFocusListener,true);
  if(s.pagePointerMoveListener)
   document.removeEventListener("pointermove",s.pagePointerMoveListener,true);
  if(s.viewerRightDown){
   for(const eventName of ["pointerdown","mousedown","pointerup","mouseup","auxclick"])
    window.removeEventListener(eventName,s.viewerRightDown,true);
  }
  if(s.viewerRightClick)
   window.removeEventListener("contextmenu",s.viewerRightClick,true);
  window.removeEventListener("resize",s.resizeListener);
  if(window.visualViewport)
   window.visualViewport.removeEventListener(
    "resize",s.resizeListener
   );
  if(document.fullscreenElement===s.host)
   document.exitFullscreen().catch(()=>{});
   if(s.videoElement){
    s.videoElement.pause();
    s.videoElement.removeAttribute("src");
    s.videoElement.load();
   }
   s.host.remove();
  try{s.onClose?.()}catch(e){console.warn("[HIB image cleanup]",e)}
  try{s.host.hibIRCleanup?.()}catch(_){}
 }
 function open(o={}){
  const imageUrls=(Array.isArray(o.urls)?o.urls:[]).filter(valid).slice(0,299);
  const preview=(
   o.mode==="gallery" && o.video &&
   typeof o.video.url==="string" &&
   /^https:\/\//i.test(o.video.url) &&
   /\.mp4(?:[?#]|$)/i.test(o.video.url) &&
   imageUrls.length>0
  )?o.video:null;
  const urls=preview
   ? [...imageUrls,valid(preview.poster)?preview.poster:imageUrls[imageUrls.length-1]]
   : imageUrls;
  const videoIndex=preview?urls.length-1:-1;
  if(!urls.length)return null;
  close();
  // One HIB Gallery window model for every image source, including card stills.
  // Keep native gallery identity separate so card stills do not claim the
  // site-gallery DOM ID or suppress their existing media discovery pipeline.
  const gallery=true;
  const nativeGallery=o.mode==="gallery";
  const host=document.createElement("div");
  if(nativeGallery){
   host.id="hib-v285-native-gallery";
   host.hibAnchor=o.anchor;host.hibCloseGallery=close;
  }else host.dataset.hibRc215Viewer="1";
  host.dataset.hibSharedViewer="1";
  host.style.cssText=[
   "all:initial","position:fixed","inset:0","width:100vw","height:100vh",
   "z-index:2147483647","overflow:hidden",
   "background:transparent","visibility:hidden","opacity:0",
   "pointer-events:none"
  ].join(";");
  /* HIB395_CLOSED_VIEWER_ROOT: CLOSED shadow root. Other extensions (Imagus Reborn) looked inside the open one, took the viewer's own picture for a
   * page image and opened their popup of it (it appeared behind the window and again after closing). HIB keeps direct references to its elements. */
  const root=host.attachShadow({mode:"closed"});
  const stage=document.createElement("div");
  stage.style.cssText=[
   "all:initial","position:absolute","left:0","right:0","top:24px",
   "bottom:0","overflow:hidden",
   "z-index:2","pointer-events:none"
  ].join(";");
  // One black viewing frame; not a second image renderer.
  const backing=document.createElement("div");
  backing.style.cssText=[
   "all:initial","position:absolute","background:#080808",
   "box-sizing:border-box","pointer-events:auto"
  ].join(";");
  /* HIB 3.1.315: Black WINDOW surface surrounding the image, including
   * a fixed control ledge. Not a draggable titlebar or a zoom target.
   * The image itself and its URL selection are left untouched. */
  const windowChrome=document.createElement("div");
  windowChrome.style.cssText=[
   "all:initial","position:absolute","display:none",
   "background:#000","box-sizing:border-box",
   "pointer-events:none","z-index:4"
  ].join(";");
  // Visible window outline, separate from the displayed image.
  const windowOutline=document.createElement("div");
  windowOutline.style.cssText=[
   "all:initial","position:absolute",
   "box-sizing:border-box","pointer-events:none",
   "border:2px solid #080808",
   "box-shadow:inset 0 0 0 1px #111,0 4px 18px #0009",
   "z-index:4","display:none"
  ].join(";");
   const videoElement=document.createElement("video");
   videoElement.controls=true;
   videoElement.playsInline=true;
   videoElement.preload="none";
   videoElement.style.cssText=[
    "position:absolute","inset:0","width:100%","height:100%",
    "object-fit:contain","background:#080808","display:none",
    "pointer-events:auto","z-index:1"
   ].join(";");
   const videoPlay=document.createElement("button");
   videoPlay.type="button";
   videoPlay.textContent="▶  Play Video Preview";
   videoPlay.title="Play preview inside HIB Gallery";
   videoPlay.style.cssText=[
    "all:initial","position:absolute","left:50%","top:50%",
    "transform:translate(-50%,-50%)","z-index:2",
    "background:#17171de8","color:white","font:600 17px system-ui",
    "padding:18px 26px","border:1px solid #777",
    "border-radius:10px","cursor:pointer","pointer-events:auto",
    "display:none","box-shadow:0 3px 20px #000c"
   ].join(";");
   const image=document.createElement("img");
  image.draggable=false;image.alt="HIB image";
  image.style.cssText=[
   "all:initial","position:absolute","display:block","max-width:none",
   "max-height:none","object-fit:contain","box-sizing:border-box",
   "background:#111","cursor:grab","touch-action:none",
   "user-select:none","pointer-events:auto"
  ].join(";");
  /* HIB 3.1.312: no visible bar - this is now just an invisible positioning strip. Its children
   * (counter, then the two buttons) already lay out left/right via flex + counter's own
   * margin-right:auto, so removing the background/border leaves the bold counter and the two
   * buttons floating directly over the image with nothing connecting them. */
  const toolbar=document.createElement("div");
  toolbar.style.cssText=[
   "all:initial","position:absolute","left:0","top:0","height:22px",
   "box-sizing:border-box","display:flex","align-items:center",
   "gap:2px","padding:1px",
   "z-index:5","pointer-events:none"
  ].join(";");
  const counter=document.createElement("span");
  counter.style.cssText=[
   "all:initial","color:#ffe36a","font:800 15px system-ui",
   "pointer-events:none",
   /* HIB 3.1.312: readable over any image content now that there is no bar background behind it */
   "text-shadow:0 1px 3px #000,0 0 6px #000"
  ].join(";");
  /* HIB 3.1.333: the top bar had the counter on the left, the buttons flush right, and a lot of
   * unused black space between them - put it to use. A real title (the post/page's own title,
   * when the caller knows one - see setTitle()) sits right next to the counter, and the current
   * image's resolution (already shown in the counter since 3.1.332) moves to dead center. */
  const titleEl=document.createElement("span");
  titleEl.style.cssText=[
   "all:initial","color:#eee","font:600 13px system-ui","margin-left:8px",
   /* counter used to carry margin-right:auto to push full/dismiss to the toolbar's right edge -
    * that job moves here now that titleEl sits between them in the same flex row. */
   "margin-right:auto",
   "overflow:hidden","text-overflow:ellipsis","white-space:nowrap","max-width:40vw",
   "pointer-events:none","text-shadow:0 1px 3px #000,0 0 6px #000"
  ].join(";");
  const resEl=document.createElement("span");
  resEl.style.cssText=[
   "all:initial","position:absolute","top:0","color:#cfd6e6","font:600 13px system-ui",
   "pointer-events:none","text-shadow:0 1px 3px #000,0 0 6px #000","z-index:5"
  ].join(";");
  const makeButton=(symbol,title)=>{
   const el=document.createElement("button");
   el.type="button";el.textContent=symbol;el.title=title;
   el.style.cssText=[
    "all:initial","display:grid","place-items:center","height:20px",
    "width:31px","box-sizing:border-box","background:#242428",
    "border:1px solid #505050","border-radius:3px",
    "color:#fff","font:16px system-ui","cursor:pointer",
    "pointer-events:auto"
   ].join(";");
   // Equal neutral controls; blue only identifies the actively hovered/focused action.
   // Do not let arrow buttons inherit this chrome styling.
   const normal=()=>{el.style.background="#242428";el.style.borderColor="#505050"};
   const active=()=>{el.style.background="#176bd3";el.style.borderColor="#3189f5"};
   if(title==="Enter fullscreen"||title==="Close image"){
    el.addEventListener("mouseenter",active);
    el.addEventListener("mouseleave",normal);
    el.addEventListener("focus",active);
    el.addEventListener("blur",normal);
   }
   el.addEventListener("pointerdown",e=>e.stopPropagation());
   return el;
  };
  const full=makeButton("⛶","Enter fullscreen");
  const dismiss=makeButton("×","Close image");
  const makeArrow=(symbol,title)=>{
   const el=makeButton(symbol,title);
   el.style.cssText=[
    "all:initial","position:absolute","display:grid",
    "place-items:center","width:88px","height:84px",
    "box-sizing:border-box","color:#fff","font:38px system-ui",
    "border:1px solid rgba(255,255,255,.16)",
    "border-radius:5px","background:rgba(85,85,85,.14)",
    "opacity:.35","transition:opacity 150ms,background 150ms",
    "cursor:pointer","pointer-events:auto","z-index:4"
   ].join(";");
   const reveal=()=>{el.style.opacity=".95";el.style.background="rgba(85,85,85,.30)"};
   const hide=()=>{el.style.opacity=".35";el.style.background="rgba(85,85,85,.14)"};
   el.addEventListener("mouseenter",reveal);
   el.addEventListener("mouseleave",hide);
   el.addEventListener("focus",reveal);
   el.addEventListener("blur",hide);
   el.setAttribute("aria-label",title);
   return el;
  };
  const prev=urls.length>1?makeArrow("❮","Previous image"):null;
  const next=urls.length>1?makeArrow("❯","Next image"):null;
  const s={
    host,stage,image,videoElement,toolbar,counter,full,dismiss,prev,next,urls,
   gallery,index:clamp(o.index|0,0,urls.length-1),
   upgrades:o.upgrades||{},alts:o.alts,onClose:o.onClose,
   attempted:new Set(),upgraded:new Set(),closed:false,
   nw:Math.max(1,o.width||640),nh:Math.max(1,o.height||360),
   scale:1,panX:0,panY:0,drag:null,moved:false,
   fullscreen:false,saved:null,
   frameW:0,frameH:0,frameReady:false,
   userResized:false,userMoved:false,
   windowDx:0,windowDy:0,zoomRatio:1,
   fitScale:1,baseScale:1,
   title:typeof o.title==="string"?o.title:""
  };
  state=s;
  titleEl.textContent=s.title;
  const dimensions=()=>{
   const b=stage.getBoundingClientRect();
   return {x:b.left,y:b.top,w:b.width||innerWidth,h:b.height||innerHeight};
  };
  const fitRatio=(nw,nh,w,h)=>
   Math.min(w/Math.max(1,nw),h/Math.max(1,nh));

  // Choose the initial width from actual gallery image dimensions.
  // This scan runs once; it must never override a manual resize.
  // Saved display size controls initial GALLERY WINDOW geometry.
  // It never chooses a different image URL or network resolution.
  async function applyGalleryOpeningSize(){
   if(!gallery||state!==s)return;
   let saved;
   try{
    const data=await browser.storage.local.get(
     "hibV210GalleryDisplaySize"
    );
    saved=data.hibV210GalleryDisplaySize;
   }catch(error){
    console.warn("[HIB gallery size] Storage unavailable",String(error));
    return measureInitialGallery();
   }
   if(state!==s||s.userResized||s.userMoved)return;
   const preset=String(saved?.preset||"auto");
   if(preset==="auto")return measureInitialGallery();

   const b=dimensions();
   let width=0,height=0;
   if(preset==="original"){
    // Wait for the CURRENT image only; don't rescan the gallery.
    if(!(image.complete&&image.naturalWidth>0)){
     await new Promise(resolve=>{
      let finished=false;
      const done=()=>{
       if(finished)return;
       finished=true;
       clearTimeout(timeout);
       image.removeEventListener("load",done);
       image.removeEventListener("error",done);
       resolve();
      };
      const timeout=setTimeout(done,7000);
      image.addEventListener("load",done,{once:true});
      image.addEventListener("error",done,{once:true});
     });
    }
    width=image.naturalWidth||640;
    height=image.naturalHeight||360;
   }else if(preset==="custom"){
    width=Number(saved.width);
    height=Number(saved.height);
   }else{
    const pair=/^(\d{3,4})x(\d{3,4})$/.exec(preset);
    if(pair){
     width=Number(pair[1]);
     height=Number(pair[2]);
    }
   }
   if(state!==s||s.userResized||s.userMoved)return;
   if(!(width>=160&&height>=90))return measureInitialGallery();
   s.frameW=clamp(width,120,b.w*.95);
   s.frameH=clamp(height,90,b.h*.95);
   s.frameReady=true;
   if(image.complete&&image.naturalWidth>0)
    fitGalleryImage();
   else layout();
  }

  async function measureInitialGallery(){
   if(!gallery)return;
   let next=0,maxWidth=0,maxHeight=0,measured=0;
   const worker=async()=>{
    while(state===s&&next<urls.length){
     const url=urls[next++];
     const probe=new Image();
     const result=await new Promise(resolve=>{
      let finished=false;
      const finish=value=>{
       if(finished)return;
       finished=true;
       clearTimeout(timeout);
       probe.onload=null;probe.onerror=null;
       resolve(value);
      };
      const timeout=setTimeout(()=>finish(null),6000);
      probe.onload=()=>finish([probe.naturalWidth,probe.naturalHeight]);
      probe.onerror=()=>finish(null);
      probe.src=url;
      if(probe.complete&&probe.naturalWidth)
       finish([probe.naturalWidth,probe.naturalHeight]);
     });
     if(state!==s)return;
     if(result&&result[0]>0&&result[1]>0){
      const b=dimensions();
      // Fit each source image within the viewport, without distortion.
       // HIB 3.1.260: AUTO gallery size fills the available viewport,
       // including when a source is smaller than the display. The previous
       // Math.min(1, ...) prevented enlargement even when the user selected
       // automatic sizing. Explicit size presets and manual resizes are
       // handled elsewhere and remain unchanged.
       const ratio=fitRatio(result[0],result[1],b.w*.96,b.h*.94);
      maxWidth=Math.max(maxWidth,result[0]*ratio);
      maxHeight=Math.max(maxHeight,result[1]*ratio);
      measured++;
     }
    }
   };
   await Promise.all(Array.from(
    {length:Math.min(3,urls.length)},()=>worker()
   ));
   if(state!==s||s.userResized||s.userMoved)return;
   const b=dimensions();
   // The image scan selects INITIAL FRAME WIDTH ONLY.
   // Never calculate zoom from an uninitialized frame height.
   // A single image exactly determines its frame aspect ratio.
   // For galleries, retain the widest and tallest fitted dimensions.
   const autoWidth=measured?maxWidth:b.w*.96;
   const autoHeight=measured?maxHeight:b.h*.94;
   s.frameW=clamp(autoWidth,120,b.w*.96);
   s.frameH=clamp(autoHeight,90,b.h*.94);
   if(!(s.frameH>0))
    s.frameH=clamp(b.h*.8,90,b.h);
   s.frameReady=true;
   // Use the same fit function as a normal image load.
   // The current user zoom ratio remains independent.
   if(image.complete&&image.naturalWidth>0&&image.naturalHeight>0)
    fitGalleryImage();
   else
    layout();
  }

  function galleryBounds(){
   const b=dimensions();
   const fw=clamp(s.frameW||b.w*.8,120,b.w);
   const fh=clamp(s.frameH||b.h*.8,90,b.h);
    // Reserve the header INSIDE the viewport. A near-full-size window must
    // not put the black title ledge above the screen where it disappears.
    const x=clamp((b.w-fw)/2+s.windowDx,2,Math.max(2,b.w-fw-2));
    const y=clamp((b.h-fh)/2+s.windowDy,4,Math.max(4,b.h-fh-2));
   return {b,fw,fh,x,y};
  }

  function fitGalleryImage(){
   if(state!==s||!image.naturalWidth)return;
   s.nw=image.naturalWidth;
   s.nh=image.naturalHeight;
   const {fw,fh}=galleryBounds();
    // Keep a real 2px black reveal between the image and frame on all sides.
    s.fitScale=fitRatio(s.nw,s.nh,Math.max(1,fw-4),Math.max(1,fh-4));
   s.scale=clamp(s.fitScale*s.zoomRatio,.05,16);
   layout();
  }

  function layout(){
   if(state!==s)return;
   const b=dimensions();
   if(!s.fullscreen){
    const f=galleryBounds();
    const w=s.nw*s.scale,h=s.nh*s.scale;
    const x=f.x+(f.fw-w)/2+s.panX;
    const y=f.y+(f.fh-h)/2+s.panY;
    Object.assign(backing.style,{
     display:"block",left:f.x+"px",top:f.y+"px",
     width:f.fw+"px",height:f.fh+"px"
    });
    Object.assign(windowOutline.style,{
     display:"block",left:f.x+"px",top:f.y+"px",
     width:f.fw+"px",height:f.fh+"px"
    });
     // Persistent black window, with its compact title ledge ABOVE the image.
     // Chrome is outside the clipped stage and uses viewport coordinates.
     // Header is its OWN opaque black surface ABOVE the image stage.
     // Never draw a full-height overlay here: it would hide the image.
     Object.assign(windowChrome.style,{
      display:"block",left:(b.x+f.x-2)+"px",top:(b.y+f.y-24)+"px",
      width:(f.fw+4)+"px",height:"26px",
      border:"2px solid #080808",borderBottom:"0",
      background:"#080808"
     });
    Object.assign(image.style,{
     width:w+"px",height:h+"px",left:x+"px",top:y+"px"
    });
    const viewportW=host.clientWidth||innerWidth;
    const viewportH=host.clientHeight||innerHeight;
    toolbar.style.left=clamp(
     b.x+f.x,0,Math.max(0,viewportW-f.fw)
    )+"px";
    /* HIB 3.1.313: this placed the counter/buttons 24px ABOVE the window (in the strip reserved
     * for the old separate toolbar bar, overlapping the page's own header) instead of floating ON
     * the window's own top edge as asked. A small positive inset instead of -24 puts them over
     * the window's top edge. */
     toolbar.style.top=clamp(
      b.y+f.y-23,1,Math.max(1,viewportH-22)
     )+"px";
    toolbar.style.width=f.fw+"px";
    // HIB 3.1.333: centered in the same title strip, independent of image width/zoom/pan - same
    // left/top math as toolbar above, just horizontally centered instead of left-anchored.
    resEl.style.left=clamp(b.x+f.x+f.fw/2,0,viewportW)+"px";
    resEl.style.top=toolbar.style.top;
    resEl.style.transform="translateX(-50%)";
    if(prev&&next){
     // Fixed to the WINDOW, independent of image width, zoom or pan.
     // The displayed image can extend underneath either arrow.
     const aw=48,ah=68;
     const arrowY=f.y+Math.max(0,(f.fh-ah)/2);
     for(const arrow of [prev,next]){
      Object.assign(arrow.style,{
       width:aw+"px",
       height:ah+"px",
       fontSize:"32px",
       background:"rgba(15,15,15,.30)",
       borderColor:"rgba(255,255,255,.12)"
      });
     }
     prev.style.left=(f.x+4)+"px";
     next.style.left=(f.x+Math.max(0,f.fw-aw-4))+"px";
     prev.style.top=arrowY+"px";
     next.style.top=arrowY+"px";
    }



    // Clip the one shared image surface to the user-sized frame.
    const top=clamp(f.y,0,b.h);
    const left=clamp(f.x,0,b.w);
    const right=clamp(b.w-f.x-f.fw,0,b.w);
    const bottom=clamp(b.h-f.y-f.fh,0,b.h);
    stage.style.clipPath=`inset(${top}px ${right}px ${bottom}px ${left}px)`;
    return;
   }

   stage.style.clipPath="none";
   // HIB342_VIDEO_FRAME: retain video container in fullscreen.
    if(s.index===videoIndex){
     Object.assign(backing.style,{
      display:"block",left:"0px",top:"0px",
      width:"100%",height:"100%"
     });
    }else backing.style.display="none";
   windowOutline.style.display="none";
   windowChrome.style.display="none";

   const w=s.nw*s.scale,h=s.nh*s.scale;
   // windowDx/windowDy stay permanently 0 (HIB 3.1.312: nothing drags the window anymore) -
   // panX/panY (zoom-to-cursor, image drag) are what actually move the image.
   const x=(b.w-w)/2+s.panX+s.windowDx;
   const y=(b.h-h)/2+s.panY+s.windowDy;
   Object.assign(image.style,{
    width:w+"px",height:h+"px",left:x+"px",top:y+"px"
   });
   const viewportW=host.clientWidth||innerWidth;
   const viewportH=host.clientHeight||innerHeight;
   /* HIB 3.1.311/312: the toolbar used to track the IMAGE's live zoomed position/width (w/x
    * above), so it visibly shifted and resized on every zoom step even though nothing asked it to
    * move. It now tracks only the window's own base (fit-scale) size - never s.scale, panX/panY,
    * or windowDx/windowDy (always 0) - so it stays put through any amount of zooming. */
   const bw=s.nw*s.baseScale,bh=s.nh*s.baseScale;
   const bx=(b.w-bw)/2+s.windowDx,by=(b.h-bh)/2+s.windowDy;
   const barWidth=s.fullscreen?viewportW:
    Math.max(120,Math.min(bw,viewportW));
   toolbar.style.left=(s.fullscreen?0:
    clamp(b.x+bx,0,Math.max(0,viewportW-barWidth)))+"px";
   // HIB 3.1.313: +6 instead of -24, so this floats on the window's own top edge, not above it.
   toolbar.style.top=(s.fullscreen?0:
    clamp(b.y+by+1,0,Math.max(0,viewportH-22)))+"px";
   toolbar.style.width=barWidth+"px";
   // HIB 3.1.333: centered in the same strip, same left/top math as toolbar, just horizontal-centered.
   resEl.style.left=(s.fullscreen?viewportW/2:clamp(b.x+bx+bw/2,0,viewportW))+"px";
   resEl.style.top=toolbar.style.top;
   resEl.style.transform="translateX(-50%)";
   if(prev&&next){
    const aw=48,ah=68;
    const mid=Math.max(0,(b.h-ah)/2);
    for(const arrow of [prev,next]){
     Object.assign(arrow.style,{
      width:aw+"px",
      height:ah+"px",
      fontSize:"32px",
      background:"rgba(15,15,15,.30)",
      borderColor:"rgba(255,255,255,.12)"
     });
    }
    prev.style.left="4px";
    next.style.left=Math.max(0,b.w-aw-4)+"px";
    prev.style.top=mid+"px";
    next.style.top=mid+"px";
   }
  }
  function fit(){
   if(state!==s)return;
   s.nw=image.naturalWidth||s.nw;
   s.nh=image.naturalHeight||s.nh;
   if(!s.fullscreen){
    const b=dimensions();
    if(!s.frameReady){
     // HIB 3.1.260: Initial auto frame follows the same viewport-filling
     // ratio as measured gallery frames, with no natural-size upscaling cap.
     const ratio=fitRatio(s.nw,s.nh,b.w*.96,b.h*.94);
     s.frameW=clamp(s.nw*ratio,120,b.w*.96);
     s.frameH=clamp(s.nh*ratio,90,b.h*.94);
     s.frameReady=true;
    }
    fitGalleryImage();
    return;
   }
   const b=dimensions();
   const ratio=fitRatio(
    s.nw,s.nh,
    b.w*(s.fullscreen?1:.87),
    b.h*(s.fullscreen?1:.86)
   );
   s.scale=clamp(ratio,.01,16);
   s.baseScale=s.scale;   // HIB 3.1.311: the toolbar's own size/position is anchored to this, never to the live zoom scale
   s.panX=0;s.panY=0;s.moved=false;
   layout();
  }
  // HIB 3.1.285: Shared viewer, all gallery sources. Make multi-image
  // galleries unmistakable even when navigation arrows are out of sight.
  /* HIB 3.1.332: the resolution of the currently-shown image, read straight off the <img> element
   * (valid as soon as its "load" event has fired, before fitGalleryImage() has synced it into
   * s.nw/s.nh) rather than any resolver's own self-reported number, so it always matches what is
   * actually on screen. */
  // HIB 3.1.333: resolution moved out of the counter into its own centered element (resEl); the
  // counter now only ever shows the plain position/count text, same as before 3.1.332.
  const label=text=>{
   counter.textContent=text||
    (gallery&&urls.length>1?`GALLERY  ${s.index+1} / ${urls.length}`:`${s.index+1}/${urls.length}`);
    resEl.textContent=s.index===videoIndex
     ?"VIDEO PREVIEW"
     :(image.naturalWidth>0&&image.naturalHeight>0
       ?`${image.naturalWidth}×${image.naturalHeight}`:"");
  };
  function navigate(i){
   if(state!==s)return;
   s.index=(i+urls.length)%urls.length;
   s.attempted.clear();label();
   // Navigation never changes gallery frame size or zoom ratio.
   if(gallery){
    s.panX=0;s.panY=0;
   }else{
    s.moved=false;s.nw=640;s.nh=360;
   }
    videoElement.pause();
    videoElement.removeAttribute("src");
    videoElement.load();
    videoElement.style.display="none";
    image.style.visibility="visible";
    // HIB342_VIDEO_FRAME: video preview above image.
    const videoSelected=s.index===videoIndex;
    backing.style.zIndex=videoSelected?"3":"";
    backing.style.backgroundImage=videoSelected
     ? "url("+JSON.stringify(urls[s.index])+")" : "none";
    backing.style.backgroundSize=videoSelected?"contain":"";
    backing.style.backgroundPosition=videoSelected?"center":"";
    backing.style.backgroundRepeat=videoSelected?"no-repeat":"";
    videoPlay.style.display=videoSelected?"grid":"none";
    image.removeAttribute("src");
    image.src=urls[s.index];
  }
  function upgrade(){
   if(!gallery||state!==s)return;
   const initial=urls[s.index],list=s.upgrades[initial];
   if(!Array.isArray(list)||s.upgraded.has(initial))return;
   s.upgraded.add(initial);
   const index=s.index,base=image.naturalWidth;
   (async()=>{
    for(const url of list.slice(0,12)){
     if(state!==s||s.index!==index)return;
     if(!valid(url))continue;
     const probe=new Image();
     const ok=await new Promise(done=>{
      const timeout=setTimeout(()=>done(false),12000);
      probe.onload=()=>{clearTimeout(timeout);done(true)};
      probe.onerror=()=>{clearTimeout(timeout);done(false)};
      probe.src=url;
     });
     if(state!==s||s.index!==index)return;
     let removed=false;
     try{
      removed=/(?:^|\.)imgur\.com$/i.test(new URL(url).hostname)
       &&probe.naturalWidth===161&&probe.naturalHeight===81;
     }catch(_){}
     if(ok&&!removed&&probe.naturalWidth>=base){
      image.src=url;return;
     }
    }
   })().catch(()=>{});
  }
  image.addEventListener("load",()=>{
   if(state!==s)return;
   if(/(?:^|\.)imgur\.com$/i.test((()=>{
    try{return new URL(image.src).hostname}catch(_){return""}
   })())&&image.naturalWidth===161&&image.naturalHeight===81){
    image.dispatchEvent(new Event("error"));return;
   }
   label();
   if(!s.fullscreen)fitGalleryImage();
   else if(!s.moved)fit();
   upgrade();
  });
  image.addEventListener("error",()=>{
   if(state!==s)return;
   const original=urls[s.index];
   let alts=[];
   try{if(typeof s.alts==="function")alts=s.alts(original)||[]}catch(_){}
   for(const url of alts.slice(0,16)){
    const key=s.index+"|"+url;
    if(valid(url)&&!s.attempted.has(key)){
     s.attempted.add(key);image.src=url;return;
    }
   }
   label(`${s.index+1}/${urls.length} — could not load`);
  });
  // Gallery opens with WINDOW focus, regardless of pointer position.
  // A deliberate left-click on the image selects IMAGE zoom.
  s.wheelFocus=gallery?"frame":"image";
  function hib231Focus(kind){
   if(state!==s||!gallery)return;
   s.wheelFocus=kind;
   // HIB 3.1.312: the toolbar has no visible background anymore, so an outline on it would float
   // as a bare rectangle - the counter's own color change is the focus indicator now.
   counter.style.color=(gallery&&urls.length>1)?"#ffe36a":
    (kind==="frame"?"#ffd37a":"#eee");
  }
  /* HIB 3.1.266: Clicking anywhere on the webpage outside the
   * visible gallery immediately returns wheel/right-click focus to
   * the gallery WINDOW. The host covers the viewport but has
   * pointer-events:none outside the actual viewer; composedPath()
   * correctly distinguishes these clicks from image/frame clicks.
   * Never prevent the original page click.
   */
  if (gallery) {
   s.pageFocusListener=e=>{
    if (state!==s||e.button!==0||s.fullscreen)return;
    const path=typeof e.composedPath==="function"?e.composedPath():[];
    if (!path.includes(host)) hib231Focus("frame");
   };
   document.addEventListener("pointerdown",s.pageFocusListener,true);

   /* HIB 3.1.267: IMAGE focus lasts only while the pointer remains
    * on the image. Merely moving onto the title bar, black frame,
    * border, or surrounding webpage restores WINDOW focus.
    * Keep drag capture intact until the mouse button is released.
    * Use composedPath: events crossing Shadow DOM retarget to host.
    */
   s.pagePointerMoveListener=e=>{
    if(state!==s||s.fullscreen||s.wheelFocus!=="image"||s.drag)return;
    // Shadow DOM retargeting makes composedPath unreliable for pointer
    // events captured outside the viewer. Use the actual image rectangle.
    /* HIB395_FRAME_TAKES_FOCUS: IMAGE focus is kept everywhere INSIDE the window's picture area (the black backing, less its 2 px frame), also over
     * the empty space around a picture zoomed small; the frame, the title bar or the page outside the window gives focus back to the window. The
     * picture's own rectangle was used before: zoomed larger than the window it covered the frame and the page, so focus never came back. */
    const br=backing.getBoundingClientRect(),F=2;
    const r={left:br.left+F,top:br.top+F,right:br.right-F,bottom:br.bottom-F};
    let onBar=false;try{const tr=toolbar.getBoundingClientRect();onBar=tr.width>0&&e.clientX>=tr.left&&e.clientX<tr.right&&e.clientY>=tr.top&&e.clientY<tr.bottom;}catch(_){}
    if(onBar||e.clientX<r.left||e.clientX>=r.right||
       e.clientY<r.top||e.clientY>=r.bottom){
     hib231Focus("frame");
    }
   };
   document.addEventListener("pointermove",s.pagePointerMoveListener,true);
   /* HIB395_FRAME_TAKES_FOCUS: leaving the picture itself no longer drops image focus (see the pointer-move rule above) */
   // Losing pointer capture after a drag is not a focus change. The
   // pointermove/pointerleave handlers restore window focus on exit.
  }
  toolbar.addEventListener("pointerdown",e=>{
   if(state!==s||!gallery||e.button!==0)return;
   if(e.target.closest("button"))return;
   hib231Focus("frame");
  },true);
  image.addEventListener("pointerdown",e=>{
   if(state!==s||!gallery||e.button!==0)return;
   hib231Focus("image");
  },true);
  backing.addEventListener("pointerdown",e=>{
   if(state!==s||!gallery||e.button!==0)return;
   hib231Focus("frame");
  },true);

  function hib231ImageZoom(e){
   if(state!==s)return;
   e.preventDefault();
   e.stopImmediatePropagation();
   if(!e.deltaY)return;
   const old=s.scale;
   const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?120:1);
   const factor=Math.exp(-Math.max(-240,Math.min(240,pixels))*0.00035);
   const ns=clamp(old*factor,.05,16);
   if(!(old>0))return;
   /* HIB 3.1.311/312: zoom-to-cursor (panX/panY) is for the IMAGE only. It used to also drag the
    * toolbar/window along with it, because the toolbar's position formula read panX/panY too;
    * the toolbar now reads only its own base size (never s.scale/panX/panY/windowDx/windowDy, the
    * last two always 0 since nothing moves the window anymore), so the window stays put through
    * any amount of zooming no matter where the cursor is. */
   const k=ns/old,b=dimensions();
   const f=!s.fullscreen?galleryBounds():null;
   const cx=f?b.x+f.x+f.fw/2+s.panX:b.x+b.w/2+s.panX;
   const cy=f?b.y+f.y+f.fh/2+s.panY:b.y+b.h/2+s.panY;
   // When the mouse has moved off the image, zoom at its center.
   const overImage=e.target===image;
   const px=overImage?e.clientX:cx;
   const py=overImage?e.clientY:cy;
   s.panX+=(px-cx)*(1-k);
   s.panY+=(py-cy)*(1-k);
   s.scale=ns;
   if(gallery)s.zoomRatio=ns/Math.max(.00001,s.fitScale);
   s.moved=true;
   layout();
  }

  stage.addEventListener("wheel",e=>{
   if(state!==s||gallery||!stage.contains(e.target))return;
   hib231ImageZoom(e);
  },{capture:true,passive:false});

  s.galleryWheelListener=e=>{
   if(state!==s||!gallery)return;
   /* HIB395_OUTSIDE_IS_WINDOW_FOCUS: while the viewer is open, the page outside the window belongs to the WINDOW (user rule): the wheel there resizes
    * the window instead of scrolling the page behind it. It used to be left to the page. */
   if(!e.composedPath().includes(host)&&(s.fullscreen||s.wheelFocus!=="frame"))return;
   if(s.wheelFocus==="frame"&&!s.fullscreen){
    handleFrameWheel(e);
   }else{
    hib231ImageZoom(e);
   }
  };
  window.addEventListener(
   "wheel",s.galleryWheelListener,{capture:true,passive:false}
  );

  image.addEventListener("pointerdown",e=>{
   if(e.button!==0)return;
   e.preventDefault();e.stopPropagation();
   s.drag={id:e.pointerId,x:e.clientX,y:e.clientY,
           px:s.panX,py:s.panY};
   image.setPointerCapture(e.pointerId);
   image.style.cursor="grabbing";
  });
  image.addEventListener("pointermove",e=>{
   if(!s.drag||e.pointerId!==s.drag.id)return;
   s.panX=s.drag.px+e.clientX-s.drag.x;
   s.panY=s.drag.py+e.clientY-s.drag.y;
   s.moved=true;layout();
  });
  for(const type of ["pointerup","pointercancel"])
   image.addEventListener(type,e=>{
    if(s.drag?.id===e.pointerId){
     s.drag=null;image.style.cursor="grab";
    }
   });
  function hib226ResetImage(){
    if(state!==s)return;
    s.panX=0;s.panY=0;s.drag=null;s.moved=false;
    if(gallery){
     s.zoomRatio=1;
     if(s.fullscreen)fit();
     else fitGalleryImage();
    }else fit();
   }
   image.addEventListener("dblclick",e=>{
    e.preventDefault();e.stopPropagation();
    hib226ResetImage();
   });
   /* HIB 3.1.317: The owner of a right-click is the current FOCUS MODE.
    * In fullscreen IMAGE mode is locked, so right-click only resets zoom.
    * Capture at window before the website or shadow-root close listeners.
    * Do not rely on a click landing on the image element: the viewer has
    * pointer-transparent overlay regions and pan can move the image.
    */
   s.viewerRightClick=e=>{
    if(state!==s||!gallery)return;
    /* HIB395_RIGHT_DOWN_ACTS: this right-click was already handled on its button-down (below); its contextmenu only must not reach the page */
    if(performance.now()-(s.rcActedAt||-1e9)<1500){e.preventDefault();e.stopImmediatePropagation();return;}
    const path=typeof e.composedPath==="function"?e.composedPath():[];
    const inside=path.includes(host);
    const fullActive=s.fullscreen||document.fullscreenElement===host;
    /* HIB395_OUTSIDE_IS_WINDOW_FOCUS: a right-click on the page outside the window closes the viewer (window focus) */
    if(!fullActive&&!inside&&s.wheelFocus!=="frame")return;
    // HIB 3.1.355: card/still viewers (not the native site gallery) close on a plain
    // right-click in window mode even after the image was left-clicked; holding the
    // right button 900 ms resets the image instead (suppresses the close).
    const cardMode=!nativeGallery;
    const heldReset=cardMode&&performance.now()-(s.hib355HoldFired||-Infinity)<1500;
    if(heldReset){e.preventDefault();e.stopImmediatePropagation();return;}
    const reset=fullActive||s.wheelFocus==="image";   /* HIB395_316_RIGHT_CLICK_RULE: as in 3.1.316, for every viewer (3.1.355 made card viewers always close) */
    if(fullActive)s.lastFullscreenRightDown=performance.now();
    // In normal window mode, right-click closes only when directed at
    // the actual viewer. Outside-page clicks remain webpage-owned.
    e.preventDefault();
    e.stopImmediatePropagation();
    if(reset)hib226ResetImage();
    else close();
   };
   window.addEventListener("contextmenu",s.viewerRightClick,true);
   /* Right-button down must not reach webpage close-on-mousedown hooks.
    * Do not preventDefault here; Firefox must still emit contextmenu.
    */
   s.viewerRightDown=e=>{
    if(state!==s||!gallery||e.button!==2)return;
    const fullActive=s.fullscreen||document.fullscreenElement===host;
    const path=typeof e.composedPath==="function"?e.composedPath():[];
    if(fullActive){
     s.lastFullscreenRightDown=performance.now();
     if(e.type==="pointerdown")hib226ResetImage();
     e.preventDefault();e.stopImmediatePropagation();
    }else if(e.type==="pointerdown"&&(path.includes(host)||s.wheelFocus==="frame")){
     /* HIB395_RIGHT_DOWN_ACTS: reset / close on the right button's DOWN, not on contextmenu. Imagus Reborn listens to mousedown + contextmenu on the
      * window before HIB: while it still holds a page picture with a larger alternative (a sieve match, e.g. the card the viewer was opened from) its
      * right-click loads that alternative and stops the contextmenu, so the viewer never got it ("right-click to close does nothing"). Cancelling the
      * pointerdown also cancels the mousedown / mouseup that follow, so Imagus does not start that load (nothing pops up after closing). */
     e.preventDefault();e.stopImmediatePropagation();
     s.rcActedAt=performance.now();
     if(s.wheelFocus==="image")hib226ResetImage();
     else{
      const swallow=ev=>{if(ev.button===2){ev.preventDefault();ev.stopImmediatePropagation();}window.removeEventListener("contextmenu",swallow,true);};
      window.addEventListener("contextmenu",swallow,true);
      setTimeout(()=>window.removeEventListener("contextmenu",swallow,true),1500);
      close();
     }
    }else if(path.includes(host)||performance.now()-(s.rcActedAt||-1e9)<1500)e.stopImmediatePropagation();
   };
   for(const eventName of ["pointerdown","mousedown","pointerup","mouseup","auxclick"])
    window.addEventListener(eventName,s.viewerRightDown,true);
   /* HIB 3.1.330: a plain right-click here sometimes needed two tries to register - held long
    * enough, it was reliable every time, so reset is now tied to HOLDING the right button rather
    * than the instant contextmenu event. The native menu is still always suppressed either way. */
   let hib330ResetHoldTimer=null;
   image.addEventListener("pointerdown",e=>{
    if(state!==s||nativeGallery||e.button!==2||s.fullscreen)return;
    clearTimeout(hib330ResetHoldTimer);
    hib330ResetHoldTimer=setTimeout(()=>{if(state===s){s.hib355HoldFired=performance.now();hib226ResetImage();}},900);
   });
   for(const type of ["pointerup","pointercancel","pointerleave"])
    image.addEventListener(type,()=>{clearTimeout(hib330ResetHoldTimer);});
   image.addEventListener("contextmenu",e=>{
    if(state!==s||nativeGallery)return;
    e.preventDefault();e.stopImmediatePropagation();
   });
  dismiss.addEventListener("click",e=>{
   e.preventDefault();e.stopPropagation();close(true);
  });
  full.addEventListener("click",e=>{
   e.preventDefault();e.stopPropagation();
   if(document.fullscreenElement===host)
    document.exitFullscreen().catch(()=>{});
   else if(!document.fullscreenElement)
    host.requestFullscreen().catch(err=>
     console.warn("[HIB fullscreen]",String(err)));
  });
  s.fullListener=()=>{
   if(state!==s)return;
   const active=document.fullscreenElement===host;
   if(active===s.fullscreen)return;
   if(active){
    s.saved={scale:s.scale,panX:s.panX,panY:s.panY,moved:s.moved};
    s.fullscreen=true;host.style.background="#080808";
    if(gallery)hib231Focus("image");
    full.textContent="▣";full.title="Exit fullscreen";
    fit();requestAnimationFrame(()=>requestAnimationFrame(fit));
   }else{
    s.fullscreen=false;
    if(gallery)hib231Focus("frame");
    host.style.background="transparent";
    full.textContent="⛶";full.title="Enter fullscreen";
    if(s.saved){Object.assign(s,s.saved);s.saved=null}
    layout();
   }
  };
  s.keyListener=e=>{
   if(state!==s)return;
   if(e.key==="Escape"&&document.fullscreenElement!==host){
    e.preventDefault();close();
   }else if(urls.length>1&&
            (e.key==="ArrowLeft"||e.key==="ArrowRight")){
    e.preventDefault();e.stopImmediatePropagation();
    navigate(s.index+(e.key==="ArrowLeft"?-1:1));
   }
  };
  s.resizeListener=()=>{
   if(state!==s)return;
   if(gallery&&!s.fullscreen&&image.complete&&image.naturalWidth>0)
    fitGalleryImage();
   else layout();
  };
  document.addEventListener("fullscreenchange",s.fullListener);
  document.addEventListener("keydown",s.keyListener,true);
  window.addEventListener("resize",s.resizeListener);
   if(window.visualViewport){
    window.visualViewport.addEventListener(
     "resize",s.resizeListener
    );
   }
  prev?.addEventListener("click",e=>{
   e.preventDefault();e.stopPropagation();navigate(s.index-1);
  });
  next?.addEventListener("click",e=>{
   e.preventDefault();e.stopPropagation();navigate(s.index+1);
  });
   videoPlay.addEventListener("click",event=>{
    event.preventDefault();
    event.stopPropagation();
    if(state!==s||s.index!==videoIndex||!preview)return;
    videoElement.src=preview.url;
    videoElement.style.display="block";
    image.style.visibility="hidden";
    videoPlay.style.display="none";
    videoElement.play().catch(error=>{
     if(state!==s||s.index!==videoIndex)return;
     console.warn("[HIB gallery video] Playback failed",String(error));
     videoElement.pause();
     videoElement.removeAttribute("src");
     videoElement.load();
     videoElement.style.display="none";
     image.style.visibility="visible";
     videoPlay.style.display="grid";
    });
   });
   // Keep video and Play inside the existing gallery frame.
   // Navigation arrows remain separate, above the frame contents.
   backing.style.isolation="isolate";
   backing.append(videoElement,videoPlay);
   stage.append(backing,image,windowOutline);
  if(prev)stage.append(prev);
  if(next)stage.append(next);
  /* HIB 3.1.312: the window no longer moves at all - only the image inside it does (zoom-to-
   * cursor, drag-to-pan). It always stays centered; frame-wheel resize already grows/shrinks it
   * symmetrically around that center (galleryBounds()/frameSize()), so there is nothing left for
   * a toolbar drag-handle to do. windowDx/windowDy stay permanently 0 now that nothing sets them. */

  // Gallery opens with frame-wheel focus; click the image to zoom it.
  // Click the title bar or black frame to return to frame-wheel resizing.
  function frameSize(width,height){
   if(state!==s||!gallery||s.fullscreen)return;
   const f=galleryBounds(),b=f.b;
   // Lock frame proportions during proportional resizing.
   // Either viewport limit stops BOTH dimensions.
   const currentW=f.fw,currentH=f.fh;
   const requestedRatio=Math.min(width/currentW,height/currentH);
   if(!Number.isFinite(requestedRatio)||requestedRatio<=0)return;
   const upperRatio=Math.min(b.w/currentW,b.h/currentH);
   const lowerRatio=Math.max(180/currentW,110/currentH);
   const ratio=clamp(requestedRatio,Math.min(lowerRatio,upperRatio),upperRatio);
   const w=currentW*ratio;
   const h=currentH*ratio;
   s.frameW=w;s.frameH=h;s.frameReady=true;
   s.userResized=true;
   s.windowDx=clamp(s.windowDx,-(b.w-w)/2,(b.w-w)/2);
   s.windowDy=clamp(s.windowDy,-(b.h-h)/2,(b.h-h)/2);
   // Preserve zoom ratio and pan; refit to resized frame.
   if(image.complete&&image.naturalWidth>0)
    fitGalleryImage();
   else layout();
  }
  // Mouse wheel on ANY part of the title bar resizes the frame.
  // Wheel on the image continues to control IMAGE zoom.
  counter.style.cursor=gallery?"default":"default";
  counter.title="Gallery image counter";
  toolbar.title=gallery
   ?"Window focus: wheel resizes frame; click image to zoom"
   :"Image viewer";
  function handleFrameWheel(event){
   if(state!==s||!gallery||s.fullscreen)return false;
   event.preventDefault();
   event.stopImmediatePropagation();
   const f=galleryBounds();
   const delta=event.deltaY;
   if(!delta)return true;
   // Each wheel step changes only FRAME width and height.
   const pixels=delta*(event.deltaMode===1?16:event.deltaMode===2?120:1);
   const factor=Math.exp(-Math.max(-240,Math.min(240,pixels))*0.00035);
   frameSize(f.fw*factor,f.fh*factor);
   return true;
  }

  toolbar.append(counter,titleEl,full,dismiss);
  root.append(windowChrome,stage,toolbar,resEl);
  document.documentElement.append(host);
  /* HIB395_VIEWER_HIDES_IMAGUS: once the picture is zoomed larger than the window, Imagus Reborn takes the viewer's own picture for a page image and
   * opens its own popup of it (captioned with the alt text "HIB image"), which then receives the wheel, drags and right-clicks. HIB already kept
   * Imagus hidden while its native gallery is open (hib_img_content.js hibImgSuppressImagus); every HIB viewer now does the same while it is open,
   * and gives Imagus's popup and loader their own display value back when it closes. */
  s.imagusSaved=new Map();
  /* Imagus Reborn keeps its popup inside a shadow root, so a plain getElementById never finds it (same deep search as hib_img_content.js
   * hibImgFindById); found elements are remembered so the tree is not walked again while they stay in the page. */
  const deepFind=(root,id,seen=new Set())=>{
   if(!root||seen.has(root))return null;seen.add(root);
   try{const d=root.querySelector("#"+id);if(d)return d;
    for(const n of root.querySelectorAll("*")){if(!n.shadowRoot||n===host)continue;const f=deepFind(n.shadowRoot,id,seen);if(f)return f;}}catch(_){}
   return null;
  };
  const imagusEls={};
  const hideImagus=()=>{
   if(state!==s)return;
   for(const id of ["imagus-popup","imagus-loader"]){
    let el=imagusEls[id];if(!el||!el.isConnected)el=imagusEls[id]=deepFind(document,id);if(!el)continue;
    if(!s.imagusSaved.has(el))s.imagusSaved.set(el,[el.style.getPropertyValue("display"),el.style.getPropertyPriority("display")]);
    if(el.style.getPropertyValue("display")!=="none"||el.style.getPropertyPriority("display")!=="important")el.style.setProperty("display","none","important");
   }
  };
  hideImagus();s.imagusTimer=setInterval(hideImagus,120);
  label();
  // HIB 3.1.281: The toolbar must never appear at its 96px placeholder
  // position. Keep the whole viewer invisible while the first image loads
  // and opening frame geometry is computed. A timeout handles broken URLs.
  const firstImageReady=new Promise(resolve=>{
   let settled=false;
   const finish=()=>{
    if(settled)return;
    settled=true;
    clearTimeout(timer);
    image.removeEventListener("load",finish);
    image.removeEventListener("error",finish);
    resolve();
   };
   const timer=setTimeout(finish,8000);
   image.addEventListener("load",finish);
   image.addEventListener("error",finish);
  });
  if(o.defer){
   // A deferred caller still supplies the image URL; its load commits
   // the same opening gate instead of showing a tiny toolbar first.
   layout();
  }else navigate(s.index);
  (async()=>{
   await firstImageReady;
   if(state!==s)return;
   if(gallery){
    let saved=null;
    try{
     const prefs=await browser.storage.local.get("hibV210GalleryDisplaySize");
     saved=prefs.hibV210GalleryDisplaySize;
    }catch(error){
     console.warn("[HIB gallery size] Storage unavailable",String(error));
    }
    if(state!==s)return;
    const preset=String(saved?.preset||"auto");
    if(preset==="auto"){
     // Avoid measuring all gallery images after the first paint.
     // Calculate frame dimensions once, using the opening image.
     const bounds=dimensions();
     const iw=image.naturalWidth||s.nw;
     const ih=image.naturalHeight||s.nh;
     const ratio=fitRatio(iw,ih,bounds.w*.96,bounds.h*.94);
     s.frameW=clamp(iw*ratio,120,bounds.w*.96);
     s.frameH=clamp(ih*ratio,90,bounds.h*.94);
     s.frameReady=true;
    }else{
     // Existing saved size policy; its own async wait has already
     // been satisfied by the first image load.
     await applyGalleryOpeningSize();
    }
    if(state!==s)return;
    if(image.naturalWidth>0)fitGalleryImage();
    else layout();
   }else{
    if(image.naturalWidth>0)fit();
    else layout();
   }
   if(state!==s)return;
   // Commit layout while hidden and show toolbar and image together.
   await new Promise(resolve=>requestAnimationFrame(resolve));
   if(state!==s)return;
   host.style.visibility="visible";
   host.style.opacity="1";
  })().catch(error=>{
   console.warn("[HIB viewer] Opening layout failed",String(error));
   if(state===s){layout();host.style.visibility="visible";host.style.opacity="1";}
  });
  hibImageDiagSession={
    host,image,
    mode:o.mode||'unknown',
    openedAt:new Date().toISOString(),
    initialIndex:Number(o.index)||0,
    imageCount:imageUrls.length
  };
  hibImageDiagUpdate();
  return {host,image,close,fit,
          // HIB 3.1.333: a caller (e.g. card_still_popup.js) often only learns the real page/post
          // title AFTER the viewer has already opened (it requires its own page fetch) - this lets
          // it update the title bar once that's known, same pattern as it already does for photo.src.
          setTitle:text=>{if(state===s){s.title=typeof text==="string"?text:"";titleEl.textContent=s.title;}},
          isCurrent:()=>state===s};
 }
 window.__HIB_SHARED_IMAGE_VIEWER__=Object.freeze({open,close});
})();
