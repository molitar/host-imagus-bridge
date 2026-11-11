/* HIB - Reddit videos in the HIB player.
 * Runs on reddit.com only (manifest content script, top frame). Follows HIB's own video setting for the site (Scan Site for Videos / video site).
 * Two kinds of video post: Reddit-hosted (v.redd.it: the post's own data gives the stream, HLS with sound / DASH / mp4) and RedGIFs links (redgifs.com/watch/<id>: RedGIFs' public
 * API, through the background, gives the mp4). Right-click (HIB's usual gesture) on such a post opens the file in the HIB player (window.__hibUnifiedPlayerOpen). The same lookup
 * feeds HIB's hover scan (window.__hibExternalSource, used by hover_video_player.js): the card gets its "-" mark without a hidden scan tab. Shift + right-click = the browser's
 * own menu. Hover stays with Imagus Reborn. Other posts (YouTube, pictures, galleries ...) are never touched here. Every step is traced (diagnostics: RC386_IMG_REDDIT_VIDEO_*). */
(() => {
  "use strict";
  if (window.__hibRedditVideoLoaded || !/(^|\.)reddit\.com$/i.test(location.hostname)) return;
  window.__hibRedditVideoLoaded = true;
  const TAG = "[HIB Reddit video]";
  const trace = (ev, detail) => { try { browser.runtime.sendMessage({ type: "hib-rc360-log", event: "RC386_IMG_REDDIT_VIDEO_" + ev, detail: Object.assign({ t: Math.round(performance.now()) }, detail || {}) }).catch(() => {}); } catch (e) {} };
  const EXT = /(^|\.)redgifs\.com$/i;
  let enabled = false;
  /* on = HIB's video setting for this site (Scan Site for Videos / video site, in the toolbar popup or Manage Sites). Off = nothing here; Imagus Reborn handles the videos. */
  const refresh = async () => {
    try {
      const d = await browser.storage.local.get(["hibRc139ScanVideoHosts", "enabledSites"]);
      const norm = h => String(h || "").toLowerCase().replace(/^www\./, "");
      enabled = Object.entries(d.hibRc139ScanVideoHosts || {}).some(([k, v]) => v === true && /(^|\.)reddit\.com$/.test(norm(k)))
        || (Array.isArray(d.enabledSites) ? d.enabledSites : []).some(x => /(^|\.)reddit\.com$/.test(norm(typeof x === "string" ? x : x && (x.host || x.domain))));
    } catch (e) { enabled = false; }
    trace("READY", { enabled, page: location.pathname.slice(0, 80) });
  };
  refresh();
  try { browser.storage.onChanged.addListener((ch, area) => { if (area === "local" && (ch.hibRc139ScanVideoHosts || ch.enabledSites)) refresh(); }); } catch (e) {}

  const POST = '.thing[data-fullname^="t3_"], [data-fullname^="t3_"], shreddit-post, [id^="t3_"]';
  const MEDIA = 'video, shreddit-player, shreddit-player-2, img, a.thumbnail, .thumbnail, .expando-button, [slot="post-media-container"], [slot="thumbnail"], .media-preview-content, .expando';
  const cache = new Map();                       /* post id -> {hls,dash,mp4,title} | null (not a Reddit-hosted video) */
  const idOf = th => String(th.getAttribute("data-fullname") || th.getAttribute("id") || "").replace(/^t3_/, "").replace(/[^a-z0-9].*$/i, "");
  const domainOf = th => String(th.getAttribute("data-domain") || th.getAttribute("domain") || "").toLowerCase();
  /* the page markup says: a Reddit-hosted video? (true / false / null = cannot tell) */
  function markup(th) {
    const dom = domainOf(th);
    if (dom) return dom === "v.redd.it" || EXT.test(dom);
    if (/^video/i.test(String(th.getAttribute("post-type") || ""))) return true;
    try { if (th.querySelector("video, shreddit-player, shreddit-player-2, .expando-button.video, .expando-button.video-muted")) return true; } catch (e) {}
    return null;
  }
  function streams(d) {
    if (!d) return null;
    const m = d.media || d.secure_media || (d.crosspost_parent_list && d.crosspost_parent_list[0] && (d.crosspost_parent_list[0].media || d.crosspost_parent_list[0].secure_media)) || {};
    const v = m.reddit_video;
    if (!v) return null;
    const https = u => /^https:\/\//i.test(String(u || "")) ? String(u) : "";
    const out = { hls: https(v.hls_url), dash: https(v.dash_url), mp4: https(v.fallback_url), title: String(d.title || "") };
    return out.hls || out.dash || out.mp4 ? out : null;
  }
  /* a RedGIFs link -> its mp4, through the background (RedGIFs' API) */
  async function external(link, title) {
    let host = ""; try { host = new URL(link).hostname; } catch (e) { return null; }
    if (!EXT.test(host)) return null;
    try {
      const r = await browser.runtime.sendMessage({ type: "hib-redgifs-source", url: link });
      trace("REDGIFS", { link: String(link).slice(0, 120), ok: !!(r && r.ok), error: r && r.error, file: r && r.url ? String(r.url).slice(0, 120) : "" });
      return r && r.ok && r.url ? { hls: "", dash: "", mp4: r.url, title: String(title || ""), ref: "https://www.redgifs.com/" } : null;
    } catch (e) { trace("REDGIFS", { link: String(link).slice(0, 120), error: String(e).slice(0, 100) }); return null; }
  }
  async function load(id) {
    if (cache.has(id)) return cache.get(id);
    let res = null;
    const kid = x => x && x.data && x.data.children && x.data.children[0] && x.data.children[0].data;
    for (const path of ["/by_id/t3_" + id + ".json?raw_json=1", "/comments/" + id + ".json?raw_json=1"]) {
      try {
        const r = await fetch(location.origin + path, { credentials: "include" });
        if (!r.ok) continue;
        const j = await r.json();
        const d = kid(j) || (Array.isArray(j) ? kid(j[0]) : null);
        if (d) { res = streams(d) || await external(d.url_overridden_by_dest || d.url || "", d.title); break; }
      } catch (e) {}
    }
    cache.set(id, res);
    console.info(TAG, "POST", id, res ? { hls: !!res.hls, dash: !!res.dash, mp4: !!res.mp4 } : "not a Reddit-hosted / RedGIFs video");
    trace("POST", { id, hls: !!(res && res.hls), dash: !!(res && res.dash), mp4: !!(res && res.mp4) });
    return res;
  }
  /* what the pointer is on: {th,id} when it is the picture / player area of a possible Reddit video post */
  function targetOf(ev) {
    if (!enabled || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return null;
    if (ev.type !== "contextmenu" && ev.button !== 2) return null;
    const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
    let th = null, media = false;
    for (const el of path) {
      if (!(el instanceof Element)) continue;
      if (!media) { try { if (el.matches(MEDIA)) media = true; } catch (e) {} }
      if (!th) { try { if (el.matches(POST)) th = el; } catch (e) {} }
    }
    if (!th || !media) return null;
    const id = idOf(th); if (!id) return null;
    const known = cache.get(id);
    if (known === null) return null;                          /* looked up: not a Reddit video */
    if (known === undefined && markup(th) !== true) return null;   /* not (yet) known to be one: leave it alone */
    return { th, id };
  }
  function hideImagus(ms) {
    const until = Date.now() + ms;
    const tick = () => { for (const id of ["imagus-popup", "imagus-loader"]) { const el = document.getElementById(id); if (el) el.style.setProperty("display", "none", "important"); } if (Date.now() < until) setTimeout(tick, 50); };
    tick();
  }
  function toast(text) {
    const n = document.createElement("div"); n.textContent = text;
    n.style.cssText = "position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147483647;padding:7px 14px;border-radius:7px;background:#252525;color:#fff;font:14px Arial,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.6)";
    document.body.appendChild(n); setTimeout(() => n.remove(), 2800);
  }
  function pauseVideos(th) {
    try {
      for (const v of th.querySelectorAll("video")) v.pause();
      for (const p of th.querySelectorAll("shreddit-player, shreddit-player-2")) { const v = p.shadowRoot && p.shadowRoot.querySelector("video"); if (v) v.pause(); }
    } catch (e) {}
  }
  window.addEventListener("contextmenu", ev => {          /* why a right-click on a Reddit post picture was left alone (diagnostics only) */
    try {
      if (ev.shiftKey || targetOf(ev)) return;
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
      const th = path.find(el => el instanceof Element && el.matches && el.matches(POST));
      if (th) console.info(TAG, "right-click left alone", { enabled, id: idOf(th), domain: domainOf(th), postType: th.getAttribute("post-type") || "", known: cache.has(idOf(th)) ? !!cache.get(idOf(th)) : "no", on: String(ev.target && ev.target.tagName).toLowerCase() });
      if (th) trace("IGNORED", { enabled, id: idOf(th), domain: domainOf(th), postType: th.getAttribute("post-type") || "", cached: cache.has(idOf(th)) ? !!cache.get(idOf(th)) : "no", on: String(ev.target && ev.target.tagName).toLowerCase() });
    } catch (e) {}
  }, true);
  /* the hover scan of HIB (hover_video_player.js) asks here first: a card whose video file is already known needs no hidden scan tab */
  window.__hibExternalSource = async (el, destination) => {
    if (!enabled) return null;
    try {
      const host = new URL(destination, location.href).hostname;
      let s = null;
      if (EXT.test(host)) s = await external(destination, "");
      else if (/(^|\.)reddit\.com$/i.test(host) || host === "v.redd.it") {
        const th = el instanceof Element ? (el.closest(POST) || (el.matches && el.matches(POST) ? el : null)) : null;
        const id = th ? idOf(th) : ""; if (!id || cache.get(id) === null) return null;
        if (markup(th) === false) return null;
        s = await load(id);
      }
      if (!s) { trace("HOVER_NONE", { host }); return null; }
      const pick = s.hls ? { url: s.hls, format: "hls" } : s.dash ? { url: s.dash, format: "dash" } : { url: s.mp4, format: undefined };
      trace("HOVER_SOURCE", { host, format: pick.format || "mp4", url: pick.url.slice(0, 160) });
      if (s.ref) pick.referrer = s.ref;
      return pick;
    } catch (e) { trace("HOVER_ERROR", { error: String(e).slice(0, 100) }); return null; }
  };
  for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick"]) {
    window.addEventListener(type, ev => { if (targetOf(ev)) { ev.stopPropagation(); hideImagus(6000); } }, true);
  }
  window.addEventListener("contextmenu", async ev => {
    const t = targetOf(ev);
    if (!t) return;
    ev.preventDefault(); ev.stopPropagation();
    hideImagus(6000);
    trace("RIGHT_CLICK", { id: t.id, markup: markup(t.th), known: cache.has(t.id) });
    const s = await load(t.id);
    if (!s) { console.info(TAG, "NO_VIDEO", t.id); return; }
    const open = window.__hibUnifiedPlayerOpen;
    if (typeof open !== "function") { console.warn(TAG, "PLAYER_MISSING"); toast("HIB: the player is not available on this page"); return; }
    const pick = s.hls ? { url: s.hls, format: "hls" } : s.dash ? { url: s.dash, format: "dash" } : { url: s.mp4, format: undefined };
    pauseVideos(t.th);
    const ok = open({ url: pick.url, format: pick.format, title: s.title || document.title, site: location.hostname, observedSource: true, destination: location.origin + "/comments/" + t.id + "/" });
    console.info(TAG, ok ? "PLAYER_OPENED" : "PLAYER_REJECTED", pick.format || "mp4", pick.url.slice(0, 120));
    trace(ok ? "PLAYER_OPENED" : "PLAYER_REJECTED", { format: pick.format || "mp4", url: pick.url.slice(0, 160) });
  }, true);
  /* learn whether a post is a Reddit video before the right-click (the first right-click then needs no wait) */
  let hoverId = "";
  window.addEventListener("mouseover", ev => {
    if (!enabled) return;
    try {
      const th = ev.target instanceof Element && ev.target.closest(POST);
      if (!th) return;
      const id = idOf(th);
      if (!id || id === hoverId || cache.has(id) || markup(th) === false) return;
      hoverId = id; setTimeout(() => { if (hoverId === id) load(id); }, 250);
    } catch (e) {}
  }, true);
  console.info(TAG, "ready");
  /* the HIB gallery script belongs in every Reddit page that is an image site: if it is not here (page opened before the site was added / before the registrations after an update), put it in now */
  setTimeout(async () => {
    try {
      if (typeof window.__hibImgCollect === "function") { console.info(TAG, "gallery script: present"); return; }
      const r = await browser.runtime.sendMessage({ type: "hib-img-ensure" });
      console.info(TAG, "gallery script: was NOT in this page ->", JSON.stringify(r));
      trace("GALLERY_SCRIPT", r || {});
    } catch (e) { console.info(TAG, "gallery script check failed", String(e).slice(0, 100)); }
  }, 3500);
})();
