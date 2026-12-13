/* ===== START VIDEO SECTION - UNIFIED PLAYER WINDOW (unified_player.js) - VIDEO FINAL (RC507) =====
 * The page-side shell of the HIB player: the window (title bar, close button, minimum width 640 px), the iframe that runs hib101_player.js, the message bridge to it,
 * settings pushed to it (bar opacity, jump, volume step, size), keyboard relay for page-focused keys, subtitles hand-over, and the fresh-link relay
 * (hib-need-fresh-source / hib-fresh-source) that lets the player ask the hover code for a new address. The player takes keyboard focus when it opens (RC507).
 * ===== */
/* HIB 1.0.1 TEST: one shell, one iframe player, two interchangeable media engines. */
(() => {
  if (window.__hibUnifiedPlayerOpen) return;
  /* 3.1.389: TITLE FROM THE EPISODE ADDRESS. /otonari-no-nie-episode-2 or /watch/series/episode-2 -> "Otonari no Nie - 2" (the series' spelling taken from the card text when the
   * same words are there). Card texts often run labels together ("EP 2 Raw Otonari no Nie 2026 · 1080p · Raw"). Without such an address the card text is shown as before. */
  function hibTitleFromText(raw){
   const t=String(raw||'').replace(/[·•|]+/g,' ').replace(/\s+/g,' ').trim();
   const m=/(?:^|[\s\[(\-_])(?:episode|ep|eps)\.?\s*#?\s*([0-9]{1,4}(?:[.][0-9]+)?)(?![0-9])/i.exec(t);
   if(!m)return '';
   let series=(t.slice(0,m.index)+' '+t.slice(m.index+m[0].length))
    .replace(/(?<=^|[\s\[(])(?:raw|sub|subs|subbed|dub|dubbed|eng(?:lish)?\s*sub(?:bed|s)?|uncensored|censored|preview|trailer|hd|fhd|uhd|new)(?=[\s\])]|$)/gi,' ')
    .replace(/(?:^|\s)(?:19|20)[0-9]{2}(?=\s|$)/g,' ')
    .replace(/(?<=^|[\s\[(])(?:[0-9]{3,4}p|[248]k)(?=[\s\])]|$)/gi,' ')
    .replace(/[\[(]\s*[\])]/g,' ').replace(/\s+/g,' ').replace(/^[\s\-–—:,.]+|[\s\-–—:,.]+$/g,'').trim();
   if(!/[a-z]{2}/i.test(series))return '';
   return series+' - '+m[1].replace(/^0+(?=\d)/,'');
  }
  const hibNiceTitle=(raw,dest)=>{
   try{
    const parts=new URL(dest).pathname.split('/').filter(Boolean).map(x=>decodeURIComponent(x).replace(/\.[a-z0-9]{2,5}$/i,''));
    let e=null;
    for(let i=parts.length-1;i>=0&&!e;i--){
     let m=/^(.+?)[-_ ]+(?:episode|ep|eps)[-_ ]*([0-9]+(?:[.][0-9]+)?)(?:[-_ ].*)?$/i.exec(parts[i]);
     if(m&&/[a-z]/i.test(m[1])){e={slug:m[1],ep:m[2]};break;}
     m=/^(?:episode|ep)[-_ ]*([0-9]+(?:[.][0-9]+)?)$/i.exec(parts[i]);
     if(m&&i>0&&/[a-z]/i.test(parts[i-1])&&!/^(?:watch|video|videos|anime|hentai|series|play|stream|player)$/i.test(parts[i-1]))e={slug:parts[i-1],ep:m[1]};
    }
    if(!e)return hibTitleFromText(raw)||raw;
    const words=e.slug.split(/[-_ +]+/).filter(Boolean);
    let series='';
    const re=new RegExp(words.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('[\\s\\W_]*'),'i');const mm=re.exec(String(raw||''));if(mm)series=mm[0].trim();
    if(!series)series=words.map(w=>w.charAt(0).toUpperCase()+w.slice(1)).join(' ');
    return series+' - '+e.ep.replace(/^0+(?=\d)/,'');
   }catch(_){return hibTitleFromText(raw)||raw;}
  };
  const TAG='[HIB 1.0.1 core]', BRIDGE='hib-unified-v101', AUDIO='hibTestVideoPlaybackDefaults', SIZE='hibV210VideoDisplaySize';
  let active=null;
  /* HIB 3.0.7.7 RESUME POSITION: kept HERE, in the page script, for as long as the page itself lives. Closing and reopening the player (X, then right-click again) finds the
   * position; the tab being closed, reloaded or navigated away ends this script and with it the position, so the video is then detected again and plays from the beginning.
   * No background messages are involved, so nothing can go missing between the player window and the store. Key = episode page address (origin + path + query). */
  const hibResumeMap=(window.__hibResumeMap=window.__hibResumeMap||new Map());
  const hibResumeKey=u=>{try{const x=new URL(u);return x.origin+x.pathname+x.search;}catch(_){return String(u||'');}};
  /* HIB 3.0.7.11: the page script's map is backed by the TAB's session storage, so the position also survives a reload / navigation inside the same tab (the page script restarts then). It ends
   * with the tab (closing the tab or the browser). One small record per episode address, newest 50 kept. */
  const SS_KEY='hibResumePositions.v2';
  const ssRead=()=>{try{const o=JSON.parse(sessionStorage.getItem(SS_KEY)||'{}');return o&&typeof o==='object'?o:{};}catch(_){return {};}};
  const ssWrite=o=>{try{const k=Object.keys(o);if(k.length>50)for(const x of k.sort((a,b)=>(o[a].at||0)-(o[b].at||0)).slice(0,k.length-50))delete o[x];sessionStorage.setItem(SS_KEY,JSON.stringify(o));}catch(_){}};
  const hibResumeGet=key=>{const m=hibResumeMap.get(key);if(m)return m;const v=ssRead()[key];return v&&Number.isFinite(v.t)?v:null;};
  const hibResumeSet=(key,v)=>{hibResumeMap.set(key,v);if(hibResumeMap.size>100)hibResumeMap.delete(hibResumeMap.keys().next().value);const o=ssRead();o[key]={t:v.t,d:v.d,at:Date.now()};ssWrite(o);};
  const hibResumeDel=key=>{hibResumeMap.delete(key);const o=ssRead();if(key in o){delete o[key];ssWrite(o);}};
  const clamp=(v)=>Math.min(1,Math.max(0,Number.isFinite(+v)?+v:1));
  function open(spec) {
    if (active?.shell?.isConnected) { console.warn(TAG,'ALREADY_OPEN'); return false; }
    let media;
    try { media=new URL(String(spec?.url||'')); } catch (_) { console.warn(TAG,'INVALID_SOURCE_URL'); return false; }
    if (media.protocol!=='https:') { console.warn(TAG,'UNSAFE_SOURCE_PROTOCOL'); return false; }
    const engine=spec?.format==='dash'||/\.mpd(?:\/|$)/i.test(media.pathname)?'dash':spec?.format==='hls'||/\.m3u8(?:\/|$)/i.test(media.pathname)||/(?:^|\/)hls(?:\/|$)/i.test(media.pathname)?'hls':'html5'; // an extension-less /hls/ address is HLS too
    // Any source the scan verified is accepted (an address without a file extension included): the player's own preflight closes it cleanly if it cannot play.
    const shell=document.createElement('section');shell.id='hib-v101-player';
    shell.style.cssText='all:initial!important;position:fixed!important;display:block!important;left:50%!important;top:50%!important;transform:translate(-50%,-50%)!important;z-index:2147483647!important;box-sizing:border-box!important;background:#101016!important;color:white!important;border:1px solid #595961!important;border-radius:9px!important;overflow:hidden!important;box-shadow:0 12px 36px #000b!important;font:13px system-ui,sans-serif!important;';
    const header=document.createElement('div');header.style.cssText='position:relative;display:flex;align-items:center;gap:5px;height:34px;padding:0 8px;box-sizing:border-box;background:#25252a;color:white;';
    const heading=document.createElement('span');
    const siteName=String(spec?.site||location.hostname).replace(/^www\./,'');
    const rawEpisodeTitle=String(spec?.title||document.title||'Video')
      .replace(/\s+(?:thumbnail|poster|preview|cover)(?:\s+image)?\s*$/i,'');
    const episodeTitle=hibNiceTitle(rawEpisodeTitle,spec?.destination||location.href);
    const fullHeading=siteName+' • '+episodeTitle;
    heading.title=siteName+' • '+rawEpisodeTitle;
    heading.style.cssText='display:flex;align-items:flex-start;flex:0 1 auto;min-width:0;max-width:calc(50% - 18px);margin-right:auto;overflow:hidden;line-height:1.08;font-size:'+(fullHeading.length>75?'10px':fullHeading.length>45?'11px':'13px')+';';
    const siteLabel=document.createElement('span');
    siteLabel.textContent=siteName+' • ';
    siteLabel.style.cssText='flex:0 0 auto;white-space:nowrap;margin-right:4px;';
    const episodeLabel=document.createElement('span');
    episodeLabel.textContent=episodeTitle;
    episodeLabel.style.cssText='display:-webkit-box;flex:1 1 auto;min-width:0;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;overflow:hidden;text-overflow:ellipsis;overflow-wrap:anywhere;line-height:1.08;';
    heading.append(siteLabel,episodeLabel);

    const reset=document.createElement('button');reset.textContent='Reset';const capture=document.createElement('button');capture.textContent='Capture Diagnostics';capture.title='Download current player/HLS diagnostics';const close=document.createElement('button');close.textContent='✕';
     const fullscreenButton=document.createElement('button');
     fullscreenButton.textContent='⛶';
     fullscreenButton.title='Enter fullscreen';
     fullscreenButton.setAttribute('aria-label','Toggle HIB fullscreen');
    for(const button of [reset,capture,fullscreenButton,close]) button.style.cssText='padding:3px 9px;border:0;border-radius:4px;color:white;background:#404049;cursor:pointer;'
    /* Consistent accent for primary window controls, regardless of site CSS. */
    for(const button of [fullscreenButton,close]){
      button.style.setProperty('background-color','#1769d1','important');
      button.style.setProperty('color','#fff','important');
      button.style.setProperty('border','0','important');
    };
    // Volume step: how many points the Up / Down arrow keys change the volume (1-99). Saved for every video, read by the player.
    const stepBox=document.createElement('label');stepBox.title='How much the Up / Down arrow keys change the volume';stepBox.style.cssText='display:flex;align-items:center;gap:5px;font:12px system-ui,sans-serif;color:#8a93a3;white-space:nowrap;';
    const stepText=document.createElement('span');stepText.textContent='Volume step';
    const stepInput=document.createElement('input');stepInput.type='number';stepInput.min='1';stepInput.max='99';stepInput.step='1';stepInput.value='5';stepInput.setAttribute('aria-label','Volume step');
    stepInput.style.cssText='width:46px;padding:2px 4px;border:1px solid #595961;border-radius:4px;background:#101016;color:white;font:13px system-ui,sans-serif;';
    const readStep=v=>{const n=Math.round(Number(v));return Number.isFinite(n)?Math.min(99,Math.max(1,n)):5;};
    try{browser.storage.local.get('hibVolumeStep').then(d=>{if(d&&d.hibVolumeStep!=null)stepInput.value=String(readStep(d.hibVolumeStep));}).catch(()=>{});}catch(_){}
    stepInput.addEventListener('change',()=>{const n=readStep(stepInput.value);stepInput.value=String(n);try{browser.storage.local.set({hibVolumeStep:n}).catch(()=>{});}catch(_){}});
    for(const ev of ['keydown','keyup','keypress'])stepInput.addEventListener(ev,e=>e.stopPropagation());
    stepBox.append(stepText,stepInput);
    // Control-bar opacity and jump length, in the title bar like the Volume step: changed here they apply to this player at once (and are saved).
    const miniStyle='display:flex;align-items:center;gap:5px;font:12px system-ui,sans-serif;color:#8a93a3;white-space:nowrap;';
    const barBox=document.createElement('label');barBox.title='Control bar opacity (the bar stays in view while you change it)';barBox.style.cssText=miniStyle;
    const barText=document.createElement('span');barText.textContent='Bar';
    const barInput=document.createElement('input');barInput.type='range';barInput.min='0';barInput.max='100';barInput.step='5';barInput.value='70';barInput.setAttribute('aria-label','Control bar opacity');barInput.style.cssText='width:48px;margin:0;accent-color:#1769d1;';
    barBox.append(barText,barInput);
    const jumpBox=document.createElement('label');jumpBox.title='How far the Left / Right keys jump';jumpBox.style.cssText=miniStyle;
    const jumpText=document.createElement('span');jumpText.textContent='Jump';
    const jumpSel=document.createElement('select');jumpSel.setAttribute('aria-label','Jump seconds');jumpSel.style.cssText='padding:1px 3px;border:1px solid #595961;border-radius:4px;background:#101016;color:white;font:12px system-ui,sans-serif;';
    for(const sec of [5,10,15,20,25,30]){const o=document.createElement('option');o.value=String(sec);o.textContent=sec+'s';jumpSel.append(o);}
    jumpBox.append(jumpText,jumpSel);
    /* 3.1.384: how soon the control bar hides itself while the video plays (0 = never) */
    const hideBox=document.createElement('label');hideBox.title='How soon the controls hide while the video plays';hideBox.style.cssText=miniStyle;
    const hideText=document.createElement('span');hideText.textContent='Hide';
    const hideSel=document.createElement('select');hideSel.setAttribute('aria-label','Hide controls after');hideSel.style.cssText=jumpSel.style.cssText;
    for(const sec of [1,2,3,5,10,0]){const o=document.createElement('option');o.value=String(sec);o.textContent=sec?sec+'s':'Never';hideSel.append(o);}
    hideSel.value='2';hideBox.append(hideText,hideSel);
    try{browser.storage.local.get('hibPlayerHideSeconds').then(d=>{const h=Number(d.hibPlayerHideSeconds);if(d.hibPlayerHideSeconds!=null&&[1,2,3,5,10,0].includes(h))hideSel.value=String(h);}).catch(()=>{});}catch(_){}
    hideSel.addEventListener('change',()=>{try{browser.storage.local.set({hibPlayerHideSeconds:Number(hideSel.value)}).catch(()=>{});}catch(_){}});
    for(const ev of ['keydown','keyup','keypress'])hideSel.addEventListener(ev,e=>e.stopPropagation());
    try{browser.storage.local.get(['hibPlayerBarOpacity','hibPlayerJumpSeconds']).then(d=>{
      const b=Number(d.hibPlayerBarOpacity);if(Number.isFinite(b)&&d.hibPlayerBarOpacity!==null)barInput.value=String(Math.min(100,Math.max(0,Math.round(b/5)*5)));
      const j=Number(d.hibPlayerJumpSeconds);if(Number.isFinite(j)&&d.hibPlayerJumpSeconds!==null)jumpSel.value=String(Math.min(30,Math.max(5,Math.round(j/5)*5)));
    }).catch(()=>{});}catch(_){}
    barInput.addEventListener('input',()=>{try{browser.storage.local.set({hibPlayerBarOpacity:Number(barInput.value),hibPlayerBarPreviewUntil:Date.now()+4000}).catch(()=>{});}catch(_){}});
    jumpSel.addEventListener('change',()=>{try{browser.storage.local.set({hibPlayerJumpSeconds:Number(jumpSel.value)}).catch(()=>{});}catch(_){}});
    for(const el of [barInput,jumpSel])for(const ev of ['keydown','keyup','keypress'])el.addEventListener(ev,e=>e.stopPropagation());
    // Which add-on build this player belongs to (when two HIB add-ons are installed, only this build's Settings affect this player).
    const buildTag=document.createElement('span');
    try{buildTag.textContent='v'+browser.runtime.getManifest().version;buildTag.title='Host Imagus Bridge '+browser.runtime.getManifest().version+' - Settings in this toolbar change this player';}catch(_){buildTag.textContent='TEST';}
    buildTag.style.cssText='font:11px system-ui,sans-serif;color:#9aa3b5;white-space:nowrap;';
    /* 3.1.108 QUIETER: unlit names are much dimmer (only the lit one stands out), the rows are called SITE and HIB, the version is in the tooltip of "HIB Player", and the settings labels are softer.
     * 3.1.106 PLAYER LEDS. "HIB Player", and next to it two rows of small grey names; the name that applies is lit green, like an LED. The text never changes, only the lit name.
     *   PAGE   = the player type HIB recorded for this site (how the video was found): HTML5, JW Player, Video.js, Plyr, hls.js, dash.js, Shaka, Flowplayer, nPlayer, iframe.
     *   ENGINE = what HIB is using to play it: MP4 (a direct file played by the browser), HLS, DASH, HEVC (HIB's software decoder), FFMPEG (the optional companion).
     * The PAGE row is read from the saved site rules when the window opens; the ENGINE row is sent by the player and follows it. A narrow window hides the PAGE row. */
    /* 3.1.109 CHIPS. "HIB Player" and two small chips: SITE (the player type HIB recorded for this site) and HIB (the engine HIB is using). Hover or click the chips for the panel with every name, the ones in use lit.
     * Same information as before, but the bar shows only what is in use. */
    const ledBox=document.createElement('span');ledBox.style.cssText='display:flex;align-items:center;gap:8px;line-height:1;white-space:nowrap;flex:0 1 auto;min-width:0;margin:0 4px;cursor:pointer;';
    const ledTitle=document.createElement('span');ledTitle.textContent='HIB Player';ledTitle.style.cssText='font:600 12px system-ui,sans-serif;color:#e6e8ec;flex:0 0 auto;';ledTitle.title=buildTag.title;
    const pageEls={},engEls={};
    const mkRow=(label,tip,items,store)=>{const row=document.createElement('span');row.style.cssText='display:flex;gap:9px;font:600 10px system-ui,sans-serif;letter-spacing:.05em;align-items:center;';const lab=document.createElement('span');lab.textContent=label;lab.title=tip;lab.style.cssText='color:#4b5160;width:30px;flex:0 0 auto;';row.append(lab);for(const [id,text,tt] of items){const e=document.createElement('span');e.textContent=text;e.title=tt;e.style.cssText='color:#6b7280;transition:color .25s,text-shadow .25s;';store[id]=e;row.append(e);}return row;};
    const rowPage=mkRow('SITE','The player type HIB recorded for this site (how the video was found)',[['html5','HTML5','Plain HTML5 video on the page'],['jwplayer','JW PLAYER','JW Player'],['videojs','VIDEO.JS','Video.js'],['plyr','PLYR','Plyr'],['hlsjs','HLS.JS','hls.js (HLS on the page)'],['dashjs','DASH.JS','dash.js (MPEG-DASH on the page)'],['shaka','SHAKA','Shaka Player'],['flowplayer','FLOWPLAYER','Flowplayer'],['nplayer','NPLAYER','nPlayer'],['iframe','IFRAME','The video is in an embedded player frame']],pageEls);
    const rowEng=mkRow('HIB','The engine HIB is using to play it',[['mp4','MP4','Direct file (MP4, WebM and similar) played by the browser'],['hls','HLS','HLS stream (hls.js)'],['dash','DASH','MPEG-DASH stream (dash.js)'],['hevc','HEVC','HEVC played by the HIB software decoder'],['ffmpeg','FFMPEG','Converted by the optional FFmpeg companion']],engEls);
    const NAME={html5:'HTML5',jwplayer:'JW PLAYER',videojs:'VIDEO.JS',plyr:'PLYR',hlsjs:'HLS.JS',dashjs:'DASH.JS',shaka:'SHAKA',flowplayer:'FLOWPLAYER',nplayer:'NPLAYER',iframe:'IFRAME',mp4:'MP4',hls:'HLS',dash:'DASH',hevc:'HEVC',ffmpeg:'FFMPEG'};
    const chipSite=document.createElement('span'),chipEng=document.createElement('span');
    const paint=(chip,label,id)=>{const on=!!(id&&NAME[id]);chip.style.cssText='display:inline-flex;gap:5px;align-items:center;border-radius:10px;padding:3px 9px;font:600 10px system-ui,sans-serif;letter-spacing:.04em;'+(on?'background:#16321f;color:#5dff9a;':'background:#2a2a30;color:#6b7280;');chip.textContent='';const l=document.createElement('span');l.textContent=label;l.style.cssText=on?'color:#4b8f66;':'color:#4b5160;';const v=document.createElement('span');v.textContent=on?NAME[id]:'\u2014';chip.append(l,v);};
    const caret=document.createElement('span');caret.textContent='\u25be';caret.style.cssText='color:#6b7280;font:11px system-ui,sans-serif;';
    const panel=document.createElement('div');panel.style.cssText='display:none;position:absolute;top:36px;left:8px;z-index:5;background:#2d2d33;border:1px solid #3a3a42;border-radius:8px;padding:10px 14px;gap:8px;flex-direction:column;white-space:nowrap;box-shadow:0 8px 24px #000a;';panel.append(rowPage,rowEng);
    const lightUp=(els,id)=>{for(const k of Object.keys(els)){const on=k===id;els[k].style.color=on?'#5dff9a':'#6b7280';els[k].style.textShadow=on?'0 0 6px rgba(93,255,154,.9)':'none';}};
    const setLed=id=>{lightUp(engEls,id);paint(chipEng,'HIB',id);chipEng.title='HIB player engine in use: '+(id?String(id).toUpperCase():'starting');};
    const setPageLed=id=>{lightUp(pageEls,id);paint(chipSite,'SITE',id);chipSite.title=id?'Player type recorded for this site: '+id:'No player type is recorded for this site yet';};
    setLed(engine==='html5'?'mp4':(engine==='hls'||engine==='dash')?engine:'');setPageLed('');
    ledBox.append(ledTitle,chipSite,chipEng,caret);header.append(panel);
    /* 3.1.110 CLICK ONLY. The panel with every name opens with a click on the chips and closes with another click on them, a click elsewhere on the bar, or when the video takes the focus.
     * (Hovering used to open it, so a click on the chips closed it again at once.) */
    const openPanel=()=>{panel.style.left=Math.max(8,ledBox.getBoundingClientRect().left-header.getBoundingClientRect().left)+'px';panel.style.display='flex';};
    const closePanel=()=>{panel.style.display='none';};
    ledBox.style.cursor='pointer';ledBox.title='Click to show every player type';
    ledBox.addEventListener('click',()=>{if(panel.style.display==='flex')closePanel();else openPanel();});
    header.addEventListener('click',e=>{if(!ledBox.contains(e.target)&&!panel.contains(e.target))closePanel();});
    window.addEventListener('blur',closePanel);
    try{(async()=>{const d=new URL(String(spec?.destination||location.href),location.href);const st=await browser.storage.local.get(['hibRc133VerifiedSiteRules','hibRc284KnownPlayerEngines']);
     const fam=String(d.pathname||'/').split('/').filter(Boolean)[0]||'/';const r=((st.hibRc133VerifiedSiteRules||{})[d.hostname]||{}).cards?.[fam];const k=(st.hibRc284KnownPlayerEngines||{})[d.hostname];
     const id=(r&&r.verified&&r.kind!=='landing'&&r.engine)||(k&&k.engine)||'';if(pageEls[id])setPageLed(id);})().catch(()=>{});}catch(_){}
    /* CENTRED: the chips block sits at the exact centre of the bar when there is room (see 3.1.107). */
    /* Center the complete HIB Player + SITE + HIB group visually.
     * Only the episode title has adaptive font sizing.
     * Do not scale or hide player indicators. */
    const centerLed=()=>{try{
      const hr=header.getBoundingClientRect();
      if(!hr.width)return;

      ledBox.style.position='absolute';
      ledBox.style.left='50%';
      ledBox.style.top='0';
      ledBox.style.bottom='0';
      ledBox.style.margin='0';
      ledBox.style.flex='0 0 auto';
      ledBox.style.display='flex';
      ledBox.style.gap='5px';
      ledBox.style.whiteSpace='nowrap';
      ledBox.style.zIndex='1';
      ledBox.style.transform='translateX(-50%)';
      ledBox.style.transformOrigin='center center';

      chipSite.style.display='inline-flex';
      chipEng.style.display='inline-flex';
      caret.style.display='';

      chipSite.style.setProperty('padding','3px 6px','important');
      chipEng.style.setProperty('padding','3px 6px','important');

      /* Prevent the title from entering the center group. */
      const centerStart=(hr.width-ledBox.getBoundingClientRect().width)/2;
      heading.style.maxWidth=Math.max(50,centerStart-18)+'px';
    }catch(_){}};
    try{new ResizeObserver(centerLed).observe(shell);}catch(_){}
    setTimeout(centerLed,0);setTimeout(centerLed,400);setTimeout(centerLed,1500);
    header.append(heading,ledBox,barBox,jumpBox,hideBox,stepBox,fullscreenButton,close);
    /* HIB 3.1.68: the player's "Capture Diagnostics" button (it saves the player's trace to Downloads) is part of the title bar again whenever Diagnostics mode is on (Tools > Developer / Diagnostics page). */
    try{browser.storage.local.get('hibDiagMode').then(v=>{if(v&&v.hibDiagMode===true&&!capture.isConnected)header.insertBefore(capture,fullscreenButton);setTimeout(centerLed,0);}).catch(()=>{});}catch(_){}
    const frame=document.createElement('iframe');frame.src=browser.runtime.getURL('hib101_player.html');frame.title='HIB unified player';frame.setAttribute('allow','autoplay; fullscreen');frame.setAttribute('allowfullscreen','');frame.style.cssText='display:block;width:100%;aspect-ratio:16/9;border:0;background:#000;';
    header.style.setProperty('position','relative','important');header.style.setProperty('z-index','10','important');header.style.setProperty('overflow','visible','important');panel.style.setProperty('z-index','20','important');panel.style.setProperty('pointer-events','auto','important');frame.style.setProperty('position','relative','important');frame.style.setProperty('z-index','0','important');shell.append(header,frame);document.documentElement.append(shell);
    // RC104: preflight media before revealing the window; no duplicate stream request.
    /* HIB 3.0.7.8: a source reaching this point was just verified alive (right-click on a card tagged with its player type), so its window is shown AT ONCE instead of staying
     * invisible until the first frames play (dash.js / hls.js start-up took several seconds with nothing on screen). A stream that then proves unplayable still closes the window as before. */
    /* (every player type: the address that reaches here was verified by the scan, or is the page's own playing video) */
    let hibPreflightResolved=false;
    const hibPreflightTimer=setTimeout(()=>{if(!hibPreflightResolved&&!disposed){hibPreflightResolved=true;shell.style.removeProperty('visibility');heading.dataset.hibPlaybackStatus='Preflight pending: stream is still buffering';}},10000);
    const hibPreflightSuccess=()=>{if(hibPreflightResolved)return;hibPreflightResolved=true;clearTimeout(hibPreflightTimer);shell.style.removeProperty('visibility');};
    const hibPreflightFailure=(code)=>{if(hibPreflightResolved)return;hibPreflightResolved=true;clearTimeout(hibPreflightTimer);window.dispatchEvent(new CustomEvent('hib-verified-unplayable',{detail:{source:media.href,site:spec?.site||location.hostname,code}}));queueMicrotask(()=>{if(!disposed)dispose();});};
    let aspect=16/9,width=720,base=720,preset='auto';
    const maxWidth=()=>Math.max(200,Math.min(innerWidth-20,(innerHeight-62)*aspect));
    /* RC476: the WINDOW is never narrower than 640 px (the title bar, the close button and the control bar need that room); a tall/narrow video keeps its height and is centred with black side bars */ const place=v=>{width=Math.max(200,Math.min(maxWidth(),v));const W=Math.min(Math.max(640,width),innerWidth-20);shell.style.setProperty('width',Math.round(W)+'px','important');frame.style.aspectRatio=String(aspect*W/width);};
    const sizing=o=>{const map={'960x540':[960,540],'1280x720':[1280,720],'1920x1080':[1920,1080],'2560x1440':[2560,1440],'3840x2160':[3840,2160]};preset=o?.preset||'auto';const wh=/^(\d{3,4})x(\d{3,4})$/.exec(String(preset));const d=preset==='custom'?[Number(o.width),Number(o.height)]:map[preset]||(wh?[Number(wh[1]),Number(wh[2])]:null);aspect=d?.[0]>0&&d?.[1]>0?d[0]/d[1]:16/9;base=d?.[0]>0?d[0]:maxWidth();place(base);};
    const zoom=delta=>place(width*(delta<0?1.12:1/1.12));
    const onResize=()=>{if(document.fullscreenElement!==shell)place(preset==='auto'?maxWidth():width);};
    // Player settings (bar opacity, jump, volume step): read here and PUSHED to the player iframe, the same channel audio, size and subtitles use.
    const SETTING_KEYS=['hibPlayerBarOpacity','hibPlayerJumpSeconds','hibPlayerHideSeconds','hibVolumeStep','hibPlayerBarPreviewUntil'];
    const pushSettings=async()=>{
      try{const d=await browser.storage.local.get(SETTING_KEYS);if(disposed)return;send({type:'settings',barOpacity:d.hibPlayerBarOpacity,jump:d.hibPlayerJumpSeconds,hide:d.hibPlayerHideSeconds,volumeStep:d.hibVolumeStep,previewUntil:d.hibPlayerBarPreviewUntil});}catch(_){}
    };
    const onStorage=(change,area)=>{
      if(area!=='local'||active?.shell!==shell)return;
      if(change[SIZE])sizing(change[SIZE].newValue);
      if(SETTING_KEYS.some(k=>change[k]))pushSettings();
    };
    sizing(null);window.addEventListener('resize',onResize);browser.storage.onChanged.addListener(onStorage);
    browser.storage.local.get(SIZE).then(v=>{if(active?.shell===shell)sizing(v[SIZE]);}).catch(()=>{});
    let disposed=false,handshakeTimer=null,readySeen=false,sourceSent=false;
    const playerEvents=[];
    const recordEvent=(type,msg)=>{playerEvents.push({at:new Date().toISOString(),type,code:msg.code||null,detail:msg.detail||null});if(playerEvents.length>100)playerEvents.shift();};
    let capturePending=false,captureDone=false;
    const exportDiagnostics=async (playerSnapshot)=>{
      const report={schema:'hib-player-diagnostics-v2',capturedAt:new Date().toISOString(),page:location.href,episode:String(spec?.title||document.title),site:spec?.site||location.hostname,source:media.href,engine,player:playerSnapshot||null,events:playerEvents};
      try{await browser.storage.local.set({hibRc87LastPlayerCapture:report});}catch(e){console.warn(TAG,'CAPTURE_STORE_FAILED',String(e));}
      /* HIB 3.1.75: this click is what Firefox lets copy to the clipboard, so the copy is done here (never a download). */
      try{
        const text=JSON.stringify({schema:'hib-player-trace-v2',...(playerSnapshot||{}),pageEvents:playerEvents},null,1);
        let copied=false;
        try{await Promise.race([navigator.clipboard.writeText(text),new Promise((_,rej)=>setTimeout(()=>rej(new Error('clipboard timeout')),1500))]);copied=true;}
        catch(_){try{const ta=document.createElement('textarea');ta.value=text;ta.style.cssText='position:fixed;left:-9999px;top:0';document.body.appendChild(ta);ta.focus();ta.select();copied=!!document.execCommand('copy');ta.remove();}catch(_2){}}
        capturePending=false;captureDone=true;
        capture.textContent=copied?'Copied to clipboard':'Copy failed - see Diagnostics page';
        capture.title=copied?'The diagnostics are on the clipboard ('+Math.round(text.length/1024)+' KB)':'The clipboard was refused; open the add-on Diagnostics page and use Copy Current Tab Diagnostics';
        capture.style.background=copied?'#245b3a':'#842f32';
      }catch(e){console.warn(TAG,'CAPTURE_COPY_FAILED',String(e));}
      console.info('[HIB RC96] PLAYER_DIAGNOSTICS_CAPTURED',JSON.stringify({engine,source:media.href,entries:report.player?.history?.length||0}));
      capturePending=false;
    };
    capture.addEventListener('click',()=>{if(capturePending)return;capturePending=true;captureDone=false;capture.textContent='Capturing…';send({type:'capture-diagnostics'});setTimeout(()=>{if(capturePending){capturePending=false;capture.textContent='Capture timed out';capture.title='No response from player frame';capture.style.background='#842f32';}},10000);});
    const origin=new URL(frame.src).origin;
    const send=data=>{try {frame.contentWindow?.postMessage({bridge:BRIDGE,...data},origin);}catch(e){console.warn(TAG,'MESSAGE_SEND_FAILED',String(e));}};
    // RC444: the subtitle lookup (hover scan) can finish AFTER the player was opened. The hover code announces that with this event; the tracks are then sent to the
    // player (it ignores tracks it already has), so subtitles that arrive late are no longer lost (hstream.moe: .ass found a few seconds after the player opened).
    window.addEventListener('hib-animeid-subtitles-ready',()=>{if(!disposed&&sourceSent)void attachSubtitles();});
    const tryHandoff=()=>{if(disposed||sourceSent||!readySeen||!active?.audio)return;sourceSent=true;{const dest=spec?.destination||location.href;const saved=hibResumeGet(hibResumeKey(dest));
      /* HIB394_QUALITY_SOURCE_FRAME: the verified media's own frame (spec.referrer, e.g. a cross-origin embed host
       * like rule34video.com behind a wrapping page like nhentai34.com) may carry the page's quality/resolution list,
       * while the wrapping page (destination) never does. Offered as a second candidate, never a replacement: the
       * player tries destination first (the common case, same-origin pages), this only when that comes back empty. */
      let sourceFrame;try{const sf=new URL(spec?.referrer||'');if(sf.protocol==='https:'&&sf.href!==dest)sourceFrame=sf.href;}catch(_){}
      send({type:'open',url:media.href,engine,site:spec?.site||location.hostname,title:heading.textContent,audio:active.audio,destination:dest,sourceFrame,resumeAt:saved&&Number.isFinite(saved.t)?saved.t:undefined});}
      try{frame.focus();frame.contentWindow&&frame.contentWindow.focus();}catch(_){}   // RC507: the keyboard belongs to the player as soon as it opens (a site's own Left/Right page keys must not get the arrows)
      /* HIB395_SUBS_CALL_RESTORED: this call had slipped onto the end of the comment line above, so it never ran. Subtitles then only arrived when the
       * lookup finished AFTER the player was handed its source (the ready event below); a lookup that finished first was dropped = no subs, at random. */
      void attachSubtitles();
      if(!(spec?.subtitles?.tracks?.length)&&spec?.subtitles?.format==='ass'&&spec?.subtitles?.url){send({type:'ass-subtitle-url',url:spec.subtitles.url});}   // RC441: a track list replaces the single legacy subtitle
    };
    const onMessage=e=>{
      if(disposed||e.source!==frame.contentWindow||e.origin!==origin||e.data?.bridge!==BRIDGE)return;
      const msg=e.data;
      if(msg.type==='diagnostics-download'){
        capturePending=false;captureDone=true;capture.textContent=msg.ok?(msg.filename==='clipboard'?'Copied to clipboard':'Saved to Downloads'):'Capture failed';
        capture.title=msg.ok?'Saved: '+String(msg.filename||''):'Error: '+String(msg.error||'Unknown');
        capture.style.background=msg.ok?'#245b3a':'#842f32';
        console.info('[HIB RC91] DOWNLOAD_RESULT',JSON.stringify(msg));
        return;
      }
      if(msg.type==='diagnostics'){
        if(msg.automatic){
          const report={schema:'hib-player-diagnostics-v2',capturedAt:new Date().toISOString(),page:location.href,episode:String(spec?.title||document.title),site:spec?.site||location.hostname,source:media.href,engine,reason:msg.reason||'PLAYBACK_FAILURE',player:msg.report||null,events:playerEvents.slice()};
          browser.storage.local.set({hibRc89LastPlayerFailure:report}).then(()=>console.info('[HIB RC96] PLAYER_DIAGNOSTICS_AUTOSAVED',{reason:report.reason,history:report.player?.history?.length||0})).catch(e=>console.error('[HIB RC89] PLAYER_DIAGNOSTICS_STORE_FAILED',String(e)));
        }
        if(capturePending)void exportDiagnostics(msg.report);
        return;
      }
      if(msg.type==='diagnostic-event'){recordEvent('hls-diagnostic', {code:msg.event?.detail||'hls',detail:msg.event});return;}
      if(msg.type==='status'||msg.type==='error')recordEvent(msg.type,msg);
      if(msg.type==='status'){
       if(msg.code==='PLAYBACK_CONFIRMED'||msg.code==='HEVC_SOFTWARE'||msg.code==='HEVC_FAILED')hibPreflightSuccess();   /* 3.1.52: the software HEVC path needs a few seconds before the first picture: the window shows at once with its message (and stays open with the reason if it fails) */
       else if(['HLS_KEY_ACCESS_DENIED','HLS_INVALID_AES_KEY_RESPONSE','HLS_FORMAT_INCOMPATIBLE','HLS_FATAL','DASH_ERROR','MEDIA_ERROR'].includes(msg.code))hibPreflightFailure(msg.code);
      }
      if(msg.type==='error'&&['DASH_ERROR','MEDIA_ERROR'].includes(msg.code))hibPreflightFailure(msg.code);
      if(msg.type==='ready'){readySeen=true;if(handshakeTimer){clearInterval(handshakeTimer);handshakeTimer=null;}tryHandoff();pushSettings();}
      else if(msg.type==='status'){}
      else if(msg.type==='error'){console.warn(TAG,'ENGINE_ERROR',msg.code||'',msg.detail||'');heading.dataset.hibPlaybackStatus=String(msg.detail||msg.code||'Playback error');}
      else if(msg.type==='engine'){try{setLed(String(msg.led||''));}catch(_){}}   // 3.1.105: which engine is playing
      else if(msg.type==='volume'){}
      else if(msg.type==='aspect'&&Number(msg.width)>0&&Number(msg.height)>0&&preset==='auto'){aspect=msg.width/msg.height;place(maxWidth());}
      else if(msg.type==='wheel'&&Number.isFinite(msg.deltaY))zoom(msg.deltaY);
      else if(msg.type==='resume-pos'&&typeof msg.key==='string'&&Number.isFinite(msg.t)&&Number.isFinite(msg.d)){   // RC496: remembered by the page script (survives the iframe being removed)
       
       if(msg.t>=8)hibResumeSet(msg.key,{t:msg.t,d:msg.d});else hibResumeDel(msg.key);   // HIB 3.0.7.7/11: see hibResumeMap / sessionStorage
      }
      else if(msg.type==='need-fresh-source')window.dispatchEvent(new CustomEvent('hib-need-fresh-source',{detail:{source:media.href,why:String(msg.why||'')}}));   // RC486: the player's address ran out: the hover code looks for a new one
    };
    window.addEventListener('hib-fresh-source',ev=>{if(!disposed&&ev&&ev.detail&&ev.detail.url)send({type:'replace-source',url:ev.detail.url});});
    async function attachSubtitles(){try{if(spec?.subtitles?.tracks?.length){send({type:'subtitle-tracks',tracks:spec.subtitles.tracks,fonts:Array.isArray(spec.subtitles.fonts)?spec.subtitles.fonts:[]});return;}if(spec?.subtitles?.text?.replace(/^\uFEFF/,'').trimStart().startsWith('WEBVTT')){send({type:'subtitles',text:spec.subtitles.text.replace(/^\uFEFF/,''),label:spec.subtitles.label||'Subtitles'});return;}}catch(e){console.warn(TAG,'SUBTITLE_LOOKUP_FAILED',String(e));}}
    const dispose=()=>{if(disposed)return;disposed=true;try{browser.runtime.sendMessage({type:'hib-player-tab',open:false}).catch(()=>{});}catch(_){}clearTimeout(hibPreflightTimer);send({type:'destroy'});if(handshakeTimer)clearInterval(handshakeTimer);window.removeEventListener('message',onMessage);window.removeEventListener('keydown',keyboardRelay,true);window.removeEventListener('resize',onResize);document.removeEventListener('fullscreenchange',onFullscreenChange);if(document.fullscreenElement===shell)document.exitFullscreen().catch(()=>{});window.removeEventListener('pagehide',dispose);browser.storage.onChanged.removeListener(onStorage);shell.remove();if(active?.shell===shell)active=null;};
    /* RC509: the report asks the open player for its trace: relayed to the iframe, answered within 2.5 s (null if it does not answer). */
    const requestTrace=()=>new Promise(resolve=>{const t=setTimeout(()=>{window.removeEventListener('message',h);resolve(null);},2500);const h=e=>{if(e.source!==frame.contentWindow||!e.data||e.data.bridge!==BRIDGE||e.data.type!=='report-trace-result')return;clearTimeout(t);window.removeEventListener('message',h);resolve(e.data.report||null);};window.addEventListener('message',h);send({type:'report-trace'});});
    
     /* RC542: fullscreen the outer player shell without replacing the media. */
     const normalShellStyle=shell.style.cssText;
     const normalFrameStyle=frame.style.cssText;

     const onFullscreenChange=()=>{
       if(disposed)return;
       if(document.fullscreenElement===shell){
         const props={
           position:'fixed',
           left:'0',
           top:'0',
           transform:'none',
           width:'100vw',
           height:'100vh',
           'max-width':'none',
           'max-height':'none',
           'border-radius':'0',
           border:'0',
           margin:'0'
         };
         for(const [name,value] of Object.entries(props)){
           shell.style.setProperty(name,value,'important');
         }
         frame.style.setProperty('height','calc(100% - 34px)','important');
         frame.style.setProperty('aspect-ratio','auto','important');
         fullscreenButton.title='Exit fullscreen';
         fullscreenButton.setAttribute('aria-label','Exit HIB fullscreen');
       }else{
         shell.style.cssText=normalShellStyle;
         frame.style.cssText=normalFrameStyle;
         place(width);
         fullscreenButton.title='Enter fullscreen';
         fullscreenButton.setAttribute('aria-label','Enter HIB fullscreen');
       }
     };

     document.addEventListener('fullscreenchange',onFullscreenChange);

     fullscreenButton.addEventListener('click',()=>{
       if(disposed)return;
       if(document.fullscreenElement===shell){
         document.exitFullscreen().catch(e=>
           console.warn(TAG,'FULLSCREEN_EXIT_FAILED',String(e))
         );
       }else if(!document.fullscreenElement){
         shell.requestFullscreen().catch(e=>
           console.warn(TAG,'FULLSCREEN_ENTER_FAILED',String(e))
         );
       }
     });
     active={shell,dispose,audio:null,requestTrace};
    try{browser.runtime.sendMessage({type:'hib-player-tab',open:true}).catch(()=>{});}catch(_){}
    // RC88: close on pointerdown before page-level capture listeners can swallow the click.
    const closeNow=e=>{e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();dispose();};
    close.addEventListener('pointerdown',closeNow,true);
    close.addEventListener('click',closeNow,true);
    reset.addEventListener('click',()=>place(base));window.addEventListener('pagehide',dispose,{once:true});
    window.addEventListener('message',onMessage);
    // relays Space / arrow keys pressed while the PAGE has focus to the player (the player itself takes focus when it opens)
    const keyboardRelay=e=>{
      if(disposed||!shell.isConnected||e.altKey||e.ctrlKey||e.metaKey)return;
      if(![' ','Spacebar','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
      if(e.target instanceof Element&&e.target.closest('input,textarea,select,[contenteditable=true]'))return;
      // The player iframe handles keys when focused. Relay only page-focused keys.
      if(document.activeElement===frame)return;
      e.preventDefault();e.stopImmediatePropagation();send({type:'shortcut',key:e.key,repeat:!!e.repeat});
      toPlayer();   /* 3.1.124: the focus goes back to the player, so the next key is the player's own and never reaches the page */
    };
    /* 3.1.124 KEYBOARD STAYS WITH THE PLAYER. While the player is open the arrow / Space keys must never act on the page underneath (a site changes picture or page on Right arrow).
     * (1) the focus returns to the player after a relayed key and after a click anywhere on the player window; (2) the page's own key-UP and key-PRESS handlers for these keys are shut out too
     * (many sites act on keyup, and only keydown was caught before). Typing in a text field of the page is never touched. */
    const toPlayer=()=>{try{if(document.activeElement===frame)return;frame.focus();frame.contentWindow&&frame.contentWindow.focus();}catch(_){}};   // skip a no-op refocus: re-focusing an already-focused iframe still fires the parent page's own focus/blur handlers (reddit re-registers its manifest/icons on every one)
    const keyQuiet=e=>{
      if(disposed||!shell.isConnected||e.altKey||e.ctrlKey||e.metaKey)return;
      if(![' ','Spacebar','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
      if(e.target instanceof Element&&e.target.closest('input,textarea,select,[contenteditable=true]'))return;
      if(document.activeElement===frame)return;
      e.preventDefault();e.stopImmediatePropagation();
    };
    window.addEventListener('keyup',keyQuiet,true);window.addEventListener('keypress',keyQuiet,true);
    shell.addEventListener('pointerup',e=>{if(e.target instanceof Element&&e.target.closest('input,textarea,select,button,a'))return;toPlayer();},true);
    window.addEventListener('keydown',keyboardRelay,true);
    shell.addEventListener('wheel',e=>{if(e.target===frame)return;e.preventDefault();zoom(e.deltaY);},{passive:false});
    // Resolve defaults before iframe handoff, so initial media state is never stale.
    browser.storage.local.get(AUDIO).then(data=>{
      const setting=data[AUDIO]||{};const audio={volume:clamp(setting.volume),muted:setting.muted===true,boost:Number.isFinite(+setting.boost)&&+setting.boost>=0.01&&+setting.boost<=4?+setting.boost:1};   /* HIB395_LEVEL_CUT_AND_BOOST: below 1 = turned down */
      if(active?.shell!==shell)return;
      active.audio=audio;tryHandoff();
      let count=0;handshakeTimer=setInterval(()=>{if(disposed||++count>40){clearInterval(handshakeTimer);handshakeTimer=null;if(!disposed)console.error(TAG,'IFRAME_HANDSHAKE_TIMEOUT');return;}send({type:'request-ready'});},250);
      send({type:'request-ready'});
    }).catch(err=>{console.error(TAG,'GLOBAL_AUDIO_READ_FAILED',String(err));dispose();});
    return true;
  }

  /* ------------------------------------------------------------------------------------------------------------------------------
   * RC410  openCaptured(spec)  -  the same HIB player window as every other video, for a stream that has NO plain address.
   *
   * Used by hib_takeover.js ("Play with HIB") when the page plays through MediaSource (Mega, Google Drive, ...): the segments were
   * captured by hib_rc360_mse_observer.js and are replayed by the extension page hib_rc363_player.html. This function only builds the
   * WINDOW (same fixed, centered shell + title bar + close button as open() above); the segment player runs inside the iframe.
   *
   *   spec.tabId  (required)  id of THIS tab (the source tab whose captured segments are replayed). Obtained from the background.
   *   spec.title / spec.site  title-bar text.
   *   returns true if the window was opened, false if one is already open or tabId is invalid.
   *
   * Contract with the iframe (hib_rc410_embed.js, message bridge 'hib-rc410'):
   *   iframe -> page : {type:'aspect', width, height}   the real video size, so the window follows the video's shape
   *   page -> iframe : {type:'destroy'}                 stop driving the source video and free the MediaSource before removal
   * The source page keeps playing (muted, driven by the background) underneath: its own player is what produces the segments.
   * Closing the window (X or Escape) leaves the page exactly as it was.
   * ---------------------------------------------------------------------------------------------------------------------------- */
  function openCaptured(spec) {
    if (active?.shell?.isConnected) { console.warn(TAG,'ALREADY_OPEN'); return false; }
    const tabId=Number(spec?.tabId);
    if (!Number.isInteger(tabId)||tabId<0) { console.warn(TAG,'CAPTURED_NO_TAB'); return false; }
    const BRIDGE410='hib-rc410';
    const shell=document.createElement('section');shell.id='hib-v101-player';
    // Identical look to the URL player's window (kept as one string on purpose: change both places together).
    shell.style.cssText='all:initial!important;position:fixed!important;display:block!important;left:50%!important;top:50%!important;transform:translate(-50%,-50%)!important;z-index:2147483647!important;box-sizing:border-box!important;background:#101016!important;color:white!important;border:1px solid #595961!important;border-radius:9px!important;overflow:hidden!important;box-shadow:0 12px 36px #000b!important;font:13px system-ui,sans-serif!important;';
    const header=document.createElement('div');header.style.cssText='display:flex;align-items:center;gap:8px;height:34px;padding:0 8px;box-sizing:border-box;background:#25252a;color:white;';
    const heading=document.createElement('span');heading.textContent=String(spec?.site||location.hostname).replace(/^www\./,'')+' • '+String(spec?.title||document.title||'Video').replace(/\s+(?:thumbnail|poster|preview|cover)(?:\s+image)?\s*$/i,'').slice(0,100);heading.title=heading.textContent;heading.style.cssText='flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    const tag=document.createElement('span');tag.textContent='captured stream';tag.title='This page plays through MediaSource: HIB replays the segments it captured from the page';tag.style.cssText='font:11px system-ui,sans-serif;color:#9aa3b5;white-space:nowrap;';
    const close=document.createElement('button');close.textContent='\u2715';close.setAttribute('aria-label','Close HIB player');close.style.cssText='padding:3px 9px;border:0;border-radius:4px;color:white;background:#404049;cursor:pointer;';
    header.append(heading,tag,close);
    const frame=document.createElement('iframe');
    frame.src=browser.runtime.getURL('hib_rc363_player.html?embed=1&tab='+encodeURIComponent(tabId));
    frame.title='HIB captured-stream player';frame.setAttribute('allow','autoplay; fullscreen');frame.setAttribute('allowfullscreen','');
    frame.style.cssText='display:block;width:100%;aspect-ratio:16/9;border:0;background:#000;';
    shell.append(header,frame);document.documentElement.append(shell);
    // Size: as wide as fits the viewport at the video's aspect ratio (16:9 until the iframe reports the real size).
    let aspect=16/9,disposed=false;
    const place=()=>{const w=Math.max(320,Math.min(innerWidth-20,(innerHeight-62)*aspect,1280));const W=Math.min(Math.max(640,w),innerWidth-20);shell.style.setProperty('width',Math.round(W)+'px','important');frame.style.aspectRatio=String(aspect*W/w);};   // RC476: window at least 640 px wide
    place();window.addEventListener('resize',place);
    const origin=new URL(frame.src).origin;
    const onMessage=e=>{
      // Only the player iframe of THIS window, speaking our bridge, is trusted.
      if(disposed||e.source!==frame.contentWindow||e.origin!==origin||e.data?.bridge!==BRIDGE410)return;
      if(e.data.type==='aspect'&&Number(e.data.width)>0&&Number(e.data.height)>0){aspect=e.data.width/e.data.height;place();}
    };
    window.addEventListener('message',onMessage);
    const onKey=e=>{if(e.key==='Escape'&&!e.altKey&&!e.ctrlKey&&!e.metaKey){e.stopImmediatePropagation();dispose();}};
    window.addEventListener('keydown',onKey,true);
    const dispose=()=>{
      if(disposed)return;disposed=true;
      try{browser.runtime.sendMessage({type:'hib-player-tab',open:false}).catch(()=>{});}catch(_){}
      // Ask the iframe to release the source video / MediaSource first, then remove the window.
      try{frame.contentWindow?.postMessage({bridge:BRIDGE410,type:'destroy'},origin);}catch(_){}
      window.removeEventListener('message',onMessage);window.removeEventListener('keydown',onKey,true);window.removeEventListener('resize',place);
      setTimeout(()=>{try{shell.remove();}catch(_){}},180);
      if(active?.shell===shell)active=null;
    };
    active={shell,dispose,audio:null};
    try{browser.runtime.sendMessage({type:'hib-player-tab',open:true}).catch(()=>{});}catch(_){}
    // Close on pointerdown in the capture phase so page scripts cannot swallow the click (same approach as open()).
    const closeNow=e=>{e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();dispose();};
    close.addEventListener('pointerdown',closeNow,true);close.addEventListener('click',closeNow,true);
    window.addEventListener('pagehide',dispose,{once:true});
    console.info(TAG,'CAPTURED_PLAYER_OPEN',JSON.stringify({tabId}));
    return true;
  }
  window.__hibUnifiedPlayerOpenCaptured=openCaptured;
  /* RC411  openCapturedHere(opts)  -  open the captured-stream window for THIS tab if HIB holds its segments (or, with opts.wait, even before).
   * Used by every gesture that means "play this page's video in HIB" for a MediaSource page: the toolbar button (hib_takeover.js), the
   * right-click on a page video (hover_video_player.js) and the right-click inside an iframe (hib_rc411_capture_ui.js -> background ->
   * the message listener below). The tab id is asked from the background (a content script does not know its own tab id).
   * Resolves true if the window was opened, false if nothing is captured (and not wait mode) / a window is already open. */
  async function openCapturedHere(opts) {
    if (active?.shell?.isConnected) return false;
    const cap = await browser.runtime.sendMessage({ type: 'hib-rc387-capture-info' }).catch(() => null);
    if (!(cap && cap.ok)) return false;
    /* WAIT MODE (opts.wait, used by right-click): nothing is captured yet, e.g. the page's player has not started. Open the window anyway:
     * the embedded player shows "Buffering" and its own Load keeps asking for the first segments until they exist (hib_rc410_embed.js),
     * exactly what the old diagnostic tab did. Only when capturing is switched on; otherwise nothing could ever arrive. */
    if (!cap.hasInit && !(opts && opts.wait && cap.enabled)) return false;
    return openCaptured({ tabId: cap.tabId, title: document.title, site: location.hostname });
  }
  window.__hibUnifiedPlayerOpenCapturedHere = openCapturedHere;
  // The background asks the TOP frame to open the window when the right-click happened inside an iframe (Google Drive).
  browser.runtime.onMessage.addListener(m => {
    if (m && m.type === 'hib-rc387-open-window') return openCapturedHere({ wait: true });   // right-click: open at once, buffer in the window
    if (m && m.type === 'hib-report-player-trace') return active && active.requestTrace ? active.requestTrace() : undefined;   // RC509: Report Issue / Submit Request
    return undefined;
  });

  window.__hibUnifiedPlayerOpen=open;
  window.__hibUnifiedPlayerIsOpen=()=>Boolean(active?.shell?.isConnected);
  console.info(TAG,'Unified iframe/controller loaded');
})();
/* ===== END VIDEO SECTION - UNIFIED PLAYER WINDOW (unified_player.js) - VIDEO FINAL (RC507) ===== */
