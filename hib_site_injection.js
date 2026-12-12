"use strict";
/* ===== SITE-GATED CONTENT SCRIPT INJECTION (LOST-FEATURES item 5, 3.1.161) =====
 * The video/card scripts used to be static <all_urls> entries in manifest.json: every page on the Internet got them, whether or not the user had
 * enabled that site. Most of those scripts already refuse to DO anything (fetch, scan, open a player) on a site that is not in the user's enabled
 * list - but they were still loaded and running their own storage/runtime-message checks on every single page, including ones the user never
 * touched. That is what let hib_reddit_video.js's checks run often enough on reddit.com to draw Reddit's 5-minute rate-limit ban before this fix,
 * even though the actual network fetch itself was already gated.
 * This file is the generic per-host registrar: the scripts below are only ever loaded into a tab when `state(host).effectiveVideoEnabled` is true
 * for that host (the exact same check these scripts already make internally at runtime - see activation_background.js). It follows the existing
 * registrar pattern already used for image sites (hibImgSync in hib_img_background.js): register per host, unregister when the host is removed,
 * and inject once into tabs that are ALREADY open on a host when it becomes enabled (dynamic registration only catches future navigations). */
const hibVidRegs = new Map();      // host -> array of ContentScript registration handles
const hibVidNorm = x => String(x || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "").replace(/^www\./, "");

/* Same three run_at/all_frames groupings the static manifest entries used, just with per-host matches instead of <all_urls>. */
const HIB_VID_GROUPS = [
  { runAt: "document_start", allFrames: true, js: ["hib_rc360_mse_observer.js", "hib_rc398_quality.js"] },
  { runAt: "document_start", allFrames: false, js: ["activation_probe.js", "card_detector.js", "preview_freeze.js", "hover_video_player.js", "unified_player.js"] },
  { runAt: "document_start", allFrames: false, js: ["hib_shared_image_viewer.js", "hib_sieve_compat.js", "card_still_popup.js", "hib_sankaku_video.js"] },
  { runAt: "document_idle", allFrames: true, js: ["hib_rc411_capture_ui.js"] }
];
/* hib_reddit_video.js is already Reddit-specific by design (Reddit's own post data model, not a generic player type) - kept as its own small
 * registration, gated on the SAME effectiveVideoEnabled check, instead of folding Reddit-only code into the generic groups above. */
const HIB_VID_REDDIT = { runAt: "document_idle", allFrames: false, js: ["hib_reddit_video.js"] };
/* HIB395_IMAGE_MODE_CARDS: a site with IMAGES on and video off still needs the card finder and the card picture viewer (right-click on a video card
 * shows the real picture from the card's page, read from that page's og:image / video poster). Never the video scripts: no hover scans, no player. */
const HIB_IMG_CARD_GROUPS = [
  { runAt: "document_start", allFrames: false, js: ["card_detector.js"] },
  { runAt: "document_start", allFrames: false, js: ["hib_shared_image_viewer.js", "hib_sieve_compat.js", "card_still_popup.js"] }
];
function hibGroupsFor(host, kind) {
  if (kind === "image") return HIB_IMG_CARD_GROUPS;
  return host === "reddit.com" ? [...HIB_VID_GROUPS, HIB_VID_REDDIT] : HIB_VID_GROUPS;
}

function hibVidMatches(host) {
  return ["https://" + host + "/*", "https://www." + host + "/*", "http://" + host + "/*", "http://www." + host + "/*"];
}

async function hibVidWantedHosts() {
  let s = {};
  try { s = await browser.storage.local.get(["enabledSites", "siteMediaModes", "hibRc139ScanVideoHosts", "hibImageSiteHosts"]); } catch (e) { return []; }
  const candidates = new Set();
  for (const x of Array.isArray(s.enabledSites) ? s.enabledSites : []) {
    const h = hibVidNorm(typeof x === "string" ? x : (x && (x.host || x.domain)));
    if (h) candidates.add(h);
  }
  for (const k of Object.keys(s.siteMediaModes || {})) { const h = hibVidNorm(k); if (h) candidates.add(h); }
  for (const k of Object.keys(s.hibRc139ScanVideoHosts || {})) { const h = hibVidNorm(k); if (h) candidates.add(h); }
  for (const k of Object.keys(s.hibImageSiteHosts || {})) { const h = hibVidNorm(k); if (h) candidates.add(h); }
  candidates.add("reddit.com");   // always a candidate so its own registration follows the same enabled/disabled check, never injected unconditionally
  const wanted = [];
  for (const h of candidates) {
    if (!h || !/^[a-z0-9.-]+$/.test(h) || h.includes("..")) continue;
    try { const st = await state(h); if (st.effectiveVideoEnabled) wanted.push([h, "video"]); else if (st.imageEnabled) wanted.push([h, "image"]); } catch (e) {}
  }
  return wanted;
}

/* Inject the groups into tabs that match `host` and are ALREADY open (dynamic contentScripts.register only applies to future navigations/frames). */
async function hibVidInjectOpenTabs(host, kind) {
  let tabs = [];
  try { tabs = await browser.tabs.query({ url: hibVidMatches(host) }); } catch (e) { return; }
  const groups = hibGroupsFor(host, kind);
  for (const tab of tabs) {
    for (const g of groups) {
      for (const file of g.js) {
        try { await browser.tabs.executeScript(tab.id, { file, runAt: g.runAt, allFrames: g.allFrames }); } catch (e) {}
      }
    }
  }
}

let hibVidSyncQueue = Promise.resolve();
function hibVidSync() {
  hibVidSyncQueue = hibVidSyncQueue.catch(() => {}).then(() => hibVidSyncOnce());
  return hibVidSyncQueue;
}
async function hibVidSyncOnce() {
  const wanted = new Map(await hibVidWantedHosts());   // host -> "video" | "image"
  for (const [h, entry] of Array.from(hibVidRegs)) {
    if (wanted.get(h) !== entry.kind) {
      for (const r of entry.regs) { try { await r.unregister(); } catch (e) {} }
      hibVidRegs.delete(h);
    }
  }
  for (const [h, kind] of wanted) {
    if (hibVidRegs.has(h)) continue;
    const groups = hibGroupsFor(h, kind);
    const regs = [];
    try {
      for (const g of groups) {
        regs.push(await browser.contentScripts.register({
          matches: hibVidMatches(h),
          js: g.js.map(file => ({ file })),
          runAt: g.runAt,
          allFrames: g.allFrames
        }));
      }
      hibVidRegs.set(h, { kind, regs });
      await hibVidInjectOpenTabs(h, kind);   // catch tabs already open on this host before it was enabled
    } catch (e) { console.warn("[HIB site-gated] register failed", h, e); for (const r of regs) { try { await r.unregister(); } catch (_) {} } }
  }
  console.log("[HIB site-gated] hosts:", Array.from(wanted).map(([h, k]) => h + ":" + k));
}
let hibVidSyncTimer = null;
browser.storage.onChanged.addListener((ch, area) => {
  if (area !== "local" || !(ch.enabledSites || ch.siteMediaModes || ch.hibRc139ScanVideoHosts || ch.hibImageSiteHosts)) return;
  clearTimeout(hibVidSyncTimer);
  hibVidSyncTimer = setTimeout(hibVidSync, 300);
});
hibVidSync();

/* Diagnostic read: which groups/files are currently registered for a host, for the "Report a problem" capture (tools.js) and the Diagnostics page -
 * explains at a glance why nothing happens on a site ("not registered: enable Video for this site"). */
browser.runtime.onMessage.addListener(msg => {
  if (msg?.type !== "hib-rc161-injection-state") return undefined;
  return (async () => {
    const host = hibVidNorm(msg.host);
    const entry = hibVidRegs.get(host);
    const registered = !!entry;
    const files = entry ? hibGroupsFor(host, entry.kind).flatMap(g => g.js) : [];
    let st = null; try { st = await state(host); } catch (e) {}
    return { host, registered, files, activation: st };
  })();
});
