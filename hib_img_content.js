
/* HIB395_UNWRAP_ENCODED_LINK: link wrappers that carry the real address inside
 * their own address - base64 ("/nyaa/aHR0cHM6Ly93d3cu..."), base64url, or
 * percent-encoded ("/out?url=https%3A%2F%2F...") - are read as the address they
 * carry, so a wrapped DLsite/image-host link resolves like the direct link.
 * Global rule, no site list: only a path segment or query value that decodes to
 * a complete http(s) address is used, and never one pointing back at the page's
 * own site (share buttons carry the current page). Nothing in the page changes. */
globalThis.__hibUnwrapLink = globalThis.__hibUnwrapLink || ((value) => {
  const isUrl = (text) => typeof text === 'string' && /^https?:\/\/[^\s<>"']{4,2000}$/i.test(text);
  const fromB64 = (text) => {
    if (!/^[A-Za-z0-9+/_-]{16,}={0,2}$/.test(text)) return null;
    try {
      let b = text.replace(/-/g, '+').replace(/_/g, '/');
      while (b.length % 4) b += '=';
      const out = atob(b);
      return /^[\x20-\x7e]+$/.test(out) ? out : null;
    } catch (error) { return null; }
  };
  const pct = (text) => { try { return decodeURIComponent(text); } catch (error) { return text; } };
  const decode = (text) => {
    for (const t of [text, pct(text)]) {
      if (isUrl(t)) return t;
      const b = fromB64(t);
      if (isUrl(b)) return b;
      if (b && isUrl(pct(b))) return pct(b);
    }
    return null;
  };
  let url;
  try { url = new URL(value, location.href); } catch (error) { return value; }
  if (!/^https?:$/.test(url.protocol)) return value;
  const pieces = [...url.pathname.split('/').filter(Boolean).reverse().slice(0, 4)];
  for (const [, v] of url.searchParams) pieces.push(v);
  if (url.hash.length > 1) pieces.push(url.hash.slice(1));
  const here = location.hostname.toLowerCase().replace(/^www\./, '');
  for (const piece of pieces) {
    const inner = decode(piece);
    if (!inner) continue;
    let target;
    try { target = new URL(inner); } catch (error) { continue; }
    if (target.hostname.toLowerCase().replace(/^www\./, '') === here) continue;
    return target.href;
  }
  return value;
});

/* HIB 3.1.292: One-time per-page removal of obsolete media-only storage.
 * Site card definitions/rules and unrelated website data are untouched. */
(() => {
  try {
    const old = ['hib253DlsiteGalleryV1:', 'hib272ImageTwistReadyV1:', 'hib283GetchuGalleryV1:'];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && old.some(prefix => key.startsWith(prefix))) localStorage.removeItem(key);
    }
  } catch (_) {}
})();

/* HIB 3.1.277: Exact configured image-host domain or label-boundary subdomain.
 * Never assume CDN server prefixes. Do not weaken path/protocol/content checks. */
function hib277HostMatches(host, base) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  const b = String(base || "").toLowerCase();
  return h === b || h.endsWith("." + b);
}

/* ===== START IMAGE SECTION - WRAPPED-IMAGE OPENING, PAGE SIDE (hib_img_content.js) =====
 * Brought in from Host_Imagus_Bridge_v2.1.5 (content.js) for IMAGE pages such as https://sukebei.nyaa.si/view/<id> whose thumbnails link to image-host
 * "wrapper" pages (imgpv, ouo.io chains, imagetwist, turboimg / imagehost, xxpics, DLsite galleries and generic wrapper pages).
 * It is injected ONLY into the image sites (hibImageSiteHosts) (registered by hib_img_background.js), top frame only, at document_idle.
 * What it does: on hover / right-click of a wrapped link it shows a small spinner, asks the background resolver (hib-v2-resolve-*) for the real picture
 * and then nudges the separate Imagus extension to show it. It never blocks normal clicks. Sukebei rule: wrapper discovery runs only on /view/<id> pages and
 * links to sukebei itself are navigation, never wrappers.
 * Left out on purpose (VIDEO, handled by the video section): the 2.1.5 AnimeID card adapter / subtitle bridge.
 * ===== (original 2.1.5 code follows; the matching END marker is at the end of this file) ===== */

/* ===== IMAGE SECTION - SITE-DOWN FLAG (new in rc386) =====
 * When a resolver (hib-v2-resolve-*) fails, the background is asked to probe the wrapper address. If the host answers with a server / Cloudflare error
 * (502-504, 520-530, e.g. imagetwist "522 connection timed out") or does not answer at all, the link gets a small red "site down" tag (tooltip: the status)
 * and data-hib-site-down="1", so a dead image host is not mistaken for a HIB failure. The wrapper below only observes the answer; it changes nothing else. */
(() => {
  /* The "is the external wrapper host down" probe below was built for sites like sukebei.nyaa.si,
   * where an occasional hover lands on a dead third-party image-host wrapper. On reddit.com nearly
   * EVERY thumbnail is already a link to a different first-party-ish host (i.redd.it, preview.redd.it,
   * b/a.thumbs.redditmedia.com, redgifs.com, external-preview.redd.it ...), so the mouseover listener
   * was firing a real background probe request for practically every thumbnail a normal scroll passed
   * the mouse over - a burst of automated-looking traffic that is exactly what gets an IP rate-limited/
   * banned. Reddit never needs this feature: a dead redgifs link on an actual video post is already
   * detected the right way, through RedGifs' own API (hib_reddit_video.js), not by probing the wrapper
   * page's HTTP status on hover. The sendMessage wrap below (isDown cache, RC386 trace) stays active -
   * it only runs on an actual hib-v2-resolve-* call, which is rare and worth keeping cached. */
  const onReddit = /(^|\.)reddit\.com$/i.test(location.hostname);
  const realSend = browser.runtime.sendMessage.bind(browser.runtime);
  function flagDown(url, status, gone, dead) {
    for (const a of document.querySelectorAll("a[href]")) {
      if (a.href !== url && a.dataset.tihOriginalHref !== url) continue;
      if (a.dataset.hibSiteDown === "1") continue;
      a.dataset.hibSiteDown = "1";
      if (a.nextElementSibling && a.nextElementSibling.dataset.hibSiteDownTag) continue;
      const tag = document.createElement("span");
      tag.dataset.hibSiteDownTag = "1";
      tag.textContent = dead ? "link dead (" + status + ")" : gone ? "not available" : "site down" + (status ? " (" + status + ")" : "");
      tag.title = dead ? "The host answers " + status + ": this picture was removed (broken / dead link)." : gone ? "The host redirects this item to its front page: it was removed or is not offered here." : "The image host did not answer (" + (status || "no response") + "). Try again later.";
      tag.style.cssText = "margin-left:4px;padding:0 5px;border-radius:3px;background:#b00020;color:#fff;font:600 11px sans-serif;vertical-align:middle";
      a.after(tag);
    }
  }
  // Links that already look like a plain picture are never sent to a resolver, so a dead host would stay silent. Hovering such an external link probes its host
  // once per minute (the probe reads only the status line) and flags every link of that host when it is down.
  const hostProbe = new Map();
  /* START SITE-DOWN STOP: once a host is flagged down, its resolves end at once (the callers' own failure paths then remove the spinner), new ones are refused for
   * 60 s without bothering the background, and spinners already shown next to that host's links are removed. */
  const downHosts = new Map(), downWaiters = new Map();
  const hostOf = u => { try { return new URL(u, location.href).hostname; } catch (e) { return ""; } };
  const isDown = h => { const t = downHosts.get(h); return !!t && Date.now() - t < 60000; };
  function hostDown(host) {
    downHosts.set(host, Date.now());
    for (const r of (downWaiters.get(host) || [])) r({ ok: false, error: "site down" });
    downWaiters.delete(host);
    for (const a of document.querySelectorAll("a[href]")) {
      if (a.hostname !== host) continue;
      for (let n = a.nextElementSibling, i = 0; n && i < 3; n = n.nextElementSibling, i++) if (n.classList && n.classList.contains("hib-v208-spinner")) n.remove();
    }
  }
  /* END SITE-DOWN STOP */
  if (!onReddit) document.addEventListener("mouseover", ev => {
    const a = ev.target instanceof Element ? ev.target.closest("a[href]") : null;
    if (!a || !/^https?:$/.test(a.protocol) || a.hostname === location.hostname || a.dataset.hibSiteDown || (a.hostname === "getchu.com" || a.hostname.endsWith(".getchu.com")) || /(^|\.)dlsite\.com$/.test(a.hostname)) return;   // DLsite links: no probe, untouched
    const last = hostProbe.get(a.hostname);
    if (last && Date.now() - last < 60000) return;
    hostProbe.set(a.hostname, Date.now());
    realSend({ type: "hib-img-probe-site", url: a.href }).then(p => {
      if (!p || !(p.down || p.dead)) return;
      if (p.dead && !p.down) { flagDown(a.href, p.status, false, true); return; }       // "link dead" belongs to this one item only
      for (const b of document.querySelectorAll("a[href]")) if (b.hostname === a.hostname) flagDown(b.href, p.status, false, false);
      hostDown(a.hostname);
    }).catch(() => {});
  }, true);
  browser.runtime.sendMessage = async function (msg) {
    /* One-card trace: every resolve request starts (or continues) the trace of the link being worked on. */
    try {
      if (msg && /^hib-v2-resolve-/.test(String(msg.type))) {
        realSend({ type: "hib-rc360-log", event: "RC386_IMG_TRIGGER", detail: { t: Math.round(performance.now()), key: String(msg.pageUrl || msg.url || msg.originalUrl || "").slice(0, 220), resolver: String(msg.type).replace("hib-v2-resolve-", ""), host: location.hostname } }).catch(() => {});
      }
    } catch (e) {}
    const resolveHost = (msg && /^hib-v2-resolve-/.test(String(msg.type)) && !/dlsite|xxpics/.test(String(msg.type))) ? hostOf(msg.pageUrl || msg.url || msg.originalUrl) : "";
    if (resolveHost && isDown(resolveHost)) return { ok: false, error: "site down (recent probe)" };
    let reply;
    if (resolveHost) {
      let wake;
      const early = new Promise(r => { wake = r; (downWaiters.get(resolveHost) || downWaiters.set(resolveHost, []).get(resolveHost)).push(r); });
      try { reply = await Promise.race([realSend(msg), early]); }
      finally { const list = downWaiters.get(resolveHost); if (list) { const i = list.indexOf(wake); if (i >= 0) list.splice(i, 1); } }
    } else reply = await realSend(msg);
    try {
      if (msg && /^hib-v2-resolve-/.test(String(msg.type)) && !/dlsite|xxpics/.test(String(msg.type)) && msg.pageUrl && reply && reply.ok === false && !/^site down/.test(String(reply.error || ""))) {
        const probe = await realSend({ type: "hib-img-probe-site", url: msg.pageUrl });
        if (probe && (probe.down || probe.dead)) flagDown(msg.pageUrl, probe.status, false, probe.dead);
        if (probe && probe.down && !probe.dead) hostDown(hostOf(msg.pageUrl));
      }
    } catch (e) {}
    return reply;
  };
})();

"use strict";

/*
 * Host Imagus Bridge v2.1.3
 *
 * Interaction model:
 *
 * 1. User interaction is NEVER blocked.
 * 2. Hover OR contextmenu can start resolution.
 * 3. A spinner appears immediately next to that exact target.
 * 4. Background resolver polls every 500 ms.
 * 5. When actual picture data is ready:
 *      - metadata is attached
 *      - spinner disappears
 *      - target anchor is refreshed
 *      - Imagus is nudged to inspect the fresh ready element
 * 6. Failures leave original navigation untouched.
 */

(() => {
  if (
    window.__hibV213Installed
  ) {
    return;
  }

  window.__hibV213Installed =
    true;

  const VERSION =
    "2.1.2";

  const states =
    new Map();

  const STYLE_ID =
    "hib-v208-style";

  function installStyle() {
    if (
      document.getElementById(
        STYLE_ID
      )
    ) {
      return;
    }

    const style =
      document.createElement(
        "style"
      );

    style.id =
      STYLE_ID;

    style.textContent =
      `
      @keyframes hib-v208-spin {
        from {
          transform: rotate(0deg);
        }

        to {
          transform: rotate(360deg);
        }
      }

      .hib-v208-spinner {
        display: inline-block !important;
        width: 20px !important;
        height: 20px !important;
        margin-left: 8px !important;
        vertical-align: middle !important;
        border: 3px solid rgba(120,120,120,.35) !important;
        border-top-color: currentColor !important;
        border-radius: 50% !important;
        animation: hib-v208-spin .65s linear infinite !important;
        box-sizing: border-box !important;
        pointer-events: none !important;
      }
      `;

    (
      document.head ||
      document.documentElement
    ).appendChild(
      style
    );
  }

  installStyle();

  function normalizeDlsiteUrl(value) {
    let url;

    try {
      url =
        new URL(
          value,
          location.href
        );
    }
    catch (error) {
      return null;
    }

    const host =
      url.hostname
        .toLowerCase()
        .replace(/^www\./, "");

    if (
      !hib277HostMatches(host, "dlsite.com")
    ) {
      return null;
    }

    // HIB372_DLSITE_ANY_PREFIX: DLsite product IDs are a two-letter prefix
    // (RJ, VJ, BJ, RE, RG, ...) plus digits, not just RJ. Restricting to RJ
    // left other categories (e.g. /pro/ VJ products) claimed by knownKind()
    // as "dlsite" but unhandled here, so they got no gallery AND no generic
    // fallback - a dead link.
    const match =
      url.pathname.match(
        /\/product_id\/([A-Za-z]{2}\d+)\.html/i
      );

    if (!match) {
      return null;
    }

    const productId =
      match[1].toUpperCase();

    // HIB348_DLSITE_CATEGORY: DLsite files each product under its own
    // category segment (maniax, aix, books, app, ...). A product that
    // isn't actually under /maniax/ bounces to the DLsite homepage when
    // rewritten there, so the real segment from the source link wins.
    const categoryMatch =
      url.pathname.match(
        /^\/([a-z0-9_-]+)\/work\//i
      );

    const category =
      categoryMatch
        ? categoryMatch[1].toLowerCase()
        : "maniax";

    return {
      kind:
        "dlsite",

      productId,

      key:
        "dlsite:" +
        productId,

      url:
        "https://www.dlsite.com/" +
        category +
        "/work/=/product_id/" +
        productId +
        ".html"
    };
  }

  function normalizeXxPicsUrl(value) {
    let url;

    try {
      url =
        new URL(
          value,
          location.href
        );
    }
    catch (error) {
      return null;
    }

    const host =
      url.hostname
        .toLowerCase()
        .replace(/^www\./, "");

    if (
      !hib277HostMatches(host, "xxpics.org")
    ) {
      return null;
    }

    const match =
      url.pathname.match(
        /^\/cover-(rj\d+)\/?$/i
      );

    if (!match) {
      return null;
    }

    const productId =
      match[1].toUpperCase();

    return {
      kind:
        "xxpics",

      productId,

      key:
        "xxpics:" +
        productId,

      url:
        "https://xxpics.org/cover-" +
        productId.toLowerCase() +
        "/"
    };
  }

  function normalizeTarget(value) {
    value = globalThis.__hibUnwrapLink(value);
    return (
      normalizeDlsiteUrl(
        value
      ) ||
      normalizeXxPicsUrl(
        value
      )
    );
  }

  function findTarget(node) {
    if (
      !(node instanceof Element)
    ) {
      return null;
    }

    const anchor =
      node.closest(
        "a[href]"
      );

    if (!anchor) {
      return null;
    }

    const target =
      normalizeTarget(
        anchor.href
      );

    if (!target) {
      return null;
    }

    return {
      anchor,
      target
    };
  }

  function matchingAnchors(target) {
    const matches =
      [];

    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      const candidate =
        normalizeTarget(
          anchor.href
        );

      if (
        candidate &&
        candidate.key ===
          target.key
      ) {
        matches.push(
          anchor
        );
      }
    }

    return matches;
  }

  function spinnerSelector(key) {
    return (
      '.hib-v208-spinner[data-hib-key="' +
      CSS.escape(key) +
      '"]'
    );
  }

  function showSpinner(
    anchor,
    target
  ) {
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return;
    }

    if (
      anchor.nextElementSibling &&
      anchor.nextElementSibling.classList &&
      anchor.nextElementSibling.classList.contains(
        "hib-v208-spinner"
      ) &&
      anchor.nextElementSibling.dataset.hibKey ===
        target.key
    ) {
      return;
    }

    const spinner =
      document.createElement(
        "span"
      );

    spinner.className =
      "hib-v208-spinner";

    spinner.dataset.hibKey =
      target.key;

    spinner.title =
      "Host Imagus Bridge is loading preview images";

    anchor.insertAdjacentElement(
      "afterend",
      spinner
    );
  }

  function removeSpinners(
    target
  ) {
    const nodes =
      document.querySelectorAll(
        spinnerSelector(
          target.key
        )
      );

    for (
      const node of
      nodes
    ) {
      node.remove();
    }
  }

  /* HIB-V210-SIZED-NATIVE-GALLERY */
  let hibV210GallerySize = {preset:"auto",width:960,height:540};
  const hibV210Presets = new Set(["auto","960x540","1280x720","1920x1080","2560x1440","3840x2160","custom"]);
  const hibV210LoadSize = async () => {
    try {
      const stored = (await browser.storage.local.get("hibV210GalleryDisplaySize")).hibV210GalleryDisplaySize;
      if (!stored || !hibV210Presets.has(stored.preset)) return;
      hibV210GallerySize = stored;
    } catch (error) { /* Storage unavailable: use automatic fit. */ }
  };
  hibV210LoadSize();
  browser.storage.onChanged.addListener((changes,area) => {
    if (area === "local" && changes.hibV210GalleryDisplaySize) hibV210LoadSize();
  });
  function hibV210ImageLimits() {
    const option = hibV210GallerySize || {};
    if (option.preset === "auto") return [1100, 99999];
    let pair = option.preset === "custom"
      ? [Number(option.width),Number(option.height)]
      : String(option.preset).split("x").map(Number);
    if (!pair.every(Number.isFinite) || pair[0] < 160 || pair[1] < 90) pair = [1100,99999];
    return pair;
  }

  /*
   * HIB-V285-NATIVE-DLSITE-GALLERY
   * Isolated native viewer. Does not modify Imagus preferences.
   */
  /* One-card trace producer (store: hib_rc360_diag_bg.js). Sent to the background, which keeps only the current card's events in memory. */
  function hibImgTrace(ev, detail) {
    if (/^GALLERY_/.test(ev) && ev !== "GALLERY_OPEN") { try { console.info("[HIB gallery]", ev, JSON.stringify(detail || {}).slice(0, 300)); } catch (e) {} }   /* gallery steps are also in the console, for pasting */
    try { browser.runtime.sendMessage({ type: "hib-rc360-log", event: "RC386_IMG_" + ev, detail: Object.assign({ t: Math.round(performance.now()) }, detail || {}) }).catch(() => {}); } catch (e) {}
  }

  // Gallery discovery and Imagus ownership remain; old renderer retired.
  function hibV285OpenGallery(anchor,irFallback=false){
   let urls;
   try{urls=JSON.parse(anchor.dataset.hibGallery||'[]')}
   catch(e){console.warn('[HIB gallery] Invalid list',e);return}
   if(!Array.isArray(urls))return;
   urls=Array.from(new Set(urls.filter(u=>
    typeof u==='string'&&
    (anchor.hibAnyHost?/^https?:\/\//i.test(u):
     /^https:\/\/img\.dlsite\.jp\//i.test(u))
   ))).slice(0,300);
   if(!anchor.hibAnyHost){
    const seen=new Set();
    urls=urls.filter(u=>{
     let stem='';
     try{stem=new URL(u).pathname.split('/').pop()
      .replace(/\.[a-z0-9]+$/i,'').toUpperCase()}catch(_){}
     if(!stem)return true;
     if(seen.has(stem))return false;
     seen.add(stem);return true;
    });
   }
   if(!urls.length)return;
   // HIB375_SINGLE_IMAGE_WITH_VIDEO: a single-image gallery used to always
   // be skipped (left for Imagus to show directly) - but a product with
   // only one screenshot and a confirmed video (common for DLsite /pro/
   // voice works) has nothing else that would ever open that video, so the
   // skip must not apply when a video was actually found.
   if(urls.length===1&&!irFallback&&!anchor.dataset.hibDlsiteVideo){
    hibImgTrace('GALLERY_SINGLE_IMAGE_SKIPPED',{url:urls[0]});
    return;
   }
   const existing=document.getElementById('hib-v285-native-gallery');
   if(existing?.hibAnchor===anchor)return;
   existing?.hibCloseGallery?.();
   const renderer=window.__HIB_SHARED_IMAGE_VIEWER__;
   if(!renderer){
    console.warn('[HIB gallery] Shared renderer unavailable');return;
   }

    // HIB343_DLSITE_VIDEO: pass optional verified MP4 to shared gallery.
    let video;
    if (!anchor.hibAnyHost && anchor.dataset.hibDlsiteVideo) {
      try {
        const u = new URL(anchor.dataset.hibDlsiteVideo);
        if (u.protocol === "https:" &&
            (
              /(?:^|\.)dlsite\.(?:com|jp)$/i.test(u.hostname) ||
              u.hostname.toLowerCase() === "file.chobit.cc"
            ) &&
            /\.mp4$/i.test(u.pathname)) {
          // HIB344_CHOBIT: same viewer, optional poster.
          video = {
            url:u.href,
            poster:anchor.dataset.hibDlsiteVideoPoster || undefined
          };
        }
      } catch (_) {}
    }

   const result=renderer.open({
    mode:'gallery',urls,video,
    index:Math.max(0,Math.min(urls.length-1,anchor.hibStart|0)),
    anchor,upgrades:anchor.hibUpgrade||{},alts:anchor.hibAlts,
    onClose:()=>{try{hibV288RestoreImagusLoader()}catch(_){}}
   });
   if(result)hibImgTrace('GALLERY_OPEN',{images:urls.length,shared:true});
  }

  /* ===== IMAGE SECTION - GALLERY FOR IMAGE SITES, DYNAMIC SEARCH (new in 3.0.7.18) =====
   * Runs only on sites marked "Image Site". There the HIB native gallery (arrows, counter, X, wheel resize) REPLACES the gallery Imagus Reborn would open,
   * opened the HIB way: RIGHT-CLICK. Imagus keeps its normal hover behaviour; the right button takes the picture over (like DLsite). Shift + right-click = browser menu.
   * No site list. What is found depends on what the pointer is on:
   *  - a thumbnail that links to ANOTHER page of the same site (post / album / card): that page is opened in a background tab by the HIB image background and
   *    searched dynamically (hib_img_collect.js, rendered like a normal page, so script-built pages work); every real picture of it is listed;
   *  - a picture on the page itself (or a thumbnail linking to a picture file): the pictures of the page are collected right here, starting at the clicked one.
   * Links the older wrapper handlers own (DLsite, imgpv, ouo ...) are left to them.
   * One built-in shortcut, taken from the Imagus Reborn "Coomer | Kemono | Pawchive" rule: those sites serve a post's pictures through /api/v1/<post path>
   * (header accept: text/css); the thumbnail is shown first and the full file replaces it when it loads (the sites often no longer serve full files).
   * Every step is written to the HIB log (RC386_IMG_GALLERY_*). */
  (function hibImageSiteGallery() {
    const KEMONO = /^(?:beta\.)?((?:kemono|coomer|nekohouse|pawchive)\.(?:cr|s[tu]|pw))$/i;
    const POST = /^\/([^/]+)\/user\/([^/]+)\/post\/([\w-]+)/;
    const IMG = /\.(?:jpe?g|png|gif|webp|avif|bmp)(?:[?#]|$)/i;
    const kemDomain = (KEMONO.exec(location.hostname.replace(/^www\./, "")) || [])[1] || "";
    const upgrades = {};                                   /* quick address -> [full file addresses] for the gallery that is being opened */
    let coverFallback = "";
    const full = u => { try { const x = new URL(u, location.href); x.pathname = x.pathname.replace(/^\/thumbnail(?=\/data\/)/, ""); return x.href; } catch (e) { return ""; } };
    const isPic = u => !!u && IMG.test(u);
    const pathKey = u => { try { return new URL(u, location.href).pathname.replace(/^\/thumbnail(?=\/data\/)/, "").replace(/^\/data(?=\/)/, "").toLowerCase(); } catch (e) { return ""; } };
    function alts(u) {
      const out = [];
      const up = upgrades[u];
      if (Array.isArray(up)) out.push(...up);
      if (coverFallback && !out.includes(coverFallback) && coverFallback !== u) out.push(coverFallback);
      return out;
    }
    /* ---- Imagus-rule shortcut: kemono / coomer / nekohouse / pawchive ---- */
    const kemCache = new Map();
    async function kemonoPost(href) {
      let u; try { u = new URL(href, location.href); } catch (e) { return null; }
      const m = u.pathname.match(POST); if (!m) return null;
      const domain = (KEMONO.exec(u.hostname.replace(/^www\./, "")) || [])[1]; if (!domain) return null;
      const key = u.origin + m[0];
      if (kemCache.has(key)) return kemCache.get(key);
      let res = null;
      try {
        const r = await fetch(u.origin + "/api/v1" + m[0], { headers: { Accept: "text/css" }, credentials: "include" });
        if (r.ok) {
          const j = await r.json(), p = j.post || j, entries = [], seen = new Set(), items = [];
          for (const f of [j.file, p.file].concat(j.attachments || [], p.attachments || [], j.previews || [])) if (f && typeof f.path === "string" && f.path) entries.push(f);
          for (const f of entries) {
            if (/^\.(?:7z|bin|docx?|pdf|rar|txt|zip|mp[34]|m4v|mov|webm)/i.test(f.extension || "")) continue;
            let path = f.path.startsWith("/") ? f.path : "/" + f.path;
            path = path.replace(/^\/data(?=\/)/, "");
            if (!isPic(path) && !isPic(String(f.name || ""))) continue;
            if (seen.has(path)) continue;
            seen.add(path);
            const server = typeof f.server === "string" && /^https?:\/\//i.test(f.server) ? f.server.replace(/\/+$/, "") : "https://file." + domain;
            const fullUrl = server + "/data" + path;
            const alt = "https://n" + (1 + Math.floor(Math.random() * 4)) + "." + domain + "/data" + path;
            const thumb = /\.gif(?:[?#]|$)/i.test(path) ? "" : "https://img." + domain + "/thumbnail/data" + path;
            items.push({ url: thumb || fullUrl, up: thumb ? [fullUrl, alt] : [alt], key: path });
          }
          res = { items, title: p.title || "" };
          hibImgTrace("GALLERY_KEMONO_API", { status: r.status, keys: Object.keys(j || {}).slice(0, 8).join(","), pictures: items.length, first: items[0] ? items[0].url.slice(0, 160) : "" });
        } else hibImgTrace("GALLERY_KEMONO_API", { status: r.status, pictures: 0 });
      } catch (e) { hibImgTrace("GALLERY_KEMONO_API", { error: String(e).slice(0, 100) }); }
      if (res && res.items.length) kemCache.set(key, res);
      return res && res.items.length ? res : null;
    }
    /* ---- Reddit: the post's own data lists the ORIGINAL files (i.redd.it); the page shows obscured preview copies for adult posts ---- */
    const REDDIT = /(^|\.)reddit\.com$/i.test(location.hostname);
    const redditId = p => { const m = /\/(?:comments|gallery)\/([a-z0-9]+)/i.exec(p || ""); return m ? m[1] : ""; };
    const redditCache = new Map();
    const redditNegativeCache = new Map();
    const REDDIT_NEGATIVE_TTL = 60000;

    const redditVideo = new Set();                                    /* post ids known to be VIDEO posts: left entirely to Imagus / the video player */
    const VIDEO_HOST = /(^|\.)(v\.redd\.it|youtube\.com|youtu\.be|redgifs\.com|gfycat\.com|streamable\.com|clips\.twitch\.tv|vimeo\.com|tiktok\.com|dailymotion\.com|v\.reddit\.com)$/i;
    function redditIsVideo(d) {
      if (!d || d.is_gallery) return false;
      const m = d.media || d.secure_media || {};
      if (d.is_video || m.reddit_video || (m.oembed && /video|rich/i.test(m.type || "")) || /^(hosted|rich):video$/i.test(String(d.post_hint || ""))) return true;
      if (VIDEO_HOST.test(String(d.domain || ""))) return true;
      if (/\.(?:mp4|webm|mov|gifv|m3u8)(?:[?#]|$)/i.test(String(d.url_overridden_by_dest || d.url || ""))) return true;
      if (Array.isArray(d.crosspost_parent_list) && d.crosspost_parent_list[0] && !d.preview) return redditIsVideo(d.crosspost_parent_list[0]);
      if (Array.isArray(d.crosspost_parent_list) && d.crosspost_parent_list[0] && (d.crosspost_parent_list[0].is_video || (d.crosspost_parent_list[0].media || {}).reddit_video)) return true;
      return false;
    }
    /* the page markup says "video" (old reddit: domain / expando button; new reddit: post-type / a player inside the post) */
    function redditDomVideo(th) {
      if (!th) return false;
      const dom = String(th.getAttribute("data-domain") || th.getAttribute("domain") || "").toLowerCase();
      if (dom && VIDEO_HOST.test(dom)) return true;
      if (dom === "i.redd.it" || dom === "preview.redd.it" || dom === "reddit.com" || /^self\./.test(dom)) return false;   /* Reddit's own picture host (animated gifs show a <video> in the listing), galleries, text posts: pictures, never "video" */
      if (/^video/i.test(String(th.getAttribute("post-type") || ""))) return true;
      if (/\.(?:mp4|webm|mov|gifv|m3u8)(?:[?#]|$)/i.test(String(th.getAttribute("data-url") || th.getAttribute("content-href") || ""))) return true;
      try { if (th.querySelector('video, shreddit-player, shreddit-player-2, .expando-button.video, .expando-button.video-muted, [data-click-id="media"] video')) return true; } catch (e) {}
      return false;
    }
    /* Reddit's own multi-image gallery feature always attributes the post to
     * domain "reddit.com" (a /gallery/<id> link). A post attributed to any
     * other domain - its own i.redd.it/preview.redd.it picture host, or an
     * external site - used to be left entirely to Imagus, on the reasoning
     * that there was nothing to look up for a single picture; HIB now owns
     * these too (see HIB394_REDDIT_OWN_SINGLE_IMAGES below), so that opt-out
     * check (formerly redditDomSingleImage()) was removed. */
    /* HIB-V289-KNOWN-READER-ALLOWLIST: V289's hover failure-gate (below) must
     * be an opt-IN allowlist, not an opt-out-of-known-video-hosts approach.
     * This subreddit-listing page is full of links to arbitrary video-hosting
     * sites that are not in VIDEO_HOST (any tube site not explicitly listed
     * there), which the old opt-out check wrongly let through as "single
     * image" - Imagus naturally cannot preview a video
     * page as a picture, so EVERY such post looked like an Imagus failure and
     * triggered a background-tab scrape. Only a short, explicit list of
     * confirmed image/manga-reader hosts may use V289 at all; everything
     * else (including any video host never added to VIDEO_HOST) is left
     * alone entirely, same as before this feature existed. Add a host here
     * only after confirming by hand that Imagus cannot preview it and that
     * HIB's generic page-scrape (dynamicPage) can actually read it. */
    const V289_KNOWN_READERS = /(^|\.)mangadex\.org$/i;
    function redditDomKnownImageReader(th) {
      if (!th) return false;
      const dom = String(th.getAttribute("data-domain") || th.getAttribute("domain") || "").toLowerCase();
      return !!dom && V289_KNOWN_READERS.test(dom);
    }
    function redditItems(d, depth) {
      const out = [], seen = new Set();
      const add = (url, key) => { if (url && !seen.has(key || url)) { seen.add(key || url); out.push({ url, up: [], key: (key || url).toLowerCase() }); } };
      const mm = d.media_metadata || {};
      const extOf = m => ({ "image/jpg": "jpg", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" })[String(m || "").toLowerCase()] || "jpg";
      if (d.is_gallery && d.gallery_data && Array.isArray(d.gallery_data.items)) {
        for (const it of d.gallery_data.items) {
          const e = mm[it.media_id];
          if (!e || e.status === "failed") continue;
          const sz = e.s || {};
          if (sz.u) {                                                          /* a picture: the original file behind the preview address (the Imagus "upgrade") */
            let up = ""; try { const x = new URL(sz.u); up = x.hostname === "preview.redd.it" ? "https://i.redd.it" + x.pathname : x.href; } catch (er) {}
            add(up || "https://i.redd.it/" + it.media_id + "." + extOf(e.m), it.media_id);
          } else if (sz.gif) add(sz.gif, it.media_id);                          /* an animated item: its gif (the mp4 is left to the video players) */
          else add("https://i.redd.it/" + it.media_id + "." + extOf(e.m), it.media_id);
        }
      } else {
        const u = d.url_overridden_by_dest || d.url || "";
        const src = d.preview && d.preview.images && d.preview.images[0] && d.preview.images[0].source && d.preview.images[0].source.url;
        let prev = "";
        if (src) { try { const x = new URL(src); prev = x.hostname === "preview.redd.it" ? "https://i.redd.it" + x.pathname : x.href; } catch (e) {} }
        if (/^https?:\/\/i\.redd\.it\/[^?#]+\.(?:jpe?g|png|gif|webp)/i.test(u)) add(u);
        else if (/^https?:\/\/(?:i\.imgur\.com|[^/]*\.?imgur\.com)\/[^?#]+\.(?:jpe?g|png|gif|webp)/i.test(u)) {
          /* a picture on another host (imgur ...) can be gone; Reddit's own copy stays. Show Reddit's copy at once and let the linked file replace it only when it loads and is larger. */
          if (prev) { add(prev, "link:" + u); out[out.length - 1].up = [u]; } else add(u);
        } else if (prev) add(prev);
      }
      /* HIB397_REDDIT_TEXT_POST_PICTURES: a text post has no picture of its own;
       * its pictures are embedded or linked in the post text. */
      if (!out.length && d.is_self) {
        const text = String(d.selftext || "");
        const fileId = name => name.replace(/^(?:[\w%]+-)+/, "");
        const re = /https?:\/\/(?:(preview|i)\.redd\.it|i\.imgur\.com)\/([\w%-]+)\.(jpe?g|png|gif|webp)(?!\w|\.\w)(\?[^\s)\]"'<>]*)?/gi;
        const embedded = [];
        for (const m of text.matchAll(re)) {
          const link = m[0].replace(/&amp;/g, "&");
          if (!m[1]) { add(link); continue; }                                  /* imgur */
          const id = fileId(m[2]);
          const original = "https://i.redd.it/" + id + "." + m[3];
          if (m[1].toLowerCase() === "i") { add(link, id); continue; }
          add(link, id);                                                        /* the preview address works as written; the original replaces it when it loads and is larger */
          const item = out.find(o => o.key === id.toLowerCase());
          if (item && !item.up.length) item.up = [original];
        }
        /* pictures uploaded into the text that the text itself does not spell out */
        for (const mediaId of Object.keys(mm)) {
          const e = mm[mediaId];
          if (!e || e.status === "failed" || !e.s) continue;
          if (e.s.u) {
            let up = ""; try { const x = new URL(e.s.u); up = x.hostname === "preview.redd.it" ? "https://i.redd.it" + x.pathname : x.href; } catch (er) {}
            embedded.push([up || e.s.u, mediaId]);
          } else if (e.s.gif) embedded.push([e.s.gif, mediaId]);
        }
        for (const [url, mediaId] of embedded) add(url, mediaId);
      }
      if (!out.length && !depth && Array.isArray(d.crosspost_parent_list) && d.crosspost_parent_list[0]) return redditItems(d.crosspost_parent_list[0], 1);
      return out;
    }
    /* HIB394_REDDIT_HTML_FALLBACK: redditItems()/the .json endpoint above still carries gallery
     * metadata (is_gallery/gallery_data), which is why galleries kept working, but Reddit stopped
     * returning usable preview/media_metadata for a plain single-image or gif post - the .json
     * call now succeeds with nothing we can use. The community-maintained Imagus Reborn sieve for
     * Reddit posts moved off the .json endpoint entirely for exactly this reason and now scrapes
     * the regular HTML comments page instead (confirmed from a recent Imagus sieve export: its
     * current script carries the old .json-based version only as a commented-out "for reference"
     * fallback). This is a hand-written native reproduction of that same HTML scrape, owned by
     * HIB directly (no dependency on Imagus Reborn being installed or running). */
    function redditItemsFromHtml(html, id) {
      const m = /<shreddit-post\s[\s\S]+?<rpl-dropdown class="share-dropdown-menu/.exec(html);
      const block = m ? m[0] : html;
      const album = [...block.matchAll(/object-contain relative z-1" loading="lazy" src="([^"]+)/g)]
        .map(x => x[1].replace(/&amp;/g, "&"));
      if (album.length) return { items: album.map(u => ({ url: u, up: [], key: u.toLowerCase() })) };

      const link = block.match(/content-href="([^"]+)/)?.[1]?.replace(/&amp;/g, "&") || "";
      let media = block.match(/<img src="([^"]+)" alt="r\//)?.[1]
          ?.replace(/(?:cf\.)?preview(\.redd\.it\/)(?:[\w%]+-)*([^?]+).*/, "i$1$2")
        || block.match(/data-post-media-primary[^>]+srcset="(?:\S+\s\d+w, )*(\S+)/)?.[1]
        || block.match(/<shreddit-player src="([^"?]+)/)?.[1]?.replace(/&amp;/g, "&");
      if (media) media = media.replace(/\/\/(?:cf\.)?preview/, "//i");

      if (!link.includes("v.redd.it/") && media) {
        if (/\.m(?:pd|3u8)/i.test(media)) return { video: true };   /* a stream manifest: left to the video player */
        return { items: [{ url: media, up: [], key: media.toLowerCase() }] };
      }
      if (link && (!link.includes(id) || /\.m(?:pd|3u8)/i.test(link))) {
        if (/\.m(?:pd|3u8)/i.test(link)) return { video: true };
        if (/\.gif(?:[?#]|$)/i.test(link)) return { items: [{ url: link, up: [], key: link.toLowerCase() }] };
        return { video: true };                                      /* an external video host link */
      }
      return { items: [] };
    }
    /* HIB 3.1.6: Reddit gallery resolution is right-click only.
       Share concurrent lookups; honor server cooldowns; never auto-retry. */
    const redditPending = new Map();
    let redditPauseUntil = 0;

    function redditCooldown(response) {
      const value = response.headers.get("Retry-After");
      let delay = 300000;

      if (value) {
        const seconds = Number(value);
        if (Number.isFinite(seconds) && seconds >= 0) {
          delay = seconds * 1000;
        } else {
          const date = Date.parse(value);
          if (Number.isFinite(date))
            delay = Math.max(0, date - Date.now());
        }
      }

      /* Maximum one-hour cooldown, minimum one minute. */
      delay = Math.max(60000, Math.min(3600000, delay));
      redditPauseUntil = Math.max(
        redditPauseUntil,
        Date.now() + delay
      );
    }

    async function redditPost(href) {
      let u;
      try {
        u = new URL(href, location.href);
      } catch (_) {
        return null;
      }

      const id = redditId(u.pathname);
      if (!id) return null;

      if (redditCache.has(id)) return redditCache.get(id);

      const now = Date.now();

      if (redditPauseUntil > now) return null;

      const negativeUntil = redditNegativeCache.get(id) || 0;
      if (negativeUntil > now) return null;
      if (negativeUntil) redditNegativeCache.delete(id);

      /* A simultaneous right-click shares the existing request. */
      if (redditPending.has(id))
        return redditPending.get(id);

      const task = (async () => {
        let res = null;
        let negativeTTL = REDDIT_NEGATIVE_TTL;

        try {
          /* Only the known working endpoint is requested. */
          const path = "/comments/" + id + ".json?raw_json=1";

          const response = await fetch(location.origin + path, {
            credentials: "include"
          });

          if (response.status === 429) {
            redditCooldown(response);
            negativeTTL = Math.max(
              negativeTTL,
              redditPauseUntil - Date.now()
            );
            hibImgTrace("GALLERY_RATE_LIMIT", {
              status: 429,
              cooldownMs: negativeTTL
            });
          } else if (response.status === 403) {
            /* Access denied: do not retry this post immediately. */
            negativeTTL = 300000;
            hibImgTrace("GALLERY_ACCESS_DENIED", {
              status: 403
            });
          } else if (response.status >= 500) {
            negativeTTL = 120000;
            hibImgTrace("GALLERY_SERVER_ERROR", {
              status: response.status
            });
          } else if (!response.ok) {
            hibImgTrace("GALLERY_REQUEST_FAILED", {
              status: response.status
            });
          } else {
            const j = await response.json();

            const kid = x =>
              x && x.data && x.data.children &&
              x.data.children[0] &&
              x.data.children[0].data;

            const d = kid(j) ||
              (Array.isArray(j) ? kid(j[0]) : null);

            const items = d ? redditItems(d, 0) : [];

            if (d && redditIsVideo(d)) {
              redditVideo.add(id);
            } else if (items.length) {
              res = { items };
            }

            if (false) /* HIB318_QUIET */ hibImgTrace("GALLERY_REDDIT", {
              id,
              status: response.status,
              gallery: !!(d && d.is_gallery),
              pictures: items.length
            });
          }
        } catch (e) {
          hibImgTrace("GALLERY_REQUEST_ERROR", {
            error: String(e).slice(0, 100)
          });
        }

        if (!res && !redditVideo.has(id)) {
          try {
            const htmlResp = await fetch(location.origin + "/comments/" + id + "/", {
              credentials: "include"
            });
            if (htmlResp.ok) {
              const html = await htmlResp.text();
              const r2 = redditItemsFromHtml(html, id);
              if (r2.video) {
                redditVideo.add(id);
              } else if (r2.items && r2.items.length) {
                res = { items: r2.items };
              }
              hibImgTrace("GALLERY_REDDIT_HTML_FALLBACK", {
                id,
                status: htmlResp.status,
                video: !!r2.video,
                pictures: r2.items ? r2.items.length : 0
              });
            }
          } catch (e) {
            hibImgTrace("GALLERY_REQUEST_ERROR", {
              error: String(e).slice(0, 100),
              via: "html"
            });
          }
        }

        if (res) {
          redditCache.set(id, res);
          redditNegativeCache.delete(id);
        } else {
          redditNegativeCache.set(
            id,
            Date.now() + Math.max(0, negativeTTL)
          );
        }

        return res;
      })();

      redditPending.set(id, task);

      try {
        return await task;
      } finally {
        if (redditPending.get(id) === task)
          redditPending.delete(id);
      }
    }
    /* ---- dynamic search of a linked page in a background tab (hib_img_background.js) ---- */
    const dynCache = new Map();
    async function dynamicPage(href) {
      if (dynCache.has(href)) return dynCache.get(href);
      let urls = [];
      try {
        const r = await browser.runtime.sendMessage({ type: "hib-img-dynamic-gallery", url: href });
        if (r && r.ok && Array.isArray(r.urls)) urls = r.urls.filter(isPic);
        hibImgTrace("GALLERY_DYNAMIC", { page: href.slice(0, 200), ok: !!(r && r.ok), pictures: urls.length, error: r && r.error });
      } catch (e) { hibImgTrace("GALLERY_DYNAMIC", { page: href.slice(0, 200), error: String(e).slice(0, 100) }); }
      if (urls.length) dynCache.set(href, urls);
      return urls;
    }
    function openList(urls, start, key) {
      if (false) /* HIB318_QUIET */ hibImgTrace("GALLERY_OPEN_LIST", { key: String(key).slice(0, 200), pictures: urls.length, first: String(urls[start] || "").slice(0, 200) });
      if (urls.length === 1) {
        // The gallery handler already intercepted this right-click.
        // Use the existing in-page fallback, never create a browser tab.
        if (window.__hibUnifiedPlayerIsOpen?.()) {
          hibImgTrace("GALLERY_SINGLE_VIDEO_OWNS_CLICK", { url: urls[0] });
          return;
        }
        hibV285OpenGallery({
          hibAnyHost: true,
          hibStart: 0,
          hibAlts: alts,
          hibUpgrade: Object.assign({}, upgrades),
          href: key,
          dataset: { hibGallery: JSON.stringify(urls) }
        }, true);
        hibImgTrace("GALLERY_SINGLE_IN_PAGE_FALLBACK", { url: urls[0] });
        return;
      }
      hibV285OpenGallery({ hibAnyHost: true, hibStart: start, hibAlts: alts, hibUpgrade: Object.assign({}, upgrades), href: key, dataset: { hibGallery: JSON.stringify(urls) } });
      if (document.getElementById("hib-v285-native-gallery")) hibImgSuppressImagus(4000);   /* Imagus's popup stays hidden while the HIB gallery is open */
    }
    function toast(text) {
      const note = document.createElement("div");
      note.textContent = text;
      note.style.cssText = "position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147483647;padding:7px 14px;border-radius:7px;background:#252525;color:#fff;font:14px Arial,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.6)";
      document.body.appendChild(note); setTimeout(() => note.remove(), 2800);
    }
    const sameOrigin = h => { try { const u = new URL(h, location.href); return u.origin === location.origin || (REDDIT && /(^|\.)reddit\.com$/i.test(u.hostname)); } catch (e) { return false; } };   /* reddit: www / old / new are one site */
    const samePage = h => { try { const a = new URL(h, location.href); return a.origin === location.origin && a.pathname.replace(/\/+$/, "") === location.pathname.replace(/\/+$/, ""); } catch (e) { return false; } };
    /* what the pointer is on */
    const REDDIT_POST = '.thing[data-fullname^="t3_"], [data-fullname^="t3_"], shreddit-post, [id^="t3_"]';
    const REDDIT_PIC = 'img, picture, faceplate-img, gallery-carousel, a.thumbnail, .thumbnail, .expando-button, [slot="post-media-container"], [slot="thumbnail"], shreddit-aspect-ratio, .media-preview-content';
    function targetOf(el, path) {
      if (!(el instanceof Element)) return null;
      /* Reddit (old, new, www): a picture / thumbnail inside a POST belongs to that post whatever it links to (old Reddit links the thumbnail straight to the file on
       * another host, e.g. a deleted imgur picture). The post's own data gives the originals. */
      /* the event path is used (not only the element under the pointer): new Reddit's gallery carousel keeps its pictures in a shadow tree, where the pointer's target is the carousel itself */
      const chain = path && path.length ? Array.from(path).filter(n => n instanceof Element) : [el];
      if (REDDIT && chain.some(n => { try { return n.matches(REDDIT_PIC); } catch (e) { return false; } })) {
        const th = chain.find(n => { try { return n.matches(REDDIT_POST); } catch (e) { return false; } }) || el.closest(REDDIT_POST);
        const id = th ? String(th.getAttribute("data-fullname") || th.getAttribute("id") || "").replace(/^t3_/, "").replace(/[^a-z0-9].*$/i, "") : "";
        /* HIB394_REDDIT_OWN_SINGLE_IMAGES: redditDomSingleImage() used to end the match here and
         * defer every non-"reddit.com"-domain post (a plain i.redd.it/preview.redd.it picture or
         * gif - the common case) entirely to Imagus Reborn, on the reasoning that there was nothing
         * to look up for a single picture. That assumed Imagus was installed/enabled and would
         * reliably resolve it - explicit user direction (2026-12-06): when Reddit image/video
         * handling is enabled in HIB, HIB owns it, not Imagus. redditPost() (with its HTML-page
         * fallback, HIB394_REDDIT_HTML_FALLBACK above) now resolves single images/gifs natively,
         * so there is nothing left to defer - only an actual Reddit video post still needs to be
         * left alone, for hib_reddit_video.js to handle. */
        if (id && !redditVideo.has(id) && !redditDomVideo(th)) return { kind: "reddit", node: th, id, href: location.origin + "/comments/" + id };   /* video posts: left to Imagus / the video player */
        if (id) return null;
      }
      try { if (findTarget(el)) return null; } catch (e) {}                         /* wrapper links belong to the older handlers */
      const img = el.closest("img"), a = el.closest("a[href]");
      /* WatchHentai: the current episode is still a video card.
       * Never turn its thumbnail into a page-wide image gallery. */
      if (/^(?:www\.)?watchhentai\.net$/i.test(location.hostname)
          && a?.matches("a.tv-ep-card-link")
          && a.href === location.href) return null;
      if (a && window.__hibGetchuMatch?.(a.href)) return null; // Getchu has dedicated full-sample gallery

      /* HIB 3.1.261: Resolved URL text links are real gallery targets.
       * Generic resolution swaps the anchor href to a verified image and
       * records ready state. The earlier ImageTwist-only exception missed
       * other image hosts even when their dashed indicator was visible.
       * Preserve the DLsite/xxpics specialized route above and normal
       * navigation for unrecognized text links.
       */
      if (a && !a.querySelector("img")) {
        const original = a.dataset.tihOriginalHref || a.href;
        const ready = a.dataset.hibV2GenericReady === "1" ||
          a.dataset.hibV258DirectReady === "1" ||
          a.dataset.hibV257ImagetwistReady === "1" ||
          a.dataset.hibV2XxPicsReady === "1";
        if (ready || hib257IsImageTwist(original) || isPic(a.href))
          return { kind: "page", node: a, href: a.href };
      }
      const hasImg = !!(img || (a && a.querySelector("img")));
      if (!hasImg) return null;
      const pic = img || a.querySelector("img");
      const r = pic.getBoundingClientRect();
      if (r.width < 60 || r.height < 40) return null;
      if (a) {
        const href = a.href;
        if (!/^https?:/i.test(href)) return null;
        if (isPic(href)) return { kind: "page", node: pic, href };                  /* thumbnail -> picture file: the page's pictures */
        if (sameOrigin(href) && !samePage(href) && !/^#/.test(a.getAttribute("href") || "")) return { kind: "card", node: a, pic, href };   /* card -> another page */
        if (!sameOrigin(href)) return null;                                          /* leaving the site: not ours */
      }
      return { kind: "page", node: pic, href: pic.currentSrc || pic.src || "" };
    }
    const mine = ev => {
      if (ev.shiftKey || (ev.type !== "contextmenu" && ev.button !== 2)) return null;
      const open = document.getElementById("hib-v285-native-gallery");
      if (open && open.contains(ev.target)) return null;                       /* inside the gallery: normal behaviour */
      return targetOf(ev.target, typeof ev.composedPath === "function" ? ev.composedPath() : null);
    };
    /* HIB 3.1.5: Reddit gallery metadata discovery is right-click only.
       No API requests from pointer movement or brief hover. */
    if (false) /* HIB318_QUIET */ hibImgTrace("GALLERY_READY", { path: location.pathname.slice(0, 120), kemono: kemDomain || false });
    /* window capture = before any Imagus listener lower in the event path (same as the DLsite right-click) */
    for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick"]) {
      window.addEventListener(type, ev => { if (mine(ev)) { ev.stopPropagation(); hibImgSuppressImagus(6000); } }, true);
    }
    /* HIB 3.1.257: ImageTwist hover-time verified direct-image cache.
     * The generic/gallery right-click must not re-open a wrapper or
     * re-verify the same picture once hover has completed.
     * Scope this to ImageTwist; DLsite and other galleries are untouched.
     */
    const hib257ImageTwistJobs = new Map();
    const hib257ImageTwistRetryAfter = new Map();
    /* HIB 3.1.263: Successful hover scans belong to the URL, not the
     * particular anchor node, which the generic handler can replace.
     * Keep the verified result for the life of this webpage. */
    const hib263ImageTwistReady = new Map();

    /* HIB 3.1.272: Site-scoped ImageTwist result storage. The storage
     * belongs to the SOURCE page origin (for example sukebei.nyaa.si),
     * not to the extension or ImageTwist. Clearing that site's data
     * removes these verified results along with its DLsite gallery cache.
     * Site data is untrusted: verify host and the exact ImageTwist ID.
     */
    const hib272ImageTwistCachePrefix = "hib272ImageTwistReadyV1:";
    function hib272ImageTwistCacheKey(href) {
      return hib272ImageTwistCachePrefix + encodeURIComponent(href);
    }
    function hib272ImageTwistMatches(href, fullUrl) {
      if (!hib257IsImageTwist(href) || !hib257ImageTwistVerified(fullUrl))
        return false;
      try {
        /* HIB394_IMAGETWIST_ID_WITH_FILENAME: the id-only shape
         * (imagetwist.com/<id>) is one real ImageTwist URL form, but the far
         * more common one carries a filename after it too -
         * imagetwist.com/<id>/<name>.jpg. The old pattern required the
         * whole path to be just the id, so it never matched that second
         * (common) shape at all - hib257ImageTwistMark() bailed out here on
         * every call for it, so the spinner was never cleared and nothing
         * was ever cached, forcing a full re-scan on every hover. Only the
         * FIRST path segment is the id; anything after it is irrelevant. */
        const id = new URL(href).pathname.match(/^\/([a-z0-9]+)(?:\/|$)/i);
        const imageId = new URL(fullUrl).pathname.match(/^\/i\/\d+\/([a-z0-9]+)\.jpg(?:\/|$)/i);
        return !!id && !!imageId && id[1].toLowerCase() === imageId[1].toLowerCase();
      } catch (_) { return false; }
    }
    const hib292TwistCache = new Map();
    const hib292TwistKey = href => 'imagetwist:' + href;
    function hib272ImageTwistSiteRead(href) {
      const value=hib292TwistCache.get(href);
      return hib272ImageTwistMatches(href,value) ? value : '';
    }
    function hib272ImageTwistSiteWrite(href, fullUrl) {
      if (!hib272ImageTwistMatches(href, fullUrl)) return false;
      if (hib292TwistCache.get(href) !== fullUrl) {
        hib292TwistCache.set(href,fullUrl);
        void browser.runtime.sendMessage({type:'hib292-media-put',key:hib292TwistKey(href),value:fullUrl}).catch(()=>{});
      }
      return true;
    }
    let hib292TwistWarmPending=null;
    function hib272ImageTwistRestoreReady() {
      for (const anchor of document.querySelectorAll('a[href]')) {
        const href=anchor.dataset.tihOriginalHref || anchor.href;
        if (!hib257IsImageTwist(href)) continue;
        const stored=hib272ImageTwistSiteRead(href);
        if (stored) hib257ImageTwistMark(href,stored);
      }
      if (hib292TwistWarmPending) return;
      const targets=[...new Set([...document.querySelectorAll('a[href]')]
        .map(a=>a.dataset.tihOriginalHref || a.href).filter(hib257IsImageTwist))]
        .filter(href=>!hib292TwistCache.has(href)).slice(0,500);
      if (!targets.length) return;
      hib292TwistWarmPending=browser.runtime.sendMessage({
        type:'hib292-media-batch',keys:targets.map(hib292TwistKey)
      }).then(hits=>{
        for (const href of targets) {
          const stored=hits?.[hib292TwistKey(href)];
          if (hib272ImageTwistMatches(href,stored)) hib257ImageTwistMark(href,stored);
        }
      }).catch(()=>{}).finally(()=>{hib292TwistWarmPending=null;});
    }



    /* HIB 3.1.265: Show progress beside EACH hovered ImageTwist URL.
     * The generic resolver serializes tab work, so even queued links need
     * immediate feedback. The dash remains success-only, never a promise.
     *
     * HIB394_ONE_IMAGE_SPINNER: this used to be a second, bespoke spinner
     * (its own class, its own injected <style>/@keyframes, a different
     * size/color) instead of the one shared HIB spinner every other image
     * resolver (OUO chain, ImgPV, generic, XXPICS) uses - user-visible proof
     * of "two hover scanners" even though both are legitimately the image
     * scanner. Render it with the SAME shared ".hib-v208-spinner" class/
     * style (installStyle(), near the top of this file) so it looks
     * identical everywhere; keep a distinct dataset key (hibV265Href) only
     * so this function's own find/remove logic cannot collide with another
     * resolver's spinner for a different anchor.
     */
    function hib265ImageTwistSpinner(anchor, href) {
      if (!anchor || !anchor.isConnected ||
          anchor.dataset.hibV257ImagetwistReady === "1") return;
      const next = anchor.nextElementSibling;
      if (next && next.classList &&
          next.classList.contains("hib-v208-spinner") &&
          next.dataset.hibV265Href === href) return;
      const spinner = document.createElement("span");
      spinner.className = "hib-v208-spinner";
      spinner.dataset.hibV265Href = href;
      spinner.setAttribute("role", "status");
      spinner.setAttribute("aria-label", "ImageTwist image scan pending");
      spinner.title = "Host Imagus Bridge is loading preview images";
      anchor.insertAdjacentElement("afterend", spinner);
    }

    function hib265ImageTwistClearSpinner(anchor) {
      if (!anchor || !anchor.isConnected) return;
      const next = anchor.nextElementSibling;
      if (next && next.classList &&
          next.classList.contains("hib-v208-spinner") &&
          next.dataset.hibV265Href) {
        next.remove();
      }
    }

    function hib265ImageTwistClearForHref(href) {
      for (const anchor of document.querySelectorAll('a[href]')) {
        if (anchor.href === href || anchor.dataset.tihOriginalHref === href) {
          hib265ImageTwistClearSpinner(anchor);
        }
      }
    }

    function hib257IsImageTwist(url) {
      try {
        return /(^|\.)imagetwist\.com$/i.test(
          new URL(url).hostname
        );
      } catch (_) { return false; }
    }

    function hib257ImageTwistVerified(url) {
      try {
        const u = new URL(url);
        return u.protocol === "https:" &&
          /(^|\.)imagetwist\.com$/i.test(u.hostname) &&
          /^\/i\//i.test(u.pathname);
      } catch (_) { return false; }
    }

    function hib257ImageTwistMark(href, fullUrl) {
      if (!hib272ImageTwistMatches(href, fullUrl)) return;
      hib263ImageTwistReady.set(href, fullUrl);
      hib272ImageTwistSiteWrite(href, fullUrl);
      for (const anchor of document.querySelectorAll('a[href]')) {
        if (anchor.href !== href &&
            anchor.dataset.tihOriginalHref !== href) continue;
        anchor.dataset.hibV257ImagetwistReady = "1";
        anchor.dataset.hibV257ImagetwistFullUrl = fullUrl;
        anchor.dataset.hibV269ScanState = "ready";
        anchor.dataset.hibV270CacheStatus = "ready";
        delete anchor.dataset.hibV269ScanError;
        hib265ImageTwistClearSpinner(anchor);
      }
    }

    /* HIB 3.1.270: Page scripts may re-render/recreate anchors after a
     * successful scan. Restore the cached ready marker immediately instead
     * of requiring the user to hover the replacement anchor again. */
    const hib270ReadyObserver = new MutationObserver(records => {
      const added = records.some(r => r.addedNodes && r.addedNodes.length);
      if (!added) return;
      /* Newly inserted text links can reuse older site-scoped results. */
      hib272ImageTwistRestoreReady();
      if (!hib263ImageTwistReady.size) return;
      for (const [href, direct] of hib263ImageTwistReady) {
        if (!hib257ImageTwistVerified(direct)) continue;
        const missing = [...document.querySelectorAll('a[href]')].some(a =>
          (a.href === href || a.dataset.tihOriginalHref === href) &&
          (a.dataset.hibV257ImagetwistReady !== "1" ||
           a.dataset.hibV257ImagetwistFullUrl !== direct));
        if (missing) hib257ImageTwistMark(href, direct);
      }
    });
    hib270ReadyObserver.observe(document.documentElement, {
      childList: true, subtree: true
    });
    /* Restore visible ready dashes on a fresh page load without hovering. */
    hib272ImageTwistRestoreReady();

    function hib257ImageTwistLoad(url, timeoutMs = 9000) {
      return new Promise(resolve => {
        const img = new Image();
        let finished = false;
        const finish = ok => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          img.onload = img.onerror = null;
          resolve(ok);
        };
        const timer = setTimeout(() => finish(false), timeoutMs);
        img.onload = () => finish(img.naturalWidth > 0 && img.naturalHeight > 0);
        img.onerror = () => finish(false);
        img.src = url;
      });
    }

    /* HIB 3.1.266: A dedicated FIFO for ImageTwist hover prefetch.
     * The generic background resolver has one owned-tab slot. Starting
     * every hover request concurrently left old work competing with new
     * requests and made the visible spinner/ready state unpredictable.
     * Every queued URL retains one promise until its scan completes.
     * Right-click can await that same promise without a duplicate scan.
     */
    const hib266ImageTwistQueue = [];
    let hib266ImageTwistDraining = false;
    async function hib266DrainImageTwistQueue() {
      if (hib266ImageTwistDraining) return;
      hib266ImageTwistDraining = true;
      try {
        while (hib266ImageTwistQueue.length) {
          const entry = hib266ImageTwistQueue.shift();
          const href = entry.href;
          let url = "";
          try {
            const cached = hib263ImageTwistReady.get(href);
            if (cached && hib257ImageTwistVerified(cached)) {
              url = cached;
            } else {
              const r = await browser.runtime.sendMessage({
                type: "hib-v2-resolve-generic", pageUrl: href
              });
              const candidate = r && r.ok && typeof r.fullUrl === "string"
                ? r.fullUrl : "";
              /* 3.1.268: The generic background scanner already selects
               * a strong image candidate in two separate polls inside
               * ImageTwist. Re-loading it as an Image on Sukebei creates
               * a redundant cross-origin/hotlink test and can reject a
               * valid result. The gallery itself owns final display.
               * Never accept unrelated hosts or wrapper page URLs.
               */
              if (!hib257ImageTwistVerified(candidate)) {
                throw new Error(String(r && r.error ||
                  "No ImageTwist direct-image candidate"));
              }
              url = candidate;
            }
            hib257ImageTwistMark(href, url);
            hib257ImageTwistRetryAfter.delete(href);
            hibImgTrace("IMAGETWIST_HOVER_READY", { href, image: url });
          } catch (error) {
            /* HIB 3.1.270: Some ImageTwist pages are slow to serve their
             * main image. Give each failed URL ONE second attempt, but
             * append it behind already queued URLs rather than blocking
             * newer hover requests. Keep the original promise and spinner.
             * Never retry permanent/host-down failures here. */
            const reason = String(error).slice(0, 180);
            if (!entry.attempt && !/host is down|invalid generic wrapper/i.test(reason)) {
              entry.attempt = 1;
              hib266ImageTwistQueue.push(entry);
              for (const a of document.querySelectorAll('a[href]')) {
                if (a.href === href || a.dataset.tihOriginalHref === href) {
                  a.dataset.hibV269ScanState = "retry-queued";
                  a.dataset.hibV270ScanAttempts = "1";
                }
              }
              hibImgTrace("IMAGETWIST_RETRY_QUEUED", { href, error: reason });
              continue;
            }
            /* One bounded retry exhausted: fail and advance the queue.
             * The dash remains success-only and the cooldown prevents
             * infinite rescanning when the pointer returns. */
            hib257ImageTwistRetryAfter.set(href, Date.now() + 120000);
            hib265ImageTwistClearForHref(href);
            for (const a of document.querySelectorAll('a[href]')) {
              if (a.href === href || a.dataset.tihOriginalHref === href) {
                a.dataset.hibV269ScanState = "failed";
                a.dataset.hibV269ScanError = String(error).slice(0, 140);
              }
            }
            hibImgTrace("IMAGETWIST_HOVER_FAILED", {
              href, error: String(error).slice(0, 140)
            });
          } finally {
            /* A requeued job still owns its original promise. */
            if (!entry.attempt || url ||
                hib257ImageTwistRetryAfter.has(href)) {
              hib257ImageTwistJobs.delete(href);
              entry.finish(url);
            }
          }
        }
      } finally {
        hib266ImageTwistDraining = false;
        // A hover can enqueue while the previous worker completes.
        if (hib266ImageTwistQueue.length)
          Promise.resolve().then(hib266DrainImageTwistQueue);
      }
    }
    function hib257ImageTwistPrefetch(href) {
      if (!hib257IsImageTwist(href)) return null;
      const fromSite = hib272ImageTwistSiteRead(href);
      if (fromSite && !hib263ImageTwistReady.has(href))
        hib257ImageTwistMark(href, fromSite);
      const cached = hib263ImageTwistReady.get(href);
      if (cached && hib257ImageTwistVerified(cached)) {
        hib257ImageTwistMark(href, cached);
        return Promise.resolve(cached);
      }
      if (hib257ImageTwistJobs.has(href))
        return hib257ImageTwistJobs.get(href);
      if (Date.now() < (hib257ImageTwistRetryAfter.get(href) || 0))
        return null;
      let finish;
      const job = new Promise(resolve => { finish = resolve; });
      hib257ImageTwistJobs.set(href, job);
      for (const a of document.querySelectorAll('a[href]')) {
        if (a.href === href || a.dataset.tihOriginalHref === href) {
          a.dataset.hibV269ScanState = "pending";
          delete a.dataset.hibV269ScanError;
          hib265ImageTwistSpinner(a, href);
        }
      }
      hib266ImageTwistQueue.push({ href, finish });
      hibImgTrace("IMAGETWIST_HOVER_QUEUED", {
        href, queued: hib266ImageTwistQueue.length
      });
      Promise.resolve().then(hib266DrainImageTwistQueue);
      return job;
    }

    document.addEventListener("pointerover", ev => {
      const node = ev.target instanceof Element ? ev.target : null;
      const anchor = node && node.closest("a[href]");
      if (!anchor) return;
      const href = anchor.dataset.tihOriginalHref || anchor.href;
      /* Both linked thumbnails and plain text ImageTwist URLs prefetch. */
      if (hib257IsImageTwist(href)) {
        const already = anchor.dataset.tihFullImage ||
          anchor.dataset.hibV257ImagetwistFullUrl || "";
        if ((anchor.dataset.hibV2GenericReady === "1" ||
             anchor.dataset.hibV257ImagetwistReady === "1") &&
            hib257ImageTwistVerified(already)) {
          hib257ImageTwistMark(href, already);
        } else if (hib263ImageTwistReady.has(href)) {
          hib257ImageTwistMark(href, hib263ImageTwistReady.get(href));
        } else {
          /* Every hovered URL gets its own indicator even when that
           * request is queued behind scans from other links. */
          const pending = hib257ImageTwistPrefetch(href);
          if (pending) hib265ImageTwistSpinner(anchor, href);
          else hib265ImageTwistClearSpinner(anchor);
        }
      }
    }, true);

    /* HIB 3.1.258: Direct image links never pass through generic-wrapper
     * resolution. On hover, verify the linked resource really decodes as an
     * image and mark readiness. This includes WordPress image proxies such as
     * i2.wp.com/s1.imgpv.com/...jpg?ssl=1. Only the hovered image is checked.
     * A .jpg wrapper returning HTML does NOT receive a false-ready dash.
     */
    const hibV258DirectJobs = new Map();
    const hibV258DirectVerified = new Set();
    const hibV258DirectRetryAfter = new Map();

    function hibV258MarkDirectReady(href) {
      for (const a of document.querySelectorAll('a[href]')) {
        if (a.href !== href) continue;
        a.dataset.hibV258DirectReady = '1';
        a.dataset.hibV258DirectFullUrl = href;
      }
    }

    function hibV258VerifyDirect(href) {
      if (hibV258DirectVerified.has(href)) {
        hibV258MarkDirectReady(href);
        return Promise.resolve(true);
      }
      if (hibV258DirectJobs.has(href)) return hibV258DirectJobs.get(href);
      if (Date.now() < (hibV258DirectRetryAfter.get(href) || 0))
        return Promise.resolve(false);
      const work = (async () => {
        const ok = await hib257ImageTwistLoad(href, 9000);
        if (ok) {
          hibV258DirectVerified.add(href);
          hibV258MarkDirectReady(href);
          hibImgTrace('DIRECT_IMAGE_HOVER_READY', { image: href });
        } else {
          hibV258DirectRetryAfter.set(href, Date.now() + 5000);
        }
        return ok;
      })().catch(error => {
        hibV258DirectRetryAfter.set(href, Date.now() + 5000);
        hibImgTrace('DIRECT_IMAGE_HOVER_FAILED', {
          image: href, error: String(error).slice(0, 120)
        });
        return false;
      }).finally(() => hibV258DirectJobs.delete(href));
      hibV258DirectJobs.set(href, work);
      return work;
    }

    document.addEventListener('pointerover', ev => {
      const node = ev.target instanceof Element ? ev.target : null;
      const a = node && node.closest('a[href]');
      if (!a || !isPic(a.href)) return;
      const t = targetOf(node, typeof ev.composedPath === 'function'
        ? ev.composedPath() : null);
      if (!t || t.kind !== 'page' || t.href !== a.href) return;
      // The displayed image may already be the verified destination. Avoid
      // a second network fetch when this exact image is decoded in the DOM.
      const img = a.querySelector('img');
      const displayed = img && (img.currentSrc || img.src);
      if (displayed === a.href && img.complete && img.naturalWidth > 0) {
        hibV258DirectVerified.add(a.href);
        hibV258MarkDirectReady(a.href);
        return;
      }
      hibV258VerifyDirect(a.href);
    }, true);

    window.addEventListener("contextmenu", async ev => {
      const t = mine(ev);
      if (!t) {
        if (REDDIT && !ev.shiftKey) {                                         /* why a right-click on a Reddit post was left alone (diagnostics only) */
          try {
            const path = typeof ev.composedPath === "function" ? ev.composedPath().filter(n => n instanceof Element) : [];
            const th = path.find(n => n.matches && n.matches(REDDIT_POST));
            if (th) if (false) /* HIB318_QUIET */ hibImgTrace("GALLERY_IGNORED", { id: String(th.getAttribute("data-fullname") || th.id || "").slice(0, 20), domain: th.getAttribute("data-domain") || th.getAttribute("domain") || "", postType: th.getAttribute("post-type") || "", video: redditDomVideo(th), path: path.slice(0, 7).map(n => n.tagName.toLowerCase()).join(">") });
          } catch (e) {}
        }
        return;
      }
      ev.preventDefault(); ev.stopPropagation();
      /* HIB395_GALLERY_YIELDS_TO_PLAYER: on Windows the contextmenu event of a right-click comes on button-UP, after the video player already started opening
       * from the same click's pointerdown. Which script sees that contextmenu first depends on load order, so the player's own claim cannot always stop this
       * handler. The gallery search can also take seconds (a linked page is loaded in a background tab), so the gallery used to open over a player that
       * was by then playing. If the video player is open now, or opens at any moment before the pictures are ready, no gallery is opened. */
      const playerOpen = () => { try { return !!window.__hibUnifiedPlayerIsOpen?.(); } catch (e) { return false; } };
      if (playerOpen()) { hibImgTrace("GALLERY_PLAYER_OWNS_CLICK", { when: "start" }); return; }
      let playerSeen = false;
      const playerWatch = setInterval(() => { if (playerOpen()) playerSeen = true; }, 150);
      try {
      hibImgSuppressImagus(6000);
      /* RC386_IMAGE_HANDLER_OWNERSHIP_V1:
       * This handler claimed the right-click. No media URL is recorded. */
      hibImgTrace("HANDLER_CLAIMED", {
        kind: String(t.kind || "unknown").slice(0, 30),
        node: String(t.node?.tagName || "unknown").slice(0, 20),
        shift: ev.shiftKey === true
      });
      for (const k of Object.keys(upgrades)) delete upgrades[k];
      coverFallback = "";
      let urls = [], start = 0, key = t.href;
      const takeItems = items => { urls = items.map(i => i.url); for (const i of items) upgrades[i.url] = i.up; };
      document.documentElement.style.cursor = "progress";
      try {
        if (t.kind === "reddit") {
          const k = await redditPost(t.href);
          if (k) takeItems(k.items);
        } else if (t.kind === "card") {
          coverFallback = t.pic ? (t.pic.currentSrc || t.pic.src || "") : "";
          const k = KEMONO.test(new URL(t.href).hostname.replace(/^www\./, "")) ? await kemonoPost(t.href) : (REDDIT && redditId(new URL(t.href).pathname)) ? await redditPost(t.href) : null;
          if (k) takeItems(k.items); else if (!(REDDIT && redditVideo.has(redditId(new URL(t.href).pathname)))) urls = await dynamicPage(t.href);
          if (!urls.length && isPic(full(coverFallback))) urls = [full(coverFallback)];
        } else {
          const here = kemDomain && POST.test(location.pathname) ? await kemonoPost(location.href) : (REDDIT && /\/comments\/[a-z0-9]+/i.test(location.pathname)) ? await redditPost(location.href) : null;
          const want = pathKey(t.href);
          if (here) {
            takeItems(here.items);
            const at = here.items.findIndex(i => want && want.includes(String(i.key).toLowerCase())); start = at < 0 ? 0 : at;
          } else if (typeof window.__hibImgCollect === "function" || typeof __hibImgCollect === "function") {
            const items = (window.__hibImgCollect || __hibImgCollect)(true);
            urls = items.map(i => i.url);
            let at = items.findIndex(i => i.el === t.node || (i.el && i.el.contains && i.el.contains(t.node)) || (t.node.contains && t.node.contains(i.el)));
            if (at < 0 && want) at = urls.findIndex(u => pathKey(u) === want);
            start = at < 0 ? 0 : at;
            hibImgTrace("GALLERY_PAGE_COLLECT", { pictures: urls.length, start });
          }
        }
        /* HIB 3.1.257: After an ImageTwist hover scan succeeds,
         * skip both the wrapper-image probe and the duplicate generic scan.
         * If right-click races the hover scan, wait for that same job.
         *
         * HIB394_IMAGETWIST_SINGLE_COLLECT_UNWRAP: __hibImgCollect() (the
         * shared generic finder) does not know ImageTwist wrapper pages from
         * real pictures, so on a sukebei-style page with exactly one link it
         * returns that one wrapper href as if it were already a usable
         * picture - urls.length is 1, not 0, so this whole ImageTwist-aware
         * block used to be skipped entirely and the still-wrapped URL went
         * straight to GALLERY_SINGLE_IN_PAGE_FALLBACK unresolved (viewer
         * shows naturalResolution [0,0]). Also enter this block when the
         * single collected url is an unverified ImageTwist wrapper.
         */
        if (
          (
            !urls.length ||
            (
              urls.length === 1 &&
              hib257IsImageTwist(urls[0]) &&
              !hib257ImageTwistVerified(urls[0])
            )
          ) &&
          t.kind === "page"
        ) {
          const a = t.node && t.node.closest && t.node.closest("a[href]");
          const original = (
            a && (
              a.dataset.tihOriginalHref || a.href
            )
          ) || urls[0];
          if (original && hib257IsImageTwist(original)) {
            let fullUrl = hib272ImageTwistSiteRead(original) ||
              hib263ImageTwistReady.get(original) ||
              (a && a.dataset.hibV257ImagetwistFullUrl) || "";
            if (!fullUrl && a && a.dataset.hibV2GenericState === "resolved") {
              fullUrl = a.dataset.tihFullImage || "";
            }
            if (hib257ImageTwistVerified(fullUrl)) {
              hib257ImageTwistMark(original, fullUrl);
            }
            if (!fullUrl) {
              const pending = hib257ImageTwistJobs.get(original) ||
                hib257ImageTwistPrefetch(original);
              if (pending) fullUrl = await pending;
              /* HIB394_IMAGETWIST_RIGHTCLICK_SPINNER_CLEAR: the queue drain
               * (hib266DrainImageTwistQueue) already calls
               * hib257ImageTwistMark() on success, which clears the hover
               * spinner - but it re-derives the anchor by searching the DOM
               * for a href match, and can miss this exact anchor (e.g. after
               * a re-render, or an href/dataset mismatch). `a` is the live
               * anchor the user is hovering/right-clicking right now - mark
               * it directly so its spinner is guaranteed to clear once this
               * await resolves, even if the queue's own pass already did (or
               * failed to).
               */
              if (hib257ImageTwistVerified(fullUrl)) {
                hib257ImageTwistMark(original, fullUrl);
              }
              else if (a) {
                hib265ImageTwistClearSpinner(a);
              }
            }
            if (hib257ImageTwistVerified(fullUrl)) {
              urls = [fullUrl];
              start = 0;
              key = fullUrl;
              hibImgTrace("IMAGETWIST_CACHED_RIGHT_CLICK", {
                href: original, image: fullUrl
              });
            }
          }
        }
        /* HIB 3.1.261: Reuse a completed generic or XXPICS hover scan.
         * These resolvers already verified the image and replaced the
         * original wrapper URL on the anchor. Do not make a second request
         * merely because the link contains text rather than a thumbnail.
         */
        if (!urls.length && t.kind === "page") {
          const a = t.node && t.node.closest && t.node.closest("a[href]");
          const genericReady = a && (
            a.dataset.hibV2GenericReady === "1" ||
            a.dataset.hibV2XxPicsReady === "1"
          );
          const direct = a && (a.dataset.tihFullImage || a.href);
          if (genericReady && direct &&
              (isPic(direct) || hib257ImageTwistVerified(direct)) &&
              (direct === a.href || a.dataset.tihFullImage === direct)) {
            urls = [direct];
            start = 0;
            key = direct;
            hibImgTrace("READY_URL_CACHED_RIGHT_CLICK", { image: direct });
          }
        }
        /* HIB 3.1.258: A direct-image href already decoded on hover
         * must not be fetched and verified again on right-click. Preserve
         * existing multi-image gallery selection when already collected.
         */
        if (!urls.length && t.kind === 'page' &&
            hibV258DirectVerified.has(t.href)) {
          urls = [t.href];
          start = 0;
          key = t.href;
          hibImgTrace('DIRECT_IMAGE_CACHED_RIGHT_CLICK', { image: t.href });
        }
        /* Image-looking URLs are not necessarily image resources.
         * First decode the candidate. A failed URL may be a wrapper page,
         * including image-host landing URLs whose path ends in .jpg.
         * Preserve successfully collected galleries unchanged. */
        if (!urls.length && t.kind === "page" && isPic(t.href)) {
          const verifyGalleryImage = (candidate, timeoutMs = 9000) =>
            new Promise(resolve => {
              if (typeof candidate !== "string" ||
                  !/^https?:\/\//i.test(candidate)) {
                resolve(false);
                return;
              }
              const probe = new Image();
              let settled = false;
              let timer;
              const finish = ok => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                probe.onload = null;
                probe.onerror = null;
                resolve(ok);
              };
              timer = setTimeout(() => finish(false), timeoutMs);
              probe.onload = () => finish(
                probe.naturalWidth > 0 && probe.naturalHeight > 0
              );
              probe.onerror = () => finish(false);
              probe.src = candidate;
            });

          let resolved = "";
          if (await verifyGalleryImage(t.href)) {
            resolved = t.href;
            hibImgTrace("GALLERY_DIRECT_IMAGE_VERIFIED", {
              href: String(t.href).slice(0, 200)
            });
          } else {
            hibImgTrace("GALLERY_WRAPPER_DETECTED", {
              href: String(t.href).slice(0, 200)
            });
            try {
              const result = await browser.runtime.sendMessage({
                type: "hib-v2-resolve-generic",
                pageUrl: t.href
              });
              const candidate = result && result.ok &&
                typeof result.fullUrl === "string" ? result.fullUrl : "";
              if (candidate && await verifyGalleryImage(candidate)) {
                resolved = candidate;
                hibImgTrace("GALLERY_WRAPPER_RESOLVED", {
                  href: String(t.href).slice(0, 160),
                  image: candidate.slice(0, 200)
                });
              } else {
                hibImgTrace("GALLERY_WRAPPER_UNRESOLVED", {
                  href: String(t.href).slice(0, 160),
                  error: String(result && result.error || "No verified image").slice(0, 160)
                });
              }
            } catch (error) {
              hibImgTrace("GALLERY_WRAPPER_UNRESOLVED", {
                href: String(t.href).slice(0, 160),
                error: String(error).slice(0, 160)
              });
            }
          }
          if (resolved) {
            urls = [resolved];
            start = 0;
            key = resolved;
            hibImgTrace("GALLERY_DIRECT_IMAGE_FALLBACK", {
              href: resolved.slice(0, 200),
              pictures: 1
            });
          }
        }
      } finally { document.documentElement.style.cursor = ""; }
      if (playerSeen || playerOpen()) {
        hibImgTrace("GALLERY_PLAYER_OWNS_CLICK", { when: "after search", pictures: urls.length, stillOpen: playerOpen() });
        return;
      }
      const videoPost = REDDIT && [t.id, (() => { try { return redditId(new URL(t.href, location.href).pathname); } catch (e) { return ""; } })(), redditId(location.pathname)].some(i => i && redditVideo.has(i));
      if (urls.length && !videoPost) openList(urls, start, key);
      else if (videoPost) hibImgTrace("GALLERY_REDDIT_VIDEO_SKIPPED", { href: String(t.href).slice(0, 200) });   /* a video: nothing of ours opens (Imagus / the video player handle it) */
      else { hibImgTrace("GALLERY_NO_PICTURES", { href: String(t.href).slice(0, 200) }); toast("HIB: no pictures found"); }
      } finally { clearInterval(playerWatch); }
    }, true);

    /*
     * HIB-V289-REDDIT-EXTERNAL-IMAGUS-FAILURE-GATE
     * For a reddit post whose thumbnail links out to a single external page
     * (confirmed by its data-domain/domain attribute) that Imagus cannot
     * preview (a manga/chapter reader that loads its pages through its own
     * API, not a plain <img> tag): start HIB's own generic page scrape in
     * the background as soon as the hover begins, and only show it after a
     * fresh, visible Imagus gray R_js failure on the SAME link - mirroring
     * the DLsite failure gate further down. Never opens on hover alone.
     */
    const hibV289Attempts = new Map();
    let hibV289ActiveAttempt = null;

    function hibV289ExternalHref(th) {
      const href = th.getAttribute("content-href") || th.getAttribute("data-url") || "";
      try { return href ? new URL(href, location.href).href : ""; } catch (e) { return ""; }
    }

    function hibV289TryOpen(attempt) {
      if (!attempt || !attempt.failed || attempt.opened || hibV289ActiveAttempt !== attempt) return;
      // HIB-NO-NETWORK-ON-HOVER: the scrape itself only starts here, once Imagus
      // has already shown a genuine failure - never eagerly while merely hovering.
      // (A background tab opened on every hover across a long listing page is
      // exactly the kind of traffic burst that gets HIB's own IP rate-limited.)
      if (!attempt.fetching && !attempt.urls) {
        attempt.fetching = true;
        dynamicPage(attempt.href).then(fetchedUrls => {
          attempt.fetching = false;
          attempt.urls = fetchedUrls || [];
          if (hibV289ActiveAttempt === attempt && attempt.failed) hibV289TryOpen(attempt);
        });
        return;
      }
      if (attempt.fetching || !attempt.urls || !attempt.urls.length) return;
      attempt.opened = true;
      hibV285OpenGallery({ hibAnyHost: true, hibStart: 0, hibAlts: alts, hibUpgrade: Object.assign({}, upgrades), href: attempt.href, dataset: { hibGallery: JSON.stringify(attempt.urls) } }, true);
      hibImgTrace("GALLERY_REDDIT_EXTERNAL_FALLBACK", { href: attempt.href.slice(0, 200), pictures: attempt.urls.length });
    }

    function hibV289Observe(href) {
      const key = "reddit-ext:" + href;
      if (hibV289ActiveAttempt && hibV289ActiveAttempt.key === key) return;   /* already watching this link */
      if (hibV289ActiveAttempt && hibV289ActiveAttempt.timer) {
        clearInterval(hibV289ActiveAttempt.timer);
        hibV289ActiveAttempt.timer = null;
      }
      let attempt = hibV289Attempts.get(key);
      if (!attempt) {
        attempt = { key, href, urls: null, fetching: false, opened: false, failed: false };
        hibV289Attempts.set(key, attempt);
      } else {
        attempt.opened = false;
        attempt.failed = false;
      }
      hibV289ActiveAttempt = attempt;
      const initial = hibV287LoaderState();
      attempt.resetSeen = initial.reset;
      attempt.activitySeen = false;
      attempt.started = Date.now();
      const poll = () => {
        if (hibV289ActiveAttempt !== attempt) { clearInterval(attempt.timer); attempt.timer = null; return; }
        const loader = hibV287LoaderState();
        if (loader.reset) attempt.resetSeen = true;
        if (loader.active && loader.state !== "R_js") attempt.activitySeen = true;
        if (loader.active && loader.state === "R_js" && (attempt.resetSeen || attempt.activitySeen)) {
          attempt.failed = true;
          clearInterval(attempt.timer); attempt.timer = null;
          hibV289TryOpen(attempt);
          return;
        }
        if (Date.now() - attempt.started >= 18000) { clearInterval(attempt.timer); attempt.timer = null; }
      };
      attempt.timer = setInterval(poll, 100);
      poll();
    }

    window.addEventListener("mouseover", ev => {
      if (!REDDIT) return;
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : null;
      const chain = path && path.length ? Array.from(path).filter(n => n instanceof Element) :
        (ev.target instanceof Element ? [ev.target] : []);
      if (!chain.some(n => { try { return n.matches(REDDIT_PIC); } catch (e) { return false; } })) return;
      const th = chain.find(n => { try { return n.matches(REDDIT_POST); } catch (e) { return false; } });
      if (!th) return;
      const id = String(th.getAttribute("data-fullname") || th.getAttribute("id") || "").replace(/^t3_/, "").replace(/[^a-z0-9].*$/i, "");
      if (!id || redditVideo.has(id) || redditDomVideo(th) || !redditDomKnownImageReader(th)) return;
      const href = hibV289ExternalHref(th);
      if (!href || !/^https?:/i.test(href)) return;
      hibV289Observe(href);
    }, true);
  })();

  /* 3.1.178: direct single-image IR-first fallback. No network until
   * fresh IR failure or bounded active resolution timeout on the same target.
   * Never use a thumbnail URL as a substitute for the original linked file. */
  (() => {
    const imagePath = /\.(?:jpe?g|png|gif|webp|avif|bmp|apng)$/i;
    let active = null;
    const stop = () => { if (active) clearInterval(active.timer); active = null; };
    const direct = value => {
      if (!value) return "";
      try { const u = new URL(value, location.href); return /^https?:$/.test(u.protocol) && imagePath.test(u.pathname) ? u.href : ""; }
      catch (_) { return ""; }
    };
    function target(ev) {
      const path = ev.composedPath().filter(n => n instanceof Element);
      if (path.some(n => n.id === "hib-v285-native-gallery" || n.id === "imagus-popup")) return null;
      const a = path.find(n => n.matches("a[href]"));
      const post = /(^|\.)reddit\.com$/i.test(location.hostname) && path.find(n => n.matches('.thing[data-fullname], shreddit-post, [data-fullname^="t3_"]'));
      if (post && path.some(n => n.matches('img, picture, a.thumbnail, .thumbnail, faceplate-img, [slot="thumbnail"], [slot="post-media-container"]'))) {
        const url = direct(post.getAttribute("data-url") || post.getAttribute("content-href") || "");
        if (url) return { node: a || path[0], url };
      }
      if (a) { const url = direct(a.href); if (url) return { node: a, url }; }
      return null;
    }
    function previewReady() {
      const p = hibImgFindById(document, "imagus-popup");
      if (!p || !p.getClientRects().length) return false;
      const st = getComputedStyle(p);
      if (st.visibility === "hidden" || Number(st.opacity) <= 0.05) return false;
      return Array.from(p.querySelectorAll("img,video,audio")).some(m => m.tagName === "IMG" ? m.complete && m.naturalWidth > 0 : m.readyState >= 1);
    }
    function ownPreview(overlay) {
      const saved = new Map();
      const hide = () => {
        for (const id of ["imagus-popup", "imagus-loader"]) {
          const el = hibImgFindById(document, id);
          if (!el) continue;
          if (!saved.has(el)) saved.set(el, [el.style.getPropertyValue("display"), el.style.getPropertyPriority("display")]);
          if (el.style.getPropertyValue("display") !== "none" || el.style.getPropertyPriority("display") !== "important") el.style.setProperty("display", "none", "important");
        }
      };
      hide();
      const timer = setInterval(hide, 100);
      overlay.hibIRCleanup = () => {
        clearInterval(timer);
        for (const [el, [value, priority]] of saved) {
          if (el.style.getPropertyValue("display") !== "none" || el.style.getPropertyPriority("display") !== "important") continue;
          if (value) el.style.setProperty("display", value, priority); else el.style.removeProperty("display");
        }
      };
    }
    function start(ev) {
      /* Sukebei isolation test: retain original wrapper workflow. */
      if (location.hostname === "sukebei.nyaa.si") return;
      if (!ev.isTrusted || document.getElementById("hib-v285-native-gallery")) return;
      const t = target(ev);
      if (!t) { stop(); return; }
      if (active && active.node === t.node && active.url === t.url) return;
      stop();
      const initial = hibV287LoaderState();
      const a = { ...t, started: Date.now(), reset: initial.reset, activity: false, initial: initial.state };
      active = a;
      a.timer = setInterval(() => {
        if (active !== a) return;
        if (!a.node.isConnected || !a.node.matches(":hover") || document.hidden || document.getElementById("hib-v285-native-gallery")) { stop(); return; }
        if (previewReady()) { stop(); return; }
        const loader = hibV287LoaderState();
        if (loader.reset) a.reset = true;
        if (loader.active && loader.state !== "R_js" && (a.reset || loader.state !== a.initial)) a.activity = true;
        const failure = loader.active && loader.state === "R_js" && (a.reset || a.activity);
        const timeout = a.activity && Date.now() - a.started >= 6000;
        if (!failure) { if (Date.now() - a.started >= 18000) stop(); return; }
        stop();
        hibImgTrace("GALLERY_SINGLE_IR_FALLBACK", { href: a.url, reason: "R_js" });
        hibV285OpenGallery({ hibAnyHost: true, href: a.url, dataset: { hibGallery: JSON.stringify([a.url]) } }, true);
        const overlay = document.getElementById("hib-v285-native-gallery");
        if (overlay) ownPreview(overlay);
      }, 200);
    }
    window.addEventListener("mouseover", start, true);
    window.addEventListener("contextmenu", start, true);
    window.addEventListener("mouseout", ev => {
      if (active && (!ev.relatedTarget || !active.node.contains(ev.relatedTarget))) stop();
    }, true);
    window.addEventListener("blur", stop);
    window.addEventListener("pagehide", stop);
  })();

  /*
   * HIB-V287-DLSITE-IMAGUS-FAILURE-GATE
   * Prepare gallery data independently. Open only after a fresh,
   * visible Imagus gray R_js failure associated with the current link.
   * Never open on hover alone, a missing loader, or a stale gray loader.
   */
  const hibV287Attempts = new Map();
  let hibV287ActiveAttempt = null;
  let hibV287Sequence = 0;

  function hibV287FindLoader(root, visited = new Set()) {
    if (!root || visited.has(root)) return null;
    visited.add(root);
    try {
      if (typeof root.querySelector === "function") {
        const direct = root.querySelector("#imagus-loader");
        if (direct) return direct;
        for (const node of root.querySelectorAll("*")) {
          if (!node.shadowRoot) continue;
          const nested = hibV287FindLoader(node.shadowRoot, visited);
          if (nested) return nested;
        }
      }
    } catch (error) {}
    return null;
  }

  function hibV287LoaderState() {
    const loader = hibV287FindLoader(document);
    if (!loader) return { reset: true, state: "missing", active: false };
    let style;
    try { style = getComputedStyle(loader); } catch (error) {}
    const display = String((style && style.display) || loader.style.display || "");
    const visibility = String((style && style.visibility) || "");
    const rawOpacity = parseFloat((style && style.opacity) || loader.style.opacity);
    const opacity = Number.isFinite(rawOpacity) ? rawOpacity : 1;
    const color = String((style && style.backgroundColor) ||
      loader.style.backgroundColor || "").replace(/\s+/g, " ").trim();
    const reset = display === "none" || visibility === "hidden" || opacity <= 0.05;
    const states = {
      "rgb(255, 255, 255)": "load",
      "rgb(255, 204, 204)": "R_load",
      "rgb(222, 255, 205)": "res",
      "rgb(255, 234, 128)": "R_res",
      "rgb(200, 200, 200)": "R_js"
    };
    return { reset, state: states[color] || "other", active: !reset };
  }

  function hibV287ReadyAnchor(key) {
    const attempt = hibV287Attempts.get(key);
    if (!attempt) return null;
    for (const anchor of document.querySelectorAll('a[data-hib-v2-ready="1"]')) {
      if (anchor.dataset.hibV2ProductId === attempt.productId &&
          anchor.dataset.hibGallery) return anchor;
    }
    return null;
  }

  /* HIB-V288-DLSITE-GRAY-LOADER-DISMISS
   * A verified DLsite fallback owns the preview after R_js. Hide only
   * that visible failure loader, never an active/new Imagus preview.
   * Preserve inline display and its priority, restoring on gallery
   * dismissal or when the user starts another DLsite interaction.
   */
  let hibV288SuppressedLoader = null;

  function hibV288RestoreImagusLoader() {
    const saved = hibV288SuppressedLoader;
    if (!saved) return;
    hibV288SuppressedLoader = null;
    try {
      if (saved.value) {
        saved.element.style.setProperty("display", saved.value, saved.priority);
      } else {
        saved.element.style.removeProperty("display");
      }
    } catch (error) {
      console.warn("[HIB v2.1.5 DLsite] Loader restoration failed:", error);
    }
  }

  function hibV288DismissGrayLoader() {
    const loader = hibV287FindLoader(document);
    if (!loader) return false;
    let style;
    try { style = getComputedStyle(loader); } catch (error) { return false; }
    if (style.display === "none" || style.visibility === "hidden" ||
        Number(style.opacity) <= 0.05 ||
        style.backgroundColor.replace(/\s+/g, " ").trim() !== "rgb(200, 200, 200)") {
      return false;
    }
    hibV288RestoreImagusLoader();
    hibV288SuppressedLoader = {
      element: loader,
      value: loader.style.getPropertyValue("display"),
      priority: loader.style.getPropertyPriority("display")
    };
    loader.style.setProperty("display", "none", "important");
    console.log("[HIB v2.1.5 DLsite] Dismissed current gray Imagus loader");
    return true;
  }

  function hibV287TryOpen(attempt) {
    if (!attempt || !attempt.failed || attempt.opened ||
        hibV287ActiveAttempt !== attempt) return;
    const anchor = hibV287ReadyAnchor(attempt.key);
    if (!anchor) return;
    attempt.opened = true;
    hibV285OpenGallery(anchor, true);
    if (document.getElementById("hib-v285-native-gallery")) {
      hibV288DismissGrayLoader();
    }
    console.log("[HIB v2.1.5 DLsite] Imagus R_js fallback gallery:", {
      productId: attempt.productId, trigger: attempt.trigger
    });
  }

  function hibV287ObserveAttempt(anchor, target, trigger) {
    if (target.kind !== "dlsite") return;
    hibV288RestoreImagusLoader();
    if (hibV287ActiveAttempt && hibV287ActiveAttempt.timer) {
      clearInterval(hibV287ActiveAttempt.timer);
      hibV287ActiveAttempt.timer = null;
    }
    const initial = hibV287LoaderState();
    const attempt = {
      key: target.key, productId: target.productId, trigger,
      sequence: ++hibV287Sequence, opened: false, failed: false,
      resetSeen: initial.reset, activitySeen: false,
      started: Date.now(), timer: null
    };
    hibV287Attempts.set(target.key, attempt);
    hibV287ActiveAttempt = attempt;

    const poll = () => {
      if (hibV287ActiveAttempt !== attempt) {
        clearInterval(attempt.timer);
        attempt.timer = null;
        return;
      }
      const loader = hibV287LoaderState();
      if (loader.reset) attempt.resetSeen = true;
      if (loader.active && loader.state !== "R_js") {
        attempt.activitySeen = true;
      }
      // The reset or fresh non-gray activity distinguishes this
      // attempt from a gray spinner left over from the previous link.
      if (loader.active && loader.state === "R_js" &&
          (attempt.resetSeen || attempt.activitySeen)) {
        attempt.failed = true;
        clearInterval(attempt.timer);
        attempt.timer = null;
        hibV287TryOpen(attempt);
        console.log("[HIB v2.1.5 DLsite] Fresh Imagus gray failure:",
          target.productId);
        return;
      }
      if (Date.now() - attempt.started >= 18000) {
        clearInterval(attempt.timer);
        attempt.timer = null;
      }
    };
    attempt.timer = setInterval(poll, 100);
    poll();
  }

  function hibV287AttachGallery(anchor) {
    // Viewer activation is controlled by the Imagus failure observer.
    // No mouseenter, mouseleave, or timeout closes an opened gallery.
    if (!anchor || anchor.dataset.hibV2Ready !== "1") return;
    const key = "dlsite:" + anchor.dataset.hibV2ProductId;
    hibV287TryOpen(hibV287Attempts.get(key));
  }
  function attachDlsite(
    target,
    result
  ) {
    const gallery =
      Array.isArray(
        result.galleryUrls
      )
        ? Array.from(
            new Set(
              result.galleryUrls
            )
          )
        : [];

    const anchors =
      matchingAnchors(
        target
      );

    const freshAnchors =
      [];

    for (
      const anchor of
      anchors
    ) {
      anchor.dataset.hibV2State =
        "resolved";

      anchor.dataset.hibV2Ready =
        "1";

      anchor.dataset.hibV2ProductId =
        target.productId;

      anchor.dataset.hibOriginalHref =
        target.url;

      anchor.dataset.hibFullImage =
        result.mainUrl || "";

      anchor.dataset.hibGallery =
        JSON.stringify(
          gallery
        );

      anchor.dataset.hibGalleryCount =
        String(
          gallery.length
        );

      /*
       * HIB-V284-DLSITE-GALLERY-URL-TRANSITION
       *
       * Reproduce the confirmed working Console operation
       * after HIB has populated the full gallery metadata.
       *
       * The final href remains the original DLsite URL,
       * allowing the gallery Sieve to match normally.
       */

      // HIB343_DLSITE_VIDEO: dataset survives cloneNode(true).
      delete anchor.dataset.hibDlsiteVideo;
      try {
        const raw = result.videoPreview?.url;
        if (typeof raw === "string") {
          const u = new URL(raw);
          if (u.protocol === "https:" &&
              (
                /(?:^|\.)dlsite\.(?:com|jp)$/i.test(u.hostname) ||
                u.hostname.toLowerCase() === "file.chobit.cc"
              ) &&
              /\.mp4$/i.test(u.pathname)) {
            anchor.dataset.hibDlsiteVideo = u.href;
            // HIB344_CHOBIT: optional verified thumbnail.
            delete anchor.dataset.hibDlsiteVideoPoster;
            try {
              const poster = new URL(result.videoPreview?.poster);
              if (poster.protocol === "https:" &&
                  poster.hostname.toLowerCase() === "file.chobit.cc" &&
                  /\.(?:jpe?g|png|webp)$/i.test(poster.pathname))
                anchor.dataset.hibDlsiteVideoPoster = poster.href;
            } catch (_) {}
          }
        }
      } catch (_) {}

      const hibV284OriginalHref =
        anchor.dataset.hibOriginalHref || anchor.href;

      const hibV284DirectImage =
        result.mainUrl || "";

      if (
        gallery.length > 0 &&
        /^https:\/\/img\.dlsite\.jp\//i.test(hibV284DirectImage) &&
        /^https:\/\/www\.dlsite\.com\//i.test(hibV284OriginalHref)
      ) {
        anchor.href =
          hibV284DirectImage;

        anchor.href =
          hibV284OriginalHref;

        console.log(
          '[HIB v2.1.5 DLsite] GALLERY URL TRANSITION:',
          JSON.stringify({
            productId: target.productId,
            galleryCount: gallery.length,
            restoredOriginalHref: anchor.href === hibV284OriginalHref
          })
        );
      }

      const fresh =
        anchor.cloneNode(
          true
        );

      anchor.replaceWith(
        fresh
      );

      freshAnchors.push(
        fresh
      );
      hibV287AttachGallery(fresh);
    }

    removeSpinners(
      target
    );

    console.log(
      "[HIB v2.1.5] DLsite ACTUAL PICTURES READY:",
      {
        productId:
          target.productId,

        galleryCount:
          gallery.length,

        mainUrl:
          result.mainUrl,

        pollCount:
          result.pollCount,

        anchorCount:
          freshAnchors.length
      }
    );

    /* IMAGE SECTION: no Imagus nudge for DLsite - HIB's own gallery is the only viewer and it opens on right-click only (see below). */
  }

  function attachXxPics(
    target,
    result
  ) {
    const anchors =
      matchingAnchors(
        target
      );

    const freshAnchors =
      [];

    for (
      const anchor of
      anchors
    ) {
      anchor.dataset.hibV2XxPicsState =
        "resolved";

      anchor.dataset.hibV2XxPicsReady =
        "1";

      anchor.dataset.hibV2ProductId =
        target.productId;

      /*
       * HIB-V209-XXPICS-DIRECT-HANDOFF
       *
       * Preserve the original XXPICS wrapper for diagnostics/navigation
       * history, but expose the successfully verified cover image as the
       * live anchor href so Imagus sees a normal direct-image target.
       *
       * This behavior is XXPICS-only. DLsite product hrefs remain intact.
       */

      anchor.dataset.tihOriginalHref =
        target.url;

      anchor.dataset.tihFullImage =
        result.fullUrl || "";

      anchor.href =
        result.fullUrl;

      const fresh =
        anchor.cloneNode(
          true
        );

      /*
       * Explicitly preserve both URLs on the fresh node.
       */
      fresh.dataset.tihOriginalHref =
        target.url;

      fresh.dataset.tihFullImage =
        result.fullUrl;

      anchor.replaceWith(
        fresh
      );

      freshAnchors.push(
        fresh
      );
    }

    removeSpinners(
      target
    );

    console.log(
      "[HIB v2.1.5] XXPICS ACTUAL PICTURE READY:",
      {
        productId:
          target.productId,

        fullUrl:
          result.fullUrl,

        source:
          result.source,

        anchorCount:
          freshAnchors.length
      }
    );

    rearmImagus(
      freshAnchors,
      target
    );
  }

  function rearmImagus(
    anchors,
    target
  ) {
    /*
     * Imagus may have rejected the old DOM node while the resolver
     * was still working. The anchor clone gives it a fresh node.
     *
     * If the pointer is still physically over the fresh anchor,
     * send a normal mouseover notification so Imagus gets another
     * opportunity automatically. No click or contextmenu is faked.
     */

    setTimeout(
      () => {
        for (
          const anchor of
          anchors
        ) {
          if (
            !anchor.isConnected
          ) {
            continue;
          }

          let hovered =
            false;

          try {
            hovered =
              anchor.matches(
                ":hover"
              );
          }
          catch (error) {}

          if (!hovered) {
            continue;
          }

          try {
            anchor.dispatchEvent(
              new MouseEvent(
                "mouseover",
                {
                  bubbles:
                    true,

                  cancelable:
                    false,

                  view:
                    window
                }
              )
            );

            console.log(
              "[HIB v2.1.5] Imagus re-check requested:",
              target.url
            );
          }
          catch (error) {}
        }
      },
      50
    );
  }

  function startWaitTicker(
    state
  ) {
    if (
      state.waitTimer
    ) {
      return;
    }

    state.waitPoll =
      0;

    state.waitTimer =
      setInterval(
        () => {
          if (
            state.status !==
            "resolving"
          ) {
            clearInterval(
              state.waitTimer
            );

            state.waitTimer =
              null;

            return;
          }

          state.waitPoll +=
            1;

          console.log(
            "[HIB v2.1.5] waiting for actual pictures:",
            state.target.key,
            "poll=" +
              state.waitPoll,
            "500ms"
          );
        },
        500
      );
  }


  /* HIB 3.1.253: Gallery cache belongs to the source website.
   * HIB preferences remain in browser.storage.local.
   */
  const HIB253_SITE_CACHE_PREFIX = "hib253DlsiteGalleryV1:";

  function hib253ValidGallery(result, url) {
    return !!(
      result &&
      result.ok === true &&
      result.pageUrl === url &&
      typeof result.mainUrl === "string" &&
      /^https:\/\/img\.dlsite\.jp\//i.test(result.mainUrl) &&
      Array.isArray(result.galleryUrls) &&
      result.galleryUrls.length > 0 &&
      result.galleryUrls.length <= 300 &&
      result.galleryUrls.every(value =>
        typeof value === "string" &&
        /^https:\/\/img\.dlsite\.jp\//i.test(value)
      )
    );
  }

  async function hib253SiteCacheResolve(target, resolve) {
    if (target.kind === 'xxpics') {
      const key = 'xxpics:' + target.url;

      const valid = result => {
        if (!result || result.ok !== true ||
            result.pageUrl !== target.url ||
            result.productId !== target.productId ||
            typeof result.fullUrl !== 'string') return false;

        try {
          const image = new URL(result.fullUrl);
          return image.protocol === 'https:' &&
            /\.(?:jpe?g|png|gif|webp|avif|bmp)$/i.test(image.pathname);
        } catch (_) {
          return false;
        }
      };

      try {
        const cached = await browser.runtime.sendMessage({
          type: 'hib292-media-get',
          key
        });

        if (valid(cached)) {
          console.info('[HIB XXPics cache] HIT', target.productId);
          return cached;
        }
      } catch (error) {
        console.warn('[HIB XXPics cache] Read failed:', String(error));
      }

      const result = await resolve();

      if (valid(result)) {
        try {
          const stored = {
            ...result,
            galleryUrls: [result.fullUrl]
          };

          const accepted = await browser.runtime.sendMessage({
            type: 'hib292-media-put',
            key,
            value: stored
          });

          console.info('[HIB XXPics cache] WRITE', {
            productId: target.productId,
            accepted: accepted === true
          });
        } catch (error) {
          console.warn('[HIB XXPics cache] Write failed:', String(error));
        }
      }

      return result;
    }

    if (target.kind !== 'dlsite') return resolve();

    // HIB346_GENERIC_VIDEO_ENRICHMENT
    // Image references remain in CacheStorage. A CONFIRMED video is trusted
    // for a few hours (HIB353_SHORTER_TRUST - 3h is plenty for any cache
    // here). A missing video is retried much sooner (HIB350_VIDEO_RETRY):
    // chobit's iframe can inject a couple of seconds after the image gallery
    // settles (slower on heavily ad-tracked pages), so the very first hover
    // can race it and miss - treating that miss exactly like a verified
    // "no video" for hours locked out every later hover too.
    const key = 'dlsite:' + target.url;
    const confirmedVideoTrustMs = 3 * 60 * 60 * 1000;
    const noVideoRetryMs = 2 * 60 * 1000;
    let cached = null;

    const hasVideo = value => {
      try {
        const raw = value?.videoPreview?.url;
        const url = new URL(raw);
        return url.protocol === 'https:' &&
          /\.mp4$/i.test(url.pathname) &&
          (/(?:^|\.)dlsite\.(?:com|jp)$/i.test(url.hostname) ||
           url.hostname.toLowerCase() === 'file.chobit.cc');
      } catch (_) {
        return false;
      }
    };

    try {
      const value = await browser.runtime.sendMessage({
        type: 'hib292-media-get', key
      });
      if (hib253ValidGallery(value, target.url)) cached = value;
    } catch (error) {
      console.warn('[HIB346] Cache read failed',
        target.productId, String(error));
    }

    if (cached) {
      const checkedAt = Number(cached.hib347VideoCheckedAt) || 0;
      const videoConfirmed = hasVideo(cached);
      const checkedRecently = checkedAt > 0 &&
        Date.now() >= checkedAt &&
        Date.now() - checkedAt < (videoConfirmed ? confirmedVideoTrustMs : noVideoRetryMs);

      if (videoConfirmed || checkedRecently) {
        console.info('[HIB346] CACHE HIT', {
          productId:target.productId,
          images:cached.galleryUrls.length,
          video:hasVideo(cached)
        });
        return cached;
      }

      console.info('[HIB346] VIDEO ENRICHMENT', target.productId);
    }

    let scanned;
    try {
      scanned = await resolve();
    } catch (error) {
      if (cached) {
        console.warn('[HIB346] Scan failed; cached images preserved',
          target.productId, String(error));
        return cached;
      }
      throw error;
    }

    if (!hib253ValidGallery(scanned, target.url)) {
      if (cached) {
        console.warn('[HIB346] Invalid scan; cached images preserved',
          target.productId);
        return cached;
      }
      return scanned;
    }

    const result = cached ? {
      ...cached,
      videoPreview:hasVideo(scanned)
        ? scanned.videoPreview
        : (cached.videoPreview || null),
      hib347VideoCheckedAt:Date.now()
    } : {
      ...scanned,
      hib347VideoCheckedAt:Date.now()
    };

    try {
      const accepted = await browser.runtime.sendMessage({
        type:'hib292-media-put', key, value:result
      });
      console.info('[HIB346] CACHE WRITE', {
        productId:target.productId,
        accepted:accepted === true,
        images:result.galleryUrls.length,
        video:hasVideo(result)
      });
    } catch (error) {
      console.warn('[HIB346] Cache write failed',
        target.productId, String(error));
    }

    return result;
  }

  async function resolveTarget(
    anchor,
    target,
    trigger
  ) {
    hibImgTrace("TRIGGER", { key: String((target && target.key) || anchor.href || "").slice(0, 200), trigger: String(trigger || ""), host: (() => { try { return new URL(anchor.href).hostname; } catch (e) { return ""; } })() });
    let state =
      states.get(
        target.key
      );

    if (
      state &&
      state.status ===
        "resolved"
    ) {
      return;
    }

    if (
      state &&
      state.status ===
        "resolving"
    ) {
      showSpinner(
        anchor,
        target
      );

      return;
    }

    state = {
      target,
      status:
        "resolving",
      waitTimer:
        null,
      waitPoll:
        0
    };

    states.set(
      target.key,
      state
    );

    showSpinner(
      anchor,
      target
    );

    startWaitTicker(
      state
    );

    console.log(
      "[HIB v2.1.5] IMMEDIATE INTERACTION -> resolver:",
      trigger,
      target.url
    );

    let result;

    try {
      result =
        await hib253SiteCacheResolve(target, () => browser.runtime.sendMessage({
          type:
            target.kind ===
              "dlsite"
              ? "hib-v2-resolve-dlsite"
              : "hib-v2-resolve-xxpics",

          pageUrl:
            target.url,

          productId:
            target.productId
        }));
    }
    catch (error) {
      state.status =
        "failed";

      if (
        state.waitTimer
      ) {
        clearInterval(
          state.waitTimer
        );
      }

      removeSpinners(
        target
      );

      states.delete(
        target.key
      );

      console.warn(
        "[HIB v2.1.5] resolver message failed; original link untouched:",
        target.url,
        String(error)
      );

      return;
    }

    if (
      !result ||
      !result.ok
    ) {
      state.status =
        "failed";

      if (
        state.waitTimer
      ) {
        clearInterval(
          state.waitTimer
        );
      }

      removeSpinners(
        target
      );

      states.delete(
        target.key
      );

      console.warn(
        "[HIB v2.1.5] resolver failed; original link untouched:",
        target.url,
        result && result.error
          ? result.error
          : "unknown error"
      );

      return;
    }

    state.status =
      "resolved";

    if (
      state.waitTimer
    ) {
      clearInterval(
        state.waitTimer
      );

      state.waitTimer =
        null;
    }

    if (
      target.kind ===
      "dlsite"
    ) {
      if (
        !result.mainUrl ||
        !Array.isArray(
          result.galleryUrls
        ) ||
        !result.galleryUrls.length
      ) {
        removeSpinners(
          target
        );

        states.delete(
          target.key
        );

        console.warn(
          "[HIB v2.1.5] DLsite returned without actual pictures:",
          target.url
        );

        return;
      }

      attachDlsite(
        target,
        result
      );
    }
    else {
      if (
        !result.fullUrl
      ) {
        removeSpinners(
          target
        );

        states.delete(
          target.key
        );

        console.warn(
          "[HIB v2.1.5] XXPICS returned without an actual picture:",
          target.url
        );

        return;
      }

      attachXxPics(
        target,
        result
      );
    }
  }

  function handleInteraction(
    event,
    trigger
  ) {
    const found =
      findTarget(
        event.target
      );

    if (!found) {
      return;
    }

    /*
     * Intentionally no preventDefault().
     * Intentionally no stopPropagation().
     *
     * Right-click and normal link behavior remain native.
     */

    hibV287ObserveAttempt(found.anchor, found.target, trigger);

    resolveTarget(
      found.anchor,
      found.target,
      trigger
    );
  }

  document.addEventListener(
    "pointerover",
    event => {
      const found =
        findTarget(
          event.target
        );

      if (!found) {
        return;
      }

      const from =
        event.relatedTarget;

      if (
        from instanceof Node &&
        found.anchor.contains(
          from
        )
      ) {
        return;
      }

      handleInteraction(
        event,
        "hover"
      );
    },
    true
  );

  document.addEventListener(
    "contextmenu",
    event => {
      handleInteraction(
        event,
        "right-click"
      );
    },
    true
  );

  /* ===== IMAGE SECTION - ONE GALLERY FOR DLSITE LINKS (new in rc386) =====
   * HIB's gallery is the ONLY viewer for DLsite (RJ) links and it opens ONLY on a RIGHT-CLICK on the link (the user's Imagus Reborn setting is "right click, not
   * hover"). Never on hover, never on a plain click. The picture data is stored under HIB's own attribute names (data-hib-gallery ...) so Imagus's gallery rule has
   * nothing to show, and three more guards make sure Imagus's own popup cannot win:
   *   1. the right-click (mousedown / mouseup / contextmenu, button 2) on a DLsite link is stopped at the window, before Imagus's handlers further down;
   *   2. for 6 s after the right-click (and while HIB's gallery is open) any Imagus popup / loader that still appears is hidden at once;
   *   3. the browser's own context menu is suppressed for that click only.
   * Right-click on a link that is not ready yet: the resolver is already running (started by the hover / right-click handler above); the gallery opens the
   * moment it is ready (25 s at most). */
  function hibImgFindById(root, id, seen = new Set()) {
    if (!root || seen.has(root)) return null;
    seen.add(root);
    try {
      const direct = root.querySelector("#" + id);
      if (direct) return direct;
      for (const node of root.querySelectorAll("*")) {
        if (!node.shadowRoot) continue;
        const nested = hibImgFindById(node.shadowRoot, id, seen);
        if (nested) return nested;
      }
    } catch (error) {}
    return null;
  }
  let hibImgSuppressUntil = 0;
  let hibImgSuppressTimer = null;
  function hibImgSuppressImagus(ms) {
    hibImgSuppressUntil = Math.max(hibImgSuppressUntil, Date.now() + ms);
    if (hibImgSuppressTimer) return;
    hibImgSuppressTimer = setInterval(() => {
      if (document.getElementById("hib-v285-native-gallery")) hibImgSuppressUntil = Math.max(hibImgSuppressUntil, Date.now() + 1500);
      if (Date.now() > hibImgSuppressUntil) { clearInterval(hibImgSuppressTimer); hibImgSuppressTimer = null; return; }
      for (const id of ["imagus-popup", "imagus-loader"]) {
        const el = hibImgFindById(document, id);
        if (el) el.style.setProperty("display", "none", "important");
      }
    }, 50);
  }
  const hibImgIsDlsiteRightButton = event => {
    if (event.button !== 2 && event.type !== "contextmenu") return null;
    const found = findTarget(event.target);
    return found && found.target.kind === "dlsite" ? found : null;
  };
  /* window capture = before any document / element listener of Imagus that sits lower in the event path */
  for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick"]) {
    window.addEventListener(type, event => {
      if (hibImgIsDlsiteRightButton(event)) { event.stopPropagation(); hibImgSuppressImagus(6000); }
    }, true);
  }
  window.addEventListener(
    "contextmenu",
    event => {
      const found = hibImgIsDlsiteRightButton(event);
      if (!found) return;
      event.preventDefault();
      event.stopPropagation();
      hibImgSuppressImagus(6000);
      const productId = found.target.productId || "";
      const readyAnchor = () => {
        const live = document.querySelector('a[data-hib-v2-product-id="' + productId + '"][data-hib-v2-ready="1"]');
        return live && live.dataset.hibGallery ? live : null;
      };
      const now = readyAnchor();
      if (now) { hibV285OpenGallery(now); return; }
      resolveTarget(found.anchor, found.target, "right-click");        /* (the 2.1.5 right-click handler below the window never sees this event) */
      const t0 = Date.now();
      const timer = setInterval(() => {
        const live = readyAnchor();
        if (live) { clearInterval(timer); hibV285OpenGallery(live); }
        else if (Date.now() - t0 > 25000) clearInterval(timer);
      }, 300);
    },
    true
  );

  console.log(
    "[HIB v2.1.5] loaded",
    VERSION,
    location.href
  );
})();
/*
 * HIB-V210-OUO-CHAIN
 *
 * OUO entry-point handler.
 *
 * - no page-load resolution
 * - hover/contextmenu can start the resolver
 * - interaction is never blocked
 * - spinner is attached only to the exact OUO anchor
 * - original OUO URL preserved in data-tih-original-href
 * - href becomes the final direct image only after verified success
 */

(() => {
  if (
    window.__hibV210OuoInstalled
  ) {
    return;
  }

  window.__hibV210OuoInstalled =
    true;

  const states =
    new Map();

  function normalizeOuo(value) {
    let url;

    try {
      url =
        new URL(
          value,
          location.href
        );
    }
    catch (error) {
      return null;
    }

    const host =
      url.hostname
        .toLowerCase()
        .replace(/^www\./, "");

    if (!hib277HostMatches(host, "ouo.io")) {
      return null;
    }

    return {
      key:
        "ouo:" +
        url.href,

      url:
        url.href
    };
  }

  function findOuo(node) {
    if (
      !(node instanceof Element)
    ) {
      return null;
    }

    const anchor =
      node.closest(
        "a[href]"
      );

    if (!anchor) {
      return null;
    }

    const target =
      normalizeOuo(
        anchor.href
      );

    if (!target) {
      return null;
    }

    return {
      anchor,
      target
    };
  }

  function spinnerSelector(key) {
    return (
      '.hib-v208-spinner[data-hib-chain-key="' +
      CSS.escape(key) +
      '"]'
    );
  }

  function showSpinner(
    anchor,
    target
  ) {
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return;
    }

    const existing =
      anchor.nextElementSibling;

    if (
      existing &&
      existing.classList &&
      existing.classList.contains(
        "hib-v208-spinner"
      ) &&
      existing.dataset.hibChainKey ===
        target.key
    ) {
      return;
    }

    const spinner =
      document.createElement(
        "span"
      );

    spinner.className =
      "hib-v208-spinner";

    spinner.dataset.hibChainKey =
      target.key;

    spinner.title =
      "Host Imagus Bridge is resolving chained image link";

    anchor.insertAdjacentElement(
      "afterend",
      spinner
    );
  }

  function removeSpinner(
    target
  ) {
    for (
      const spinner of
      document.querySelectorAll(
        spinnerSelector(
          target.key
        )
      )
    ) {
      spinner.remove();
    }
  }

  async function resolveOuo(
    anchor,
    target,
    trigger
  ) {
    const existing =
      states.get(
        target.key
      );

    if (
      existing ===
        "resolving" ||
      existing ===
        "resolved"
    ) {
      showSpinner(
        anchor,
        target
      );

      return;
    }

    states.set(
      target.key,
      "resolving"
    );

    showSpinner(
      anchor,
      target
    );

    console.log(
      "[HIB v2.1.5 chain] IMMEDIATE INTERACTION -> OUO:",
      trigger,
      target.url
    );

    let result;

    try {
      result =
        await browser.runtime.sendMessage({
          type:
            "hib-v2-resolve-chain",

          pageUrl:
            target.url
        });
    }
    catch (error) {
      removeSpinner(
        target
      );

      states.delete(
        target.key
      );

      console.warn(
        "[HIB v2.1.5 chain] message failed; original OUO link untouched:",
        String(error)
      );

      return;
    }

    if (
      !result ||
      !result.ok ||
      !result.fullUrl
    ) {
      removeSpinner(
        target
      );

      states.delete(
        target.key
      );

      console.warn(
        "[HIB v2.1.5 chain] resolution failed; original OUO link untouched:",
        result && result.error
          ? result.error
          : "unknown error"
      );

      return;
    }

    /*
     * Find the still-live original OUO anchor. There may be more than one
     * identical URL on the page, but only exact URL matches are rewritten.
     */
    const anchors =
      [];

    for (
      const candidate of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      const normalized =
        normalizeOuo(
          candidate.href
        );

      if (
        normalized &&
        normalized.url ===
          target.url
      ) {
        anchors.push(
          candidate
        );
      }
    }

    let rewritten =
      0;

    for (
      const liveAnchor of
      anchors
    ) {
      liveAnchor.dataset.tihOriginalHref =
        target.url;

      liveAnchor.dataset.tihFullImage =
        result.fullUrl;

      liveAnchor.dataset.hibV2ChainState =
        "resolved";

      liveAnchor.dataset.hibV2ChainReady =
        "1";

      /*
       * Same successful direct-image handoff that fixed XXPICS:
       * only after a verified terminal image exists.
       */
      liveAnchor.href =
        result.fullUrl;

      const fresh =
        liveAnchor.cloneNode(
          true
        );

      fresh.dataset.tihOriginalHref =
        target.url;

      fresh.dataset.tihFullImage =
        result.fullUrl;

      fresh.dataset.hibV2ChainState =
        "resolved";

      fresh.dataset.hibV2ChainReady =
        "1";

      liveAnchor.replaceWith(
        fresh
      );

      rewritten +=
        1;
    }

    removeSpinner(
      target
    );

    states.set(
      target.key,
      "resolved"
    );

    console.log(
      "[HIB v2.1.5 chain] ACTUAL PICTURE READY:",
      {
        originalUrl:
          target.url,

        fullUrl:
          result.fullUrl,

        source:
          result.source,

        chain:
          result.chain,

        pollCount:
          result.pollCount,

        rewrittenAnchors:
          rewritten
      }
    );
  }

  function interact(
    event,
    trigger
  ) {
    const found =
      findOuo(
        event.target
      );

    if (!found) {
      return;
    }

    /*
     * Deliberately no preventDefault / stopPropagation.
     */
    resolveOuo(
      found.anchor,
      found.target,
      trigger
    );
  }

  document.addEventListener(
    "pointerover",
    event => {
      const found =
        findOuo(
          event.target
        );

      if (!found) {
        return;
      }

      const from =
        event.relatedTarget;

      if (
        from instanceof Node &&
        found.anchor.contains(
          from
        )
      ) {
        return;
      }

      interact(
        event,
        "hover"
      );
    },
    true
  );

  document.addEventListener(
    "contextmenu",
    event => {
      interact(
        event,
        "right-click"
      );
    },
    true
  );

  if (false) /* HIB318_QUIET */ console.log(
    "[HIB v2.1.5 chain] OUO hover handler loaded"
  );
})();
/*
 * HIB-V212-IMGPV
 *
 * Hover/right-click driven ImgPV wrapper support.
 *
 * - interaction is never blocked
 * - spinner appears immediately
 * - original wrapper URL stays preserved
 * - resolver discovers real CGI URL
 * - CGI URL is converted to wp.com proxy
 * - proxy is verified before handoff
 * - fresh anchor/image objects are installed after success
 */

(() => {
  if (
    window.__hibV212ImgPvInstalled
  ) {
    return;
  }

  window.__hibV212ImgPvInstalled =
    true;

  const states =
    new Map();

  function normalizeImgPv(
    value
  ) {
    let url;

    try {
      url =
        new URL(
          value,
          location.href
        );
    }
    catch (error) {
      return null;
    }

    const host =
      url.hostname
        .toLowerCase()
        .replace(/^www\./, "");

    if (
      !hib277HostMatches(host, "imgpv.com")
    ) {
      return null;
    }

    if (
      !/\.html(?:$|[?#])/i.test(
        url.pathname +
        url.search +
        url.hash
      )
    ) {
      return null;
    }

    return {
      key:
        "imgpv:" +
        url.href,

      url:
        url.href
    };
  }

  function findImgPv(
    node
  ) {
    if (
      !(node instanceof Element)
    ) {
      return null;
    }

    const anchor =
      node.closest(
        "a[href]"
      );

    if (!anchor) {
      return null;
    }

    const target =
      normalizeImgPv(
        anchor.href
      );

    if (!target) {
      return null;
    }

    return {
      anchor,
      target
    };
  }

  function getWpHost(
    anchor
  ) {
    const img =
      anchor
        ? anchor.querySelector(
            "img"
          )
        : null;

    if (img) {
      const src =
        img.currentSrc ||
        img.src ||
        "";

      try {
        const host =
          new URL(
            src,
            location.href
          ).hostname;

        if (
          /^i\d+\.wp\.com$/i.test(
            host
          )
        ) {
          return host;
        }
      }
      catch (error) {}
    }

    return "i1.wp.com";
  }

  function makeWpProxy(
    cgiUrl,
    anchor
  ) {
    let source;

    try {
      source =
        new URL(
          cgiUrl
        );
    }
    catch (error) {
      return null;
    }

    if (
      !/(^|\.)imgpv\.com$/i.test(
        source.hostname
      ) ||
      !(
        /^\/cgi-bin\/dl\.cgi\//i.test(source.pathname) ||
        /* IMGPV 2026-11: sN.imgpv.com/i/NNNNN/<id>.jpg (never a _t thumbnail) */
        (/^\/i\/\d+\/[^\/]+\.(?:jpe?g|png|gif|webp|avif)$/i.test(source.pathname) && !/_t\.[a-z0-9]+$/i.test(source.pathname))
      )
    ) {
      return null;
    }

    const wpHost =
      getWpHost(
        anchor
      );

    let proxyText =
      "https://" +
      wpHost +
      "/" +
      source.hostname +
      source.pathname;

    if (source.search) {
      proxyText +=
        source.search;
    }

    let proxy;

    try {
      proxy =
        new URL(
          proxyText
        );

      proxy.searchParams.set(
        "ssl",
        "1"
      );
    }
    catch (error) {
      return null;
    }

    return proxy.href;
  }

  function hibV223IsDirectMediaUrl(
    url
  ) {
    return /\.(?:mp4|webm|m4v|mov|m3u8|mpd|mp3|ogg|wav|m4a)(?:[?#]|$)/i.test(
      String(url || "")
    );
  }

  function hibV223VerifyMedia(
    url,
    timeoutMs
  ) {
    return new Promise(resolve => {
      const isAudio =
        /\.(?:mp3|ogg|wav|m4a)(?:[?#]|$)/i.test(
          String(url || "")
        );

      const media =
        document.createElement(
          isAudio
            ? "audio"
            : "video"
        );

      let finished =
        false;

      const done =
        result => {
          if (finished) {
            return;
          }

          finished =
            true;

          clearTimeout(
            timer
          );

          try {
            media.pause();
          }
          catch (error) {}

          media.removeAttribute(
            "src"
          );

          try {
            media.load();
          }
          catch (error) {}

          resolve(
            result
          );
        };

      media.preload =
        "metadata";

      media.muted =
        true;

      media.onloadedmetadata =
        () => {
          done({
            ok:
              true,

            kind:
              isAudio
                ? "audio"
                : "video",

            duration:
              Number.isFinite(
                media.duration
              )
                ? media.duration
                : null,

            width:
              Number(
                media.videoWidth || 0
              ),

            height:
              Number(
                media.videoHeight || 0
              )
          });
        };

      media.onerror =
        () => {
          done({
            ok:
              false,

            kind:
              isAudio
                ? "audio"
                : "video",

            error:
              "media-load-error"
          });
        };

      const timer =
        setTimeout(
          () => {
            done({
              ok:
                false,

              kind:
                isAudio
                  ? "audio"
                  : "video",

              error:
                "media-timeout"
            });
          },
          timeoutMs
        );

      media.src =
        url;
    });
  }
  function verifyImage(
    url,
    timeoutMs
  ) {
    return new Promise(
      resolve => {
        const image =
          new Image();

        let finished =
          false;

        const finish =
          result => {
            if (finished) {
              return;
            }

            finished =
              true;

            clearTimeout(
              timer
            );

            image.onload =
              null;

            image.onerror =
              null;

            resolve(
              result
            );
          };

        const timer =
          setTimeout(
            () => {
              finish({
                ok:
                  false,

                reason:
                  "timeout"
              });
            },
            timeoutMs
          );

        image.onload =
          () => {
            const width =
              image.naturalWidth ||
              0;

            const height =
              image.naturalHeight ||
              0;

            finish({
              ok:
                width > 0 &&
                height > 0,

              width,

              height
            });
          };

        image.onerror =
          () => {
            finish({
              ok:
                false,

              reason:
                "load-error"
            });
          };

        image.src =
          url;
      }
    );
  }

  function spinnerSelector(
    key
  ) {
    return (
      '.hib-v208-spinner[data-hib-imgpv-key="' +
      CSS.escape(key) +
      '"]'
    );
  }

  function showSpinner(
    anchor,
    target
  ) {
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return;
    }

    const next =
      anchor.nextElementSibling;

    if (
      next &&
      next.classList &&
      next.classList.contains(
        "hib-v208-spinner"
      ) &&
      next.dataset.hibImgpvKey ===
        target.key
    ) {
      return;
    }

    const spinner =
      document.createElement(
        "span"
      );

    spinner.className =
      "hib-v208-spinner";

    spinner.dataset.hibImgpvKey =
      target.key;

    spinner.title =
      "Host Imagus Bridge is resolving ImgPV";

    anchor.insertAdjacentElement(
      "afterend",
      spinner
    );
  }

  function removeSpinner(
    target
  ) {
    for (
      const spinner of
      document.querySelectorAll(
        spinnerSelector(
          target.key
        )
      )
    ) {
      spinner.remove();
    }
  }

  async function resolveImgPv(
    anchor,
    target,
    trigger
  ) {
    const existing =
      states.get(
        target.key
      );

    if (
      existing ===
        "resolving" ||
      existing ===
        "resolved"
    ) {
      showSpinner(
        anchor,
        target
      );

      return;
    }

    states.set(
      target.key,
      "resolving"
    );

    showSpinner(
      anchor,
      target
    );

    console.log(
      "[HIB v2.1.5 ImgPV] IMMEDIATE INTERACTION:",
      trigger,
      target.url
    );

    let result;

    try {
      const cached = await browser.runtime.sendMessage({
        type: "hib292-media-get",
        key: target.key
      }).catch(() => null);

      const cachedUrl =
        cached && cached.pageUrl === target.url &&
        Array.isArray(cached.galleryUrls) &&
        cached.galleryUrls.length === 1 &&
        cached.galleryUrls[0] === cached.fullUrl &&
        typeof cached.fullUrl === "string" &&
        /^https:\/\//i.test(cached.fullUrl)
          ? cached.fullUrl : null;

      if (cachedUrl) {
        result = {
          ok: true,
          pageUrl: target.url,
          fullUrl: cachedUrl,
          layoutFallback: cached.layoutFallback === true,
          source: "hib-cache-storage"
        };
        console.info("[HIB ImgPV cache] HIT", target.url);
      } else {
        result = await browser.runtime.sendMessage({
          type: "hib-v2-resolve-imgpv",
          pageUrl: target.url
        });
      }
    }
    catch (error) {
      states.delete(
        target.key
      );

      removeSpinner(
        target
      );

      console.warn(
        "[HIB v2.1.5 ImgPV] resolver message failed:",
        String(error)
      );

      return;
    }

    if (
      !result ||
      !result.ok ||
      !result.fullUrl
    ) {
      states.delete(
        target.key
      );

      removeSpinner(
        target
      );

      console.warn(
        "[HIB v2.1.5 ImgPV] resolver failed; original link untouched:",
        result && result.error
          ? result.error
          : "unknown error"
      );

      return;
    }

    let proxyUrl =
      makeWpProxy(
        result.fullUrl,
        anchor
      );

    /* a result found by the shared picture finder (the site's pages changed): use the picture address itself */
    if (!proxyUrl && result.layoutFallback && /^https:\/\//i.test(String(result.fullUrl))) {
      proxyUrl = result.fullUrl;
    }

    if (!proxyUrl) {
      states.delete(
        target.key
      );

      removeSpinner(
        target
      );

      console.warn(
        "[HIB v2.1.5 ImgPV] invalid CGI result:",
        result.fullUrl
      );

      return;
    }

    console.log(
      "[HIB v2.1.5 ImgPV] VERIFYING:",
      proxyUrl
    );

    const verification =
      await verifyImage(
        proxyUrl,
        12000
      );

    if (
      !verification ||
      !verification.ok
    ) {
      states.delete(
        target.key
      );

      removeSpinner(
        target
      );

      console.warn(
        "[HIB v2.1.5 ImgPV] proxy verification failed:",
        proxyUrl,
        verification
      );

      return;
    }

    console.log(
      "[HIB v2.1.5 ImgPV] VERIFIED:",
      verification.width +
      "x" +
      verification.height
    );

    if (result.source !== "hib-cache-storage") {
      void browser.runtime.sendMessage({
        type: "hib292-media-put",
        key: target.key,
        value: {
          pageUrl: target.url,
          fullUrl: result.fullUrl,
          layoutFallback: result.layoutFallback === true,
          galleryUrls: [result.fullUrl]
        }
      }).catch(error => {
        console.warn("[HIB ImgPV cache] Write failed:", String(error));
      });
    }

    const anchors =
      [];

    for (
      const candidate of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      const normalized =
        normalizeImgPv(
          candidate.href
        );

      if (
        normalized &&
        normalized.url ===
          target.url
      ) {
        anchors.push(
          candidate
        );
      }
    }

    let replaced =
      0;

    for (
      const oldAnchor of
      anchors
    ) {
      oldAnchor.dataset.tihOriginalHref =
        target.url;

      oldAnchor.dataset.tihFullImage =
        proxyUrl;

      oldAnchor.dataset.hibV2ImgPvState =
        "resolved";

      oldAnchor.dataset.hibV2ImgPvReady =
        "1";

      oldAnchor.href =
        proxyUrl;

      const oldImg =
        oldAnchor.querySelector(
          "img"
        );

      const freshAnchor =
        oldAnchor.cloneNode(
          true
        );

      freshAnchor.href =
        proxyUrl;

      freshAnchor.dataset.tihOriginalHref =
        target.url;

      freshAnchor.dataset.tihFullImage =
        proxyUrl;

      freshAnchor.dataset.hibV2ImgPvState =
        "resolved";

      freshAnchor.dataset.hibV2ImgPvReady =
        "1";

      if (oldImg) {
        const freshImg =
          oldImg.cloneNode(
            true
          );

        freshImg.dataset.tihFullImage =
          proxyUrl;

        /*
         * Replace the cloned image too so Imagus sees a completely fresh
         * image/anchor pair, matching the previously proven ImgPV behavior.
         */
        const clonedImg =
          freshAnchor.querySelector(
            "img"
          );

        if (clonedImg) {
          clonedImg.replaceWith(
            freshImg
          );
        }
      }

      oldAnchor.replaceWith(
        freshAnchor
      );

      replaced +=
        1;
    }

    states.set(
      target.key,
      "resolved"
    );

    removeSpinner(
      target
    );

    console.log(
      "[HIB v2.1.5 ImgPV] ACTUAL PICTURE READY:",
      {
        originalUrl:
          target.url,

        cgiUrl:
          result.fullUrl,

        proxyUrl,

        width:
          verification.width,

        height:
          verification.height,

        replacedAnchors:
          replaced
      }
    );
  }

  function interact(
    event,
    trigger
  ) {
    const found =
      findImgPv(
        event.target
      );

    if (!found) {
      return;
    }

    /*
     * No preventDefault.
     * No stopPropagation.
     */
    resolveImgPv(
      found.anchor,
      found.target,
      trigger
    );
  }

  document.addEventListener(
    "pointerover",
    event => {
      const found =
        findImgPv(
          event.target
        );

      if (!found) {
        return;
      }

      const from =
        event.relatedTarget;

      if (
        from instanceof Node &&
        found.anchor.contains(
          from
        )
      ) {
        return;
      }

      interact(
        event,
        "hover"
      );
    },
    true
  );

  document.addEventListener(
    "contextmenu",
    event => {
      interact(
        event,
        "right-click"
      );
    },
    true
  );

  if (false) /* HIB318_QUIET */ console.log(
    "[HIB v2.1.5 ImgPV] isolated handler loaded"
  );
})();
/*
 * HIB-V213-GENERIC-FALLBACK
 *
 * Generic wrapper fallback.
 *
 * Specialized handlers remain first choice.
 *
 * Unknown wrapper-looking links:
 *   resolve immediately on real user interaction.
 *
 * Known single-image handlers:
 *   XXPICS / ImgPV / OUO receive this fallback only if their original
 *   anchor is still present and unresolved after 8 seconds.
 *
 * DLsite is deliberately excluded because its gallery semantics require
 * the specialized DLsite resolver.
 */

(() => {
  /*
   * HIB-V215-SUKEBEI-PAGE-GATE
   *
   * Generic wrapper discovery is allowed ONLY on an individual
   * Sukebei torrent detail page:
   *
   *   /view/<numeric torrent id>
   *
   * Listing/category/search/index pages are excluded completely.
   */
  /*
   * HIB-V216-ENABLED-SITE-PAGE-GATE
   *
   * content.js is injected only on source sites explicitly enabled by
   * the user through the HIB toolbar popup.
   *
   * Sukebei keeps its additional /view/<id> restriction because its
   * listing/search pages contain many internal torrent links.
   *
   * Other explicitly enabled sites may use the generic resolver normally.
   */
  const hibV216GenericPageAllowed =
    location.hostname !== "sukebei.nyaa.si" ||
    /^\/view\/\d+\/?$/.test(
      location.pathname
    );

  if (
    !hibV216GenericPageAllowed
  ) {
    console.log(
      "[HIB v2.1.5 generic] disabled on Sukebei non-detail page:",
      location.pathname +
        location.search
    );

    return;
  }

  if (
    window.__hibV213GenericInstalled
  ) {
    return;
  }

  window.__hibV213GenericInstalled =
    true;

  const states =
    new Map();

  const scheduled =
    new WeakSet();

  function normalizeHttp(
    value
  ) {
    value = globalThis.__hibUnwrapLink(value);
    try {
      const url =
        new URL(
          value,
          location.href
        );

      if (
        url.protocol !== "https:" &&
        url.protocol !== "http:"
      ) {
        return null;
      }

      return url.href;
    }
    catch (error) {
      return null;
    }
  }

  function hostOf(
    value
  ) {
    try {
      return new URL(
        value,
        location.href
      )
        .hostname
        .toLowerCase()
        .replace(/^www\./, "");
    }
    catch (error) {
      return "";
    }
  }

  function directImage(
    value
  ) {
    try {
      const url =
        new URL(
          value,
          location.href
        );

      return /\.(?:jpe?g|png|gif|webp|avif|bmp)(?:$|[?#])/i.test(
        url.pathname +
        url.search +
        url.hash
      );
    }
    catch (error) {
      return false;
    }
  }

  function knownKind(
    value
  ) {
    const host =
      hostOf(
        value
      );

    if (
      hib277HostMatches(host, "dlsite.com")
    ) {
      return "dlsite";
    }

    if (
      hib277HostMatches(host, "xxpics.org")
    ) {
      return "xxpics";
    }

    if (
      hib277HostMatches(host, "ouo.io")
    ) {
      return "ouo";
    }

    if (
      hib277HostMatches(host, "imgpv.com")
    ) {
      return "imgpv";
    }

    return null;
  }

  /*
   * HIB-V3021-GENERIC-TEXT-LINK
   *
   * Text-only external links with an opaque address (a bare "host/aB3dE5fG7hJ9"
   * with no picture, no file name and no image-looking folder) were never
   * eligible for generic resolution, so image hosts that are linked as plain
   * text could not be previewed.
   *
   * This is NOT a host list. An anchor becomes a CANDIDATE only when all of the
   * following hold:
   *   - it is an external http(s) link (same-site links are rejected earlier),
   *   - it is not a site's front page, not inside navigation, not a direct file
   *     (archives, documents, torrents, audio...), and no folder name in its
   *     path says "directory / download / list / account..." (download
   *     directories, listings and account pages are not picture wrappers),
   *   - the last part of its path is an opaque identifier (8-24 plain letters
   *     and digits with at least one digit, optionally ending in .html/.php;
   *     words, dated slugs with dashes and CamelCase page names do not count),
   *   - its visible text is short or is the address itself.
   *
   * Being a candidate only lets the link reach the normal Imagus-first path.
   * Nothing is rewritten and no popup is shown unless the background resolver
   * finds a picture or video that the browser then verifies.
   *
   * Bounded discovery: an address whose resolver run found no usable media is
   * not tried again for 30 minutes, and an origin that gave 3 such answers in a
   * row is left alone until the page is reloaded.
   */
  const hibV3021FileExt =
    /\.(?:zip|rar|7z|tar|gz|tgz|bz2|xz|iso|exe|msi|apk|dmg|pdf|epub|mobi|cbz|cbr|torrent|txt|srt|ass|ssa|vtt|docx?|xlsx?|csv|json|xml|mp3|flac|wav|ogg|m4a)$/i;

  const hibV3021ListingWord =
    /^(?:dir|dirs|directory|directories|folder|folders|download|downloads|dl|archive|archives|zip|torrent|torrents|magnet|list|lists|collection|collections|file|files|users?|profiles?|login|logout|register|signup|account|search|tags?|categor(?:y|ies)|forum|forums|threads?|topics?|watch|embed|redirect|out|go|away|link|links)$/i;

  const hibV3021NoMedia =
    new Map();

  const hibV3021OriginMisses =
    new Map();

  const hibV3021NoMediaTtlMs =
    30 * 60 * 1000;

  const hibV3021OriginMissLimit =
    3;

  function hibV3021TextWrapperCandidate(
    anchor
  ) {
    let url;

    try {
      url =
        new URL(
          anchor.href,
          location.href
        );
    }
    catch (error) {
      return false;
    }

    if (
      url.protocol !== "https:" &&
      url.protocol !== "http:"
    ) {
      return false;
    }

    if (
      url.username ||
      url.password
    ) {
      return false;
    }

    const path =
      url.pathname || "/";

    if (
      path === "/" &&
      !url.search
    ) {
      return false;
    }

    if (
      hibV3021FileExt.test(
        path
      )
    ) {
      return false;
    }

    const segments =
      path
        .split("/")
        .filter(Boolean);

    if (
      !segments.length ||
      segments.length > 3 ||
      segments.some(
        segment =>
          hibV3021ListingWord.test(
            segment
          )
      )
    ) {
      return false;
    }

    const token =
      segments[
        segments.length - 1
      ].replace(
        /\.(?:html?|php)$/i,
        ""
      );

    if (
      !/^[A-Za-z0-9]{8,24}$/.test(
        token
      ) ||
      !/\d/.test(
        token
      )
    ) {
      return false;
    }

    const text =
      (
        anchor.textContent ||
        ""
      ).trim();

    if (
      text.length > 80
    ) {
      return false;
    }

    if (
      anchor.closest &&
      anchor.closest(
        'nav,header,footer,[role="navigation"],[role="menu"],[role="menubar"],.menu,.navbar,.nav,.breadcrumb'
      )
    ) {
      return false;
    }

    return true;
  }

  function hibV3021MayProbe(
    url
  ) {
    let origin;

    try {
      origin =
        new URL(
          url
        ).origin;
    }
    catch (error) {
      return false;
    }

    const when =
      hibV3021NoMedia.get(
        url
      );

    if (
      when &&
      Date.now() - when <
        hibV3021NoMediaTtlMs
    ) {
      return false;
    }

    if (
      (
        hibV3021OriginMisses.get(
          origin
        ) || 0
      ) >=
        hibV3021OriginMissLimit
    ) {
      return false;
    }

    return true;
  }

  function hibV3021NoteMiss(
    url
  ) {
    hibV3021NoMedia.set(
      url,
      Date.now()
    );

    try {
      const origin =
        new URL(
          url
        ).origin;

      hibV3021OriginMisses.set(
        origin,
        (
          hibV3021OriginMisses.get(
            origin
          ) || 0
        ) + 1
      );
    }
    catch (error) {}
  }

  function hibV3021NoteHit(
    url
  ) {
    hibV3021NoMedia.delete(
      url
    );

    try {
      hibV3021OriginMisses.delete(
        new URL(
          url
        ).origin
      );
    }
    catch (error) {}
  }

  function wrapperLooking(
    anchor
  ) {
    if (
      !anchor ||
      !anchor.href
    ) {
      return false;
    }

    /*
     * HIB-V215-SUKEBEI-INTERNAL-LINK-GUARD
     *
     * A Sukebei torrent/title/detail link is navigation, never an
     * external image wrapper. Reject every same-site anchor before
     * generic wrapper heuristics inspect words such as "/view/".
     */
    if (
      hostOf(
        anchor.href
      ) ===
        location.hostname.toLowerCase()
    ) {
      return false;
    }

    if (
      directImage(
        anchor.href
      )
    ) {
      return false;
    }

    if (
      anchor.querySelector(
        "img"
      )
    ) {
      return true;
    }

    const href =
      anchor.href;

    return (
      /\.(?:jpe?g|png|gif|webp|avif|bmp)\.(?:html?|php)(?:$|[?#])/i.test(
        href
      ) ||
      /\/(?:image|images|img|photo|picture|pic|view|full|original|gallery|cover|p)\//i.test(
        href
      ) ||
      hibV3021TextWrapperCandidate(
        anchor
      )
    );
  }

  function findAnchor(
    node
  ) {
    if (
      !(node instanceof Element)
    ) {
      return null;
    }

    return node.closest(
      "a[href]"
    );
  }

  function spinnerSelector(
    key
  ) {
    return (
      '.hib-v208-spinner[data-hib-generic-key="' +
      CSS.escape(key) +
      '"]'
    );
  }

  function showSpinner(
    anchor,
    key
  ) {
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return;
    }

    /*
     * Reuse an existing specialized spinner if one is already present.
     */
    const next =
      anchor.nextElementSibling;

    if (
      next &&
      next.classList &&
      next.classList.contains(
        "hib-v208-spinner"
      )
    ) {
      return;
    }

    const spinner =
      document.createElement(
        "span"
      );

    spinner.className =
      "hib-v208-spinner";

    spinner.dataset.hibGenericKey =
      key;

    spinner.title =
      "Host Imagus Bridge generic image resolver";

    anchor.insertAdjacentElement(
      "afterend",
      spinner
    );
  }

  function removeSpinner(
    key
  ) {
    for (
      const spinner of
      document.querySelectorAll(
        spinnerSelector(
          key
        )
      )
    ) {
      spinner.remove();
    }
  }

  /*
   * HIB-V221-RESOLVED-SPINNER-SWEEP
   *
   * A specialized resolver and the generic fallback can both have observed
   * the same wrapper before one of them succeeds. The successful generic
   * handoff therefore clears not only its key-specific spinner, but any HIB
   * spinner immediately associated with the newly resolved anchor.
   */
  function hibV221SweepResolvedSpinners(
    originalUrl,
    fullUrl
  ) {
    const wanted =
      new Set(
        [
          String(
            originalUrl || ""
          ),

          String(
            fullUrl || ""
          )
        ].filter(Boolean)
      );

    if (!wanted.size) {
      return;
    }

    for (
      const spinner of
      document.querySelectorAll(
        ".hib-v208-spinner"
      )
    ) {
      const previous =
        spinner.previousElementSibling;

      if (
        !previous ||
        previous.tagName !==
          "A"
      ) {
        continue;
      }

      const original =
        previous.dataset
          ? previous.dataset.tihOriginalHref || ""
          : "";

      const full =
        previous.dataset
          ? previous.dataset.tihFullImage || ""
          : "";

      const href =
        previous.href || "";

      if (
        wanted.has(
          original
        ) ||
        wanted.has(
          full
        ) ||
        wanted.has(
          href
        )
      ) {
        spinner.remove();
      }
    }
  }
  /*
   * HIB-V228-RESOLVE-STATE-LOCK
   *
   * Generic interaction states:
   *
   * resolving:
   *   spinner is active and this exact anchor is temporarily locked.
   *
   * resolved:
   *   spinner remains in place but is frozen as the ready indicator.
   *
   * Resolver completion only re-arms Imagus when this exact tile is
   * still physically hovered.
   */
  function hibV228SpinnerForAnchor(
    anchor
  ) {
    if (
      !anchor
    ) {
      return null;
    }

    const next =
      anchor.nextElementSibling;

    if (
      next &&
      next.classList &&
      next.classList.contains(
        "hib-v208-spinner"
      )
    ) {
      return next;
    }

    return null;
  }

  function hibV228IsResolvingAnchor(
    anchor
  ) {
    if (
      !anchor ||
      !anchor.dataset ||
      anchor.dataset.hibV2GenericState !==
        "resolving"
    ) {
      return false;
    }

    /*
     * HIB-V237-SANKAKU-CLEAN-VISUALS
     *
     * Sankaku resolution is intentionally invisible, so its interaction lock
     * must be driven by state rather than by the existence of a HIB spinner.
     */
    const originalUrl =
      anchor.dataset.tihOriginalHref ||
      anchor.href ||
      "";

    if (
      hibV233IsSankakuPostUrl(
        originalUrl
      )
    ) {
      return true;
    }

    const spinner =
      hibV228SpinnerForAnchor(
        anchor
      );

    return Boolean(
      spinner &&
      spinner.dataset.hibV228State !==
        "ready"
    );
  }

  function hibV228MarkAnchorResolving(
    anchor,
    originalUrl
  ) {
    if (
      !anchor
    ) {
      return;
    }

    anchor.dataset.hibV2GenericState =
      "resolving";

    anchor.dataset.hibV2GenericReady =
      "0";

    anchor.dataset.tihOriginalHref =
      originalUrl;

    const spinner =
      hibV228SpinnerForAnchor(
        anchor
      );

    if (
      spinner
    ) {
      spinner.dataset.hibV228State =
        "resolving";
    }
  }

  /*
   * HIB-V231-DASHED-READY
   *
   * Visual state contract:
   *
   *   spinner       = HIB is actively resolving
   *   no spinner    = HIB is no longer working
   *   dashed image  = HIB resolution succeeded and this tile is ready
   *
   * The dashed marker is CSS-driven from data-hib-v2-generic-ready="1".
   * Sankaku SPA replacement code already reapplies that ready attribute,
   * so the visual marker survives replacement without keeping a fake
   * spinner in the DOM.
   */
  function hibV231EnsureReadyStyle() {
    /*
     * HIB-V237-SANKAKU-CLEAN-VISUALS
     *
     * Sankaku's SPA can reapply data-hib-v2-generic-ready after resolution.
     * Do not install the dashed-ready stylesheet on Sankaku at all. This
     * guarantees that those later SPA writes cannot move/outline the tile.
     */
    if (
      /(^|\.)sankakucomplex\.com$/i.test(
        location.hostname
      )
    ) {
      return;
    }

    if (
      document.getElementById(
        "hib-v231-ready-style"
      )
    ) {
      return;
    }

    const style =
      document.createElement(
        "style"
      );

    style.id =
      "hib-v231-ready-style";

    style.textContent = `
      /* HIB 3.1.247: DLsite product links are right-clickable before
         resolution (any product-id prefix, not just RJ - HIB372).
         Mark hover immediately; do not depend on cache or spinner state. */
      a[href*="dlsite.com"][href*="/product_id/" i]:hover {
        outline: 2px dashed #ff7878 !important;
        outline-offset: 2px !important;
      }

      /* HIB 3.1.248: Sukebei preview images link to Turboimg,
         separately from the DLsite RJ product link.
         Indicate right-click support on hover, even before resolution. */
      a[href*=".turboimg.net/"]:hover img,
      a[href^="https://turboimg.net/"]:hover img,
      a[href^="http://turboimg.net/"]:hover img,
      a[data-hib-v257-imagetwist-ready="1"] img,
      a[data-hib-v258-direct-ready="1"]:hover img {
        outline: 2px dashed #ff7878 !important;
        outline-offset: 2px !important;
      }

      /* Verified text links across image hosts share the same ready cue. */
      a[data-hib-v258-direct-ready="1"]:not(:has(img)):hover,
      a[data-hib-v257-imagetwist-ready="1"]:not(:has(img)) {
        /* HIB 3.1.270: Successful cached scans must remain visibly ready
         * even after the mouse leaves the link. */
        outline: 2px dashed #ff7878 !important;
        outline-offset: 2px !important;
      }

      a[data-hib-v2-generic-ready="1"] img,
      a[data-hib-v2-ready="1"] img {
        outline: 2px dashed #ff7878 !important;
        outline-offset: 2px !important;
      }

      a[data-hib-v2-generic-ready="1"]:not(:has(img)),
      a[data-hib-v2-ready="1"]:not(:has(img)) {
        outline: 2px dashed #ff7878 !important;
        outline-offset: 2px !important;
      }
    `;

    (
      document.head ||
      document.documentElement
    ).appendChild(
      style
    );
  }

  hibV231EnsureReadyStyle();

  function hibV228MarkReady(
  originalUrl,
  fullUrl
) {
  /*
   * HIB-V236-SANKAKU-NO-DASH
   *
   * Sankaku now relies entirely on Imagus loader-state feedback and the
   * resolved-link handoff. Do not apply the v2.1.3 dashed-ready decoration
   * on Sankaku because it causes unnecessary layout movement.
   *
   * The resolved-state metadata and unlock behavior remain intact.
   * Other sites retain the existing dashed-ready behavior.
   */

  let readyCount =
    0;

  let removedSpinners =
    0;

  for (
    const live of
    document.querySelectorAll(
      'a[href]'
    )
  ) {
    const liveOriginal =
      live.dataset.hibV2OriginalHref ||
      live.href ||
      "";

    if (
      liveOriginal !==
        originalUrl &&
      live.href !==
        originalUrl
    ) {
      continue;
    }

    live.dataset.hibV2GenericState =
      "resolved";

    live.dataset.hibV2Ready =
      "1";

    /*
     * Keep the original v2.1.3 ready metadata, but suppress the visual dash
     * on Sankaku only.
     */
    if (
      !hibV233IsSankakuPostUrl(
        originalUrl
      )
    ) {
      live.dataset.hibV2GenericReady =
        "1";
    }
    else {
      delete live.dataset.hibV2GenericReady;
    }

    if (
      fullUrl
    ) {
      live.href =
        fullUrl;
    }

    readyCount++;

    const key =
      "generic:" +
      originalUrl;

    for (
      const spinner of
      document.querySelectorAll(
        '.hib-v208-spinner[data-hib-generic-key="' +
        CSS.escape(key) +
        '"]'
      )
    ) {
      spinner.remove();

      removedSpinners++;
    }
  }

  console.log(
    hibV233IsSankakuPostUrl(
      originalUrl
    )
      ? "[HIB v2.1.5 generic] RESOLVED - NO DASH / READY:"
      : "[HIB v2.1.5 generic] RESOLVED - SPINNER REMOVED / DASHED READY:",
    {
      originalUrl,
      fullUrl,
      readyCount,
      removedSpinners
    }
  );
}
  function hibV228BlockWhileResolving(
    event
  ) {
    let node =
      event.target;

    if (
      node &&
      node.nodeType !==
        1
    ) {
      node =
        node.parentElement;
    }

    if (
      !node ||
      !node.closest
    ) {
      return;
    }

    const anchor =
      node.closest(
        "a[href]"
      );

    if (
      !hibV228IsResolvingAnchor(
        anchor
      )
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    console.log(
      "[HIB v2.1.5 generic] BLOCKED WHILE RESOLVING:",
      event.type,
      anchor.dataset.tihOriginalHref ||
        anchor.href
    );
  }

  for (
    const eventName of
    [
      "click",
      "auxclick",
      "contextmenu"
    ]
  ) {
    document.addEventListener(
      eventName,
      hibV228BlockWhileResolving,
      true
    );
  }

  /*
   * HIB-V243-LEFT-MIDDLE-NATIVE
   *
   * Preserve the known-working v2.1.3 Sankaku resolver exactly as-is.
   *
   * After HIB has resolved a tile, href may point to the resolved media URL
   * because that is required by the working Imagus/right-click handoff.
   *
   * Interaction contract:
   *
   *   left button   -> original Sankaku post URL
   *   middle button -> original Sankaku post URL
   *   right button  -> untouched v2.1.3 HIB/media behavior
   *
   * No HIB resolver code is invoked here.
   * No right-click/contextmenu event is handled here.
   * No event is cancelled or stopped.
   */
  function hibV243UseOriginalForLeftMiddle(
    event
  ) {
    const isLeft =
      event.type ===
        "click" &&
      event.button ===
        0;

    const isMiddle =
      event.type ===
        "auxclick" &&
      event.button ===
        1;

    if (
      !isLeft &&
      !isMiddle
    ) {
      return;
    }

    let node =
      event.target;

    if (
      node &&
      node.nodeType !==
        1
    ) {
      node =
        node.parentElement;
    }

    if (
      !node ||
      !node.closest
    ) {
      return;
    }

    const anchor =
      node.closest(
        "a[href]"
      );

    if (
      !anchor ||
      !anchor.dataset ||
      anchor.dataset.hibV2GenericState !==
        "resolved"
    ) {
      return;
    }

    const originalUrl =
      anchor.dataset.tihOriginalHref ||
      "";

    const mediaUrl =
      anchor.dataset.tihFullImage ||
      "";

    if (
      !originalUrl ||
      !mediaUrl ||
      !hibV233IsSankakuPostUrl(
        originalUrl
      )
    ) {
      return;
    }

    /*
     * Change only the link destination for the browser's normal navigation.
     * Do NOT preventDefault or synthesize navigation.
     */
    anchor.href =
      originalUrl;

    console.log(
      isLeft
        ? "[HIB v2.1.5] LEFT -> original Sankaku post:"
        : "[HIB v2.1.5] MIDDLE -> original Sankaku post:",
      originalUrl
    );

    /*
     * If the listing remains alive, restore the verified media href after
     * the browser has consumed the native click.
     */
    setTimeout(
      () => {
        if (
          anchor.isConnected &&
          anchor.dataset &&
          anchor.dataset.hibV2GenericState ===
            "resolved" &&
          anchor.dataset.tihOriginalHref ===
            originalUrl &&
          anchor.dataset.tihFullImage ===
            mediaUrl
        ) {
          anchor.href =
            mediaUrl;
        }
      },
      0
    );
  }

  document.addEventListener(
    "click",
    hibV243UseOriginalForLeftMiddle,
    true
  );

  document.addEventListener(
    "auxclick",
    hibV243UseOriginalForLeftMiddle,
    true
  );
  /*
   * HIB-V227-CLEAN-MEDIA-HANDOFF
   *
   * Sankaku currentSrc commonly includes #t=0.1. That fragment is useful
   * inside the source page but Imagus/VideoJS currently mangles it into the
   * signed query string and appends "mp4", producing a 403 URL.
   *
   * Preserve the signed query exactly and remove only the fragment before
   * handing verified direct media to Imagus.
   */
  function hibV227CleanMediaUrl(
    url
  ) {
    try {
      const parsed =
        new URL(
          String(
            url || ""
          )
        );

      parsed.hash =
        "";

      return parsed.href;
    }
    catch (error) {
      return String(
        url || ""
      ).replace(
        /#.*$/,
        ""
      );
    }
  }
  /*
   * HIB-V226-GENERIC-MEDIA-SCOPE
   *
   * v2.1.3 originally placed its media verification helpers inside a
   * different isolated handler IIFE. The generic fallback therefore
   * raised ReferenceError at runtime even though node --check passed.
   *
   * Keep these helpers inside the generic handler scope that actually
   * consumes the background resolver result.
   */
  function hibV226IsDirectMediaUrl(
    url
  ) {
    return /\.(?:mp4|webm|m4v|mov|m3u8|mpd|mp3|ogg|wav|m4a)(?:[?#]|$)/i.test(
      String(
        url || ""
      )
    );
  }

  function hibV226VerifyMedia(
    url,
    timeoutMs
  ) {
    return new Promise(resolve => {
      const text =
        String(
          url || ""
        );

      const isAudio =
        /\.(?:mp3|ogg|wav|m4a)(?:[?#]|$)/i.test(
          text
        );

      const media =
        document.createElement(
          isAudio
            ? "audio"
            : "video"
        );

      let finished =
        false;

      let timer =
        null;

      const cleanup =
        () => {
          if (timer) {
            clearTimeout(
              timer
            );

            timer =
              null;
          }

          media.onloadedmetadata =
            null;

          media.onerror =
            null;

          media.onabort =
            null;
        };

      const done =
        result => {
          if (
            finished
          ) {
            return;
          }

          finished =
            true;

          cleanup();

          resolve(
            result
          );
        };

      media.preload =
        "metadata";

      media.muted =
        true;

      media.onloadedmetadata =
        () => {
          done({
            ok:
              true,

            width:
              isAudio
                ? 0
                : Number(
                    media.videoWidth || 0
                  ),

            height:
              isAudio
                ? 0
                : Number(
                    media.videoHeight || 0
                  ),

            duration:
              Number.isFinite(
                media.duration
              )
                ? media.duration
                : 0,

            kind:
              isAudio
                ? "audio"
                : "video"
          });
        };

      media.onerror =
        () => {
          done({
            ok:
              false,

            error:
              "media metadata load failed"
          });
        };

      media.onabort =
        () => {
          done({
            ok:
              false,

            error:
              "media metadata load aborted"
          });
        };

      timer =
        setTimeout(
          () => {
            done({
              ok:
                false,

              error:
                "media metadata verification timed out"
            });
          },
          Number(
            timeoutMs || 12000
          )
        );

      try {
        media.src =
          url;

        media.load();
      }
      catch (error) {
        done({
          ok:
            false,

          error:
            String(
              error
            )
        });
      }
    });
  }
  /*
   * HIB-V222-NATIVE-FIRST-GATE
   *
   * Generic HIB resolution is FALLBACK ONLY.
   *
   * On an unknown wrapper, first give Imagus Reborn a short opportunity
   * to handle the original link normally.
   *
   * During this grace period HIB:
   *   - creates NO resolver tab
   *   - shows NO spinner
   *   - rewrites NOTHING
   *
   * Only when no visible Imagus popup appears does generic HIB resolution
   * begin.
   */

  /*
   * HIB-V230-NATIVE-GRACE-2500
   *
   * Known-native Sankaku videos take approximately 2 seconds for Imagus
   * VideoJS metadata to become ready. Give native handling a 500ms margin
   * before HIB fallback is permitted.
   */
  const hibV222NativeGraceMs =
    2500;

  const hibV222NativePollMs =
    80;

  function hibV222IsVisible(
    element
  ) {
    if (
      !element ||
      !element.isConnected
    ) {
      return false;
    }

    let style;

    try {
      style =
        getComputedStyle(
          element
        );
    }
    catch (error) {
      return false;
    }

    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity || 1) === 0
    ) {
      return false;
    }

    const rect =
      element.getBoundingClientRect();

    return (
      rect.width > 20 &&
      rect.height > 20
    );
  }

  function hibV222FindImagusPopupInRoot(
    root
  ) {
    if (
      !root ||
      typeof root.querySelector !==
        "function"
    ) {
      return null;
    }

    const direct =
      root.querySelector(
        "#imagus-popup"
      );

    if (direct) {
      return direct;
    }

    let elements;

    try {
      elements =
        root.querySelectorAll(
          "*"
        );
    }
    catch (error) {
      return null;
    }

    for (
      const element of
      elements
    ) {
      if (
        !element.shadowRoot
      ) {
        continue;
      }

      const nested =
        hibV222FindImagusPopupInRoot(
          element.shadowRoot
        );

      if (nested) {
        return nested;
      }
    }

    return null;
  }

  /*
   * HIB-V223-MEDIA-AWARE
   *
   * A visible Imagus popup is not enough to prove success.
   * Spinner-only/loading popups must not suppress HIB fallback.
   */
  function hibV222NativePreviewVisible() {
    const popup =
      hibV222FindImagusPopupInRoot(
        document
      );

    if (
      !hibV222IsVisible(
        popup
      )
    ) {
      return false;
    }

    const images =
      popup.querySelectorAll
        ? popup.querySelectorAll("img")
        : [];

    for (
      const image of
      images
    ) {
      if (
        image.complete &&
        image.naturalWidth > 0 &&
        image.naturalHeight > 0
      ) {
        return true;
      }
    }

    const videos =
      popup.querySelectorAll
        ? popup.querySelectorAll("video")
        : [];

    for (
      const video of
      videos
    ) {
      if (
        video.readyState >= 1 &&
        (
          video.currentSrc ||
          video.src ||
          video.querySelector("source[src]")
        )
      ) {
        return true;
      }
    }

    const audios =
      popup.querySelectorAll
        ? popup.querySelectorAll("audio")
        : [];

    for (
      const audio of
      audios
    ) {
      if (
        audio.readyState >= 1 &&
        (
          audio.currentSrc ||
          audio.src ||
          audio.querySelector("source[src]")
        )
      ) {
        return true;
      }
    }

    return false;
  }

  function hibV222AnchorStillHovered(
    anchor
  ) {
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return false;
    }

    try {
      return anchor.matches(
        ":hover"
      );
    }
    catch (error) {
      return true;
    }
  }

  /*
   * HIB-V229-NATIVE-MEDIA-CHANGE
   *
   * Imagus Reborn keeps its VideoJS player inside #imagus-popup even when
   * the outer popup reports display:none, opacity:0 and a 0x0 rectangle.
   *
   * Therefore native video success cannot depend solely on the outer popup
   * being visibly sized.
   *
   * Track the loaded media signature inside Imagus instead. A new loaded
   * image/video/audio source means Imagus handled the current interaction
   * natively. A stale source from a previous tile does not count.
   */
  function hibV229NativeMediaSignature() {
    const popup =
      hibV222FindImagusPopupInRoot(
        document
      );

    if (!popup) {
      return "";
    }

    const parts =
      [];

    for (
      const video of
      popup.querySelectorAll(
        "video"
      )
    ) {
      const src =
        video.currentSrc ||
        video.src ||
        (
          video.querySelector(
            "source[src]"
          )
            ? video.querySelector(
                "source[src]"
              ).src
            : ""
        );

      if (
        video.readyState >= 1 &&
        src
      ) {
        parts.push(
          "video|" +
          src +
          "|" +
          Number(
            video.videoWidth || 0
          ) +
          "x" +
          Number(
            video.videoHeight || 0
          )
        );
      }
    }

    for (
      const audio of
      popup.querySelectorAll(
        "audio"
      )
    ) {
      const src =
        audio.currentSrc ||
        audio.src ||
        (
          audio.querySelector(
            "source[src]"
          )
            ? audio.querySelector(
                "source[src]"
              ).src
            : ""
        );

      if (
        audio.readyState >= 1 &&
        src
      ) {
        parts.push(
          "audio|" +
          src
        );
      }
    }

    for (
      const image of
      popup.querySelectorAll(
        "img"
      )
    ) {
      const src =
        image.currentSrc ||
        image.src ||
        "";

      if (
        image.complete &&
        image.naturalWidth > 0 &&
        image.naturalHeight > 0 &&
        src
      ) {
        parts.push(
          "image|" +
          src +
          "|" +
          image.naturalWidth +
          "x" +
          image.naturalHeight
        );
      }
    }

    parts.sort();

    return parts.join(
      "\n"
    );
  }

  const hibV229NativeSuccessUrls =
    new Set();

  let hibV229LastNativeMediaSignature =
    hibV229NativeMediaSignature();

  function hibV229NativePreviewSucceeded(
    originalUrl
  ) {
    if (
      hibV229NativeSuccessUrls.has(
        originalUrl
      )
    ) {
      return true;
    }

    if (
      hibV222NativePreviewVisible()
    ) {
      hibV229LastNativeMediaSignature =
        hibV229NativeMediaSignature();

      hibV229NativeSuccessUrls.add(
        originalUrl
      );

      if (false) /* HIB318_QUIET */ console.log(
        "[HIB v2.1.5 generic] NATIVE MEDIA VISIBLE:",
        originalUrl
      );

      return true;
    }

    const currentSignature =
      hibV229NativeMediaSignature();

    if (
      currentSignature &&
      currentSignature !==
        hibV229LastNativeMediaSignature
    ) {
      hibV229LastNativeMediaSignature =
        currentSignature;

      hibV229NativeSuccessUrls.add(
        originalUrl
      );

      console.log(
        "[HIB v2.1.5 generic] NATIVE MEDIA CHANGED - resolver not needed:",
        originalUrl
      );

      return true;
    }

    return false;
  }
  /*
   * HIB-V232-NATIVE-ANCHOR-SIGNAL
   *
   * On Sankaku, Imagus Reborn marks post anchors it successfully accepts
   * with an inline cursor: crosshair transition roughly 1.7 seconds after
   * hover. Known failing links do not receive this transition and instead
   * fall through to HIB.
   *
   * Only a transition that occurs after this hover begins counts. A link
   * that already had crosshair state beforehand is not automatically
   * treated as native success.
   */
  function hibV232AnchorHasNativeSignal(
    anchor
  ) {
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return false;
    }

    try {
      if (
        String(
          anchor.style.cursor || ""
        ).toLowerCase() ===
          "crosshair"
      ) {
        return true;
      }
    }
    catch (error) {}

    return false;
  }
  /*
   * HIB-V233-SANKAKU-LIVE-NATIVE-SIGNAL
   *
   * Sankaku native handling is identified by Imagus Reborn placing
   * cursor: crosshair on the live post anchor.
   *
   * Unlike v2.1.3, an already-present signal is valid. This matters when
   * hover successfully activated Imagus and the user subsequently
   * right-clicks the same tile.
   *
   * For Sankaku /posts/... links this signal is authoritative. Do not use
   * the global v2.1.3 media-signature detector because media loaded for a
   * different tile can otherwise be credited to the wrong waiting URL.
   */
  function hibV233IsSankakuPostUrl(
    url
  ) {
    try {
      const parsed =
        new URL(
          String(
            url || ""
          ),
          location.href
        );

      return (
        /(^|\.)sankakucomplex\.com$/i.test(
          parsed.hostname
        ) &&
        /^\/posts\/[^/?#]+\/?$/i.test(
          parsed.pathname
        )
      );
    }
    catch (error) {
      return false;
    }
  }

  function hibV233SameSankakuPost(
    left,
    right
  ) {
    try {
      const a =
        new URL(
          String(
            left || ""
          ),
          location.href
        );

      const b =
        new URL(
          String(
            right || ""
          ),
          location.href
        );

      return (
        a.hostname.toLowerCase() ===
          b.hostname.toLowerCase() &&
        a.pathname.replace(
          /\/+$/,
          ""
        ) ===
          b.pathname.replace(
            /\/+$/,
            ""
          )
      );
    }
    catch (error) {
      return false;
    }
  }

  function hibV233AnchorHasCrosshair(
    anchor
  ) {
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return false;
    }

    try {
      if (
        String(
          anchor.style.cursor || ""
        ).toLowerCase() ===
          "crosshair"
      ) {
        return true;
      }
    }
    catch (error) {}

    try {
      const inlineStyle =
        String(
          anchor.getAttribute(
            "style"
          ) || ""
        );

      if (
        /(?:^|;)\s*cursor\s*:\s*crosshair\s*(?:;|$)/i.test(
          inlineStyle
        )
      ) {
        return true;
      }
    }
    catch (error) {}

    return false;
  }

  function hibV233FindLiveSankakuNativeSignal(
    anchor,
    originalUrl
  ) {
    if (
      !hibV233IsSankakuPostUrl(
        originalUrl
      )
    ) {
      return null;
    }

    const candidates =
      [];

    if (anchor) {
      candidates.push(
        anchor
      );
    }

    for (
      const candidate of
      document.querySelectorAll(
        'a[href*="/posts/"]'
      )
    ) {
      if (
        candidate !==
        anchor
      ) {
        candidates.push(
          candidate
        );
      }
    }

    for (
      const candidate of
      candidates
    ) {
      if (
        !candidate ||
        !candidate.isConnected ||
        !hibV233SameSankakuPost(
          candidate.href,
          originalUrl
        )
      ) {
        continue;
      }

      if (
        hibV233AnchorHasCrosshair(
          candidate
        )
      ) {
        return candidate;
      }
    }

    return null;
  }

  function hibV233NativePreviewSucceeded(
    anchor,
    originalUrl
  ) {
    if (
      hibV233IsSankakuPostUrl(
        originalUrl
      )
    ) {
      const signalAnchor =
        hibV233FindLiveSankakuNativeSignal(
          anchor,
          originalUrl
        );

      if (!signalAnchor) {
        return false;
      }

      hibV229NativeSuccessUrls.add(
        originalUrl
      );

      console.log(
        "[HIB v2.1.5 generic] SANKAKU NATIVE SIGNAL - resolver not needed:",
        originalUrl
      );

      return true;
    }

    return hibV229NativePreviewSucceeded(
      originalUrl
    );
  }
  /*
 * HIB-V234-IMAGUS-LOADER-STATE
 *
 * Sankaku native-first handling now follows Imagus Reborn's own loader
 * state instead of inferring success from elapsed time or crosshair state.
 *
 * Imagus Reborn 2026.9.27 palette:
 *
 *   load   = rgb(255, 255, 255)  - normal media load
 *   R_load = rgb(255, 204, 204)  - resolver load
 *   res    = rgb(222, 255, 205)  - resolver processing
 *   R_res  = rgb(255, 234, 128)  - resolver/iffy processing
 *   R_js   = rgb(200, 200, 200)  - JavaScript resolver failure/stall
 *
 * Important:
 *
 * The loader is global to Imagus. A GRAY loader from the previous tile may
 * still be fading out when the pointer enters another post. Therefore GRAY
 * is accepted as a failure signal only after the loader has reset/faded or
 * the current attempt has produced fresh loader activity.
 */

function hibV234FindInOpenRoots(
  root,
  selector,
  seen
) {
  if (
    !root
  ) {
    return null;
  }

  const visited =
    seen ||
    new Set();

  if (
    visited.has(
      root
    )
  ) {
    return null;
  }

  visited.add(
    root
  );

  try {
    const direct =
      root.querySelector &&
      root.querySelector(
        selector
      );

    if (direct) {
      return direct;
    }
  }
  catch (error) {}

  let nodes =
    [];

  try {
    nodes =
      root.querySelectorAll
        ? root.querySelectorAll("*")
        : [];
  }
  catch (error) {
    nodes =
      [];
  }

  for (
    const node of
    nodes
  ) {
    if (
      !node ||
      !node.shadowRoot
    ) {
      continue;
    }

    const nested =
      hibV234FindInOpenRoots(
        node.shadowRoot,
        selector,
        visited
      );

    if (nested) {
      return nested;
    }
  }

  return null;
}

function hibV234ReadImagusLoaderState() {
  const loader =
    hibV234FindInOpenRoots(
      document,
      "#imagus-loader"
    );

  if (!loader) {
    return {
      found:
        false,

      active:
        false,

      reset:
        true,

      color:
        "",

      state:
        "missing",

      display:
        "",

      opacity:
        0
    };
  }

  let style =
    null;

  try {
    style =
      getComputedStyle(
        loader
      );
  }
  catch (error) {}

  const display =
    style
      ? String(
          style.display ||
          ""
        )
      : String(
          loader.style.display ||
          ""
        );

  const visibility =
    style
      ? String(
          style.visibility ||
          ""
        )
      : "";

  const opacityRaw =
    style
      ? parseFloat(
          style.opacity
        )
      : parseFloat(
          loader.style.opacity
        );

  const opacity =
    Number.isFinite(
      opacityRaw
    )
      ? opacityRaw
      : 1;

  const color =
    String(
      (
        style &&
        style.backgroundColor
      ) ||
      loader.style.backgroundColor ||
      ""
    ).replace(
      /\s+/g,
      " "
    ).trim();

  let state =
    "other";

  if (
    color ===
      "rgb(255, 255, 255)"
  ) {
    state =
      "load";
  }
  else if (
    color ===
      "rgb(255, 204, 204)"
  ) {
    state =
      "R_load";
  }
  else if (
    color ===
      "rgb(222, 255, 205)"
  ) {
    state =
      "res";
  }
  else if (
    color ===
      "rgb(255, 234, 128)"
  ) {
    state =
      "R_res";
  }
  else if (
    color ===
      "rgb(200, 200, 200)"
  ) {
    state =
      "R_js";
  }

  const active =
    display !==
      "none" &&
    visibility !==
      "hidden";

  const reset =
    display ===
      "none" ||
    opacity <=
      0.05;

  return {
    found:
      true,

    active,

    reset,

    color,

    state,

    display,

    opacity
  };
}

async function hibV234WaitForSankakuImagus(
  anchor,
  originalUrl,
  reason
) {
  const requireHover =
    !/^(?:contextmenu|right-click)/.test(reason);

  const started =
    Date.now();

  /*
   * Normal detection window.
   *
   * If Imagus shows actual activity, allow it considerably longer because
   * R_res/yellow is explicitly a slow/iffy native resolver state.
   */
  const initialDeadline =
    started +
    hibV222NativeGraceMs;

  const activeDeadline =
    started +
    15000;

  let deadline =
    initialDeadline;

  let sawReset =
    false;

  let sawCurrentActivity =
    false;

  let lastState =
    "";

  let lastColor =
    "";

  const initial =
    hibV234ReadImagusLoaderState();

  /*
   * Hidden loader or almost-zero opacity means previous Imagus state is no
   * longer active and a subsequent visible state belongs to a fresh attempt.
   */
  if (
    initial.reset
  ) {
    sawReset =
      true;
  }

  while (
    Date.now() <
      deadline
  ) {
    const loader =
      hibV234ReadImagusLoaderState();

    if (
      loader.reset
    ) {
      sawReset =
        true;
    }

    if (
      loader.state !==
        lastState ||
      loader.color !==
        lastColor
    ) {
      console.debug(
        "[HIB v2.1.5 generic] IMAGUS STATE:",
        {
          originalUrl,
          state:
            loader.state,
          color:
            loader.color,
          display:
            loader.display,
          opacity:
            loader.opacity,
          active:
            loader.active,
          resetSeen:
            sawReset
        }
      );

      lastState =
        loader.state;

      lastColor =
        loader.color;
    }

    /*
     * A visible WHITE/GREEN/YELLOW/PINK loader is fresh Imagus activity.
     *
     * Once seen, extend the wait window so a legitimate slow native resolver
     * is not preempted by HIB merely because it exceeded 2.5 seconds.
     */
    if (
      loader.active &&
      (
        loader.state ===
          "load" ||
        loader.state ===
          "R_load" ||
        loader.state ===
          "res" ||
        loader.state ===
          "R_res"
      )
    ) {
      sawCurrentActivity =
        true;

      sawReset =
        true;

      deadline =
        activeDeadline;
    }

    /*
     * R_js / GRAY is the Imagus JavaScript-resolver failure state.
     *
     * Do not react to stale GRAY left behind by the previous post. It must
     * occur after a reset or after fresh activity from this attempt.
     */
    if (
      loader.active &&
      loader.state ===
        "R_js" &&
      (
        sawReset ||
        sawCurrentActivity
      ) &&
      loader.opacity >
        0.10
    ) {
      console.log(
        "[HIB v2.1.5 generic] IMAGUS GRAY / R_js - HIB fallback permitted:",
        originalUrl
      );

      return {
        handled:
          false,

        reason:
          "imagus-r-js"
      };
    }

    /*
     * For normal hover, leaving the post means there is no reason for HIB to
     * open a resolver tab. This preserves the existing hover-cancel behavior.
     */
    if (
      requireHover &&
      !hibV222AnchorStillHovered(
        anchor
      )
    ) {
      console.log(
        "[HIB v2.1.5 generic] hover ended while Imagus owned attempt; resolver cancelled:",
        originalUrl
      );

      return {
        handled:
          true,

        reason:
          "hover-ended"
      };
    }

    /*
     * If Imagus had an active native/resolver attempt and has now returned
     * to a hidden/reset loader without ever reaching R_js, native handling
     * completed or was dismissed normally. HIB should stay out.
     *
     * Give it a small minimum age so the first fade frame is not mistaken for
     * immediate completion.
     */
    if (
      sawCurrentActivity &&
      loader.reset &&
      Date.now() - started >
        500
    ) {    /*
     * HIB-V244-DELAYED-RJS-WATCH
     *
     * Some Sankaku videos finish Imagus' visible resolver-processing phase,
     * briefly reset/hide the loader, and only then surface rule 617 / R_js.
     *
     * Fast native previews are NOT delayed visually. Imagus may open them
     * immediately as before. HIB simply keeps its observer alive for an
     * additional two seconds before declaring that fallback is unnecessary.
     *
     * If exact R_js appears during this settle window, allow the existing
     * v2.1.3 HIB fallback path to continue on this same hover.
     */
    {
      const hibV244DelayedRjsDeadline =
        Date.now() +
        2000;

      while (
        Date.now() <
          hibV244DelayedRjsDeadline
      ) {
        const hibV244Loader =
          hibV234ReadImagusLoaderState();

        if (
          hibV244Loader &&
          hibV244Loader.state ===
            "R_js"
        ) {
          console.log(
            "[HIB v2.1.5 generic] DELAYED GRAY / R_js - HIB fallback permitted:",
            originalUrl
          );

          return {
            handled:
              false,

            reason:
              "imagus-delayed-r-js"
          };
        }

        /*
         * Preserve the existing hover ownership rule. If the user really
         * leaves the tile, do not launch a resolver for an abandoned hover.
         */
        if (
          !/^(?:contextmenu|right-click)/.test(reason) &&
          !hibV222AnchorStillHovered(
            anchor
          )
        ) {
          console.log(
            "[HIB v2.1.5 generic] hover ended during delayed R_js watch; resolver cancelled:",
            originalUrl
          );

          return {
            handled:
              true,

            reason:
              "hover-ended-delayed-watch"
          };
        }

        await new Promise(
          resolve => {
            setTimeout(
              resolve,
              100
            );
          }
        );
      }
    }

      console.log(
        "[HIB v2.1.5 generic] IMAGUS native attempt completed without R_js - resolver not needed:",
        originalUrl
      );

      hibV229NativeSuccessUrls.add(
        originalUrl
      );

      return {
        handled:
          true,

        reason:
          "imagus-completed"
      };
    }

    await new Promise(
      resolve => {
        setTimeout(
          resolve,
          hibV222NativePollMs
        );
      }
    );
  }

  /*
   * If Imagus demonstrably took ownership but never produced R_js, do not
   * preempt a slow/yellow native request just because the extended watchdog
   * expired.
   */
  if (
    sawCurrentActivity
  ) {
    console.log(
      "[HIB v2.1.5 generic] IMAGUS remained active without R_js - resolver not needed:",
      originalUrl
    );

    return {
      handled:
        true,

      reason:
        "imagus-active-no-r-js"
    };
  }

  console.log(
    "[HIB v2.1.5 generic] no active Imagus loader state detected; HIB fallback permitted:",
    originalUrl
  );

  return {
    handled:
      false,

    reason:
      "imagus-no-active-state"
  };
}

async function hibV222WaitForNativePreview(
  anchor,
  originalUrl,
  reason
) {
  /*
   * Sankaku now uses Imagus Reborn's actual loader status rather than the
   * v2.1.3 media signature or v2.1.3/v2.1.3 crosshair heuristics.
   */
  if (
    hibV233IsSankakuPostUrl(
      originalUrl
    )
  ) {
    return hibV234WaitForSankakuImagus(
      anchor,
      originalUrl,
      reason
    );
  }

  /*
   * Preserve the existing non-Sankaku native-first behavior unchanged.
   */
  const requireHover =
    !/^(?:contextmenu|right-click)/.test(reason);

  const started =
    Date.now();

  while (
    Date.now() - started <
      hibV222NativeGraceMs
  ) {
    if (
      hibV229NativePreviewSucceeded(
        originalUrl
      )
    ) {
      if (false) /* HIB318_QUIET */ console.log(
        "[HIB v2.1.5 generic] NATIVE SUCCESS - resolver not needed:",
        originalUrl
      );

      return {
        handled:
          true,

        reason:
          "imagus-popup-visible"
      };
    }

    if (
      requireHover &&
      !hibV222AnchorStillHovered(
        anchor
      )
    ) {
      if (false) /* HIB318_QUIET */ console.log(
        "[HIB v2.1.5 generic] hover ended during native grace; resolver cancelled:",
        originalUrl
      );

      return {
        handled:
          true,

        reason:
          "hover-ended"
      };
    }

    await new Promise(
      resolve => {
        setTimeout(
          resolve,
          hibV222NativePollMs
        );
      }
    );
  }

  if (
    hibV229NativePreviewSucceeded(
      originalUrl
    )
  ) {
    if (false) /* HIB318_QUIET */ console.log(
      "[HIB v2.1.5 generic] NATIVE SUCCESS at grace boundary - resolver not needed:",
      originalUrl
    );

    return {
      handled:
        true,

      reason:
        "imagus-popup-visible"
    };
  }

  console.log(
    "[HIB v2.1.5 generic] no native preview after grace; FALLBACK resolver permitted:",
    originalUrl
  );

  return {
    handled:
      false,

    reason:
      "native-preview-not-found"
  };
}
  function verifyImage(
    url,
    timeoutMs
  ) {
    return new Promise(
      resolve => {
        const image =
          new Image();

        let complete =
          false;

        const finish =
          result => {
            if (complete) {
              return;
            }

            complete =
              true;

            clearTimeout(
              timer
            );

            image.onload =
              null;

            image.onerror =
              null;

            resolve(
              result
            );
          };

        const timer =
          setTimeout(
            () => {
              finish({
                ok:
                  false,

                reason:
                  "timeout"
              });
            },
            timeoutMs
          );

        image.onload =
          () => {
            const width =
              image.naturalWidth ||
              0;

            const height =
              image.naturalHeight ||
              0;

            finish({
              ok:
                width > 0 &&
                height > 0,

              width,

              height
            });
          };

        image.onerror =
          () => {
            finish({
              ok:
                false,

              reason:
                "load-error"
            });
          };

        image.src =
          url;
      }
    );
  }

  async function resolveGeneric(
    anchor,
    originalUrl,
    reason
  ) {
    /* HIB 3.1.269: ImageTwist belongs to the dedicated on-hover FIFO
     * in the gallery handler. The old Imagus generic fallback could
     * start a second tab for the same link, monopolizing the global
     * generic resolver and starving this queue. Other hosts unchanged. */
    try {
      if (/(^|\.)imagetwist\.com$/i.test(
          new URL(originalUrl).hostname)) return;
    } catch (_) {}
    if (
      !anchor ||
      !anchor.isConnected
    ) {
      return;
    }

    /*
     * If another specialized resolver already replaced/repointed this
     * element, there is nothing left for the fallback to do.
     */
    if (
      anchor.href !==
        originalUrl
    ) {
      return;
    }

    if (
      anchor.dataset.hibV2Ready ===
        "1" ||
      anchor.dataset.hibV2XxPicsReady ===
        "1" ||
      anchor.dataset.hibV2ImgPvReady ===
        "1" ||
      anchor.dataset.hibV2ChainReady ===
        "1"
    ) {
      return;
    }

    const key =
      "generic:" +
      originalUrl;

    const existing =
      states.get(
        key
      );

    if (
      existing === "resolving" ||
      existing === "resolved"
    ) {
      return;
    }

    /*
     * HIB v2.1.3:
     *
     * Do NOT commit to HIB resolution yet.
     *
     * Let Imagus inspect the untouched original wrapper first.
     */
    const nativeResult =
      await hibV222WaitForNativePreview(
        anchor,
        originalUrl,
        reason
      );

    if (
      nativeResult &&
      nativeResult.handled
    ) {
      /*
       * No HIB state, spinner, tab or rewrite was created.
       *
       * A later hover can test again if necessary.
       */
      return;
    }

    /*
     * HIB-V281-SHARED-CONFIRMED-FAILURE-GUARD
     *
     * The generic resolver is a recovery mechanism, not an
     * automatic response to every hover.
     *
     * Require a failure detected by the Imagus loader observer.
     * Missing, white, pink, green and yellow loader states
     * are not sufficient reasons to open a resolver tab.
     */
    const hibV281Reason =
      nativeResult && nativeResult.reason
        ? nativeResult.reason
        : '';

    const hibV281ConfirmedFailure =
      hibV281Reason === 'imagus-r-js' ||
      hibV281Reason === 'imagus-delayed-r-js';

    /*
     * HIB-V3021-NO-PREVIEW-FALLBACK
     *
     * hibV222WaitForNativePreview() answers "native-preview-not-found" when
     * the whole native grace period passed (the pointer stayed on the link, or
     * the user right-clicked) and Imagus showed nothing. Imagus never
     * recognised such a link, so no R_js failure will ever be reported and the
     * link could never reach the HIB resolver.
     *
     * That answer now also permits the fallback, but only
     *   - for links that came through the unknown-wrapper path (the known
     *     DLsite / IMGPV / xxpics / ouo paths and the Sankaku path keep their
     *     existing rules),
     *   - when the address is not in the "no media found" memory (see
     *     hibV3021MayProbe).
     * A visible native preview and a hover that ended still return before this
     * point, and nothing is rewritten unless the resolved media is verified.
     */
    const hibV3021ViaNoPreview =
      !hibV281ConfirmedFailure &&
      hibV281Reason === 'native-preview-not-found' &&
      /-unknown-wrapper$/.test(reason) &&
      hibV3021MayProbe(originalUrl);

    if (
      !hibV281ConfirmedFailure &&
      !hibV3021ViaNoPreview
    ) {
      console.debug(
        '[HIB v2.1.5 generic] FALLBACK SKIPPED:',
        JSON.stringify({
          reason: hibV281Reason || 'no-confirmed-failure',
          confirmedFailure: false
        })
      );

      return;
    }

    console.log(
      hibV3021ViaNoPreview
        ? '[HIB v3.0.2.1 generic] NO NATIVE PREVIEW AFTER GRACE - bounded fallback permitted:'
        : '[HIB v2.1.5 generic] CONFIRMED IMAGUS FAILURE:',
      JSON.stringify({
        reason: hibV281Reason,
        fallbackPermitted: true
      })
    );

    /*
     * Native handling reported confirmed failure.
     * NOW HIB becomes the fallback resolver.
     */
    states.set(
      key,
      "resolving"
    );

    /*
     * A direct playable media URL is already terminal.
     * Do not send it through generic resolution again.
     */
    if (
      hibV226IsDirectMediaUrl(
        originalUrl
      )
    ) {
      states.set(
        key,
        "resolved"
      );

      removeSpinner(
        key
      );

      console.log(
        "[HIB v2.1.5 generic] DIRECT MEDIA TERMINAL:",
        originalUrl
      );

      return;
    }

    /*
     * HIB-V237-SANKAKU-CLEAN-VISUALS
     *
     * Sankaku already exposes Imagus Reborn's loader state. When R_js/gray
     * hands control to HIB, resolution remains invisible.
     *
     * Other generic wrapper sites retain their existing HIB spinner.
     */
    if (
      !hibV233IsSankakuPostUrl(
        originalUrl
      )
    ) {
      showSpinner(
        anchor,
        key
      );
    }
    else {
      console.log(
        "[HIB v2.1.5 generic] Sankaku fallback resolving invisibly:",
        originalUrl
      );
    }

    hibV228MarkAnchorResolving(
      anchor,
      originalUrl
    );

    console.log(
      "[HIB v2.1.5 generic] RESOLVING:",
      originalUrl
    );

    console.log(
      "[HIB v2.1.5 generic] FALLBACK START:",
      reason,
      originalUrl
    );

    let result;

    try {
      result =
        await browser.runtime.sendMessage({
          type:
            "hib-v2-resolve-generic",

          pageUrl:
            originalUrl
        });
    }
    catch (error) {
      states.delete(
        key
      );

      removeSpinner(
        key
      );

      console.warn(
        "[HIB v2.1.5 generic] message failed:",
        String(error)
      );

      return;
    }

    if (
      !result ||
      !result.ok ||
      !result.fullUrl
    ) {
      states.delete(
        key
      );

      removeSpinner(
        key
      );

      if (
        hibV3021ViaNoPreview
      ) {
        hibV3021NoteMiss(
          originalUrl
        );
      }

      console.warn(
        "[HIB v2.1.5 generic] no verified candidate; original link untouched:",
        originalUrl,
        result && result.error
          ? result.error
          : "unknown error"
      );

      return;
    }

    const isDirectMedia =
      hibV226IsDirectMediaUrl(
        result.fullUrl
      );

    if (
      isDirectMedia
    ) {
      result.fullUrl =
        hibV227CleanMediaUrl(
          result.fullUrl
        );
    }

    /*
     * HIB-V3023-IMAGE-ONLY-NO-PREVIEW-PATH
     * The no-native-preview fallback was added for picture wrappers. If it
     * comes back with a video/audio file, it is not a picture wrapper (or
     * the page's own advert clip was chosen): leave the link untouched.
     */
    if (
      hibV3021ViaNoPreview &&
      isDirectMedia
    ) {
      states.delete(
        key
      );

      removeSpinner(
        key
      );

      hibV3021NoteMiss(
        originalUrl
      );

      console.warn(
        "[HIB v3.0.2.3 generic] video/audio result ignored for a picture wrapper; link untouched:",
        result.fullUrl
      );

      return;
    }

    const verification =
      isDirectMedia
        ? await hibV226VerifyMedia(
            result.fullUrl,
            12000
          )
        : await verifyImage(
            result.fullUrl,
            12000
          );

    if (
      !verification ||
      !verification.ok
    ) {
      states.delete(
        key
      );

      removeSpinner(
        key
      );

      if (
        hibV3021ViaNoPreview
      ) {
        hibV3021NoteMiss(
          originalUrl
        );
      }

      console.warn(
        "[HIB v2.1.5 generic] candidate failed browser media verification:",
        result.fullUrl,
        verification
      );

      return;
    }

    if (
      hibV3021ViaNoPreview
    ) {
      hibV3021NoteHit(
        originalUrl
      );
    }

    /*
     * Re-find all exact copies of the original wrapper URL.
     */
    const matching =
      [];

    for (
      const candidate of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      if (
        candidate.href ===
        originalUrl
      ) {
        matching.push(
          candidate
        );
      }
    }

    let replaced =
      0;

    for (
      const oldAnchor of
      matching
    ) {
      oldAnchor.dataset.tihOriginalHref =
        originalUrl;

      oldAnchor.dataset.tihFullImage =
        result.fullUrl;

      oldAnchor.dataset.hibV2GenericState =
        "resolved";

      oldAnchor.dataset.hibV2GenericReady =
        "1";

      /*
       * Install only after browser-level image verification succeeds.
       */
      oldAnchor.href =
        result.fullUrl;

      const oldImg =
        oldAnchor.querySelector(
          "img"
        );

      const freshAnchor =
        oldAnchor.cloneNode(
          true
        );

      freshAnchor.href =
        result.fullUrl;

      freshAnchor.dataset.tihOriginalHref =
        originalUrl;

      freshAnchor.dataset.tihFullImage =
        result.fullUrl;

      freshAnchor.dataset.hibV2GenericState =
        "resolved";

      freshAnchor.dataset.hibV2GenericReady =
        "1";

      if (oldImg) {
        const cloned =
          freshAnchor.querySelector(
            "img"
          );

        if (cloned) {
          const freshImg =
            oldImg.cloneNode(
              true
            );

          freshImg.dataset.tihFullImage =
            result.fullUrl;

          cloned.replaceWith(
            freshImg
          );
        }
      }

      oldAnchor.replaceWith(
        freshAnchor
      );

      replaced +=
        1;
    }

    /*
     * HIB-V225-SANKAKU-SPA-HANDOFF
     *
     * Sankaku is React-driven and can replace the freshly rewritten
     * anchor immediately after HIB resolves it. The generic resolver
     * has already verified result.fullUrl at this point.
     *
     * For direct playable media on an exact Sankaku /posts/<id> link:
     *
     * - keep the handoff alive briefly
     * - reapply the verified media URL if React recreates the anchor
     * - preserve the original post URL in metadata
     * - give each live replacement node one Imagus mouseover re-arm
     *
     * This is intentionally Sankaku + direct-media only.
     */
    if (
      isDirectMedia
    ) {
      let hibV225SankakuPost =
        false;

      try {
        const hibV225Original =
          new URL(
            originalUrl
          );

        hibV225SankakuPost =
          /(^|\.)sankakucomplex\.com$/i.test(
            hibV225Original.hostname
          ) &&
          /^\/posts\/[^/]+\/?$/i.test(
            hibV225Original.pathname
          );
      }
      catch (error) {
        hibV225SankakuPost =
          false;
      }

      if (
        hibV225SankakuPost
      ) {
        const hibV225Until =
          Date.now() +
          1500;

        const hibV225Rearmed =
          new WeakSet();

        const hibV225Pulse =
          () => {
            let liveAnchor =
              null;

            for (
              const candidate of
              document.querySelectorAll(
                "a[href],a[data-tih-original-href]"
              )
            ) {
              const remembered =
                candidate.dataset
                  ? candidate.dataset.tihOriginalHref
                  : "";

              if (
                candidate.href ===
                  originalUrl ||
                remembered ===
                  originalUrl ||
                candidate.href ===
                  result.fullUrl
              ) {
                liveAnchor =
                  candidate;

                break;
              }
            }

            if (
              liveAnchor
            ) {
              liveAnchor.dataset.tihOriginalHref =
                originalUrl;

              liveAnchor.dataset.tihFullImage =
                result.fullUrl;

              liveAnchor.dataset.hibV2GenericState =
                "resolved";

              liveAnchor.dataset.hibV2GenericReady =
                "1";

              liveAnchor.href =
                result.fullUrl;

              const liveImage =
                liveAnchor.querySelector(
                  "img"
                );

              if (
                liveImage
              ) {
                liveImage.dataset.tihFullImage =
                  result.fullUrl;
              }

              if (
                !hibV225Rearmed.has(
                  liveAnchor
                ) &&
                liveAnchor.matches(
                  ":hover"
                )
              ) {
                hibV225Rearmed.add(
                  liveAnchor
                );

                liveAnchor.dispatchEvent(
                  new MouseEvent(
                    "mouseover",
                    {
                      bubbles:
                        true,

                      cancelable:
                        true,

                      view:
                        window
                    }
                  )
                );

                console.log(
                  "[HIB v2.1.5 generic] HOVERED MEDIA HANDOFF:",
                  result.fullUrl
                );
              }
            }

            if (
              Date.now() <
              hibV225Until
            ) {
              setTimeout(
                hibV225Pulse,
                75
              );
            }
          };

        hibV225Pulse();
      }
    }

    states.set(
      key,
      "resolved"
    );

    hibV228MarkReady(
      originalUrl,
      result.fullUrl
    );

    /*
     * HIB-V3024-SPINNER-STOP
     * hibV228MarkReady() only finds anchors whose original address still
     * equals the wrapper URL. The anchor was just replaced by a copy that
     * already points at the picture, so the spinner next to it was never
     * removed. Remove it by key and by the resolved anchor's metadata.
     */
    removeSpinner(
      key
    );

    hibV221SweepResolvedSpinners(
      originalUrl,
      result.fullUrl
    );

    console.log(
      "[HIB v2.1.5 generic] ACTUAL MEDIA READY:",
      {
        originalUrl,

        fullUrl:
          result.fullUrl,

        source:
          result.source,

        score:
          result.score,

        chain:
          result.chain,

        width:
          verification.width,

        height:
          verification.height,

        replacedAnchors:
          replaced
      }
    );
  }

  function scheduleKnownFallback(
    anchor,
    url,
    kind
  ) {
    if (
      scheduled.has(
        anchor
      )
    ) {
      return;
    }

    scheduled.add(
      anchor
    );

    console.log(
      "[HIB v2.1.5 generic] fallback armed:",
      kind,
      "8000ms",
      url
    );

    setTimeout(
      () => {
        /*
         * The original DOM node being gone means the specialized resolver
         * already succeeded and re-armed/replaced it.
         */
        if (
          !anchor.isConnected
        ) {
          return;
        }

        if (
          anchor.href !==
            url
        ) {
          return;
        }

        resolveGeneric(
          anchor,
          url,
          kind +
            "-timeout-fallback"
        );
      },
      8000
    );
  }

  function handle(
    event,
    reason
  ) {
    const anchor =
      findAnchor(
        event.target
      );

    if (
      !anchor ||
      !anchor.href
    ) {
      return;
    }

    const url =
      normalizeHttp(
        anchor.href
      );

    if (
      !url ||
      directImage(
        url
      )
    ) {
      return;
    }

    /*
     * HIB-V215-SUKEBEI-INTERNAL-HANDLE-GUARD
     *
     * Defense in depth: generic resolution must never process a
     * Sukebei navigation link, even if wrapper heuristics change later.
     */
    if (
      hostOf(
        url
      ) ===
        location.hostname.toLowerCase()
    ) {
      return;
    }

    if (window.__hibGetchuMatch?.(url)) return;

    const known =
      knownKind(
        url
      );

    /*
     * Never generic-fallback DLsite. Its gallery path is intentionally
     * specialized and a single-image generic result would be a downgrade.
     */
    if (
      known === "dlsite"
    ) {
      return;
    }

    /*
     * Known single-image paths get first chance to finish normally.
     */
    if (
      known === "xxpics" ||
      known === "imgpv" ||
      known === "ouo"
    ) {
      scheduleKnownFallback(
        anchor,
        url,
        known
      );

      return;
    }

    /*
     * Unknown hosts only enter generic resolution when the link actually
     * looks like an image wrapper.
     */
    if (
      !wrapperLooking(
        anchor
      )
    ) {
      return;
    }

    resolveGeneric(
      anchor,
      url,
      reason +
        "-unknown-wrapper"
    );
  }

  document.addEventListener(
    "pointerover",
    event => {
      const anchor =
        findAnchor(
          event.target
        );

      if (!anchor) {
        return;
      }

      const from =
        event.relatedTarget;

      if (
        from instanceof Node &&
        anchor.contains(
          from
        )
      ) {
        return;
      }

      handle(
        event,
        "hover"
      );
    },
    true
  );

  document.addEventListener(
    "contextmenu",
    event => {
      handle(
        event,
        "right-click"
      );
    },
    true
  );

  if (false) /* HIB318_QUIET */ console.log(
    "[HIB v2.1.5 generic] fallback handler loaded"
  );
})();

/* ===== END IMAGE SECTION - hib_img_content.js ===== */

/* HIB 3.1.283 — Getchu product->large sample gallery on image-enabled sites.
 * Cache is the SOURCE website's localStorage, cleared with its site data. */
(() => {
  if (window.__hib283GetchuInstalled) return;
  window.__hib283GetchuInstalled = true;
  const prefix = 'hib283GetchuGalleryV1:';
  const inflight = new Map();
  const failedUntil = new Map();
  const hostMatches = h => h === 'getchu.com' || h.endsWith('.getchu.com');
  const normalize = value => {
    try {
      const u = new URL(value, location.href);
      if (u.protocol !== 'https:' || !hostMatches(u.hostname.toLowerCase())) return null;
      // HIB373_GETCHU_SOFT_PHTML: the main product page is /soft.phtml?id=,
      // not just the sample-image sub-page or the old /item/ style - both
      // were being recognized but the main page link itself wasn't.
      let id = (u.pathname.match(/^\/item\/(\d+)\/?$/) || [])[1];
      if (!id && (u.pathname === '/soft_sampleimage.phtml' || u.pathname === '/soft.phtml'))
        id = u.searchParams.get('id');
      if (!id || !/^\d{3,12}$/.test(id)) return null;
      return {id, url:`https://www.getchu.com/soft_sampleimage.phtml?id=${id}`};
    } catch (_) { return null; }
  };
  window.__hibGetchuMatch = value => !!normalize(value);
  const valid = (data,id) => {
    if (!data || data.ok !== true || data.itemId !== id || !Array.isArray(data.galleryUrls) ||
        data.galleryUrls.length < 1 || data.galleryUrls.length > 200 ||
        data.mainUrl !== data.galleryUrls[0]) return false;
    const unique = new Set(data.galleryUrls);
    // HIB378_GETCHU_NO_SAMPLES: a product with no numbered csampleN images
    // (only the package cover) falls back to that cover as its one gallery
    // entry - see hib_img_background.js. Accept that shape here too, or a
    // real cache hit for such a product is rejected by this validator and
    // re-scanned forever.
    const samplePattern = new RegExp('^/brandnew/' + id + '/c' + id + 'sample[0-9]+\\.(?:jpe?g|png|webp)$', 'i');
    const packagePattern = new RegExp('^/brandnew/' + id + '/rc' + id + 'package\\.(?:jpe?g|png|webp)$', 'i');
    return unique.size === data.galleryUrls.length && data.galleryUrls.every(value => {
      try {
        const u = new URL(value);
        return u.protocol === 'https:' && hostMatches(u.hostname.toLowerCase()) &&
          (samplePattern.test(u.pathname) || packagePattern.test(u.pathname));
      } catch (_) { return false; }
    });
  };
  const session = new Map();
  const cacheKey = id => 'getchu:' + id;
  const read = id => {
    const data=session.get(id);
    return valid(data,id) ? data : null;
  };
  async function cached(id) {
    if (read(id)) return read(id);
    try {
      // Session cache is optional. A missing reply must never block the real
      // Getchu resolver (tab ownership, scanning, and cleanup).
      const lookup=browser.runtime.sendMessage({type:'hib292-media-get',key:cacheKey(id)});
      const data=await Promise.race([
        lookup,
        new Promise(resolve=>setTimeout(()=>resolve(null),1000))
      ]);
      if (valid(data,id)) {session.set(id,data);mark(id,data);return data;}
      if (data === null) console.info('[HIB Getchu] cache miss/timeout; opening resolver',id);
    } catch (_) {}
    return null;
  }
  const anchors = id => [...document.querySelectorAll('a[href]')].filter(a=>normalize(a.href)?.id === id);
  /* HIB394_ONE_IMAGE_SPINNER: was its own bespoke 13px spinner/keyframes,
   * same issue as the ImageTwist one fixed alongside this - render with the
   * shared ".hib-v208-spinner" class (installStyle(), near the top of this
   * file) so every image resolver looks identical; keep the dataset marker
   * only so this function's own find/remove logic stays self-contained. */
  const css = document.createElement('style');
  css.textContent = `
    a[data-hib-v283-getchu-ready="1"] {outline:2px dashed #f66 !important;outline-offset:2px !important}
  `;
  (document.head || document.documentElement).appendChild(css);
  function mark(id,data) {
    for (const a of anchors(id)) {
      a.dataset.hibV283GetchuReady = '1';
      a.dataset.hibGallery = JSON.stringify(data.galleryUrls);
      a.dataset.hibGalleryCount = String(data.galleryUrls.length);
      a.dataset.hibV283GetchuId = id;
      const spinner = a.nextElementSibling;
      if (spinner?.classList.contains('hib-v208-spinner') && spinner.dataset.hibV283GetchuSpinner) spinner.remove();
    }
  }
  function spin(id,on) {
    for (const a of anchors(id)) {
      if (a.dataset.hibV283GetchuReady === '1') continue;
      const prior = a.nextElementSibling;
      const isOurs = prior?.classList.contains('hib-v208-spinner') && prior.dataset.hibV283GetchuSpinner;
      if (!on) { if (isOurs) prior.remove(); continue; }
      if (!isOurs) {
        const sp = document.createElement('span');
        sp.className = 'hib-v208-spinner';
        sp.dataset.hibV283GetchuSpinner = '1';
        sp.setAttribute('aria-label','Getchu gallery scanning');
        sp.title = 'Host Imagus Bridge is loading preview images';
        a.after(sp);
      }
    }
  }
  function resolve(target) {
    const existingGallery = read(target.id);
    if (existingGallery) { mark(target.id,existingGallery); return Promise.resolve(existingGallery); }
    if (inflight.has(target.id)) return inflight.get(target.id);
    if (Date.now() < (failedUntil.get(target.id) || 0)) return Promise.resolve(null);
    spin(target.id,true);
    const task = cached(target.id).then(hit=>hit ||
      browser.runtime.sendMessage({type:'hib-v283-resolve-getchu',pageUrl:target.url}))
      .then(result => {
        if (!valid(result,target.id)) {
          console.warn('[HIB Getchu] scan failed',target.id,result?.error || 'invalid result');
          failedUntil.set(target.id,Date.now()+15000);
          return null;
        }
        session.set(target.id,result);
        void browser.runtime.sendMessage({type:'hib292-media-put',key:cacheKey(target.id),value:result}).catch(()=>{});
        mark(target.id,result);
        console.info('[HIB Getchu] READY',target.id,result.galleryUrls.length);
        return result;
      })
      .catch(error=>{failedUntil.set(target.id,Date.now()+15000);console.warn('[HIB Getchu]',String(error));return null})
      .finally(()=>{inflight.delete(target.id);spin(target.id,false)});
    inflight.set(target.id,task);
    return task;
  }
  function open(anchor,result) {
    if (!result) return;
    const renderer = window.__HIB_SHARED_IMAGE_VIEWER__;
    if (!renderer?.open) {console.warn('[HIB Getchu] gallery viewer unavailable');return;}
    // HIB372_GETCHU_VIDEO: use whatever the resolver actually found on the
    // page (any product), not a hardcoded single test item.
    const video=result.video
     ? {url:result.video}
     : null;
    renderer.open({
     mode:'gallery',
     urls:result.galleryUrls,
     index:0,
     anchor,
     video
    });
  }
  document.addEventListener('pointerover',event=>{
    const a = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!a) return;
    const target = normalize(a.href);
    if (!target || (event.relatedTarget instanceof Node && a.contains(event.relatedTarget))) return;
    void resolve(target);
  },true);
  // Capture at window level: do not let generic image-gallery fallback intercept
  // the Getchu product URL as if it were a single image wrapper.
  window.addEventListener('contextmenu', event => {
    if (event.shiftKey) return;
    const a = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const target = a && normalize(a.href);
    if (!target) return;
    event.preventDefault();event.stopImmediatePropagation();
    void resolve(target).then(result=>open(a,result));
  },true);
  function rehydrate(root=document) {
    const ids = new Set();
    for (const a of root.querySelectorAll('a[href*="getchu.com/"]')) {
      const target = normalize(a.href);
      if (target) ids.add(target.id);
    }
    for (const id of ids) {
      const data=read(id);
      if (data) mark(id,data);
      else void cached(id);
    }
  }
  rehydrate();
  let timer = null;
  new MutationObserver(()=>{
    clearTimeout(timer);timer=setTimeout(()=>rehydrate(),250);
  }).observe(document.documentElement,{childList:true,subtree:true});
})();
