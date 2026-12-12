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
  { runAt: "document_start", allFrames: false, js: ["activation_probe.js", "card_detector.js", "image_detection.js", "preview_freeze.js", "hover_video_player.js", "unified_player.js"] },
  { runAt: "document_start", allFrames: false, js: ["hib_shared_image_viewer.js", "hib_sieve_compat.js", "card_still_popup.js", "hib_sankaku_video.js"] },
  { runAt: "document_idle", allFrames: true, js: ["hib_rc411_capture_ui.js"] }
];
/* hib_reddit_video.js is already Reddit-specific by design (Reddit's own post data model, not a generic player type) - kept as its own small
 * registration, gated on the SAME effectiveVideoEnabled check, instead of folding Reddit-only code into the generic groups above. */
const HIB_VID_REDDIT = { runAt: "document_idle", allFrames: false, js: ["hib_reddit_video.js"] };

function hibVidMatches(host) {
  return ["https://" + host + "/*", "https://www." + host + "/*", "http://" + host + "/*", "http://www." + host + "/*"];
}

async function hibVidWantedHosts() {
  let s = {};
  try { s = await browser.storage.local.get(["enabledSites", "siteMediaModes", "hibRc139ScanVideoHosts"]); } catch (e) { return []; }
  const candidates = new Set();
  for (const x of Array.isArray(s.enabledSites) ? s.enabledSites : []) {
    const h = hibVidNorm(typeof x === "string" ? x : (x && (x.host || x.domain)));
    if (h) candidates.add(h);
  }
  for (const k of Object.keys(s.siteMediaModes || {})) { const h = hibVidNorm(k); if (h) candidates.add(h); }
  for (const k of Object.keys(s.hibRc139ScanVideoHosts || {})) { const h = hibVidNorm(k); if (h) candidates.add(h); }
  candidates.add("reddit.com");   // always a candidate so its own registration follows the same enabled/disabled check, never injected unconditionally
  const wanted = [];
  for (const h of candidates) {
    if (!h || !/^[a-z0-9.-]+$/.test(h) || h.includes("..")) continue;
    try { if ((await state(h)).effectiveVideoEnabled) wanted.push(h); } catch (e) {}
  }
  return wanted;
}

/* Inject the groups into tabs that match `host` and are ALREADY open (dynamic contentScripts.register only applies to future navigations/frames). */
async function hibVidInjectOpenTabs(host) {
  let tabs = [];
  try { tabs = await browser.tabs.query({ url: hibVidMatches(host) }); } catch (e) { return; }
  const groups = host === "reddit.com" ? [...HIB_VID_GROUPS, HIB_VID_REDDIT] : HIB_VID_GROUPS;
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
  const wanted = new Set(await hibVidWantedHosts());
  for (const [h, regs] of Array.from(hibVidRegs)) {
    if (!wanted.has(h)) {
      for (const r of regs) { try { await r.unregister(); } catch (e) {} }
      hibVidRegs.delete(h);
    }
  }
  for (const h of wanted) {
    if (hibVidRegs.has(h)) continue;
    const groups = h === "reddit.com" ? [...HIB_VID_GROUPS, HIB_VID_REDDIT] : HIB_VID_GROUPS;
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
      hibVidRegs.set(h, regs);
      await hibVidInjectOpenTabs(h);   // catch tabs already open on this host before it was enabled
    } catch (e) { console.warn("[HIB site-gated] register failed", h, e); for (const r of regs) { try { await r.unregister(); } catch (_) {} } }
  }
  console.log("[HIB site-gated] video-enabled hosts:", Array.from(wanted));
}
let hibVidSyncTimer = null;
browser.storage.onChanged.addListener((ch, area) => {
  if (area !== "local" || !(ch.enabledSites || ch.siteMediaModes || ch.hibRc139ScanVideoHosts)) return;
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
    const registered = hibVidRegs.has(host);
    const files = registered ? (host === "reddit.com" ? [...HIB_VID_GROUPS, HIB_VID_REDDIT] : HIB_VID_GROUPS).flatMap(g => g.js) : [];
    let st = null; try { st = await state(host); } catch (e) {}
    return { host, registered, files, activation: st };
  })();
});
