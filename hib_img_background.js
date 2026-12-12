/* HIB 3.1.277: Exact configured image-host domain or label-boundary subdomain.
 * Never assume CDN server prefixes. Do not weaken path/protocol/content checks. */
function hib277HostMatches(host, base) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  const b = String(base || "").toLowerCase();
  return h === b || h.endsWith("." + b);
}

/* ===== START IMAGE SECTION - WRAPPED-IMAGE RESOLVERS, BACKGROUND SIDE (hib_img_background.js) =====
 * Brought in from Host_Imagus_Bridge_v2.1.5 (background.js). Everything lives inside ONE function scope so none of its names can collide with the video
 * section's background scripts. Message types answered here: hib-v2-resolve-dlsite, -xxpics, -chain (ouo.io), -imgpv, -generic.
 * One HIB-owned resolver tab at a time (HIB-V218 queue); resolver tabs are inactive and are closed afterwards.
 * Removed from the 2.1.5 file: NHPlayer / 1hanime network capture, site manager, media modes and subtitle fetch (video; rc386 has its own).
 * The NHPlayer helper functions that stay inside the generic resolver are dormant: they only run for nhplayer.com addresses, which the image page script never sends.
 * The source-site list is HIB's image-site list (hibImageSiteHosts) - see the registrar at the end of this file.
 * ===== (original 2.1.5 code follows) ===== */
(() => {
"use strict";

/* ===== START DIAGNOSTIC LOG RING (Tools > Capture Diagnostics) =====
 * Keeps the last 400 add-on log lines ("[HIB ..." only, each cut to 300 characters) in memory so the Capture Diagnostics report can include what the add-on did
 * just before a problem. Memory only; nothing is written to disk and nothing is sent anywhere. The report asks for it with { type: "hib-diag-get-log" }. */
(function () {
  const ring = [];
  for (const k of ["log", "info", "warn", "error"]) {
    const orig = console[k] && console[k].bind(console);
    if (!orig) continue;
    console[k] = (...a) => {
      try {
        const t = a.map(x => (typeof x === "string" ? x : (() => { try { return JSON.stringify(x); } catch (e) { return String(x); } })())).join(" ");
        if (/^\[HIB/.test(t)) {
          ring.push(new Date().toISOString().slice(11, 23) + " " + k + " " + t.slice(0, 300));
          if (ring.length > 400) ring.splice(0, ring.length - 400);
        }
      } catch (e) {}
      return orig(...a);
    };
  }
  browser.runtime.onMessage.addListener(msg => (msg && msg.type === "hib-diag-get-log" ? Promise.resolve({ ok: true, lines: ring.slice() }) : undefined));
})();
/* ===== END DIAGNOSTIC LOG RING ===== */

/* One-card trace producer (store: hib_rc360_diag_bg.js, rc386Push). Records what the resolvers did for the link being worked on: start, retry, result. */
const hibImgTrace = (ev, detail) => { try { if (globalThis.rc386Push) globalThis.rc386Push("RC386_IMG_" + ev, Object.assign({ t: Math.round(performance.now()) }, detail || {})); } catch (e) {} };

/*
 * HIB-V218-GLOBAL-TAB-OWNER
 *
 * Global resolver invariant:
 *
 *   HIB-owned resolver roots <= 1
 *
 * All resolver classes share this queue.
 *
 * Resolver-page children created with target=_blank/window.open are closed.
 */


/* (video network capture / 1hanime Referer rules of 2.1.5 removed: the video section owns them) */
const hibV266NetworkMedia = new Map();

/* HIB-V267-DIAGNOSTIC-TRACKING */
let hibV267LastDiagnosticTabId = null;

const hibV218NativeCreate =
  browser.tabs.create.bind(
    browser.tabs
  );

const hibV218NativeRemove =
  browser.tabs.remove.bind(
    browser.tabs
  );

const hibV218NativeUpdate =
  browser.tabs.update.bind(
    browser.tabs
  );

let hibV218Busy =
  false;

let hibV218OwnedTabId =
  null;

let hibV218LastUserTabId =
  null;

let hibV218Watchdog =
  null;

const hibV218Waiters =
  [];

/* HIB 3.1.251: read-only scheduler diagnostics.
 * No resolver scheduling or tab ownership behavior changed.
 */
globalThis.hib251SchedulerState = async function () {
  const tabs = await browser.tabs.query({});
  const owned = hibV218OwnedTabId;
  return {
    version: browser.runtime.getManifest().version,
    busy: hibV218Busy,
    ownedTabId: owned,
    ownedTabExists: typeof owned === "number" &&
      tabs.some(tab => tab.id === owned),
    queued: hibV218Waiters.length,
    dlsiteBusy: hibImgDlsiteBusy,
    ownedLost: hibImgOwnedLost,
    dlsiteInflight: dlsiteInflight.size,
    dlsiteWorkers: {
      active: hib256DlsiteActive,
      queued: hib256DlsiteQueue.length,
      jobs: Array.from(hib256DlsiteJobs.values(), job => ({
        id: job.serial, product: job.target.productId,
        state: job.state, tabId: job.currentId,
        reopenCount: job.reopenCount
      }))
    },
    activeDlsiteTabs: tabs.filter(tab => {
      try {
        return /(^|\.)dlsite\.com$/i.test(
          new URL(tab.url || tab.pendingUrl || "").hostname
        );
      } catch (_) {
        return false;
      }
    }).map(tab => ({
      id: tab.id,
      status: tab.status
    }))
  };
};

const hibV218Children =
  new Set();

/*
 * HIB-V221-NOOPENER-ORPHAN-GUARD
 *
 * Some image hosts use rel=noopener/window.open in a way that creates a
 * new tab with no openerTabId. Firefox therefore gives the tab no direct
 * parent relationship to the HIB resolver.
 *
 * We record only tabs born while HIB owns a resolver slot. When the root
 * closes, a candidate is removed only if it ended up on the same host as
 * the owned resolver target.
 */
const hibV221PossibleOrphans =
  new Set();

let hibV221OwnedHost =
  "";

let hibV221OwnedWindowId =
  null;

/* IMAGE SECTION - DLSITE TAB REPLACED BY ANOTHER ADD-ON (e.g. a container add-on closes the resolver tab and opens the page again in a new tab).
 * 2.1.5 saw its own tab vanish, released the slot at once and closed the replacement as an "orphan" - both tabs were gone after ~2 s and nothing was read.
 * While a DLsite resolve is running: the vanished owned tab only sets hibImgOwnedLost (no release, no orphan sweep), a tab opened beside the resolver is NOT
 * closed (the resolver adopts it), and the slot is released when the resolve ends (see resolveDlsite below). Without such an add-on nothing changes. */
let hibImgDlsiteBusy = 0;
let hibImgOwnedLost = false;
/* HIB 3.1.252: Missing-root grace period, measured independently
 * of the resolver's normal 20-second gallery timeout. */
let hib252OwnedLostAt = 0;
const HIB252_REPLACEMENT_GRACE_MS = 3500;

async function hibV218Acquire() {
  if (!hibV218Busy) {
    hibV218Busy =
      true;

    return;
  }

  console.log(
    "[HIB v2.1.5 owner] WAITING:",
    "queue=" +
      (hibV218Waiters.length + 1)
  );

  await new Promise(
    resolve => {
      hibV218Waiters.push(
        resolve
      );
    }
  );
}

function hibV218Release(reason) {
  hibImgScheduleSweep();                     /* IMAGE SECTION: stray-tab safety net (defined below) */
  if (hibV218Watchdog) {
    clearTimeout(
      hibV218Watchdog
    );

    hibV218Watchdog =
      null;
  }

  console.log(
    "[HIB v2.1.5 owner] RELEASE:",
    hibV218OwnedTabId,
    reason,
    "queue=" +
      hibV218Waiters.length
  );

  hibV218OwnedTabId =
    null;

  hibV218Children.clear();

  hibV221PossibleOrphans.clear();

  hibV221OwnedHost =
    "";

  hibV221OwnedWindowId =
    null;

  if (hibV218Waiters.length) {
    /* HIB 3.1.250: FIFO scheduling.
     * Requests are already queued by hibV218Acquire().
     * Serve the oldest waiter first; do not starve existing scans.
     * Keep the single-owner lock until tab ownership is refactored.
     */
    const next =
      hibV218Waiters.shift();

    next();

    return;
  }

  hibV218Busy =
    false;
}

async function hibV218CaptureUserTab() {
  try {
    const tabs =
      await browser.tabs.query({
        active:
          true,

        currentWindow:
          true
      });

    if (
      tabs &&
      tabs.length &&
      typeof tabs[0].id ===
        "number"
    ) {
      hibV218LastUserTabId =
        tabs[0].id;
    }
  }
  catch (error) {}
}

async function hibV218RestoreUserTab() {
  if (
    typeof hibV218LastUserTabId !==
      "number"
  ) {
    return;
  }

  try {
    await hibV218NativeUpdate(
      hibV218LastUserTabId,
      {
        active:
          true
      }
    );
  }
  catch (error) {}
}


/*
 * HIB-V270-NHPLAYER-POPUP-HELPER
 */
let hibV270CreatingPopup = false;
let hibV270OriginalWindowId = null;

async function hibV270CreateNHPlayerPopup(safe) {
  const originalUserTabId = hibV218LastUserTabId;
  let originalWindowId = null;

  try {
    if (typeof originalUserTabId === "number") {
      const userTab = await browser.tabs.get(
        originalUserTabId
      );

      originalWindowId = userTab.windowId;
    }
  }
  catch (error) {
    // The previously focused user tab was closed.
  }

  const options = {
    url: "about:blank",
    type: "popup",
    focused: false,
    width: 480,
    height: 320
  };

  if (typeof originalWindowId === "number") {
    try {
      const originalWindow = await browser.windows.get(
        originalWindowId
      );

      if (
        Number.isFinite(originalWindow.left) &&
        Number.isFinite(originalWindow.top)
      ) {
        options.left = originalWindow.left + 100;
        options.top = originalWindow.top + 100;
      }
    }
    catch (error) {
      // Browser chooses popup placement.
    }
  }

  hibV270CreatingPopup = true;
  hibV270OriginalWindowId = originalWindowId;

  let popup = null;
  let tab = null;

  try {
    popup = await browser.windows.create(options);

    tab = popup && Array.isArray(popup.tabs)
      ? popup.tabs[0]
      : null;

    if (
      !tab ||
      typeof tab.id !== "number" ||
      typeof popup.id !== "number" ||
      tab.windowId !== popup.id
    ) {
      throw new Error(
        "NHPlayer popup did not return its owned tab"
      );
    }

    /*
     * Establish root ownership before releasing
     * the popup-creation guard.
     */
    hibV218OwnedTabId = tab.id;

    /*
     * HIB-V271-NHPLAYER-TAB-MUTE
     * Apply Firefox tab muting BEFORE site navigation.
     */
    await browser.tabs.update(tab.id, {
      muted: true
    });

    const hibV271TabState = await browser.tabs.get(tab.id);

    if (
      !hibV271TabState.mutedInfo ||
      hibV271TabState.mutedInfo.muted !== true
    ) {
      throw new Error(
        "NHPlayer tab mute verification failed"
      );
    }

    console.log(
      "[HIB v2.1.5 NHPlayer] TAB MUTED:",
      JSON.stringify({
        tabId: tab.id,
        muted: true
      })
    );

    /*
     * HIB-V271-MUTED-NAVIGATION
     */
    await browser.tabs.update(tab.id, {
      url: safe.url
    });

    console.log(
      "[HIB v2.1.5 NHPlayer] MUTED NAVIGATION STARTED"
    );

    console.log(
      "[HIB v2.1.5 NHPlayer] POPUP CREATED:",
      JSON.stringify({
        tabId: tab.id,
        windowId: popup.id,
        width: 480,
        height: 320,
        active: tab.active === true,
        originalWindowKnown:
          typeof originalWindowId === "number"
      })
    );

    /*
     * Firefox may still focus a newly created
     * popup despite focused:false.
     *
     * Restore the previous window only if
     * the resolver popup received focus.
     */
    if (
      typeof originalWindowId === "number" &&
      originalWindowId !== popup.id
    ) {
      try {
        const focused = await browser.windows.getLastFocused();

        if (
          focused &&
          focused.id === popup.id
        ) {
          await browser.windows.update(
            originalWindowId,
            { focused: true }
          );

          console.log(
            "[HIB v2.1.5 NHPlayer] ORIGINAL WINDOW RESTORED"
          );
        }
      }
      catch (error) {
        console.warn(
          "[HIB v2.1.5 NHPlayer] Focus restoration unavailable:",
          error && error.name
            ? error.name
            : "UnknownError"
        );
      }
    }

    return tab;
  }
  catch (error) {
    /*
     * Close only the popup created by this attempt.
     * Never close an existing user window.
     */
    if (
      popup &&
      typeof popup.id === "number"
    ) {
      try {
        await browser.windows.remove(popup.id);
      }
      catch (closeError) {}
    }

    throw error;
  }
  finally {
    hibV218LastUserTabId = originalUserTabId;
    hibV270CreatingPopup = false;
    hibV270OriginalWindowId = null;
  }
}

/* ===== IMAGE SECTION - TAB-NEVER-STARTED RETRY (new in rc386) =====
 * With very many open tabs Firefox sometimes never starts loading a tab that was created unfocused, so the resolver waits for nothing. Every resolver tab goes
 * through hibV218CreateOwnedTab; right after it is created we wait up to 10 s for its navigation to START (webNavigation.onBeforeNavigate). If it did not, the
 * tab is closed and ONE fresh unfocused tab is opened (only one retry). The owner slot stays held the whole time (the id is cleared before the old tab closes
 * so its removal does not release the slot). */
const HIB_IMG_START_WAIT_MS = 10000;
const hibImgNavStarted = new Set();
browser.webNavigation.onBeforeNavigate.addListener(d => { if (d.frameId === 0) hibImgNavStarted.add(d.tabId); });
browser.tabs.onRemoved.addListener(id => { hibImgNavStarted.delete(id); });
async function hibImgWaitStarted(id) {
  const t0 = Date.now();
  while (Date.now() - t0 < HIB_IMG_START_WAIT_MS) {
    if (hibImgNavStarted.has(id)) return true;
    try { if ((await browser.tabs.get(id)).status === "complete") return true; } catch (e) { return true; }   // tab gone = another add-on (e.g. a container add-on) replaced it: NOT a failed start, the resolver adopts the replacement itself
    await new Promise(r => setTimeout(r, 250));
  }
  return hibImgNavStarted.has(id);
}
async function hibImgEnsureStarted(tab, props) {
  if (/nhplayer\.com|(^|[/.])dlsite\.com/i.test(String(props && props.url))) return tab;       // DLsite (and the dormant video helper): exactly as in 2.1.5, untouched       // dormant video helper path: untouched
  if (await hibImgWaitStarted(tab.id)) return tab;
  try { await browser.tabs.get(tab.id); } catch (e) { return tab; }            // already replaced / closed by someone else: do not open a second tab
  console.warn("[HIB image] resolver tab " + tab.id + " never started loading - reopening once:", props.url);
  hibV218OwnedTabId = null;                                                   // so the removal below does not release the owner slot
  try { await hibV218NativeRemove(tab.id); } catch (e) {}
  const fresh = await hibV218NativeCreate(props);
  if (!fresh || typeof fresh.id !== "number") throw new Error("HIB resolver tab re-creation returned no numeric ID");
  hibV218OwnedTabId = fresh.id;
  hibV221OwnedWindowId = typeof fresh.windowId === "number" ? fresh.windowId : null;
  await hibImgWaitStarted(fresh.id);                                          // second tab: no further retry, the resolver's own timeouts apply
  return fresh;
}

async function hibV218CreateOwnedTab(
  properties
) {
  await hibV218Acquire();

  /* site-down memory (see hibImgMarkDown): a host the probe found down gets no new resolver tab, whichever resolver asks, and a request that waited in the queue
   * gives the slot straight back instead of opening a tab to the dead host */
  if (window.hibImgIsDown && window.hibImgIsDown((properties || {}).url)) {
    hibV218Release("host down (recent probe)");
    throw new Error("Image host is down (recent probe); no resolver tab opened");
  }

  await hibV218CaptureUserTab();

  const safe =
    Object.assign(
      {},
      properties || {},
      {
        active:
          false
      }
    );

  let created;

  try {
    /*
     * HIB-V270-NHPLAYER-DEDICATED-WINDOW
     *
     * Other resolvers retain their previous tab creation.
     */
    const hibV270Host = (() => {
      try {
        return new URL(safe.url || "").hostname.toLowerCase();
      }
      catch (error) {
        return "";
      }
    })();

    created = hibV270Host === "nhplayer.com"
      ? await hibV270CreateNHPlayerPopup(safe)
      : await hibV218NativeCreate(safe);

    if (
      !created ||
      typeof created.id !==
        "number"
    ) {
      throw new Error(
        "HIB resolver tab creation returned no numeric ID"
      );
    }

    hibV218OwnedTabId =
      created.id;

    hibV221OwnedWindowId =
      typeof created.windowId === "number"
        ? created.windowId
        : null;

    hibV221OwnedHost =
      "";

    try {
      hibV221OwnedHost =
        new URL(
          safe.url || ""
        ).hostname.toLowerCase();
    }
    catch (error) {}
    hibImgNoteHost(hibV221OwnedHost);             /* IMAGE SECTION: remember the site for the stray-tab sweep */

    /*
     * HIB-V267-DIAGNOSTIC-ROTATION
     * Retain at most one old diagnostic NHPlayer tab.
     */
    if (
      hibV221OwnedHost === "nhplayer.com" &&
      typeof hibV267LastDiagnosticTabId === "number" &&
      hibV267LastDiagnosticTabId !== created.id
    ) {
      const previousDiagnosticId = hibV267LastDiagnosticTabId;
      hibV267LastDiagnosticTabId = null;

      try {
        await hibV218NativeRemove(previousDiagnosticId);
        console.log(
          "[HIB v2.1.5 NHPlayer] Previous diagnostic tab closed:",
          previousDiagnosticId
        );
      }
      catch (error) {
        // Already closed manually.
      }
    }

    console.log(
      "[HIB v2.1.5 owner] ACQUIRED:",
      created.id,
      safe.url || ""
    );

    console.log(
      "[HIB v2.1.5 owner] target host:",
      hibV221OwnedHost || "(none)"
    );

    /*
     * Emergency cleanup only.
     * Individual resolvers should normally close sooner.
     */
    hibV218Watchdog =
      setTimeout(
        async () => {
          if (
            typeof hibV218OwnedTabId !==
              "number"
          ) {
            return;
          }

          const staleId =
            hibV218OwnedTabId;

          console.warn(
            "[HIB v2.1.5 owner] WATCHDOG closing stale resolver:",
            staleId
          );

          try {
            await hibV218NativeRemove(
              staleId
            );
          }
          catch (error) {
            hibV218Release(
              "watchdog tab already gone"
            );
          }
        },
        /* HIB-V265-NHPLAYER-WATCHDOG-SLACK */
        hibV221OwnedHost === 'nhplayer.com' ? 120000 : 60000
      );

    /* IMAGE SECTION: make sure the unfocused tab really started loading (see hibImgEnsureStarted) */
    created = await hibImgEnsureStarted(created, safe);

    return created;
  }
  catch (error) {
    hibV218Release(
      "create failure"
    );

    throw error;
  }
}

/*
 * Keep track of the most recent real user tab.
 *
 * Resolver roots and resolver children do not replace this value.
 */
browser.tabs.onActivated.addListener(
  activeInfo => {
    /*
     * HIB-V270-POPUP-ACTIVATION-GUARD
     */
    if (
      hibV270CreatingPopup &&
      activeInfo.windowId !== hibV270OriginalWindowId
    ) {
      return;
    }
    if (
      typeof activeInfo.tabId !==
        "number"
    ) {
      return;
    }

    const isResolver =
      activeInfo.tabId ===
        hibV218OwnedTabId;

    const isChild =
      hibV218Children.has(
        activeInfo.tabId
      );

    if (
      !isResolver &&
      !isChild
    ) {
      hibV218LastUserTabId =
        activeInfo.tabId;

      return;
    }


    /*
     * HIB-V266-NHPLAYER-MANUAL-INSPECTION
     * An inactive tab becoming active is a user navigation
     * we must not immediately undo.
     */
    if (
      isResolver &&
      (hibV221OwnedHost === "nhplayer.com" ||
       hibV221OwnedHost === "imagetwist.com")
    ) {
      /* HIB v3.1.271: allow manual inspection of an unfocused
       * ImageTwist resolver tab. Keep the tab lifecycle unchanged.
       */
      console.log(
        "[HIB v3.1.271 owner] Resolver tab selected for inspection:",
        hibV221OwnedHost,
        activeInfo.tabId
      );
      return;
    }

    console.warn(
      "[HIB v2.1.5 owner] resolver attempted focus:",
      activeInfo.tabId
    );

    hibV218RestoreUserTab();
  }
);

/*
 * Any browser tab spawned by the resolver root is resolver fallout.
 * Close it immediately instead of allowing ad/landing/upload tabs to
 * escape HIB ownership.
 */
browser.tabs.onCreated.addListener(
  tab => {
    if (
      !hibV218Busy ||
      typeof tab.id !== "number"
    ) {
      return;
    }

    /*
     * The root onCreated event may occur before tabs.create() resolves and
     * before hibV218OwnedTabId is assigned. Do not classify anything until
     * the owned root ID exists.
     */
    if (
      typeof hibV218OwnedTabId !==
        "number"
    ) {
      return;
    }

    if (
      tab.id ===
        hibV218OwnedTabId
    ) {
      return;
    }
    if (hib256DlsiteTrackedTabs.has(tab.id)) return;

    const sameWindow =
      hibV221OwnedWindowId === null ||
      tab.windowId ===
        hibV221OwnedWindowId;

    const hasOpener =
      typeof tab.openerTabId ===
        "number";

    const rootChild =
      hasOpener &&
      tab.openerTabId ===
        hibV218OwnedTabId;

    const descendant =
      hasOpener &&
      hibV218Children.has(
        tab.openerTabId
      );

    if (
      (rootChild ||
      descendant) &&
      hibImgDlsiteBusy === 0 &&
      hib256DlsiteActive === 0        /* Preserve DLsite replacement tabs while the active HIB256 worker is scanning. */
    ) {
      hibV218Children.add(
        tab.id
      );

      console.warn(
        "[HIB v2.1.5 owner] BLOCK CHILD:",
        tab.id,
        "opener=" +
          tab.openerTabId,
        tab.url || ""
      );

      hibV218NativeRemove(
        tab.id
      )
        .catch(
          () => {}
        )
        .finally(
          () => {
            hibV218Children.delete(
              tab.id
            );

            hibV218RestoreUserTab();
          }
        );

      return;
    }

    /*
     * A resolver page can spawn a rel=noopener target. There is no opener
     * relationship to test, so track it provisionally rather than closing
     * it immediately.
     *
     * It is considered resolver-owned only later, if its final hostname
     * matches the hostname of the HIB resolver target.
     */
    if (
      sameWindow &&
      !hasOpener
    ) {
      hibV221PossibleOrphans.add(
        tab.id
      );

      console.log(
        "[HIB v2.1.5 owner] TRACK POSSIBLE NO-OPENER CHILD:",
        tab.id,
        tab.url || ""
      );
    }
  }
);

async function hibV221SweepNoOpenerOrphans() {
  const ownedHost =
    hibV221OwnedHost;

  const candidates =
    Array.from(
      hibV221PossibleOrphans
    );

  hibV221PossibleOrphans.clear();

  if (
    !ownedHost ||
    !candidates.length
  ) {
    return;
  }

  /*
   * Allow a just-created about:blank/noopener tab enough time to navigate
   * to its image-host landing URL before classification.
   */
  await new Promise(
    resolve => {
      setTimeout(
        resolve,
        750
      );
    }
  );

  for (
    const tabId of
    candidates
  ) {
    let tab;

    try {
      tab =
        await browser.tabs.get(
          tabId
        );
    }
    catch (error) {
      continue;
    }

    if (
      !tab ||
      typeof tab.id !== "number"
    ) {
      continue;
    }
    if (hib256DlsiteTrackedTabs.has(tab.id)) continue;

    let host =
      "";

    try {
      host =
        new URL(
          tab.url || ""
        ).hostname.toLowerCase();
    }
    catch (error) {}

    if (
      !host ||
      host !==
        ownedHost
    ) {
      console.log(
        "[HIB v2.1.5 owner] KEEP unrelated no-opener tab:",
        tabId,
        host || tab.url || ""
      );

      continue;
    }

    console.warn(
      "[HIB v2.1.5 owner] CLOSE escaped no-opener resolver tab:",
      tabId,
      host
    );

    try {
      await hibV218NativeRemove(
        tabId
      );
    }
    catch (error) {}
  }
}
browser.tabs.onRemoved.addListener(
  async tabId => {
    /* HIB-V267-DIAGNOSTIC-CLOSE-TRACKING */
    if (tabId === hibV267LastDiagnosticTabId) {
      hibV267LastDiagnosticTabId = null;
    }
    hibV266NetworkMedia.delete(tabId);
    hibV218Children.delete(
      tabId
    );

    hibV221PossibleOrphans.delete(
      tabId
    );

    if (
      tabId !==
        hibV218OwnedTabId
    ) {
      return;
    }

    if (hibImgDlsiteBusy > 0) {                 /* IMAGE SECTION: DLsite still running - decide at its end, keep the replacement tab */
      hibImgOwnedLost = true;
      hib252OwnedLostAt = Date.now();
      console.warn(
        "[HIB DLsite] Owned resolver tab disappeared:",
        tabId,
        "replacement grace=" + HIB252_REPLACEMENT_GRACE_MS + "ms"
      );
      return;
    }

    await hibV221SweepNoOpenerOrphans();

    hibV221OwnedHost =
      "";

    hibV221OwnedWindowId =
      null;

    hibV218Release(
      "owned resolver closed"
    );
  }
);

console.log(
  "[HIB v2.1.5 owner] global one-tab resolver lock loaded"
);
"use strict";

/*
 * Host Imagus Bridge v2.1.3
 *
 * Background resolver architecture:
 *
 * - No generic wrapper resolver.
 * - No page-load resolution.
 * - One requested target URL -> one inflight resolver.
 * - One HIB-created resolver tab per target.
 * - Poll target DOM every 500 ms.
 * - DLsite waits for a stable gallery.
 * - XXPICS waits for a stable real image.
 * - Resolver-owned tabs are always cleaned up.
 */

const dlsiteInflight =
  new Map();

const dlsiteCache =
  new Map();

/* HIB 3.1.249: persistent DLsite gallery cache.
 * Completed, validated galleries survive extension/background restarts.
 * Ordinary cookie expiration and replacement must not clear them.
 * Explicit cookie deletion invalidates only this DLsite cache namespace.
 */
const HIB249_DLSITE_CACHE_PREFIX = "hib249DlsiteResolvedV1:";
const HIB240_DLSITE_OLD_PREFIX = "hib226DlsiteResolvedV1:";

function hib249DlsiteCacheKey(url) {
  return HIB249_DLSITE_CACHE_PREFIX + encodeURIComponent(url);
}

function hib249ValidDlsiteResult(r, url) {
  return !!(
    r &&
    r.ok === true &&
    r.pageUrl === url &&
    typeof r.mainUrl === "string" &&
    /^https:\/\/img\.dlsite\.jp\//i.test(r.mainUrl) &&
    Array.isArray(r.galleryUrls) &&
    r.galleryUrls.length > 0 &&
    r.galleryUrls.length <= 300 &&
    r.galleryUrls.every(u =>
      typeof u === "string" &&
      /^https:\/\/img\.dlsite\.jp\//i.test(u)
    )
  );
}

async function hib249GetPersistentDlsite(url) {
  const key = hib249DlsiteCacheKey(url);
  const stored = await browser.storage.local.get(key);
  const result = stored[key];
  if (!hib249ValidDlsiteResult(result, url)) return null;
  dlsiteCache.set(url, result);
  console.info("[HIB DLsite cache] Persistent HIT:", url);
  return result;
}

async function hib249SavePersistentDlsite(url, result) {
  if (!hib249ValidDlsiteResult(result, url)) return false;
  await browser.storage.local.set({
    [hib249DlsiteCacheKey(url)]: result
  });
  console.info(
    "[HIB DLsite cache] Persistent SAVED:",
    url, result.galleryUrls.length
  );
  return true;
}

async function hib249ClearPersistentDlsite(reason) {
  dlsiteCache.clear();
  const stored = await browser.storage.local.get(null);
  const keys = Object.keys(stored).filter(key =>
    key.startsWith(HIB249_DLSITE_CACHE_PREFIX)
  );
  if (keys.length) await browser.storage.local.remove(keys);
  console.info(
    "[HIB DLsite cache] Explicit deletion invalidation:",
    reason, keys.length
  );
}

async function hib240PurgeLegacyDlsite() {
  try {
    const stored = await browser.storage.local.get(null);
    const keys = Object.keys(stored).filter(key =>
      key.startsWith(HIB240_DLSITE_OLD_PREFIX) ||
      key.startsWith(HIB249_DLSITE_CACHE_PREFIX)
    );
    if (keys.length) await browser.storage.local.remove(keys);
  } catch (error) {
    console.warn(
      "[HIB DLsite cache] Legacy cleanup failed:",
      String(error)
    );
  }
}
void hib240PurgeLegacyDlsite();

/* HIB 3.1.252: Firefox reports cookie removal with
 * cause="explicit" for website-initiated deletion too.
 * Do not automatically erase extension-owned DLsite galleries
 * when ordinary browsing changes DLsite cookies.
 *
 * Browser website-data clearing cannot be reliably detected
 * from cookies.onChanged alone. Cached galleries remain in
 * extension storage until that storage is explicitly cleared.
 */

const xxpicsInflight =
  new Map();

const xxpicsCache =
  new Map();

function sleep(ms) {
  return new Promise(
    resolve =>
      setTimeout(
        resolve,
        ms
      )
  );
}

function normalizeDlsiteUrl(value) {
  let url;

  try {
    url =
      new URL(value);
  }
  catch (error) {
    return null;
  }

  const host =
    url.hostname
      .toLowerCase()
      .replace(/^www\./, "");

  if (!hib277HostMatches(host, "dlsite.com")) {
    return null;
  }

  // HIB372_DLSITE_ANY_PREFIX: any two-letter DLsite product-id prefix
  // (RJ, VJ, BJ, RE, RG, ...), not just RJ - see hib_img_content.js.
  const match =
    url.pathname.match(
      /\/product_id\/([A-Za-z]{2}\d+)\.html/i
    );

  if (!match) {
    return null;
  }

  const productId =
    match[1].toUpperCase();

  // HIB348_DLSITE_CATEGORY: use the real category segment from the source
  // link; a product that isn't under /maniax/ bounces to the DLsite
  // homepage when rewritten there with a hardcoded category.
  const categoryMatch =
    url.pathname.match(
      /^\/([a-z0-9_-]+)\/work\//i
    );

  const category =
    categoryMatch
      ? categoryMatch[1].toLowerCase()
      : "maniax";

  return {
    productId,

    url:
      "https://www.dlsite.com/" +
      category +
      "/work/=/product_id/" +
      productId +
      ".html"
  };
}

function sameDlsiteProduct(a, b) {
  const aa =
    normalizeDlsiteUrl(a);

  const bb =
    normalizeDlsiteUrl(b);

  return (
    aa &&
    bb &&
    aa.productId === bb.productId
  );
}

async function snapshotExactDlsiteTabs(
  pageUrl
) {
  const tabs =
    await browser.tabs.query({});

  const ids =
    new Set();

  for (
    const tab of
    tabs
  ) {
    if (
      typeof tab.id === "number" &&
      sameDlsiteProduct(
        tab.url || "",
        pageUrl
      )
    ) {
      ids.add(
        tab.id
      );
    }
  }

  return ids;
}

async function adoptExactDlsiteTab(
  pageUrl,
  preexistingIds,
  ownedIds
) {
  const tabs =
    await browser.tabs.query({});

  const candidates =
    tabs.filter(tab => {
      if (
        typeof tab.id !== "number"
      ) {
        return false;
      }

      if (
        preexistingIds.has(
          tab.id
        )
      ) {
        return false;
      }

      if (
        ownedIds.has(
          tab.id
        )
      ) {
        return false;
      }

      return sameDlsiteProduct(
        tab.url || "",
        pageUrl
      );
    });

  if (!candidates.length) {
    return null;
  }

  candidates.sort(
    (a, b) =>
      Number(b.id) -
      Number(a.id)
  );

  return candidates[0];
}

async function inspectDlsite(
  tabId,
  productId
) {
  const inspectPage = pid => {
    function absolute(value) {
      if (!value) {
        return null;
      }

      try {
        return new URL(
          value,
          location.href
        ).href;
      }
      catch (error) {
        return null;
      }
    }

    function filename(value) {
      try {
        return new URL(value)
          .pathname
          .split("/")
          .pop()
          .toUpperCase();
      }
      catch (error) {
        return "";
      }
    }

    function validExtension(name) {
      return (
        name.endsWith(".JPG") ||
        name.endsWith(".JPEG") ||
        name.endsWith(".PNG") ||
        name.endsWith(".WEBP") ||
        name.endsWith(".AVIF")
      );
    }

    const urls =
      new Set();

    function add(value) {
      const url =
        absolute(value);

      if (!url) {
        return;
      }

      if (
        !/^https:\/\/img\.dlsite\.jp\//i.test(
          url
        )
      ) {
        return;
      }

      if (
        !url
          .toUpperCase()
          .includes(
            pid.toUpperCase() +
            "_IMG_"
          )
      ) {
        return;
      }

      urls.add(
        url
      );
    }

    for (
      const img of
      document.querySelectorAll(
        "img"
      )
    ) {
      add(img.currentSrc);
      add(img.src);

      for (
        const attr of [
          "data-src",
          "data-lazy",
          "data-lazy-src",
          "data-original",
          "data-original-src"
        ]
      ) {
        add(
          img.getAttribute(
            attr
          )
        );
      }

      const srcset =
        img.getAttribute(
          "srcset"
        );

      if (srcset) {
        for (
          const item of
          srcset.split(",")
        ) {
          add(
            item
              .trim()
              .split(/\s+/)[0]
          );
        }
      }
    }

    for (
      const source of
      document.querySelectorAll(
        "source"
      )
    ) {
      const srcset =
        source.getAttribute(
          "srcset"
        );

      if (!srcset) {
        continue;
      }

      for (
        const item of
        srcset.split(",")
      ) {
        add(
          item
            .trim()
            .split(/\s+/)[0]
        );
      }
    }

    const productIdUpper =
      pid.toUpperCase();

    const main =
      Array.from(urls)
        .find(url => {
          const name =
            filename(url);

          return (
            name.startsWith(
              productIdUpper +
              "_IMG_MAIN."
            ) &&
            validExtension(name)
          );
        }) ||
      null;

    const gallery =
      [];

    if (main) {
      gallery.push({
        order:
          0,

        url:
          main
      });
    }

    const samplePrefix =
      productIdUpper +
      "_IMG_SMP";

    for (
      const url of
      urls
    ) {
      const name =
        filename(url);

      if (
        !name.startsWith(
          samplePrefix
        ) ||
        !validExtension(name)
      ) {
        continue;
      }

      const remainder =
        name.substring(
          samplePrefix.length
        );

      const dot =
        remainder.indexOf(".");

      if (dot <= 0) {
        continue;
      }

      const numberText =
        remainder.substring(
          0,
          dot
        );

      if (
        !/^\d+$/.test(
          numberText
        )
      ) {
        continue;
      }

      gallery.push({
        order:
          Number(numberText),

        url
      });
    }

    /* 3.0.7.14: ONE picture per number. The page lists the same sample picture several times under different addresses (modpub / resize paths,
     * .jpg / .webp, protocol or query differences), which showed 21 pictures for 11. The best address of each number is kept: the original-size path
     * (/modpub/), not a /resize/ copy, a jpg / png / jpeg before a webp / avif; ties keep the first one found. */
    const unique =
      new Map();

    const quality = url => {
      const u = url.toUpperCase();
      return (u.includes("/MODPUB/") ? 4 : 0) +
        (u.includes("/RESIZE/") ? -4 : 0) +
        (/\.(?:JPG|JPEG|PNG)(?:[?#]|$)/.test(u) ? 2 : 0) +
        (u.includes("?") ? -1 : 0);
    };

    for (
      const item of
      gallery
    ) {
      const key = "n" + item.order;
      const have = unique.get(key);
      if (!have || quality(item.url) > quality(have.url)) {
        unique.set(key, item);
      }
    }

    const galleryUrls =
      Array.from(
        unique.values()
      )
        .sort(
          (a, b) =>
            a.order -
            b.order
        )
        .map(
          item =>
            item.url
        );


    // HIB343_DLSITE_VIDEO: discover explicit HTTPS MP4 sources.
    const videoSource = (() => {
      const candidates = [];
      for (const el of document.querySelectorAll(
        'video[src],video source[src],video[data-src],'
        + 'video source[data-src],meta[property="og:video"],'
        + 'meta[property="og:video:url"]'
      )) {
        const value = el.getAttribute("src")
          || el.getAttribute("data-src")
          || el.getAttribute("content");
        if (value) candidates.push(value);
      }
      for (const raw of candidates) {
        try {
          const u = new URL(raw, location.href);
          if (u.protocol !== "https:") continue;
          if (!/(?:^|\.)dlsite\.(?:com|jp)$/i.test(u.hostname)) continue;
          if (!/\.mp4$/i.test(u.pathname)) continue;
          return {url:u.href};
        } catch (_) {}
      }
      // HIB344_CHOBIT: source-derived embed, not a guessed URL.
      for (const frame of document.querySelectorAll("iframe")) {
        const raw = frame.getAttribute("src")
          || frame.getAttribute("data-src")
          || frame.getAttribute("data-lazy-src");
        if (!raw) continue;
        try {
          const u = new URL(raw, location.href);
          if (u.protocol !== "https:") continue;
          if (!["chobit.cc","www.chobit.cc"].includes(
                u.hostname.toLowerCase())) continue;
          if (!/^\/embed\/[a-z0-9/_-]+\/?$/i.test(u.pathname))
            continue;
          return {embed:u.href};
        } catch (_) {}
      }
      return null;
    })();

    return {
      href:
        location.href,

      title:
        document.title || "",

      readyState:
        document.readyState,

      mainUrl:
        main,

      galleryUrls,
      videoPreview: videoSource,

      imageCount:
        document.images.length
    };
  };

  const code =
    "(" +
    inspectPage.toString() +
    ")(" +
    JSON.stringify(
      productId
    ) +
    ")";

  const result =
    await browser.tabs.executeScript(
      tabId,
      {
        runAt:
          "document_end",

        code
      }
    );

  return (
    result &&
    result.length
  )
    ? result[0]
    : null;
}


/* HIB344_CHOBIT: resolve optional DLsite Chobit preview.
 * No extra tab, video-file download, or synthetic product URL.
 * Failure leaves the existing image gallery unchanged.
 */
/* HIB347_LATE_CHOBIT: inspect after images load.
 * Late iframe injection must not discard a valid image gallery.
 */
async function hib347LateDlsiteVideo(tabId, productId, early) {
  if (early) return early;
  // HIB350_VIDEO_RETRY: 8 attempts over ~5.6s - a heavily ad-tracked page
  // (dozens of analytics/ad scripts still loading) can push chobit's own
  // embed iframe several seconds past the point the image gallery settles.
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const latest = await inspectDlsite(tabId, productId);
      if (latest && latest.videoPreview) {
        console.info("[HIB347] LATE VIDEO FOUND", productId, attempt);
        return latest.videoPreview;
      }
    } catch (error) {
      console.debug("[HIB347] video inspection pending",
        productId, String(error));
    }
    if (attempt < 7)
      await new Promise(resolve => setTimeout(resolve, 700));
  }
  console.info("[HIB347] NO VIDEO AFTER RECHECK", productId);
  return null;
}

async function hib344ResolveDlsiteVideo(candidate) {
  if (!candidate) return null;
  if (candidate.url && !candidate.embed) return candidate;

  try {
    const embed = new URL(candidate.embed);
    if (embed.protocol !== "https:" ||
        !["chobit.cc","www.chobit.cc"].includes(
          embed.hostname.toLowerCase()) ||
        !/^\/embed\/[a-z0-9/_-]+\/?$/i.test(embed.pathname))
      return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let response;
    try {
      response = await fetch(embed.href, {
        method:"GET",
        credentials:"omit",
        redirect:"follow",
        signal:controller.signal
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) return null;
    const finalUrl = new URL(response.url);
    if (!["chobit.cc","www.chobit.cc"].includes(
          finalUrl.hostname.toLowerCase()))
      return null;

    const html = await response.text();
    if (html.length > 300000) return null;

    const doc = new DOMParser().parseFromString(
      html, "text/html"
    );
    const sources = [...doc.querySelectorAll("video source[src]")]
      .map(el => {
        try {
          const u = new URL(el.getAttribute("src"), embed.href);
          if (u.protocol !== "https:" ||
              u.hostname.toLowerCase() !== "file.chobit.cc" ||
              !/\.mp4$/i.test(u.pathname))
            return null;
          return {
            url:u.href,
            preferred:el.getAttribute("data-default") === "true",
            width:Number(el.getAttribute("data-width")) || 0
          };
        } catch (_) {
          return null;
        }
      }).filter(Boolean);

    if (!sources.length) return null;

    // Chobit's own default quality wins.
    const selected = sources.find(s => s.preferred)
      || sources.find(s => s.width === 1280)
      || sources[0];

    let poster;
    const rawPoster =
      doc.querySelector("video[data-poster]")
        ?.getAttribute("data-poster")
      || doc.querySelector('meta[itemprop="thumbnailUrl"]')
        ?.getAttribute("content");

    if (rawPoster) {
      try {
        const u = new URL(rawPoster, embed.href);
        if (u.protocol === "https:" &&
            u.hostname.toLowerCase() === "file.chobit.cc" &&
            /\.(?:jpe?g|png|webp)$/i.test(u.pathname))
          poster = u.href;
      } catch (_) {}
    }

    console.info("[HIB Chobit] MP4 discovered", {
      embed:embed.pathname,
      quality:selected.width,
      poster:!!poster
    });

    return {url:selected.url,poster};
  } catch (error) {
    console.info("[HIB Chobit] No usable preview",
      String(error).slice(0,120));
    return null;
  }
}

/* IMAGE SECTION: loads every picture address inside the resolver tab itself (so the browser has them in cache with the DLsite referrer) and answers when all are
 * loaded or failed, or after 15 s. Never throws: a problem here only means "do not wait". */
async function hibImgDlsiteWaitImages(tabId, mainUrl, gallery) {
  const t0 = Date.now();
  try {
    const urls = Array.from(new Set([mainUrl].concat(Array.isArray(gallery) ? gallery : []).filter(u => typeof u === "string" && /^https:\/\/img\.dlsite\.jp\//i.test(u))));
    if (!urls.length) return 0;
    const code = "new Promise(res => { const urls = " + JSON.stringify(urls) + "; let n = 0, ok = 0; const done = () => { if (++n >= urls.length) res(ok); }; " +
      "for (const u of urls) { const i = new Image(); i.onload = () => { ok++; done(); }; i.onerror = done; i.src = u; } setTimeout(() => res(ok), 14000); })";
    const out = await Promise.race([
      browser.tabs.executeScript(tabId, { code }),
      new Promise(r => setTimeout(() => r([-1]), 15000))
    ]);
    console.log("[HIB image] DLsite pictures loaded in the resolver tab:", out && out[0], "of", urls.length);
    const left = 5000 - (Date.now() - t0);                                     // the tab stays open at least 5 s after the pictures are found
    if (left > 0) await new Promise(r => setTimeout(r, left));
    return out && out[0];
  }
  catch (e) { return 0; }
}

async function resolveDlsite(pageUrl) {
  /* HIB 256: DLsite jobs no longer use the global resolver owner. */
  hibImgTrace("RESOLVE_START", { key: pageUrl, kind: "dlsite" });
  try {
    const r = await hib256QueueDlsite(pageUrl);
    hibImgTrace("RESOLVE_DONE", { key: pageUrl, kind: "dlsite", ok: !!(r && r.ok !== false), images: r && r.gallery ? r.gallery.length : undefined });
    return r;
  }
  catch (error) { hibImgTrace("RESOLVE_FAILED", { key: pageUrl, kind: "dlsite", error: String(error && error.message || error).slice(0, 160) }); throw error; }
}
async function resolveDlsiteCore(
  pageUrl
) {
  const target =
    normalizeDlsiteUrl(
      pageUrl
    );

  /* HIB 3.1.253: The source website owns gallery caching.
   * A missing origin cache entry requires a fresh scan.
   */

  const preexistingIds =
    await snapshotExactDlsiteTabs(
      target.url
    );

  const created =
    await hibV218CreateOwnedTab({
      url:
        target.url,

      active:
        false
    });

  if (
    !created ||
    typeof created.id !==
      "number"
  ) {
    throw new Error(
      "DLsite resolver tab creation failed"
    );
  }

  let resolverTabId =
    created.id;

  const ownedIds =
    new Set([
      created.id
    ]);

  const started =
    Date.now();

  let lastSignature =
    "";

  let stablePolls =
    0;

  let lastInfo =
    null;

  console.log(
    "[HIB v2.1.5 background] DLsite polling started:",
    target.url
  );

  try {
    while (
      Date.now() - started <
      20000
    ) {
      /* HIB 3.1.252: An owned tab disappeared and was not
       * replaced. Stop this scan instead of retaining the sole
       * resolver slot for the remaining timeout.
       * The adoption check continues during the grace period.
       */
      if (
        hibImgOwnedLost &&
        hib252OwnedLostAt > 0 &&
        Date.now() - hib252OwnedLostAt >=
          HIB252_REPLACEMENT_GRACE_MS
      ) {
        console.warn(
          "[HIB DLsite] Replacement not found; aborting stalled scan:",
          target.url
        );
        break;
      }

      let liveTab =
        null;

      try {
        liveTab =
          await browser.tabs.get(
            resolverTabId
          );
      }
      catch (error) {}

      if (
        !liveTab ||
        !sameDlsiteProduct(
          liveTab.url || "",
          target.url
        )
      ) {
        const adopted =
          await adoptExactDlsiteTab(
            target.url,
            preexistingIds,
            ownedIds
          );

        if (adopted) {
          resolverTabId =
            adopted.id;
          /* HIB 3.1.252: Successful replacement adoption
           * cancels the missing-tab grace period. */
          if (hibImgOwnedLost) {
            hibV218OwnedTabId = adopted.id;
            hibImgOwnedLost = false;
            hib252OwnedLostAt = 0;
          }

          ownedIds.add(
            adopted.id
          );

          console.log(
            "[HIB v2.1.5 background] DLsite adopted replacement tab:",
            resolverTabId
          );
        }
      }

      try {
        const info =
          await inspectDlsite(
            resolverTabId,
            target.productId
          );

        if (info) {
          lastInfo =
            info;

          const gallery =
            Array.isArray(
              info.galleryUrls
            )
              ? info.galleryUrls
              : [];

          console.log(
            "[HIB v2.1.5 background] DLsite poll:",
            Math.floor(
              (
                Date.now() -
                started
              ) / 500
            ),
            "gallery=" +
              gallery.length,
            "main=" +
              Boolean(
                info.mainUrl
              )
          );

          if (
            info.mainUrl &&
            gallery.length > 0
          ) {
            const signature =
              JSON.stringify(
                gallery
              );

            if (
              signature ===
              lastSignature
            ) {
              stablePolls +=
                1;
            }
            else {
              lastSignature =
                signature;

              stablePolls =
                1;
            }

            /*
             * Three identical 500 ms observations means the actual
             * gallery has stopped changing for approximately 1.5 s.
             *
             * We publish immediately at that point instead of imposing
             * an arbitrary post-resolution sleep.
             */
            if (
              stablePolls >= 3
            ) {
              /* IMAGE SECTION (the ONLY change to the 2.1.5 DLsite resolver): keep the resolver tab open until the pictures have really LOADED in it
               * (main + gallery, 15 s at most, and never less than 5 s), then publish. Closing at once left the pictures unloaded so the popup could not show them. */
              await hibImgDlsiteWaitImages(resolverTabId, info.mainUrl, gallery);
              const result = {
                ok:
                  true,

                pageUrl:
                  target.url,

                productId:
                  target.productId,

                mainUrl:
                  info.mainUrl,

                galleryUrls:
                  gallery,
                videoPreview: await hib344ResolveDlsiteVideo(
                  await hib347LateDlsiteVideo(
                    resolverTabId, target.productId, info.videoPreview
                  )
                ),

                pollCount:
                  Math.floor(
                    (
                      Date.now() -
                      started
                    ) / 500
                  ),

                resolverDocumentUrl:
                  info.href
              };

              /* Cached by source-site content script. */

              console.log(
                "[HIB v2.1.5 background] DLsite ACTUAL PICTURES READY:",
                gallery.length,
                target.url
              );

              return result;
            }
          }
          else {
            lastSignature =
              "";

            stablePolls =
              0;
          }
        }
      }
      catch (error) {
        console.debug(
          "[HIB v2.1.5 background] DLsite poll waiting:",
          String(error)
        );
      }

      await sleep(
        500
      );
    }

    if (hibImgOwnedLost && hib252OwnedLostAt > 0) {
      throw new Error(
        "DLsite resolver tab disappeared without a replacement"
      );
    }

    throw new Error(
      "DLsite pictures did not become ready before timeout. Last result: " +
      JSON.stringify(
        lastInfo
      )
    );
  }
  finally {
    for (
      const tabId of
      ownedIds
    ) {
      if (
        preexistingIds.has(
          tabId
        )
      ) {
        continue;
      }

      try {
        await browser.tabs.remove(
          tabId
        );
      }
      catch (error) {}
    }
  }
}

/* HIB 3.1.256 — DLsite-only, two-slot FIFO scan workers.
 * Independent of the legacy global owner lock used by other image hosts.
 * A job owns only the tab IDs it created or positively adopted.
 */
const hib256DlsiteQueue = [];
const hib256DlsiteJobs = new Map();
const hib256DlsiteTrackedTabs = new Set();
const HIB256_DLSITE_SLOTS = 2;
const HIB256_SCAN_MS = 35000;
const HIB256_REPLACE_WAIT_MS = 3500;
let hib256DlsiteActive = 0;
let hib256DlsiteSerial = 0;

function hib256QueueDlsite(pageUrl) {
  const target = normalizeDlsiteUrl(pageUrl);
  if (!target) return Promise.reject(new Error("Invalid DLsite product URL"));
  return new Promise((resolve, reject) => {
    const job = {
      serial: ++hib256DlsiteSerial,
      target, resolve, reject,
      state: "queued", currentId: null, windowId: null,
      knownIds: new Set(), preexisting: new Set(),
      reopenCount: 0
    };
    hib256DlsiteJobs.set(job.serial, job);
    hib256DlsiteQueue.push(job);
    hib256DispatchDlsite();
  });
}

function hib256DispatchDlsite() {
  while (hib256DlsiteActive < HIB256_DLSITE_SLOTS && hib256DlsiteQueue.length) {
    const job = hib256DlsiteQueue.shift();
    hib256DlsiteActive++;
    job.state = "running";
    console.info("[HIB 256 DLsite] START", job.serial, job.target.productId,
      "active=", hib256DlsiteActive, "queued=", hib256DlsiteQueue.length);
    /* The separate async task always releases its own slot, even if a
     * content sender has navigated away or the resolver tab has vanished. */
    void (async () => {
      try { job.resolve(await hib256RunDlsiteJob(job)); }
      catch (error) { job.reject(error); }
      finally {
        job.state = "finished";
        hib256DlsiteJobs.delete(job.serial);
        hib256DlsiteActive--;
        hib256DispatchDlsite();
      }
    })();
  }
}

async function hib256GetTab(id) {
  if (!Number.isInteger(id)) return null;
  try { return await browser.tabs.get(id); }
  catch (_) { return null; }
}

async function hib256CreateDlsiteTab(job) {
  const tab = await browser.tabs.create({url: job.target.url, active: false});
  if (!tab || !Number.isInteger(tab.id))
    throw new Error("DLsite tab creation returned no tab ID");
  job.currentId = tab.id;
  job.windowId = tab.windowId;
  job.knownIds.add(tab.id);
  hib256DlsiteTrackedTabs.add(tab.id);
  console.info("[HIB 256 DLsite] OPEN", job.serial, tab.id, job.target.productId);
  return tab;
}

/* A container extension can close our initial tab and create a replacement.
 * Only consider tabs absent before the scan, in the same window, with the
 * EXACT RJ product, not owned by a different HIB DLsite job, and inactive.
 * Never adopt/close tabs that the user already had open. */
async function hib256FindReplacement(job) {
  const tabs = await browser.tabs.query({});
  const matches = tabs.filter(tab =>
    Number.isInteger(tab.id) &&
    !job.preexisting.has(tab.id) &&
    !job.knownIds.has(tab.id) &&
    !hib256DlsiteTrackedTabs.has(tab.id) &&
    sameDlsiteProduct(tab.url || tab.pendingUrl || "", job.target.url)
  ).sort((a,b) => b.id - a.id);
  if (!matches.length) {
    console.warn("[HIB 256 DLsite] REPLACEMENT DIAGNOSTICS", job.serial,
      tabs.filter(tab => Number.isInteger(tab.id) &&
        !job.preexisting.has(tab.id) &&
        !job.knownIds.has(tab.id))
      .map(tab => ({
        id: tab.id,
        windowId: tab.windowId,
        active: tab.active,
        url: (() => {
          try {
            const u = new URL(tab.url || tab.pendingUrl || "");
            return u.hostname + u.pathname;
          } catch (_) { return "(unavailable)"; }
        })(),
        pendingUrl: (() => {
          try {
            const u = new URL(tab.pendingUrl || "");
            return u.hostname + u.pathname;
          } catch (_) { return "(unavailable)"; }
        })()
      })).slice(0, 20));
    return null;
  }
  const tab = matches[0];
  job.currentId = tab.id;
  job.knownIds.add(tab.id);
  hib256DlsiteTrackedTabs.add(tab.id);
  console.info("[HIB 256 DLsite] ADOPT", job.serial, tab.id);
  return tab;
}

async function hib256RunDlsiteJob(job) {
  const {target} = job;
  const begun = Date.now();
  let lastInfo = null;
  let signature = "";
  let stable = 0;
  let lostAt = 0;
  try {
    const existing = await browser.tabs.query({});
    for (const tab of existing) {
      if (Number.isInteger(tab.id)) job.preexisting.add(tab.id);
    }
    await hib256CreateDlsiteTab(job);
    while (Date.now() - begun < HIB256_SCAN_MS) {
      let tab = await hib256GetTab(job.currentId);
      if (tab && !sameDlsiteProduct(tab.url || tab.pendingUrl || "", target.url)) {
        /* about:blank is normal during navigation; don't discard a
         * tab that is still loading the requested product. */
        if (tab.url && tab.url !== "about:blank" &&
            tab.status === "complete") {
          console.warn("[HIB 256 DLsite] unexpected page", job.serial, tab.url);
        }
      }
      if (!tab) {
        if (!lostAt) {
          lostAt = Date.now();
          console.warn("[HIB 256 DLsite] LOST", job.serial, job.currentId);
        }
        const adopted = await hib256FindReplacement(job);
        if (adopted) {
          tab = adopted;
          lostAt = 0;
          stable = 0;
          signature = "";
        } else if (Date.now() - lostAt >= HIB256_REPLACE_WAIT_MS) {
          throw new Error("DLsite replacement tab not found; refusing to open duplicate");
        }
      } else {
        lostAt = 0;
        try {
          const info = await inspectDlsite(job.currentId, target.productId);
          if (info) {
            lastInfo = info;
            const gallery = Array.isArray(info.galleryUrls) ? info.galleryUrls : [];
            if (info.mainUrl && gallery.length) {
              const next = JSON.stringify(gallery);
              stable = signature === next ? stable + 1 : 1;
              signature = next;
              if (stable >= 3) {
                await hibImgDlsiteWaitImages(job.currentId, info.mainUrl, gallery);
                console.info("[HIB 256 DLsite] READY", job.serial, gallery.length);
                return {
                  ok: true, pageUrl: target.url, productId: target.productId,
                  mainUrl: info.mainUrl, galleryUrls: gallery,
                  videoPreview: await hib344ResolveDlsiteVideo(
                    await hib347LateDlsiteVideo(
                      job.currentId, target.productId, info.videoPreview
                    )
                  ),
                  pollCount: Math.floor((Date.now() - begun) / 500),
                  resolverDocumentUrl: info.href
                };
              }
            } else {
              signature = "";
              stable = 0;
            }
          }
        } catch (error) {
          console.debug("[HIB 256 DLsite] DOM pending", job.serial, String(error));
        }
      }
      await sleep(500);
    }
    throw new Error("DLsite gallery timeout (language/consent page or images unavailable): " +
      String(lastInfo && lastInfo.href || target.url));
  } finally {
    /* Keep cleanup bounded and local. No shared owner lock is released here. */
    for (const id of job.knownIds) {
      hib256DlsiteTrackedTabs.delete(id);
      if (job.preexisting.has(id)) continue;
      try {
        const tab = await browser.tabs.get(id);
        if (tab.active) {
          console.warn("[HIB 256 DLsite] KEEP active tab", job.serial, id);
          continue;
        }
        await browser.tabs.remove(id);
      } catch (_) {}
    }
    console.info("[HIB 256 DLsite] DONE", job.serial,
      "active=", hib256DlsiteActive - 1);
  }
}


function normalizeXxPicsUrl(value) {
  let url;

  try {
    url =
      new URL(value);
  }
  catch (error) {
    return null;
  }

  const host =
    url.hostname
      .toLowerCase()
      .replace(/^www\./, "");

  if (!hib277HostMatches(host, "xxpics.org")) {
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
    productId,

    url:
      "https://xxpics.org/cover-" +
      productId.toLowerCase() +
      "/"
  };
}

async function inspectXxPics(
  tabId,
  productId
) {
  const inspectPage = pid => {
    function absolute(value) {
      if (!value) {
        return null;
      }

      try {
        const url =
          new URL(
            value,
            location.href
          );

        if (
          url.protocol !== "http:" &&
          url.protocol !== "https:"
        ) {
          return null;
        }

        return url.href;
      }
      catch (error) {
        return null;
      }
    }

    function imageLike(value) {
      return (
        /\.(?:jpe?g|png|webp|gif|avif)(?:$|[?#])/i.test(
          value || ""
        )
      );
    }

    const candidates =
      new Map();

    function add(
      value,
      score,
      source,
      width,
      height
    ) {
      const url =
        absolute(value);

      if (
        !url ||
        !imageLike(url)
      ) {
        return;
      }

      let finalScore =
        Number(score || 0);

      const lower =
        url.toLowerCase();

      if (
        lower.includes(
          pid.toLowerCase()
        )
      ) {
        finalScore +=
          30000;
      }

      const w =
        Number(width || 0);

      const h =
        Number(height || 0);

      if (
        w >= 200 ||
        h >= 200
      ) {
        finalScore +=
          10000;
      }

      if (
        w > 0 &&
        h > 0
      ) {
        finalScore +=
          Math.min(
            20000,
            Math.floor(
              (w * h) /
              100
            )
          );
      }

      const existing =
        candidates.get(
          url
        );

      if (
        !existing ||
        finalScore >
          existing.score
      ) {
        candidates.set(
          url,
          {
            url,
            score:
              finalScore,

            source,

            width:
              w,

            height:
              h
          }
        );
      }
    }

    const og =
      document.querySelector(
        'meta[property="og:image"]'
      );

    if (og) {
      add(
        og.content,
        15000,
        "og:image",
        0,
        0
      );
    }

    const ogSecure =
      document.querySelector(
        'meta[property="og:image:secure_url"]'
      );

    if (ogSecure) {
      add(
        ogSecure.content,
        15500,
        "og:image:secure_url",
        0,
        0
      );
    }

    const twitter =
      document.querySelector(
        'meta[name="twitter:image"],meta[property="twitter:image"]'
      );

    if (twitter) {
      add(
        twitter.content,
        14000,
        "twitter:image",
        0,
        0
      );
    }

    for (
      const img of
      document.querySelectorAll(
        "img"
      )
    ) {
      const width =
        img.naturalWidth ||
        img.width ||
        0;

      const height =
        img.naturalHeight ||
        img.height ||
        0;

      add(
        img.currentSrc,
        5000,
        "img.currentSrc",
        width,
        height
      );

      add(
        img.src,
        4500,
        "img.src",
        width,
        height
      );

      for (
        const attr of [
          "data-src",
          "data-lazy-src",
          "data-original",
          "data-original-src"
        ]
      ) {
        add(
          img.getAttribute(
            attr
          ),
          4000,
          attr,
          width,
          height
        );
      }
    }

    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      if (
        imageLike(
          anchor.href
        )
      ) {
        add(
          anchor.href,
          6000,
          "image-anchor",
          0,
          0
        );
      }
    }

    const ordered =
      Array.from(
        candidates.values()
      )
        .sort(
          (a, b) =>
            b.score -
            a.score
        );

    return {
      href:
        location.href,

      title:
        document.title || "",

      readyState:
        document.readyState,

      fullUrl:
        ordered.length
          ? ordered[0].url
          : null,

      source:
        ordered.length
          ? ordered[0].source
          : null,

      candidates:
        ordered.slice(
          0,
          10
        )
    };
  };

  const code =
    "(" +
    inspectPage.toString() +
    ")(" +
    JSON.stringify(
      productId
    ) +
    ")";

  const result =
    await browser.tabs.executeScript(
      tabId,
      {
        runAt:
          "document_end",

        code
      }
    );

  return (
    result &&
    result.length
  )
    ? result[0]
    : null;
}

async function resolveXxPics(
  pageUrl
) {
  const target =
    normalizeXxPicsUrl(
      pageUrl
    );

  if (!target) {
    throw new Error(
      "Invalid XXPICS URL"
    );
  }

  if (
    xxpicsCache.has(
      target.url
    )
  ) {
    return xxpicsCache.get(
      target.url
    );
  }

  const tab =
    await hibV218CreateOwnedTab({
      url:
        target.url,

      active:
        false
    });

  if (
    !tab ||
    typeof tab.id !==
      "number"
  ) {
    throw new Error(
      "XXPICS resolver tab creation failed"
    );
  }

  const tabId =
    tab.id;

  const started =
    Date.now();

  let lastUrl =
    "";

  let stablePolls =
    0;

  let lastInfo =
    null;

  console.log(
    "[HIB v2.1.5 background] XXPICS polling started:",
    target.url
  );

  try {
    while (
      Date.now() - started <
      15000
    ) {
      try {
        const info =
          await inspectXxPics(
            tabId,
            target.productId
          );

        if (info) {
          lastInfo =
            info;

          console.log(
            "[HIB v2.1.5 background] XXPICS poll:",
            Math.floor(
              (
                Date.now() -
                started
              ) / 500
            ),
            info.fullUrl || "waiting"
          );

          if (
            info.fullUrl
          ) {
            if (
              info.fullUrl ===
              lastUrl
            ) {
              stablePolls +=
                1;
            }
            else {
              lastUrl =
                info.fullUrl;

              stablePolls =
                1;
            }

            /*
             * Two equal observations = stable for approximately 1 second.
             */
            if (
              stablePolls >= 2
            ) {
              const result = {
                ok:
                  true,

                pageUrl:
                  target.url,

                productId:
                  target.productId,

                fullUrl:
                  info.fullUrl,

                source:
                  info.source,

                candidates:
                  info.candidates
              };

              xxpicsCache.set(
                target.url,
                result
              );

              console.log(
                "[HIB v2.1.5 background] XXPICS ACTUAL PICTURE READY:",
                info.fullUrl
              );

              return result;
            }
          }
          else {
            lastUrl =
              "";

            stablePolls =
              0;
          }
        }
      }
      catch (error) {
        console.debug(
          "[HIB v2.1.5 background] XXPICS poll waiting:",
          String(error)
        );
      }

      await sleep(
        500
      );
    }

    throw new Error(
      "XXPICS picture did not become ready before timeout. Last result: " +
      JSON.stringify(
        lastInfo
      )
    );
  }
  finally {
    try {
      await browser.tabs.remove(
        tabId
      );
    }
    catch (error) {}
  }
}

browser.runtime.onMessage.addListener(
  message => {
    if (
      !message ||
      message.type !==
        "hib-v2-resolve-dlsite"
    ) {
      return undefined;
    }

    const target =
      normalizeDlsiteUrl(
        message.pageUrl
      );

    if (!target) {
      return Promise.resolve({
        ok:
          false,

        error:
          "Rejected non-DLsite URL"
      });
    }

    if (
      dlsiteInflight.has(
        target.url
      )
    ) {
      return dlsiteInflight.get(
        target.url
      );
    }

    const job =
      resolveDlsite(
        target.url
      )
        .catch(error => ({
          ok:
            false,

          error:
            String(error)
        }))
        .finally(() => {
          dlsiteInflight.delete(
            target.url
          );
        });

    dlsiteInflight.set(
      target.url,
      job
    );

    return job;
  }
);

browser.runtime.onMessage.addListener(
  message => {
    if (
      !message ||
      message.type !==
        "hib-v2-resolve-xxpics"
    ) {
      return undefined;
    }

    const target =
      normalizeXxPicsUrl(
        message.pageUrl
      );

    if (!target) {
      return Promise.resolve({
        ok:
          false,

        error:
          "Rejected non-XXPICS URL"
      });
    }

    if (
      xxpicsInflight.has(
        target.url
      )
    ) {
      return xxpicsInflight.get(
        target.url
      );
    }

    const job =
      resolveXxPics(
        target.url
      )
        .catch(error => ({
          ok:
            false,

          error:
            String(error)
        }))
        .finally(() => {
          xxpicsInflight.delete(
            target.url
          );
        });

    xxpicsInflight.set(
      target.url,
      job
    );

    return job;
  }
);

console.log(
  "[HIB v2.1.5 background] loaded"
);
/*
 * HIB-V211-CHAIN-BACKGROUND
 *
 * Isolated short-link chain resolver.
 *
 * Initial supported entry point:
 *   ouo.io
 *
 * Supported terminal/image hosts:
 *   TurboImageHost / turboimg.net
 *   imagehost.website
 *   OrangePix
 *   ImgPV
 *
 * Rules:
 * - one original URL -> one inflight job
 * - one HIB-created resolver tab
 * - poll every 500 ms
 * - maximum 5 distinct chain URLs
 * - loop detection
 * - never mutate the Sukebei page from background
 * - only return after a real direct image is found
 */

const hibV210ChainInflight =
  new Map();

const hibV210ChainCache =
  new Map();

function hibV210Sleep(ms) {
  return new Promise(
    resolve =>
      setTimeout(
        resolve,
        ms
      )
  );
}

function hibV210NormalizeOuo(value) {
  let url;

  try {
    url =
      new URL(value);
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

  if (
    url.protocol !== "https:" &&
    url.protocol !== "http:"
  ) {
    return null;
  }

  return url.href;
}

function hibV210IsDirectImage(value) {
  try {
    const url =
      new URL(value);

    return (
      url.protocol === "https:" &&
      /\.(?:jpe?g|png|gif|webp|avif|bmp)(?:$|[?#])/i.test(
        url.pathname +
        url.search +
        url.hash
      )
    );
  }
  catch (error) {
    return false;
  }
}

function hibV210Host(value) {
  try {
    return new URL(value)
      .hostname
      .toLowerCase()
      .replace(/^www\./, "");
  }
  catch (error) {
    return "";
  }
}

function hibV210SupportedDestination(value) {
  const host =
    hibV210Host(value);

  if (!host) {
    return false;
  }

  return (
    hib277HostMatches(host, "ouo.io") ||
    hib277HostMatches(host, "ouo.press") ||
    hib277HostMatches(host, "turboimagehost.com") ||
    hib277HostMatches(host, "turboimg.net") ||
    hib277HostMatches(host, "imagehost.website") ||
    hib277HostMatches(host, "orangepix.is") ||
    hib277HostMatches(host, "imgpv.com")
  );
}

function hibV210TerminalImage(value) {
  if (
    !hibV210IsDirectImage(
      value
    )
  ) {
    return false;
  }

  const host =
    hibV210Host(value);

  if (
    hib277HostMatches(host, "turboimg.net")
  ) {
    return (
      /\/sp\//i.test(
        value
      ) ||
      /\/i\//i.test(
        value
      )
    );
  }

  if (
    hib277HostMatches(host, "imagehost.website")
  ) {
    return (
      !/\.th\.(?:jpe?g|png|gif|webp)(?:$|[?#])/i.test(
        value
      )
    );
  }

  if (
    hib277HostMatches(host, "orangepix.is")
  ) {
    return (
      !/\.th\.(?:jpe?g|png|gif|webp)(?:$|[?#])/i.test(
        value
      )
    );
  }

  if (
    hib277HostMatches(host, "imgpv.com")
  ) {
    return true;
  }

  if (
    hib277HostMatches(host, "pixhost.to") ||
    hib277HostMatches(host, "pixhost.cc")
  ) {
    /* HIB394_PIXHOST_PREVIEW_FILTER: pixhost's "/show/<id>/<name>.jpg" is an
     * HTML viewer page (not a raw image, despite the .jpg-looking path) and
     * "/thumbs/" + "-prew.jpg" filenames are thumbnails; only the
     * img##.pixhost.to/images/... CDN path is the real full-size file. This
     * was wrongly accepted as terminal by the any-host fallback below,
     * truncating the chain onto a preview before it reached the full image. */
    return (
      !/\/show\//i.test(
        value
      ) &&
      !/\/thumbs\//i.test(
        value
      ) &&
      !/-prew\.(?:jpe?g|png|gif|webp)(?:$|[?#])/i.test(
        value
      )
    );
  }

  /* HIB394_OUO_TERMINAL_ANY_HOST: the four hosts above have known thumbnail-
   * vs-full naming conventions worth filtering, but OUO's "Get Link" can land
   * on any image CDN the uploader picked (pixhost.to and others are common
   * and were never in this list). Once hibV210IsDirectImage(value) is true
   * and we are no longer on the shortener itself, accept it as terminal
   * rather than silently stalling for an unlisted host. */
  return !(
    hib277HostMatches(host, "ouo.io") ||
    hib277HostMatches(host, "ouo.press")
  );
}

async function hibV210InspectChainTab(
  tabId
) {
  const inspectPage = () => {
    function absolute(value) {
      if (!value) {
        return null;
      }

      try {
        return new URL(
          value,
          location.href
        ).href;
      }
      catch (error) {
        return null;
      }
    }

    function directImage(value) {
      return (
        /\.(?:jpe?g|png|gif|webp|avif|bmp)(?:$|[?#])/i.test(
          String(
            value || ""
          )
        )
      );
    }

    function host(value) {
      try {
        return new URL(value)
          .hostname
          .toLowerCase()
          .replace(/^www\./, "");
      }
      catch (error) {
        return "";
      }
    }

    function supported(value) {
      const h =
        host(value);

      return (
        h === "ouo.io" ||
        (h === "turboimagehost.com" || h.endsWith(".turboimagehost.com")) ||
        (h === "turboimg.net" || h.endsWith(".turboimg.net")) ||
        h === "imagehost.website" ||
        h.endsWith(".imagehost.website") ||
        h === "orangepix.is" ||
        h.endsWith(".orangepix.is") ||
        h === "imgpv.com" ||
        h.endsWith(".imgpv.com")
      );
    }

    const href =
      location.href;

    const title =
      document.title || "";

    const challenge =
      /__cf_chl_|\/cdn-cgi\/challenge-platform/i.test(
        href
      ) ||
      /just a moment|checking your browser|attention required|security verification|verify you are human/i.test(
        title
      ) ||
      !!document.querySelector(
        'iframe[src*="challenges.cloudflare.com"],' +
        'input[name="cf-turnstile-response"],' +
        '#challenge-running,' +
        '#challenge-stage,' +
        '.cf-turnstile'
      );

    /*
     * Proven TurboImageHost full-image marker.
     */
    const turboImage =
      document.querySelector(
        "img.uImage"
      );

    const turboFull =
      turboImage
        ? absolute(
            turboImage.currentSrc ||
            turboImage.src
          )
        : null;

    if (
      turboFull &&
      /\/sp\//i.test(
        turboFull
      )
    ) {
      return {
        href,
        title,
        challenge,
        fullUrl:
          turboFull,
        source:
          "TurboImageHost img.uImage /sp/",
        outbound:
          [],
        actionAvailable:
          false
      };
    }

    /*
     * Collect only strong image candidates.
     */
    const imageCandidates =
      [];

    function addImage(
      value,
      score,
      source,
      width,
      height,
      trusted
    ) {
      const url =
        absolute(value);

      if (
        !url ||
        !directImage(url)
      ) {
        return;
      }

      const h =
        host(url);

      /* HIB394_OUO_TRUSTED_META_IMAGE: og:image/twitter:image are curated by
       * the page author to represent "the" image, unlike a raw <img> scan
       * which can hit ads/logos. Accept them for any host (e.g. shotcan.com,
       * never added to the per-host list below) rather than only the four
       * hosts that list was originally written for. */
      let accepted =
        !!trusted;

      if (
        h.endsWith(
          ".turboimg.net"
        ) &&
        /\/sp\//i.test(
          url
        )
      ) {
        accepted =
          true;
        score +=
          50000;
      }

      if (
        (
          h === "imagehost.website" ||
          h.endsWith(
            ".imagehost.website"
          )
        ) &&
        !/\.th\./i.test(
          url
        )
      ) {
        accepted =
          true;
        score +=
          30000;
      }

      if (
        (
          h === "orangepix.is" ||
          h.endsWith(
            ".orangepix.is"
          )
        ) &&
        !/\.th\./i.test(
          url
        )
      ) {
        accepted =
          true;
        score +=
          30000;
      }

      if (
        h === "imgpv.com" ||
        h.endsWith(
          ".imgpv.com"
        )
      ) {
        accepted =
          true;
        score +=
          30000;
      }

      /* HIB394_PIXHOST_REAL_IMAGE: pixhost's own og:image/twitter:image point
       * at the t#.pixhost.to/thumbs/ THUMBNAIL, not the full file (unlike
       * shotcan.com, where the trusted-meta bypass above is correct) - so
       * the "trusted" accept above lets that thumb in as a candidate, but
       * score it low and let the real img##.pixhost.to/images/ <img> tag
       * (scanned below, untrusted) outscore and win the sort instead. */
      if (
        (
          h === "pixhost.to" ||
          h.endsWith(
            ".pixhost.to"
          ) ||
          h === "pixhost.cc" ||
          h.endsWith(
            ".pixhost.cc"
          )
        )
      ) {
        if (
          /\/thumbs\//i.test(
            url
          )
        ) {
          score -=
            20000;
        }
        else {
          accepted =
            true;
          score +=
            40000;
        }
      }

      if (!accepted) {
        return;
      }

      const w =
        Number(width || 0);

      const hgt =
        Number(height || 0);

      if (
        w >= 300 ||
        hgt >= 300
      ) {
        score +=
          10000;
      }

      imageCandidates.push({
        url,
        score,
        source
      });
    }

    const og =
      document.querySelector(
        'meta[property="og:image"]'
      );

    if (og) {
      addImage(
        og.content,
        10000,
        "og:image",
        0,
        0,
        true
      );
    }

    const twitter =
      document.querySelector(
        'meta[name="twitter:image"],meta[property="twitter:image"]'
      );

    if (twitter) {
      addImage(
        twitter.content,
        9000,
        "twitter:image",
        0,
        0,
        true
      );
    }

    for (
      const img of
      document.querySelectorAll(
        "img"
      )
    ) {
      const width =
        img.naturalWidth ||
        img.width ||
        0;

      const height =
        img.naturalHeight ||
        img.height ||
        0;

      addImage(
        img.currentSrc,
        6000,
        "img.currentSrc",
        width,
        height
      );

      addImage(
        img.src,
        5500,
        "img.src",
        width,
        height
      );

      for (
        const attr of [
          "data-src",
          "data-lazy-src",
          "data-original",
          "data-original-src"
        ]
      ) {
        addImage(
          img.getAttribute(
            attr
          ),
          5000,
          attr,
          width,
          height
        );
      }
    }

    imageCandidates.sort(
      (a, b) =>
        b.score -
        a.score
    );

    /*
     * Collect only supported chain destinations.
     * Ad/tracker destinations are intentionally ignored.
     */
    const outbound =
      [];

    const seen =
      new Set();

    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      const url =
        absolute(
          anchor.href
        );

      if (
        !url ||
        seen.has(url)
      ) {
        continue;
      }

      if (
        directImage(url) ||
        supported(url)
      ) {
        seen.add(
          url
        );

        outbound.push({
          url,

          text:
            (
              anchor.textContent ||
              ""
            )
              .trim()
              .slice(
                0,
                100
              )
        });
      }
    }

    /*
     * OUO often exposes a continuation control only after its timer/
     * verification state is ready.
     */
    let actionAvailable =
      false;

    const possibleActions =
      Array.from(
        document.querySelectorAll(
          "a,button,input[type=submit]"
        )
      );

    for (
      const element of
      possibleActions
    ) {
      let text =
        "";

      if (
        element.tagName ===
        "INPUT"
      ) {
        text =
          element.value || "";
      }
      else {
        text =
          element.textContent || "";
      }

      const idClass =
        (
          (element.id || "") +
          " " +
          (element.className || "")
        )
          .toLowerCase();

      if (
        /get\s*link|continue|proceed|skip|next|go\s*to|visit\s*link|i.?m\s*a\s*human|verify/i.test(
          /* HIB394_OUO_PRESS_HUMAN_BUTTON: ouo.io now redirects to ouo.press,
           * which gates the link behind a one-click "I'm a human" submit
           * button instead of the older "Get Link/Continue" wording. */
          text
        ) ||
        /btn-main|btn-main-two|get-link|continue-button/i.test(
          idClass
        )
      ) {
        const rect =
          element.getBoundingClientRect();

        const style =
          getComputedStyle(
            element
          );

        if (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden"
        ) {
          actionAvailable =
            true;

          break;
        }
      }
    }

    return {
      href,
      title,
      challenge,

      fullUrl:
        imageCandidates.length
          ? imageCandidates[0].url
          : null,

      source:
        imageCandidates.length
          ? imageCandidates[0].source
          : null,

      outbound:
        outbound.slice(
          0,
          20
        ),

      actionAvailable
    };
  };

  const result =
    await browser.tabs.executeScript(
      tabId,
      {
        runAt:
          "document_end",

        code:
          "(" +
          inspectPage.toString() +
          ")()"
      }
    );

  return (
    result &&
    result.length
  )
    ? result[0]
    : null;
}

async function hibV210AdvanceOuo(
  tabId
) {
  const advance = () => {
    function absolute(value) {
      if (!value) {
        return null;
      }

      try {
        return new URL(
          value,
          location.href
        ).href;
      }
      catch (error) {
        return null;
      }
    }

    function host(value) {
      try {
        return new URL(value)
          .hostname
          .toLowerCase()
          .replace(/^www\./, "");
      }
      catch (error) {
        return "";
      }
    }

    function supported(value) {
      const h =
        host(value);

      return (
        (h === "turboimagehost.com" || h.endsWith(".turboimagehost.com")) ||
        (h === "turboimg.net" || h.endsWith(".turboimg.net")) ||
        h === "imagehost.website" ||
        h.endsWith(".imagehost.website") ||
        h === "orangepix.is" ||
        h.endsWith(".orangepix.is") ||
        h === "imgpv.com" ||
        h.endsWith(".imgpv.com")
      );
    }

    /*
     * Prefer an already-exposed supported outbound URL.
     */
    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      const url =
        absolute(
          anchor.href
        );

      if (
        url &&
        supported(url)
      ) {
        location.href =
          url;

        return {
          acted:
            true,

          action:
            "navigate-supported-link",

          target:
            url
        };
      }
    }

    /*
     * Otherwise activate only a visible continuation-looking control.
     * This happens inside the HIB-owned OUO resolver tab only.
     */
    const elements =
      Array.from(
        document.querySelectorAll(
          "a,button,input[type=submit]"
        )
      );

    for (
      const element of
      elements
    ) {
      let text =
        "";

      if (
        element.tagName ===
        "INPUT"
      ) {
        text =
          element.value || "";
      }
      else {
        text =
          element.textContent || "";
      }

      const idClass =
        (
          (element.id || "") +
          " " +
          (element.className || "")
        )
          .toLowerCase();

      if (
        !(
          /* HIB394_OUO_PRESS_HUMAN_BUTTON: see matching note in hibV210InspectChainTab */
          /get\s*link|continue|proceed|skip|next|go\s*to|visit\s*link|i.?m\s*a\s*human|verify/i.test(
            text
          ) ||
          /btn-main|btn-main-two|get-link|continue-button/i.test(
            idClass
          )
        )
      ) {
        continue;
      }

      const rect =
        element.getBoundingClientRect();

      const style =
        getComputedStyle(
          element
        );

      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        style.display === "none" ||
        style.visibility === "hidden"
      ) {
        continue;
      }

      element.click();

      return {
        acted:
          true,

        action:
          "click-continuation",

        text:
          text
            .trim()
            .slice(
              0,
              100
            )
      };
    }

    return {
      acted:
        false
    };
  };

  const result =
    await browser.tabs.executeScript(
      tabId,
      {
        runAt:
          "document_end",

        code:
          "(" +
          advance.toString() +
          ")()"
      }
    );

  return (
    result &&
    result.length
  )
    ? result[0]
    : null;
}

async function hibV210SurfaceResolverTab(
  tabId
) {
  /*
   * HIB-V211-NO-FOCUS
   *
   * Resolver tabs must never steal focus from the user's active tab.
   * This function intentionally performs no activation or window focus.
   */
  console.log(
    "[HIB v2.1.5 chain] resolver remains inactive:",
    tabId
  );
}

/* ===== IMAGE SECTION - LOAD-STALL RETRY (new in rc386) =====
 * If the resolver tab makes no progress for 10 s (nothing loaded, or a page loaded but the chain did not move on), the tab is closed (by the resolver's own cleanup) and ONE
 * fresh unfocused tab is opened for a second try. Only one retry; a second stall is reported as a normal failure. */
const HIB_IMG_LOAD_STALL_MS = 10000;
/* ouo.io sets cookies on every visit. After many resolves they pile up and ouo.io answers "400 Request Header Or Cookie Too Large" - the resolver tab then sits on
 * that error page forever. Clearing ouo.io's cookies fixes it at once. Done (a) before a resolve when there are already many, (b) when that error page is seen,
 * (c) before the one retry. Only ouo.io cookies are touched. */
async function hibImgClearOuoCookies(onlyIfMany) {
  /* HIB394_OUO_PRESS_COOKIES: ouo.io's gate page now runs on ouo.press; clear both domains' cookies. */
  for (const domain of ["ouo.io", "ouo.press"]) {
    try {
      const list = await browser.cookies.getAll({ domain });
      if (onlyIfMany && list.length < 25) continue;
      for (const c of list) {
        try { await browser.cookies.remove({ url: (c.secure ? "https://" : "http://") + c.domain.replace(/^\./, "") + c.path, name: c.name, storeId: c.storeId }); } catch (e) {}
      }
      console.log("[HIB image] cleared " + list.length + " " + domain + " cookies");
    } catch (e) {}
  }
}
async function hibV210ResolveChain(originalUrl) {
  hibImgTrace("RESOLVE_START", { key: originalUrl, kind: "ouo chain" });
  await hibImgClearOuoCookies(true);
  try {
    const r = await hibV210ResolveChainOnce(originalUrl);
    hibImgTrace("RESOLVE_DONE", { key: originalUrl, kind: "ouo chain", ok: !!(r && r.ok !== false), image: String((r && (r.fullUrl || r.fullImage || r.image)) || "").slice(0, 160).replace(/[?#].*$/, "") });
    return r;
  }
  catch (error) {
    if (!(error && error.hibLoadStall)) { hibImgTrace("RESOLVE_FAILED", { key: originalUrl, kind: "ouo chain", error: String(error && error.message || error).slice(0, 160) }); throw error; }
    hibImgTrace("RESOLVE_STALL_RETRY", { key: originalUrl, kind: "ouo chain", why: "resolver tab made no progress in 10 s; cookies cleared, one retry" });
    console.log("[HIB image] resolver tab made no progress - clearing ouo.io cookies and retrying once:", originalUrl);
    await hibImgClearOuoCookies(false);
    try {
      const r = await hibV210ResolveChainOnce(originalUrl);
      hibImgTrace("RESOLVE_DONE", { key: originalUrl, kind: "ouo chain (retry)", ok: !!(r && r.ok !== false) });
      return r;
    }
    catch (e2) { hibImgTrace("RESOLVE_FAILED", { key: originalUrl, kind: "ouo chain (retry)", error: String(e2 && e2.message || e2).slice(0, 160) }); throw e2; }
  }
}
async function hibV210ResolveChainOnce(
  originalUrl
) {
  const startUrl =
    hibV210NormalizeOuo(
      originalUrl
    );

  if (!startUrl) {
    throw new Error(
      "Rejected non-OUO chain URL"
    );
  }

  if (
    hibV210ChainCache.has(
      startUrl
    )
  ) {
    return hibV210ChainCache.get(
      startUrl
    );
  }

  const tab =
    await hibV218CreateOwnedTab({
      url:
        startUrl,

      active:
        false
    });

  if (
    !tab ||
    typeof tab.id !==
      "number"
  ) {
    throw new Error(
      "OUO resolver tab creation failed"
    );
  }

  const tabId =
    tab.id;

  const started =
    Date.now();

  const visited =
    new Set();

  let lastDocumentUrl =
    "";

  let lastProgressAt =
    Date.now();

  let surfaced =
    false;

  let lastActionAt =
    0;

  let poll =
    0;

  console.log(
    "[HIB v2.1.5 chain] START:",
    startUrl,
    "tab=" +
      tabId
  );

  try {
    while (
      Date.now() - started <
      45000
    ) {
      poll +=
        1;

      /* IMAGE SECTION: no progress for 10 s (nothing loaded, or the page loaded but the chain did not advance to a new page / the picture) -> stall;
       * hibV210ResolveChain closes this tab and tries ONE fresh unfocused tab. lastProgressAt moves on every new hop. */
      if (Date.now() - lastProgressAt > HIB_IMG_LOAD_STALL_MS) {
        const stall = new Error("Resolver made no progress for 10 s");
        stall.hibLoadStall = true;
        throw stall;
      }

      let currentTab =
        null;

      try {
        currentTab =
          await browser.tabs.get(
            tabId
          );
      }
      catch (error) {
        throw new Error(
          "Resolver tab disappeared before chain completion"
        );
      }

      const tabUrl =
        currentTab.url || "";

      /* IMAGE SECTION: ouo.io "400 Request Header Or Cookie Too Large" page -> stall at once (the retry clears the cookies first) */
      if (/^400 /.test(currentTab.title || "") || /Cookie Too Large/i.test(currentTab.title || "")) {
        const bad = new Error("ouo.io answered 400 cookie too large");
        bad.hibLoadStall = true;
        throw bad;
      }


      if (
        hibV210TerminalImage(
          tabUrl
        )
      ) {
        const result = {
          ok:
            true,

          originalUrl:
            startUrl,

          fullUrl:
            tabUrl,

          source:
            "terminal tab URL",

          chain:
            Array.from(
              visited
            ),

          pollCount:
            poll
        };

        hibV210ChainCache.set(
          startUrl,
          result
        );

        console.log(
          "[HIB v2.1.5 chain] READY from tab URL:",
          tabUrl
        );

        return result;
      }

      let info =
        null;

      try {
        info =
          await hibV210InspectChainTab(
            tabId
          );
      }
      catch (error) {
        /*
         * Expected briefly during redirects/document replacement.
         */
      }

      if (info) {
        const documentUrl =
          info.href ||
          tabUrl;

        if (
          documentUrl &&
          documentUrl !==
            lastDocumentUrl
        ) {
          if (
            visited.has(
              documentUrl
            )
          ) {
            console.log(
              "[HIB v2.1.5 chain] revisited document:",
              documentUrl
            );
          }
          else {
            visited.add(
              documentUrl
            );

            lastProgressAt =
              Date.now();

            console.log(
              "[HIB v2.1.5 chain] HOP",
              visited.size,
              documentUrl
            );
          }

          lastDocumentUrl =
            documentUrl;

          if (
            visited.size >
            5
          ) {
            throw new Error(
              "Maximum chain depth of 5 exceeded"
            );
          }
        }

        if (
          info.fullUrl &&
          hibV210TerminalImage(
            info.fullUrl
          )
        ) {
          const result = {
            ok:
              true,

            originalUrl:
              startUrl,

            fullUrl:
              info.fullUrl,

            source:
              info.source ||
              "chain inspector",

            chain:
              Array.from(
                visited
              ),

            pollCount:
              poll
          };

          hibV210ChainCache.set(
            startUrl,
            result
          );

          console.log(
            "[HIB v2.1.5 chain] ACTUAL PICTURE READY:",
            result
          );

          return result;
        }

        /*
         * If the current page exposes an explicit supported downstream
         * destination, follow the first one that is not already visited.
         */
        if (
          Array.isArray(
            info.outbound
          )
        ) {
          const next =
            info.outbound.find(
              item =>
                item &&
                item.url &&
                hibV210SupportedDestination(
                  item.url
                ) &&
                !visited.has(
                  item.url
                ) &&
                hibV210Host(
                  item.url
                ) !==
                  "ouo.io" &&
                hibV210Host(
                  item.url
                ) !==
                  "ouo.press"
            );

          if (next) {
            console.log(
              "[HIB v2.1.5 chain] following supported outbound:",
              next.url
            );

            visited.add(
              next.url
            );

            if (
              visited.size >
              5
            ) {
              throw new Error(
                "Maximum chain depth of 5 exceeded"
              );
            }

            lastProgressAt =
              Date.now();

            await browser.tabs.update(
              tabId,
              {
                url:
                  next.url
              }
            );

            await hibV210Sleep(
              500
            );

            continue;
          }
        }

        /*
         * Give OUO's own page logic time to expose the continuation.
         * At most one automatic action is attempted every 2 seconds.
         */
        if (
          /* HIB394_OUO_PRESS_HOST: ouo.io now redirects its gate page to the
           * ouo.press domain; the continuation button must be driven there too. */
          (
            hibV210Host(
              documentUrl
            ) ===
              "ouo.io" ||
            hibV210Host(
              documentUrl
            ) ===
              "ouo.press"
          ) &&
          info.actionAvailable &&
          (
            Date.now() -
            lastActionAt
          ) >=
            2000
        ) {
          lastActionAt =
            Date.now();

          try {
            const action =
              await hibV210AdvanceOuo(
                tabId
              );

            if (
              action &&
              action.acted
            ) {
              console.log(
                "[HIB v2.1.5 chain] OUO continuation:",
                action
              );

              lastProgressAt =
                Date.now();
            }
          }
          catch (error) {
            console.debug(
              "[HIB v2.1.5 chain] OUO continuation not ready:",
              String(error)
            );
          }
        }

        /*
         * Cloudflare/verification remains the only reason to make the
         * HIB-owned resolver tab active.
         */
        if (
          !surfaced &&
          info.challenge &&
          (
            Date.now() -
            started
          ) >=
            1500
        ) {
          surfaced =
            true;

          await hibV210SurfaceResolverTab(
            tabId
          );
        }
      }

      /*
       * TurboImageHost historically sometimes stalls without presenting a
       * recognizable challenge DOM. Surface only after several seconds of
       * no progress and only if the chain is already on TurboImageHost.
       */
      const currentHost =
        hibV210Host(
          lastDocumentUrl ||
          tabUrl
        );

      if (
        !surfaced &&
        hib277HostMatches(currentHost, "turboimagehost.com") &&
        (
          Date.now() -
          lastProgressAt
        ) >=
          4000
      ) {
        surfaced =
          true;

        console.log(
          "[HIB v2.1.5 chain] TurboImageHost stalled; surfacing resolver tab"
        );

        await hibV210SurfaceResolverTab(
          tabId
        );
      }

      await hibV210Sleep(
        500
      );
    }

    throw new Error(
      "Timed out after 45 seconds waiting for chained image resolution"
    );
  }
  finally {
    try {
      await browser.tabs.remove(
        tabId
      );

      console.log(
        "[HIB v2.1.5 chain] resolver tab closed:",
        tabId
      );
    }
    catch (error) {}
  }
}

browser.runtime.onMessage.addListener(
  message => {
    if (
      !message ||
      message.type !==
        "hib-v2-resolve-chain"
    ) {
      return undefined;
    }

    const startUrl =
      hibV210NormalizeOuo(
        message.pageUrl
      );

    if (!startUrl) {
      return Promise.resolve({
        ok:
          false,

        error:
          "Rejected non-OUO URL"
      });
    }

    if (
      hibV210ChainInflight.has(
        startUrl
      )
    ) {
      return hibV210ChainInflight.get(
        startUrl
      );
    }

    const job =
      hibV210ResolveChain(
        startUrl
      )
        .catch(error => ({
          ok:
            false,

          error:
            String(error)
        }))
        .finally(() => {
          hibV210ChainInflight.delete(
            startUrl
          );
        });

    hibV210ChainInflight.set(
      startUrl,
      job
    );

    return job;
  }
);

console.log(
  "[HIB v2.1.5 chain] isolated OUO resolver loaded"
);
/*
 * HIB-V212-IMGPV-BACKGROUND
 *
 * Direct ImgPV wrapper resolver:
 *
 *   imgpv.com/.../picture.jpg.html
 *        ->
 *   sN.imgpv.com/cgi-bin/dl.cgi/.../picture.jpg
 *
 * The content script later converts the CGI URL to a WordPress proxy.
 *
 * - no page-load resolution
 * - one wrapper -> one inactive resolver tab
 * - poll every 500 ms
 * - never focus resolver tab
 */

const hibV212ImgPvInflight =
  new Map();

const hibV212ImgPvCache =
  new Map();

function hibV212NormalizeImgPv(value) {
  let url;

  try {
    url =
      new URL(value);
  }
  catch (error) {
    return null;
  }

  const host =
    url.hostname
      .toLowerCase()
      .replace(/^www\./, "");

  if (
    host !== "imgpv.com" &&
    !host.endsWith(".imgpv.com")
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

  return url.href;
}

function hibV212IsImgPvCgi(value) {
  /* IMGPV 2026-11: the full picture is now sN.imgpv.com/i/NNNNN/<id>.jpg (the wrapper page names it in its ImageObject / og:image); the old
   * /cgi-bin/dl.cgi/ path is still accepted. Thumbnails (<id>_t.jpg) never count. */
  try {
    const url =
      new URL(value);

    const host =
      url.hostname
        .toLowerCase();

    return (
      /(^|\.)imgpv\.com$/i.test(
        host
      ) &&
      (
        /^\/cgi-bin\/dl\.cgi\//i.test(url.pathname) ||
        (/^\/i\/\d+\/[^\/]+\.(?:jpe?g|png|gif|webp|avif)$/i.test(url.pathname) && !/_t\.[a-z0-9]+$/i.test(url.pathname))
      )
    );
  }
  catch (error) {
    return false;
  }
}

/* ===== IMAGE SECTION - SHARED PICTURE FINDER (new in 3.0.0) =====
 * A wrapper page names its picture in several standard ways, and sites change them. A host-specific resolver tries its own exact pattern first; when that finds
 * nothing it asks this finder, which reads every common signal on the page and ranks them:
 *   schema.org ImageObject (JSON-LD)  >  og:image / twitter:image / image_src / itemprop=image  >  large <img> (incl. lazy-load and srcset)  >  image links  >  image
 *   addresses inside the page's own scripts.
 * Thumbnails, logos, icons, sprites, avatars and banners are dropped. It reads the DOM only (no request, no click) and runs inside the wrapper tab. The caller
 * confirms the picture really is one (hibImgVerifyPicture) before using it, and records "layout changed" in the log so a site change is noticed. */
const HIB_IMG_FINDER = () => {
  const out = { href: location.href, title: document.title || "", readyState: document.readyState, candidates: [], best: null };
  const abs = v => {
    if (!v || typeof v !== "string") return null;
    try { const u = new URL(v.trim().replace(/\\\//g, "/"), location.href); return /^https?:$/.test(u.protocol) ? u.href : null; } catch (e) { return null; }
  };
  const IMG = /\.(?:jpe?g|png|gif|webp|avif|bmp)(?:$|[?#])/i;
  const BAD = /(?:favicon|\/(?:logos?|icons?|sprites?|avatars?|banners?|ads?|adv|badges?|emoji|flags?|smilies)\b|[_\-.](?:logo|icon|sprite|avatar|banner|badge)\b|\/thumbs?\/|\/thumbnails?\/|[_.\-](?:t|th|thumb|tn|small|sm|mini|xs)\.[a-z0-9]+(?:$|[?#]))/i;
  const found = new Map();
  const add = (value, source, weight, area, lowConfidence) => {
    const url = abs(value);
    if (!url || url === location.href || /^data:/i.test(url)) return;
    if (lowConfidence && (!IMG.test(url) || BAD.test(url))) return;
    const score = weight + Math.min(30, Math.floor((area || 0) / 100000));
    const cur = found.get(url);
    if (!cur || score > cur.score) found.set(url, { url, source, score, area: area || 0 });
  };
  // 1) schema.org JSON-LD: contentUrl / image of an ImageObject
  try {
    const walk = node => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (typeof node.contentUrl === "string") add(node.contentUrl, "json-ld contentUrl", 100, 0, false);
      if (/ImageObject/i.test(String(node["@type"] || ""))) {
        if (typeof node.url === "string") add(node.url, "json-ld ImageObject url", 95, 0, false);
      }
      if (typeof node.image === "string") add(node.image, "json-ld image", 90, 0, false);
      else if (node.image && typeof node.image === "object") {
        const list = Array.isArray(node.image) ? node.image : [node.image];
        for (const i of list) if (i && typeof i === "object" && typeof i.url === "string") add(i.url, "json-ld image.url", 90, 0, false);
      }
      for (const k of Object.keys(node)) if (node[k] && typeof node[k] === "object") walk(node[k]);
    };
    for (const sc of document.querySelectorAll('script[type="application/ld+json"]')) { try { walk(JSON.parse(sc.textContent)); } catch (e) {} }
  } catch (e) {}
  // 2) page metadata
  for (const [sel, name, w] of [
    ['meta[property="og:image:secure_url"]', "og:image:secure_url", 82], ['meta[property="og:image"]', "og:image", 80],
    ['meta[name="twitter:image"],meta[property="twitter:image"]', "twitter:image", 78], ['meta[name="twitter:image:src"]', "twitter:image:src", 78],
    ['meta[itemprop="image"]', "itemprop image", 76]]) {
    for (const m of document.querySelectorAll(sel)) add(m.content, name, w, 0, false);
  }
  for (const l of document.querySelectorAll('link[rel="image_src"]')) add(l.href, "link image_src", 77, 0, false);
  for (const e of document.querySelectorAll('img[itemprop="image"],a[itemprop="image"]')) add(e.currentSrc || e.src || e.href, "itemprop image element", 74, 0, false);
  // 3) the pictures on the page: the larger the better; lazy-load attributes and srcset included
  for (const img of document.querySelectorAll("img")) {
    const nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
    const rw = img.width || 0, rh = img.height || 0;
    if ((nw && nh && (nw < 160 || nh < 160)) || (!nw && rw && rh && (rw < 60 || rh < 60))) continue;
    const area = (nw * nh) || (rw * rh);
    add(img.currentSrc || img.src, "img", 50, area, true);
    for (const attr of ["data-src", "data-original", "data-lazy-src", "data-original-src", "data-full", "data-large-src", "data-zoom-src", "data-file", "data-url"]) add(img.getAttribute(attr), "img " + attr, 55, area, true);
    const set = img.getAttribute("srcset") || img.getAttribute("data-srcset");
    if (set) {
      let top = null, topW = 0;
      for (const part of set.split(",")) { const [u, d] = part.trim().split(/\s+/); const w = parseInt(d, 10) || 0; if (u && w >= topW) { top = u; topW = w; } }
      if (top) add(top, "img srcset", 52, topW * topW, true);
    }
  }
  // 4) links straight to a picture
  for (const a of document.querySelectorAll("a[href]")) add(a.href, a.querySelector("img") ? "a[href] around img" : "a[href]", a.querySelector("img") ? 44 : 38, 0, true);
  // 5) picture addresses written inside the page's own scripts
  try {
    let n = 0;
    for (const sc of document.scripts) {
      if (sc.src || sc.type === "application/ld+json") continue;
      const text = (sc.textContent || "").slice(0, 300000);
      for (const m of text.matchAll(/https?:(?:\\?\/){2}(?:[^"'\s\\<>()]|\\\/)+?\.(?:jpe?g|png|webp|gif|avif)(?:\?(?:[^"'\s\\<>()]|\\\/)*)?/gi)) {
        add(m[0], "inline script", 30, 0, true);
        if (++n > 30) break;
      }
      if (n > 30) break;
    }
  } catch (e) {}
  out.candidates = [...found.values()].sort((a, b) => b.score - a.score).slice(0, 12);
  out.best = out.candidates.length ? out.candidates[0] : null;
  return out;
};

const hibImgFinderSticky = new Map();   // tabId -> { url, source, score } : a finder result that was verified (generic resolver)
async function hibImgFindPicture(tabId) {
  try {
    const result = await browser.tabs.executeScript(tabId, { runAt: "document_end", code: "(" + HIB_IMG_FINDER.toString() + ")()" });
    return result && result.length ? result[0] : null;
  }
  catch (error) { return null; }
}

/* Confirm a found address is really a picture of a useful size (not an icon or a page): one small ranged request, 8 s limit. A host that refuses the request
 * (hot-link protection: 401/403) is not held against the candidate; only a clear "not a picture" / "too small" / "gone" is. */
async function hibImgVerifyPicture(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(String(url), { headers: { Range: "bytes=0-1023" }, cache: "no-store", credentials: "omit", signal: ctl.signal });
    try { r.body && r.body.cancel(); } catch (e) {}
    if (r.status === 404 || r.status === 410) return false;
    if (r.status === 401 || r.status === 403 || r.status >= 500) return true;
    const type = String(r.headers.get("content-type") || "").toLowerCase();
    if (type && !/^image\//.test(type) && !/octet-stream/.test(type)) return false;
    const range = String(r.headers.get("content-range") || "").match(/\/(\d+)\s*$/);
    const size = range ? Number(range[1]) : Number(r.headers.get("content-length") || 0);
    if (size && size < 12000) return false;
    return true;
  }
  catch (error) { return true; }
  finally { clearTimeout(timer); }
}
window.hibImgFindPicture = hibImgFindPicture; window.HIB_IMG_FINDER = HIB_IMG_FINDER; window.hibImgVerifyPicture = hibImgVerifyPicture;   /* reachable for diagnostics */
/* ===== END IMAGE SECTION - SHARED PICTURE FINDER ===== */

async function hibV212InspectImgPvTab(
  tabId
) {
  const inspect = () => {
    function absolute(value) {
      if (!value) {
        return null;
      }

      try {
        return new URL(
          value,
          location.href
        ).href;
      }
      catch (error) {
        return null;
      }
    }

    function isCgi(value) {
      if (!value) {
        return false;
      }

      try {
        const url =
          new URL(
            value,
            location.href
          );

        return (
          /(^|\.)imgpv\.com$/i.test(
            url.hostname
          ) &&
          (
            /^\/cgi-bin\/dl\.cgi\//i.test(url.pathname) ||
            (/^\/i\/\d+\/[^\/]+\.(?:jpe?g|png|gif|webp|avif)$/i.test(url.pathname) && !/_t\.[a-z0-9]+$/i.test(url.pathname))
          )
        );
      }
      catch (error) {
        return false;
      }
    }

    const candidates =
      [];

    function add(
      value,
      source,
      width,
      height
    ) {
      const url =
        absolute(value);

      if (
        !url ||
        !isCgi(url)
      ) {
        return;
      }

      candidates.push({
        url,
        source,
        width:
          Number(width || 0),
        height:
          Number(height || 0)
      });
    }

    for (
      const img of
      document.querySelectorAll(
        "img"
      )
    ) {
      const width =
        img.naturalWidth ||
        img.width ||
        0;

      const height =
        img.naturalHeight ||
        img.height ||
        0;

      add(
        img.currentSrc,
        "img.currentSrc",
        width,
        height
      );

      add(
        img.src,
        "img.src",
        width,
        height
      );

      for (
        const attr of [
          "data-src",
          "data-original",
          "data-lazy-src",
          "data-original-src"
        ]
      ) {
        add(
          img.getAttribute(
            attr
          ),
          attr,
          width,
          height
        );
      }
    }

    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      add(
        anchor.href,
        "a[href]",
        0,
        0
      );
    }

    const og =
      document.querySelector(
        'meta[property="og:image"]'
      );

    if (og) {
      add(
        og.content,
        "og:image",
        0,
        0
      );
    }

    /* IMGPV 2026-11: the page lists the picture in a schema.org ImageObject (contentUrl). It sits in the page head, so it is there long before a slow
     * page has finished loading. Read it first. */
    try {
      const want = [];
      const walk = node => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { node.forEach(walk); return; }
        if (typeof node.contentUrl === "string") want.push(node.contentUrl);
        for (const k of Object.keys(node)) if (node[k] && typeof node[k] === "object") walk(node[k]);
      };
      for (const sc of document.querySelectorAll('script[type="application/ld+json"]')) {
        try { walk(JSON.parse(sc.textContent)); } catch (e) {}
      }
      for (const u of want) {
        add(u, "json-ld contentUrl", 1000000, 1000000);
      }
    }
    catch (error) {}

    candidates.sort(
      (a, b) => {
        const areaA =
          a.width *
          a.height;

        const areaB =
          b.width *
          b.height;

        return areaB - areaA;
      }
    );

    return {
      href:
        location.href,

      title:
        document.title || "",

      readyState:
        document.readyState,

      fullUrl:
        candidates.length
          ? candidates[0].url
          : null,

      source:
        candidates.length
          ? candidates[0].source
          : null,

      candidates:
        candidates.slice(
          0,
          10
        )
    };
  };

  const result =
    await browser.tabs.executeScript(
      tabId,
      {
        runAt:
          "document_end",

        code:
          "(" +
          inspect.toString() +
          ")()"
      }
    );

  return (
    result &&
    result.length
  )
    ? result[0]
    : null;
}

/* IMAGE SECTION: ImgPV normally answers in 2-3 s. No picture after 10 s -> the tab is closed and ONE fresh unfocused tab is tried (see hibV210ResolveChain). */
async function hibV212ResolveImgPv(pageUrl) {
  hibImgTrace("RESOLVE_START", { key: pageUrl, kind: "imgpv" });
  try {
    const r = await hibV212ResolveImgPvOnce(pageUrl);
    hibImgTrace("RESOLVE_DONE", { key: pageUrl, kind: "imgpv", ok: !!(r && r.ok !== false) });
    return r;
  }
  catch (error) {
    if (!(error && error.hibLoadStall)) { hibImgTrace("RESOLVE_FAILED", { key: pageUrl, kind: "imgpv", error: String(error && error.message || error).slice(0, 160) }); throw error; }
    hibImgTrace("RESOLVE_STALL_RETRY", { key: pageUrl, kind: "imgpv", why: "no progress in 10 s, one retry" });
    console.log("[HIB image] ImgPV tab made no progress in 10 s - retrying once:", pageUrl);
    try {
      const r = await hibV212ResolveImgPvOnce(pageUrl);
      hibImgTrace("RESOLVE_DONE", { key: pageUrl, kind: "imgpv (retry)", ok: !!(r && r.ok !== false) });
      return r;
    }
    catch (e2) { hibImgTrace("RESOLVE_FAILED", { key: pageUrl, kind: "imgpv (retry)", error: String(e2 && e2.message || e2).slice(0, 160) }); throw e2; }
  }
}
async function hibV212ResolveImgPvOnce(
  pageUrl
) {
  const target =
    hibV212NormalizeImgPv(
      pageUrl
    );

  if (!target) {
    throw new Error(
      "Rejected non-ImgPV wrapper"
    );
  }

  if (
    hibV212ImgPvCache.has(
      target
    )
  ) {
    return hibV212ImgPvCache.get(
      target
    );
  }

  const tab =
    await hibV218CreateOwnedTab({
      url:
        target,

      active:
        false
    });

  if (
    !tab ||
    typeof tab.id !==
      "number"
  ) {
    throw new Error(
      "ImgPV resolver tab creation failed"
    );
  }

  const tabId =
    tab.id;

  const started =
    Date.now();

  let poll =
    0;

  let lastInfo =
    null;

  console.log(
    "[HIB v2.1.5 ImgPV background] polling started:",
    target
  );

  try {
    while (
      Date.now() - started <
      20000
    ) {
      poll +=
        1;

      if (window.hibImgIsDown && window.hibImgIsDown(target)) {
        throw new Error("Image host is down (recent probe); resolver stopped");
      }
      if (Date.now() - started > HIB_IMG_LOAD_STALL_MS) {
        const stall = new Error("ImgPV resolver made no progress for 10 s");
        stall.hibLoadStall = true;
        throw stall;
      }

      try {
        const info =
          await hibV212InspectImgPvTab(
            tabId
          );

        if (info) {
          lastInfo =
            info;

          console.log(
            "[HIB v2.1.5 ImgPV background] poll:",
            poll,
            info.fullUrl ||
              "waiting"
          );

          if (
            info.fullUrl &&
            hibV212IsImgPvCgi(
              info.fullUrl
            )
          ) {
            const result = {
              ok:
                true,

              pageUrl:
                target,

              fullUrl:
                info.fullUrl,

              source:
                info.source,

              pollCount:
                poll
            };

            hibV212ImgPvCache.set(
              target,
              result
            );

            console.log(
              "[HIB v2.1.5 ImgPV background] CGI READY:",
              info.fullUrl
            );

            return result;
          }
        }
      }
      catch (error) {
        console.debug(
          "[HIB v2.1.5 ImgPV background] waiting:",
          String(error)
        );
      }

      /* Layout fallback: the exact imgpv address pattern did not appear (the site changed its pages again?). After a short grace period, ask the shared picture
       * finder; a verified result is used and "layout changed" is written to the log so the change is noticed. */
      if (Date.now() - started > 3500 && poll % 4 === 0) {
        const fb = await hibImgFindPicture(tabId);
        const best = fb && fb.best;
        if (best && /^https:/i.test(best.url) && await hibImgVerifyPicture(best.url)) {
          const result = {
            ok: true,
            pageUrl: target,
            fullUrl: best.url,
            source: "layout-fallback: " + best.source,
            layoutFallback: true,
            pollCount: poll
          };
          console.warn("[HIB LAYOUT CHANGED] imgpv wrapper no longer matches the known address pattern; used the shared finder:", best.source, best.url);
          hibV212ImgPvCache.set(target, result);
          return result;
        }
      }

      await sleep(
        500
      );
    }

    throw new Error(
      "ImgPV CGI URL did not appear before timeout. Last inspection: " +
      JSON.stringify(
        lastInfo
      )
    );
  }
  finally {
    try {
      await browser.tabs.remove(
        tabId
      );
    }
    catch (error) {}
  }
}

browser.runtime.onMessage.addListener(
  message => {
    if (
      !message ||
      message.type !==
        "hib-v2-resolve-imgpv"
    ) {
      return undefined;
    }

    const target =
      hibV212NormalizeImgPv(
        message.pageUrl
      );

    if (!target) {
      return Promise.resolve({
        ok:
          false,

        error:
          "Rejected non-ImgPV wrapper"
      });
    }

    if (
      hibV212ImgPvInflight.has(
        target
      )
    ) {
      return hibV212ImgPvInflight.get(
        target
      );
    }

    const job =
      hibV212ResolveImgPv(
        target
      )
        .catch(error => ({
          ok:
            false,

          error:
            String(error)
        }))
        .finally(() => {
          hibV212ImgPvInflight.delete(
            target
          );
        });

    hibV212ImgPvInflight.set(
      target,
      job
    );

    return job;
  }
);

console.log(
  "[HIB v2.1.5 ImgPV background] isolated resolver loaded"
);
/*
 * HIB-V213-GENERIC-BACKGROUND
 *
 * Last-resort image-wrapper resolver.
 *
 * This does NOT replace specialized handlers.
 *
 * Rules:
 * - one URL -> one inflight job
 * - one inactive resolver tab
 * - never focus the resolver tab
 * - poll every 500 ms
 * - maximum 4 document hops
 * - loop detection
 * - only accept strong image candidates
 * - only follow image-looking outbound links
 */

const hibV213GenericInflight =
  new Map();

const hibV213GenericCache =
  new Map();

function hibV213Sleep(ms) {
  return new Promise(
    resolve =>
      setTimeout(
        resolve,
        ms
      )
  );
}

function hibV213NormalizeUrl(value) {
  try {
    const url =
      new URL(value);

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

function hibV213DirectImage(value) {
  try {
    const url =
      new URL(value);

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

/*
 * HIB-V250-NHPLAYER-DIAGNOSTICS
 *
 * Read-only runtime logging.
 * No changes to resolver ownership, scoring or navigation.
 */
function hibV250IsNH(value) {
  try {
    return /^(?:www\.)?nhplayer\.com$/i.test(
      new URL(String(value || "")).hostname
    );
  }
  catch (error) {
    return false;
  }
}

function hibV250SafeURL(value) {
  try {
    const u = new URL(String(value || ""));
    return u.origin + u.pathname +
      (u.search ? "?[QUERY REDACTED]" : "");
  }
  catch (error) {
    return "[unavailable]";
  }
}

function hibV250Log(original, label, details) {
  if (!hibV250IsNH(original)) {
    return;
  }

  console.log(
    "[HIB v2.1.5 NHPlayer] " + label,
    details
  );
}
async function hibV213InspectGenericTab(
  tabId
) {
  const inspect = () => {
    function absolute(value) {
      if (!value) {
        return null;
      }

      try {
        return new URL(
          value,
          location.href
        ).href;
      }
      catch (error) {
        return null;
      }
    }

    function directImage(value) {
      if (!value) {
        return false;
      }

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

    function directMedia(value) {
      if (!value) {
        return false;
      }

      try {
        const url =
          new URL(
            value,
            location.href
          );

        return /\.(?:mp4|webm|m4v|mov|m3u8|mpd|mp3|ogg|wav|m4a)(?:$|[?#])/i.test(
          url.pathname +
          url.search +
          url.hash
        );
      }
      catch (error) {
        return false;
      }
    }
    function badImage(value) {
      const text =
        String(value || "")
          .toLowerCase();

      return (
        /(?:logo|favicon|avatar|emoji|icon|sprite|tracking|pixel|banner|advert|ads?\/)/i.test(
          text
        )
      );
    }

    const images =
      new Map();

    /*
     * HIB-V223-MEDIA-CANDIDATES
     *
     * Real playable media is collected independently from still images.
     * If playable media exists, it takes precedence over preview/poster
     * images.
     */
    const media =
      new Map();

    function addMedia(
      value,
      baseScore,
      source
    ) {
      const url =
        absolute(
          value
        );

      if (
        !url ||
        !directMedia(
          url
        )
      ) {
        return;
      }

      const score =
        Number(
          baseScore || 0
        );

      const current =
        media.get(
          url
        );

      if (
        !current ||
        score >
          current.score
      ) {
        media.set(
          url,
          {
            url,
            score,
            source,
            width:
              0,
            height:
              0,
            media:
              true
          }
        );
      }
    }

    /*
     * HIB-V251-NHPLAYER-IFRAME-INIT
     *
     * Initialize NHPlayer using its existing Main Player selector.
     * Keep the original /v/ document in the owned inactive tab.
     *
     * The same-origin player iframe exposes the authorized media
     * through video.currentSrc without requiring playback.
     *
     * Never activate the resolver tab or create another tab.
     */
    try {
      const hibV251Page = new URL(location.href);

      const hibV251Eligible =
        /^(?:www\.)?nhplayer\.com$/i.test(
          hibV251Page.hostname
        ) &&
        /^\/v\/[^/]+\/?$/i.test(
          hibV251Page.pathname
        );

      if (hibV251Eligible) {
        const hibV251Root = document.documentElement;
        const hibV251Selector =
          document.querySelector("li[data-id]");

        if (
          hibV251Root &&
          hibV251Selector &&
          document.readyState === "complete" &&
          !hibV251Root.dataset.hibV251Activated
        ) {
          const hibV251Target = new URL(
            hibV251Selector.getAttribute("data-id"),
            location.href
          );

          if (
            hibV251Target.origin === hibV251Page.origin &&
            /^\/player\.php$/i.test(
              hibV251Target.pathname
            )
          ) {
            /*
             * HIB-V254-NHPLAYER-PAGE-CONTEXT
             *
             * Firefox-specific diagnostic.
             *
             * Wait until the parent document is complete.
             * Invoke the existing Main Player selector through
             * Firefox's unwrapped page object.
             *
             * No focus change, direct media play, or new tab.
             *
             * This tests whether the page-object execution
             * path differs from the isolated DOM click.
             */
            hibV251Root.dataset.hibV251Activated = "1";

            /*
             * HIB-V256-NHPLAYER-CONDITIONAL-DOUBLE-CLICK
             *
             * NHPlayer-only experiment.
             *
             * Dispatch one page-realm synthetic click.
             * After 300 ms, dispatch a second click only
             * if no player.php iframe navigation is visible.
             *
             * Never focus the tab or initiate playback.
             */

            const hibV256PageWindow = window.wrappedJSObject;

            if (
              hibV256PageWindow &&
              hibV256PageWindow.document &&
              typeof hibV256PageWindow.MouseEvent === "function"
            ) {
              try {
                const hibV256Document =
                  hibV256PageWindow.document;

                const hibV256Selector =
                  hibV256Document.querySelector("li[data-id]");

                const hibV256PlayerStarted = () => {
                  for (
                    const frame of
                    hibV256Document.querySelectorAll("iframe")
                  ) {
                    try {
                      const src =
                        frame.getAttribute("src") || "";

                      if (
                        /\/player\.php(?:\?|$)/i.test(src)
                      ) {
                        return true;
                      }

                      const frameLocation =
                        frame.contentWindow.location.pathname;

                      if (
                        frameLocation === "/player.php"
                      ) {
                        return true;
                      }
                    }
                    catch (error) {
                      // A cross-origin iframe is not proof
                      // of NHPlayer initialization.
                    }
                  }

                  return false;
                };

                const hibV256Click = number => {
                  /* HIB-V257-NHPLAYER-CLONED-MOUSE-EVENT */
                  if (typeof cloneInto !== "function") {
                    throw new Error(
                      "Firefox cloneInto unavailable in extension context"
                    );
                  }

                  const hibV257EventOptions = cloneInto(
                    {
                      bubbles: true,
                      cancelable: true,
                      composed: true,
                      button: 0
                    },
                    hibV256PageWindow
                  );

                  const event =
                    new hibV256PageWindow.MouseEvent(
                      "click",
                      hibV257EventOptions
                    );

                  hibV256Selector.dispatchEvent(event);

                  console.log(
                    "[HIB v2.1.5 NHPlayer] CLICK:",
                    JSON.stringify({
                      number: number,
                      trusted: event.isTrusted,
                      visibility:
                        document.visibilityState,
                      focused:
                        document.hasFocus(),
                      playerStarted:
                        hibV256PlayerStarted()
                    })
                  );
                };

                if (!hibV256Selector) {
                  console.warn(
                    "[HIB v2.1.5 NHPlayer] SELECTOR MISSING"
                  );
                }
                else if (hibV256PlayerStarted()) {
                  console.log(
                    "[HIB v2.1.5 NHPlayer] PLAYER ALREADY STARTED"
                  );
                }
                else {
                  hibV256Click(1);

                  setTimeout(() => {
                    try {
                      if (
                        !hibV256Document.documentElement ||
                        hibV256PlayerStarted()
                      ) {
                        console.log(
                          "[HIB v2.1.5 NHPlayer] SECOND CLICK SKIPPED: player already started"
                        );
                        return;
                      }

                      hibV256Click(2);

                      setTimeout(() => {
                        console.log(
                          "[HIB v2.1.5 NHPlayer] FINAL STATE:",
                          JSON.stringify({
                            playerStarted:
                              hibV256PlayerStarted(),
                            visibility:
                              document.visibilityState,
                            focused:
                              document.hasFocus()
                          })
                        );
                      }, 1000);
                    }
                    catch (error) {
                      console.warn(
                        "[HIB v2.1.5 NHPlayer] RETRY ERROR:",
                        String(error)
                      );
                    }
                  }, 300);
                }
              }
              catch (error) {
                console.warn(
                  "[HIB v2.1.5 NHPlayer] INIT ERROR:",
                  String(error)
                );
              }
            }
            else {
              console.warn(
                "[HIB v2.1.5 NHPlayer] PAGE CONTEXT UNAVAILABLE"
              );
            }
          }
        }

        for (
          const hibV251Frame of
          document.querySelectorAll("iframe")
        ) {
          try {
            const hibV251Doc =
              hibV251Frame.contentDocument;

            if (
              !hibV251Doc ||
              hibV251Doc.location.pathname !==
                "/player.php"
            ) {
              continue;
            }

            for (
              const hibV251Video of
              hibV251Doc.querySelectorAll("video")
            ) {
              const hibV251Media =
                hibV251Video.currentSrc ||
                hibV251Video.src;

              if (
                hibV251Media &&
                /[?&]verify=/i.test(
                  hibV251Media
                ) &&
                directMedia(hibV251Media)
              ) {
                addMedia(
                  hibV251Media,
                  90000,
                  "NHPlayer verified iframe video"
                );
              }
            }
          }
          catch (error) {
            // The frame may still be navigating.
          }
        }
      }
    }
    catch (error) {
      console.log(
        "[HIB v2.1.5 NHPlayer] INITIALIZATION ERROR:",
        error && error.name ? error.name : "Error"
      );
    }
    function addImage(
      value,
      baseScore,
      source,
      width,
      height
    ) {
      const url =
        absolute(value);

      if (
        !url ||
        !directImage(url) ||
        badImage(url)
      ) {
        return;
      }

      const w =
        Number(width || 0);

      const h =
        Number(height || 0);

      let score =
        Number(baseScore || 0);

      if (
        w >= 300 ||
        h >= 300
      ) {
        score +=
          6000;
      }

      if (
        w > 0 &&
        h > 0
      ) {
        score +=
          Math.min(
            18000,
            Math.floor(
              (w * h) /
              100
            )
          );
      }

      if (
        /(?:full|original|large|source|upload|image|photo|picture)/i.test(
          url
        )
      ) {
        score +=
          2500;
      }

      const current =
        images.get(url);

      if (
        !current ||
        score >
          current.score
      ) {
        images.set(
          url,
          {
            url,
            score,
            source,
            width:
              w,
            height:
              h
          }
        );
      }
    }

    for (
      const video of
      document.querySelectorAll(
        "video"
      )
    ) {
      /*
       * HIB-V3022-AD-SIZED-VIDEO
       * A video box with a standard banner/ad size (300x250, 336x280, 728x90,
       * 160x600 ...) is almost always an advertisement. It stays a candidate
       * (a page whose only media is a small clip still resolves) but ranks
       * far below real pictures, so a wrapper page's ad clip no longer beats
       * the full image. Size-based only, no site names.
       */
      let hibAdPenalty = 0;
      try {
        const hibBox = video.getBoundingClientRect();
        const bw = Math.round(hibBox.width), bh = Math.round(hibBox.height);
        if (
          bw > 0 && bh > 0 &&
          ((bw <= 340 && bh <= 290) ||
           (bh <= 100 && bw >= 400) ||
           (bw <= 170 && bh >= 590) ||
           (bw === 300 && bh === 600))
        ) {
          hibAdPenalty = 69000;
        }
        /* No box at all (hidden, blocked or not laid out in a background tab):
         * judge by the declared size instead. */
        else if (bw === 0 || bh === 0) {
          const dw = parseInt(video.getAttribute("width") || (video.style && video.style.width) || "0", 10) || 0;
          const dh = parseInt(video.getAttribute("height") || (video.style && video.style.height) || "0", 10) || 0;
          if (
            (dw > 0 && dw <= 340 && (dh === 0 || dh <= 290)) ||
            (dw === 0 && dh === 0)
          ) {
            hibAdPenalty = 69000;
          }
        }
        /* A silent looping clip wrapped in a link to ANOTHER site is a
         * click-through advertisement, whatever its size. */
        try {
          const wrap = video.closest("a[href]");
          if (
            wrap &&
            wrap.hostname &&
            wrap.hostname !== location.hostname &&
            video.muted !== false &&
            video.loop
          ) {
            hibAdPenalty = 69000;
          }
        } catch (error) {}
      } catch (error) {}

      addMedia(
        video.currentSrc,
        70000 - hibAdPenalty,
        "video.currentSrc"
      );

      addMedia(
        video.src ||
          video.getAttribute(
            "src"
          ),
        69000 - hibAdPenalty,
        "video.src"
      );

      for (
        const source of
        video.querySelectorAll(
          "source[src]"
        )
      ) {
        addMedia(
          source.src ||
            source.getAttribute(
              "src"
            ),
          68000 - hibAdPenalty,
          "video source"
        );
      }
    }

    for (
      const audio of
      document.querySelectorAll(
        "audio"
      )
    ) {
      addMedia(
        audio.currentSrc,
        67000,
        "audio.currentSrc"
      );

      addMedia(
        audio.src ||
          audio.getAttribute(
            "src"
          ),
        66000,
        "audio.src"
      );

      for (
        const source of
        audio.querySelectorAll(
          "source[src]"
        )
      ) {
        addMedia(
          source.src ||
            source.getAttribute(
              "src"
            ),
          65000,
          "audio source"
        );
      }
    }

    for (
      const source of
      document.querySelectorAll(
        "source[src]"
      )
    ) {
      addMedia(
        source.src ||
          source.getAttribute(
            "src"
          ),
        64000,
        "source.src"
      );
    }

    const mediaMetaSelectors =
      [
        [
          'meta[property="og:video"]',
          63000,
          "og:video"
        ],
        [
          'meta[property="og:video:url"]',
          63000,
          "og:video:url"
        ],
        [
          'meta[property="og:video:secure_url"]',
          63500,
          "og:video:secure_url"
        ],
        [
          'meta[name="twitter:player:stream"]',
          62500,
          "twitter:player:stream"
        ],

        /*
         * Sankaku video posts currently expose their signed MP4 URL
         * through og:image. addMedia() accepts it only when it is truly
         * a media URL, so ordinary JPEG/PNG/AVIF og:image values are not
         * affected.
         */
        [
          'meta[property="og:image"]',
          62000,
          "og:image media"
        ]
      ];

    for (
      const entry of
      mediaMetaSelectors
    ) {
      const node =
        document.querySelector(
          entry[0]
        );

      if (!node) {
        continue;
      }

      addMedia(
        node.content,
        entry[1],
        entry[2]
      );
    }

    /*
     * HIB-V248-ENCODED-PLAYER-MEDIA
     *
     * Read explicit player.php?vid=Base64 media declarations.
     * Submit decoded media to the existing generic media pipeline.
     *
     * No additional tabs, clicks, or network interception.
     */
    function hibV248DecodePlayerMedia(raw) {
      if (!raw || typeof raw !== "string") {
        return null;
      }

      try {
        const wrapper = new URL(raw, location.href);

        if (!/^https?:$/.test(wrapper.protocol)) {
          return null;
        }

        if (!/\/player\.php$/i.test(wrapper.pathname)) {
          return null;
        }

        const encoded = wrapper.searchParams.get("vid");

        if (!encoded || encoded.length > 16384) {
          return null;
        }

        const normalized = encoded.trim()
          .replace(/-/g, "+")
          .replace(/_/g, "/");

        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
          return null;
        }

        const decoded = atob(normalized);
        const separator = decoded.indexOf("|");

        const first = (
          separator >= 0
            ? decoded.slice(0, separator)
            : decoded
        ).trim();

        if (!first || first.length > 8192) {
          return null;
        }

        const mediaUrl = new URL(first);

        if (!/^https?:$/.test(mediaUrl.protocol)) {
          return null;
        }

        if (!directMedia(mediaUrl.href)) {
          return null;
        }

        return mediaUrl.href;
      }
      catch (error) {
        return null;
      }
    }

    const hibV248Attributes = [
      "data-id",
      "data-url",
      "data-src",
      "data-video",
      "data-stream"
    ];

    for (const attribute of hibV248Attributes) {
      const selector = "[" + attribute + "]";

      for (const element of document.querySelectorAll(selector)) {
        const raw = element.getAttribute(attribute);
        const decoded = hibV248DecodePlayerMedia(raw);

        if (!decoded) {
          continue;
        }

        /*
         * HIB-V249-NHPLAYER-VERIFIED-WRAPPER
         *
         * NHPlayer's /v/ page exposes a Base64 declaration whose
         * first field is an unsigned MP4.
         *
         * Do not promote that MP4 into the media candidate list.
         *
         * The existing v2.1.3 outbound resolver will instead follow
         * the data-id player.php wrapper using its one owned tab.
         *
         * player.php initializes JWPlayer and exposes the authorized
         * MP4 with its verify query through video.currentSrc.
         *
         * This exception applies only to NHPlayer /v/ documents.
         * Generic encoded-player handling remains unchanged elsewhere.
         */
        if (
          /^(?:www\.)?nhplayer\.com$/i.test(location.hostname) &&
          /^\/v\/[^/]+\/?$/i.test(location.pathname) &&
          /^\/player\.php$/i.test(
            new URL(raw, location.href).pathname
          )
        ) {
          continue;
        }

        addMedia(
          decoded,
          72000,
          "encoded player vid"
        );
      }
    }
    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      addMedia(
        anchor.href,
        60000,
        "a[href=media]"
      );
    }
    const og =
      document.querySelector(
        'meta[property="og:image"]'
      );

    if (og) {
      addImage(
        og.content,
        18000,
        "og:image",
        0,
        0
      );
    }

    const ogSecure =
      document.querySelector(
        'meta[property="og:image:secure_url"]'
      );

    if (ogSecure) {
      addImage(
        ogSecure.content,
        18500,
        "og:image:secure_url",
        0,
        0
      );
    }

    const twitter =
      document.querySelector(
        'meta[name="twitter:image"],meta[property="twitter:image"]'
      );

    if (twitter) {
      addImage(
        twitter.content,
        16000,
        "twitter:image",
        0,
        0
      );
    }

    for (
      const img of
      document.querySelectorAll(
        "img"
      )
    ) {
      const width =
        img.naturalWidth ||
        img.width ||
        0;

      const height =
        img.naturalHeight ||
        img.height ||
        0;

      /* ImageTwist identifies the main image using class="pic".
       * This is preferred to thumbnails, ads, and wrapper links. */
      const hibImageTwistMainImage =
        (location.hostname === "imagetwist.com" ||
         location.hostname.endsWith(".imagetwist.com")) &&
        img.matches("img.pic");

      addImage(
        img.currentSrc,
        hibImageTwistMainImage ? 30000 : 5000,
        hibImageTwistMainImage ? "imagetwist.main.currentSrc" : "img.currentSrc",
        width,
        height
      );

      addImage(
        img.src,
        hibImageTwistMainImage ? 29000 : 4500,
        hibImageTwistMainImage ? "imagetwist.main.src" : "img.src",
        width,
        height
      );

      for (
        const attr of [
          "data-src",
          "data-lazy-src",
          "data-original",
          "data-original-src",
          "data-image",
          "data-full",
          "data-fullsrc"
        ]
      ) {
        addImage(
          img.getAttribute(
            attr
          ),
          4800,
          "img." +
            attr,
          width,
          height
        );
      }

      const srcset =
        img.getAttribute(
          "srcset"
        );

      if (srcset) {
        for (
          const item of
          srcset.split(",")
        ) {
          addImage(
            item
              .trim()
              .split(/\s+/)[0],
            5000,
            "img.srcset",
            width,
            height
          );
        }
      }
    }

    /*
     * Full image links are usually stronger than arbitrary DOM images.
     */
    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      if (
        directImage(
          anchor.href
        )
      ) {
        addImage(
          anchor.href,
          15000,
          "a[href=image]",
          0,
          0
        );
      }
    }

    const orderedMedia =
      Array.from(
        media.values()
      )
        .sort(
          (a, b) =>
            b.score -
            a.score
        );

    const orderedImages =
      Array.from(
        images.values()
      )
        .sort(
          (a, b) =>
            b.score -
            a.score
        );

    /*
     * Collect plausible image-wrapper continuation links.
     *
     * We deliberately do not follow every link on an unknown page.
     */
    const outbound =
      [];

    const seenOutbound =
      new Set();

    for (
      const anchor of
      document.querySelectorAll(
        "a[href]"
      )
    ) {
      const url =
        absolute(
          anchor.href
        );

      if (
        !url ||
        seenOutbound.has(
          url
        ) ||
        url ===
          location.href
      ) {
        continue;
      }

      let score =
        0;

      const text =
        (
          anchor.textContent ||
          ""
        )
          .trim()
          .toLowerCase();

      const pathText =
        url.toLowerCase();

      if (
        directImage(url)
      ) {
        score +=
          20000;
      }

      if (
        anchor.querySelector(
          "img"
        )
      ) {
        score +=
          5000;
      }

      if (
        /full\s*(?:size|image)|original|view\s*(?:image|photo)|open\s*(?:image|photo)|download\s*(?:image|photo)/i.test(
          text
        )
      ) {
        score +=
          5000;
      }

      if (
        /\.(?:jpe?g|png|gif|webp|avif|bmp)\.(?:html?|php)(?:$|[?#])/i.test(
          pathText
        )
      ) {
        score +=
          4500;
      }

      if (
        /\/(?:image|images|img|photo|picture|pic|view|full|original|gallery|cover|p)\//i.test(
          pathText
        )
      ) {
        score +=
          2500;
      }

      /*
       * Require a meaningful image signal.
       */
      if (
        score <
        2500
      ) {
        continue;
      }

      seenOutbound.add(
        url
      );

      outbound.push({
        url,
        score,
        text:
          text.slice(
            0,
            100
          )
      });
    }

    /*
     * HIB-V247-DATA-ID-MEDIA-WRAPPER
     *
     * Some media hosts expose their playable continuation through a
     * JavaScript-controlled data-* attribute rather than an <a href>.
     *
     * NHPlayer is a concrete example:
     *
     *   <li data-id="/player.php?vid=...">
     *
     * Do not decode the embedded media token here. The player.php wrapper
     * may contain expiry/signature information required by the host.
     *
     * Instead, treat an HTTP(S) data-id URL containing a player-style path
     * and a media token parameter as a strong wrapper continuation.
     *
     * The existing generic resolver will navigate its one owned inactive
     * resolver tab to that wrapper and then inspect the resulting document
     * for real video/source/meta media.
     */
    for (
      const element of
      document.querySelectorAll(
        '[data-id]'
      )
    ) {
      const raw =
        element.getAttribute(
          'data-id'
        );

      if (!raw) {
        continue;
      }

      const url =
        absolute(
          raw
        );

      if (
        !url ||
        seenOutbound.has(
          url
        ) ||
        url ===
          location.href
      ) {
        continue;
      }

      let parsed =
        null;

      try {
        parsed =
          new URL(
            url
          );
      }
      catch (error) {
        parsed =
          null;
      }

      if (!parsed) {
        continue;
      }

      const path =
        parsed.pathname
          .toLowerCase();

      const hasMediaToken =
        parsed.searchParams.has(
          'vid'
        ) ||
        parsed.searchParams.has(
          'video'
        ) ||
        parsed.searchParams.has(
          'media'
        ) ||
        parsed.searchParams.has(
          'file'
        ) ||
        parsed.searchParams.has(
          'source'
        );

      const playerLike =
        /(?:^|\/)(?:player|embed|watch)(?:\.php)?(?:\/|$)/i.test(
          path
        );

      if (
        !playerLike ||
        !hasMediaToken
      ) {
        continue;
      }

      seenOutbound.add(
        url
      );

      outbound.push({
        url,

        score:
          60000,

        text:
          'data-id media wrapper'
      });
    }

    /*
     * HIB-V251-NHPLAYER-IFRAME-OUTBOUND-HOLD
     *
     * Once normal NHPlayer iframe initialization has begun,
     * remain on /v/ and allow the iframe media to become ready.
     * Do not replace the parent with player.php.
     */
    if (
      /^(?:www\.)?nhplayer\.com$/i.test(
        location.hostname
      ) &&
      /^\/v\/[^/]+\/?$/i.test(
        location.pathname
      ) &&
      document.documentElement &&
      document.documentElement.dataset.hibV251Activated
    ) {
      outbound.length = 0;
    }
    outbound.sort(
      (a, b) =>
        b.score -
        a.score
    );

    const challenge =
      /__cf_chl_|\/cdn-cgi\/challenge-platform/i.test(
        location.href
      ) ||
      /just a moment|checking your browser|attention required|security verification|verify you are human/i.test(
        document.title || ""
      ) ||
      !!document.querySelector(
        'iframe[src*="challenges.cloudflare.com"],' +
        'input[name="cf-turnstile-response"],' +
        '#challenge-running,' +
        '#challenge-stage,' +
        '.cf-turnstile'
      );

    return {
      href:
        location.href,

      title:
        document.title || "",

      readyState:
        document.readyState,

      challenge,

      best:
        orderedMedia.length
          ? orderedMedia[0]
          : (
              orderedImages.length
                ? orderedImages[0]
                : null
            ),

      media:
        orderedMedia.slice(
          0,
          12
        ),

      images:
        orderedImages.slice(
          0,
          12
        ),

      outbound:
        outbound.slice(
          0,
          12
        )
    };
  };

  /*
   * HIB-V258-NHPLAYER-FRAME-MEDIA
   *
   * Inspect all frames only for NHPlayer.
   * Select the /player.php frame only when it exposes
   * a signed MP4. Other sites retain result[0].
   */
  const hibV258Tab = await browser.tabs.get(tabId);
  const hibV258IsNH = !!(
    hibV258Tab &&
    hibV250IsNH(hibV258Tab.url || "")
  );

  const result = await browser.tabs.executeScript(
    tabId,
    {
      runAt: "document_end",
      allFrames: hibV258IsNH,
      code: "(" + inspect.toString() + ")()"
    }
  );

  if (!result || !result.length) {
    return null;
  }

  /*
   * HIB-V259-NHPLAYER-FRAME-DIAGNOSTICS
   *
   * NHPlayer-only frame inventory and verified MP4 selection.
   * Retains generic top-level behavior for other hosts.
   * Never log the full signed media URL.
   */
  if (hibV258IsNH) {
    const hibV259Frames = [];

    let hibV259Selected = null;

    for (const entry of result) {
      if (!entry || typeof entry.href !== "string") {
        hibV259Frames.push({
          frame: "[invalid]",
          mediaCount: 0,
          hasVerify: false
        });
        continue;
      }

      let hibV259Path = "[invalid-url]";
      let hibV259PlayerFrame = false;

      try {
        const hibV259URL = new URL(entry.href);

        hibV259Path = hibV259URL.pathname;

        hibV259PlayerFrame = (
          hibV259URL.protocol === "https:" &&
          hibV259URL.hostname === "nhplayer.com" &&
          hibV259URL.pathname === "/player.php"
        );
      }
      catch (error) {
        // Ignore malformed document URLs.
      }

      const hibV259Media =
        Array.isArray(entry.media) ? entry.media : [];

      let hibV259Signed = null;

      if (hibV259PlayerFrame) {
        for (const candidate of hibV259Media) {
          if (!candidate || typeof candidate.url !== "string") {
            continue;
          }

          try {
            const hibV259MediaURL = new URL(candidate.url);

            if (
              hibV259MediaURL.protocol === "https:" &&
              /\.mp4$/i.test(hibV259MediaURL.pathname) &&
              hibV259MediaURL.searchParams.has("verify") &&
              hibV259MediaURL.searchParams.get("verify")
            ) {
              if (
                !hibV259Signed ||
                Number(candidate.score || 0) >
                  Number(hibV259Signed.score || 0)
              ) {
                hibV259Signed = candidate;
              }
            }
          }
          catch (error) {
            // Ignore malformed media candidates.
          }
        }
      }

      hibV259Frames.push({
        frame: hibV259Path,
        ready: entry.readyState || "unknown",
        mediaCount: hibV259Media.length,
        hasVerify: !!hibV259Signed
      });

      if (hibV259Signed && !hibV259Selected) {
        entry.best = hibV259Signed;
        hibV259Selected = entry;
      }
    }

    const hibV259Signature =
      JSON.stringify(hibV259Frames);

    if (
      typeof hibV213InspectGenericTab.hibV259LastSignature !==
        "string" ||
      hibV213InspectGenericTab.hibV259LastSignature !==
        hibV259Signature
    ) {
      hibV213InspectGenericTab.hibV259LastSignature =
        hibV259Signature;

      console.log(
        "[HIB v2.1.5 NHPlayer] FRAME STATE:",
        hibV259Signature
      );
    }

    if (hibV259Selected) {
      const hibV259URL = new URL(
        hibV259Selected.best.url
      );

      console.log(
        "[HIB v2.1.5 NHPlayer] VERIFIED FRAME MEDIA:",
        JSON.stringify({
          frame: "/player.php",
          host: hibV259URL.hostname,
          path: hibV259URL.pathname,
          verified: true,
          score: hibV259Selected.best.score,
          source: hibV259Selected.best.source
        })
      );

      /* HIB-V277-NHPLAYER-SELECTED-FRAME-SUBTITLE */
      hibV259Selected.subtitleURL = null;

      try {
        const playerPage = new URL(hibV259Selected.href);

        if (
          playerPage.protocol === "https:" &&
          playerPage.hostname === "nhplayer.com" &&
          playerPage.pathname === "/player.php"
        ) {
          const encoded = playerPage.searchParams.get("s");

          if (encoded) {
            const decoded = atob(encoded);
            const subtitle = new URL(decoded);

            if (
              subtitle.protocol === "https:" &&
              /\.(srt|vtt)$/i.test(subtitle.pathname) &&
              !subtitle.username &&
              !subtitle.password
            ) {
              hibV259Selected.subtitleURL = subtitle.href;
            }
          }
        }
      } catch (error) {
        // Subtitle failures must never block MP4 playback.
      }

      console.log(
        "[HIB v2.1.5 NHPlayer] SELECTED FRAME SUBTITLE:",
        JSON.stringify({
          found: !!hibV259Selected.subtitleURL,
          format: hibV259Selected.subtitleURL
            ? new URL(hibV259Selected.subtitleURL)
                .pathname.split(".").pop().toLowerCase()
            : null
        })
      );
      return hibV259Selected;
    }
  }

  /*
   * HIB-V260-NHPLAYER-DIRECT-MEDIA
   *
   * NHPlayer-only direct iframe fallback.
   * Preserve v2.1.3 generic result selection.
   * Never activate, focus, or play media.
   */
  if (hibV258IsNH) {
    try {
      const hibV260Probe = () => {
        let page;

        try {
          page = new URL(location.href);
        }
        catch (error) {
          return null;
        }

        if (
          page.protocol !== "https:" ||
          page.hostname !== "nhplayer.com" ||
          page.pathname !== "/player.php"
        ) {
          return null;
        }


        /*
         * HIB-V268-NHPLAYER-SILENT-PLAYBACK
         *
         * Muted playback initialization.
         * One attempt per video DOM element.
         */
        function hibV268TrySilentPlayback(video) {
          if (!video || video.nodeName !== "VIDEO") {
            return;
          }

          if (
            video.hasAttribute(
              "data-hib-v268-silent-attempt"
            )
          ) {
            return;
          }

          video.setAttribute(
            "data-hib-v268-silent-attempt",
            "started"
          );

          try {
            video.muted = true;
            video.defaultMuted = true;
            video.volume = 0;
            video.autoplay = true;
            video.setAttribute("muted", "");
            video.setAttribute("autoplay", "");

            console.log(
              "[HIB v2.1.5 NHPlayer] SILENT PLAY REQUEST:",
              JSON.stringify({
                visibility: document.visibilityState,
                focused: document.hasFocus(),
                pausedBeforePlay: video.paused,
                muted: video.muted,
                readyState: video.readyState
              })
            );

            const result = video.play();

            if (
              result &&
              typeof result.then === "function"
            ) {
              result.then(
                () => {
                  video.setAttribute(
                    "data-hib-v268-silent-attempt",
                    "accepted"
                  );

                  console.log(
                    "[HIB v2.1.5 NHPlayer] SILENT PLAY ACCEPTED:",
                    JSON.stringify({
                      visibility: document.visibilityState,
                      focused: document.hasFocus(),
                      paused: video.paused,
                      muted: video.muted,
                      readyState: video.readyState,
                      hasCurrentSrc: !!video.currentSrc
                    })
                  );
                },
                error => {
                  video.setAttribute(
                    "data-hib-v268-silent-attempt",
                    "rejected"
                  );

                  console.warn(
                    "[HIB v2.1.5 NHPlayer] SILENT PLAY REJECTED:",
                    JSON.stringify({
                      name: error && error.name
                        ? error.name
                        : "UnknownError",
                      message: error && error.message
                        ? String(error.message).slice(0, 180)
                        : "",
                      visibility: document.visibilityState,
                      focused: document.hasFocus()
                    })
                  );
                }
              );
            }
          }
          catch (error) {
            video.setAttribute(
              "data-hib-v268-silent-attempt",
              "exception"
            );

            console.warn(
              "[HIB v2.1.5 NHPlayer] SILENT PLAY EXCEPTION:",
              String(error).slice(0, 180)
            );
          }
        }

        const candidateURLs = [];

        for (const video of document.querySelectorAll("video")) {
          hibV268TrySilentPlayback(video);
          candidateURLs.push(video.currentSrc);
          candidateURLs.push(video.src);
          candidateURLs.push(video.getAttribute("src"));

          for (const source of video.querySelectorAll("source")) {
            candidateURLs.push(source.src);
          }
        }

        for (const resource of performance.getEntriesByType("resource")) {
          candidateURLs.push(resource.name);
        }

        let selected = null;

        for (const value of candidateURLs) {
          if (typeof value !== "string" || !value) {
            continue;
          }

          try {
            const url = new URL(value, location.href);

            if (
              url.protocol === "https:" &&
              /\.mp4$/i.test(url.pathname) &&
              !!url.searchParams.get("verify")
            ) {
              selected = url.href;
              break;
            }
          }
          catch (error) {
            // Ignore non-URL media references.
          }
        }

        return {
          href: location.href,
          readyState: document.readyState,
          videoCount: document.querySelectorAll("video").length,
          /* HIB-V275-NHPLAYER-SUBTITLE-CAPTURE */
          subtitleReference: !!page.searchParams.get("s"),
          subtitleURL: (() => {
            const encoded = page.searchParams.get("s");
            if (!encoded) return null;

            try {
              const decoded = atob(encoded);
              const url = new URL(decoded);

              if (
                url.protocol !== "https:" ||
                !/\.(srt|vtt)$/i.test(url.pathname) ||
                url.username ||
                url.password
              ) {
                return null;
              }

              return url.href;
            } catch (error) {
              return null;
            }
          })(),
          mediaURL: selected
        };
      };

      const hibV260Results = await browser.tabs.executeScript(
        tabId,
        {
          allFrames: true,
          runAt: "document_idle",
          code: "(" + hibV260Probe.toString() + ")()"
        }
      );

      const hibV260Player = (
        Array.isArray(hibV260Results)
          ? hibV260Results
          : []
      ).find(entry =>
        entry &&
        typeof entry.href === "string" &&
        /^https:\/\/nhplayer\.com\/player\.php(?:\?|$)/i.test(
          entry.href
        )
      );

      const hibV260State = hibV260Player
        ? {
            playerFound: true,
            videoCount: hibV260Player.videoCount,
            subtitleReference:
              hibV260Player.subtitleReference,
            hasVerifiedMP4: !!hibV260Player.mediaURL
          }
        : {
            playerFound: false,
            videoCount: 0,
            subtitleReference: false,
            hasVerifiedMP4: false
          };

      const hibV260Signature = JSON.stringify(
        hibV260State
      );

      if (
        hibV213InspectGenericTab.hibV260LastSignature !==
        hibV260Signature
      ) {
        hibV213InspectGenericTab.hibV260LastSignature =
          hibV260Signature;

        console.log(
          "[HIB v2.1.5 NHPlayer] DIRECT PROBE:",
          hibV260Signature
        );
      }

      if (hibV260Player && hibV260Player.mediaURL) {
        const hibV260URL = new URL(
          hibV260Player.mediaURL
        );

        if (
          hibV260URL.protocol === "https:" &&
          /\.mp4$/i.test(hibV260URL.pathname) &&
          !!hibV260URL.searchParams.get("verify")
        ) {
          const hibV260Candidate = {
            url: hibV260URL.href,
            score: 70000,
            source: "nhplayer iframe video.currentSrc"
          };

          console.log(
            "[HIB v2.1.5 NHPlayer] DIRECT MEDIA FOUND:",
            JSON.stringify({
              host: hibV260URL.hostname,
              path: hibV260URL.pathname,
              verified: true,
              score: hibV260Candidate.score
            })
          );

          return {
            href: hibV260Player.href,
            title: "",
            readyState: hibV260Player.readyState,
            challenge: false,
            /* HIB-V276-NHPLAYER-SUBTITLE-PROPAGATION */
            subtitleURL: hibV260Player.subtitleURL || null,
            best: hibV260Candidate,
            media: [hibV260Candidate],
            images: [],
            outbound: []
          };
        }
      }
    }
    catch (error) {
      console.warn(
        "[HIB v2.1.5 NHPlayer] DIRECT PROBE ERROR:",
        String(error)
      );
    }
  }
  return result[0];
}

async function hibV213ResolveGeneric(
  pageUrl
) {
  const original =
    hibV213NormalizeUrl(
      pageUrl
    );

  if (!original) {
    throw new Error(
      "Invalid generic wrapper URL"
    );
  }

  /* ImageTwist's /ID/filename.jpg URLs are HTML wrapper pages.
   * Keep direct-image handling unchanged for every other host. */
  const hibIsImageTwistWrapperUrl = (value) => {
    try {
      const u = new URL(value);
      const host = u.hostname.toLowerCase();
      const parts = u.pathname.split("/").filter(Boolean);
      return (host === "imagetwist.com" || host.endsWith(".imagetwist.com")) &&
        parts.length === 2 &&
        (parts[1].toLowerCase().endsWith(".jpg") ||
         parts[1].toLowerCase().endsWith(".jpeg"));
    } catch (_) {
      return false;
    }
  };
  const hibImageTwistWrapper = hibIsImageTwistWrapperUrl(original);

  if (
    !hibImageTwistWrapper &&
    hibV213DirectImage(
      original
    )
  ) {
    return {
      ok:
        true,

      originalUrl:
        original,

      fullUrl:
        original,

      source:
        "already-direct",

      chain:
        [
          original
        ]
    };
  }

  if (
    /* HIB-V271-NHPLAYER-FRESH-CACHE-READ */
    !hibV250IsNH(original) &&
    hibV213GenericCache.has(original)
  ) {
    return hibV213GenericCache.get(
      original
    );
  }

  /* site-down memory: do not open a helper tab for a host the probe has just found down */
  if (window.hibImgIsDown && window.hibImgIsDown(original)) {
    throw new Error("Image host is down (recent probe); no helper tab opened");
  }

  const tab =
    await hibV218CreateOwnedTab({
      url:
        original,

      active:
        false
    });

  if (
    !tab ||
    typeof tab.id !==
      "number"
  ) {
    throw new Error(
      "Generic resolver tab creation failed"
    );
  }

  const tabId =
    tab.id;

  const visited =
    new Set();

  const started =
    Date.now();

  let lastDocumentUrl =
    "";

  let lastCandidateUrl =
    "";

  let candidateStablePolls =
    0;

  let poll =
    0;

  let lastInfo =
    null;

  /*
   * HIB-V265-NHPLAYER-ADJUSTABLE-TIMEOUT
   * Read saved setting once per resolver attempt.
   */
  let hibV265NHTimeoutMs = 30000;

  /* HIB-V269-DIAGNOSTIC-STORAGE-FIX */
  /* HIB-V267-DIAGNOSTIC-MODE */
  let hibV267KeepDiagnosticTab = false;

  if (hibV250IsNH(original)) {
    try {
      const settings = await browser.storage.local.get([
        "hibV265NHPlayerTimeoutSeconds",
        "hibV267DiagnosticMode"
      ]);

      hibV267KeepDiagnosticTab =
        settings.hibV267DiagnosticMode === true;

      const seconds = Number(
        settings.hibV265NHPlayerTimeoutSeconds
      );

      if (
        Number.isInteger(seconds) &&
        seconds >= 10 &&
        seconds <= 90 &&
        seconds % 10 === 0
      ) {
        hibV265NHTimeoutMs = seconds * 1000;
      }
    }
    catch (error) {
      console.warn(
        "[HIB v2.1.5 NHPlayer] Settings unavailable; using 30s."
      );
    }

    console.log(
      "[HIB v2.1.5 NHPlayer] TIMEOUT CONFIG:",
      JSON.stringify({
        seconds: hibV265NHTimeoutMs / 1000,
        keepFailedTab: true
      })
    );
  }
  console.log(
    "[HIB v2.1.5 generic background] START:",
    original
  );

  try {
    while (
      /* HIB-V261-NHPLAYER-EXTENDED-READINESS */
      Date.now() - started <
      (hibV250IsNH(original) ? hibV265NHTimeoutMs :
        /(^|\.)imagetwist\.com$/i.test(new URL(original).hostname) ? 16000 : 30000)
    ) {
      poll +=
        1;

      /* site-down memory: a probe found this host down while the helper tab was loading: stop at once (the tab is closed by the cleanup below) */
      if (window.hibImgIsDown && window.hibImgIsDown(original)) {
        throw new Error("Image host is down (recent probe); resolver stopped");
      }

      let tabInfo =
        null;

      try {
        tabInfo =
          await browser.tabs.get(
            tabId
          );
      }
      catch (error) {
        throw new Error(
          "Generic resolver tab disappeared"
        );
      }

      const tabUrl =
        tabInfo &&
        tabInfo.url
          ? tabInfo.url
          : "";

      if (
        !hibIsImageTwistWrapperUrl(tabUrl) &&
        hibV213DirectImage(
          tabUrl
        )
      ) {
        const result = {
          ok:
            true,

          originalUrl:
            original,

          fullUrl:
            tabUrl,

          source:
            "direct tab URL",

          chain:
            Array.from(
              visited
            ),

          pollCount:
            poll
        };

        /* HIB-V271-NHPLAYER-FRESH-CACHE-WRITE */
        if (!hibV250IsNH(original)) {
          hibV213GenericCache.set(original, result);
        }

        return result;
      }

      let info =
        null;

      try {
        info =
          await hibV213InspectGenericTab(
            tabId
          );
      }
      catch (error) {
        /*
         * Normal while redirects replace the document.
         */
        hibV250Log(original, "INSPECTION ERROR", {
          poll: poll,
          tab: hibV250SafeURL(tabUrl),
          name: error && error.name ? error.name : "Error",
          message: error && error.message
            ? String(error.message).slice(0, 200)
            : "[no message]"
        });
      }


      /*
       * HIB-V266-NHPLAYER-NETWORK-FALLBACK
       */
      if (
        hibV250IsNH(original) &&
        (
          !info ||
          !info.best ||
          !info.best.url ||
          info.best.score < 12000
        )
      ) {
        const captured = hibV266NetworkMedia.get(tabId);

        if (captured) {
          try {
            const media = new URL(captured);

            if (
              media.protocol === "https:" &&
              (
                media.hostname === "1hanime.com" ||
                media.hostname.endsWith(".1hanime.com")
              ) &&
              /\.mp4$/i.test(media.pathname) &&
              media.searchParams.get("verify")
            ) {
              const candidate = {
                url: media.href,
                source: "nhplayer verified network request",
                score: 70000
              };

              info = {
                href: tabUrl,
                title: "",
                readyState: "network-captured",
                challenge: false,
                best: candidate,
                media: [candidate],
                images: [],
                outbound: []
              };

              console.log(
                "[HIB v2.1.5 NHPlayer] NETWORK FALLBACK READY:",
                JSON.stringify({
                  host: media.hostname,
                  path: media.pathname,
                  hasVerify: true,
                  poll: poll
                })
              );
            }
          }
          catch (error) {
            // Ignore invalid or incomplete captured URLs.
          }
        }
      }

      /* Shared picture finder: the generic scoring found nothing strong; read the common signals (JSON-LD ImageObject, og:image, twitter:image, image_src,
       * large img, image links). A verified result is given a strong score and then goes through the same "same candidate twice" check as any other. */
      if (
        !hibV250IsNH(original) &&
        (!info || !info.best || !info.best.url || info.best.score < 12000)
      ) {
        if (poll >= 3 && poll % 3 === 0 && !hibImgFinderSticky.get(tabId)) {
          const fb = await hibImgFindPicture(tabId);
          const best = fb && fb.best;
          if (best && /^https?:/i.test(best.url) && await hibImgVerifyPicture(best.url)) {
            if (hibImgFinderSticky.size > 40) hibImgFinderSticky.clear();
            hibImgFinderSticky.set(tabId, best);
            console.warn("[HIB LAYOUT CHANGED] generic wrapper: used the shared finder:", best.source, best.url);
          }
        }
        const kept = hibImgFinderSticky.get(tabId);
        if (kept) {
          info = Object.assign({}, info || { href: tabUrl, title: "", readyState: "", challenge: false, media: [], images: [], outbound: [] },
            { best: { url: kept.url, source: "layout-fallback: " + kept.source, score: 12000 + kept.score } });
        }
      }

      if (hibV250IsNH(original)) {
        hibV250Log(original, "INSPECT", {
          poll: poll,
          tab: hibV250SafeURL(tabUrl),
          document: hibV250SafeURL(info && info.href),
          ready: info ? info.readyState : "no result",
          mediaCount: info && Array.isArray(info.media)
            ? info.media.length : 0,
          bestScore: info && info.best
            ? info.best.score : null,
          bestSource: info && info.best
            ? info.best.source : null,
          bestURL: hibV250SafeURL(
            info && info.best ? info.best.url : ""
          ),
          hasVerify: !!(
            info &&
            info.best &&
            /[?&]verify=/i.test(info.best.url || "")
          )
        });
      }

      if (info) {
        lastInfo =
          info;

        const current =
          info.href ||
          tabUrl;

        if (
          current &&
          current !==
            lastDocumentUrl
        ) {
          lastDocumentUrl =
            current;

          if (
            !visited.has(
              current
            )
          ) {
            visited.add(
              current
            );

            console.log(
              "[HIB v2.1.5 generic background] HOP",
              visited.size,
              current
            );

            if (
              visited.size >
              4
            ) {
              throw new Error(
                "Generic maximum chain depth of 4 exceeded"
              );
            }
          }
        }

        if (
          info.best &&
          info.best.url &&
          !hibIsImageTwistWrapperUrl(info.best.url) &&
          info.best.score >=
            12000
        ) {
          if (
            info.best.url ===
            lastCandidateUrl
          ) {
            candidateStablePolls +=
              1;
          }
          else {
            lastCandidateUrl =
              info.best.url;

            candidateStablePolls =
              1;
          }

          console.log(
            "[HIB v2.1.5 generic background] candidate:",
            info.best.score,
            info.best.url,
            "stable=" +
              candidateStablePolls
          );

          /*
           * Require the same strong image candidate twice, 500ms apart.
           */
          if (
            candidateStablePolls >=
              2
          ) {
            const result = {
              ok:
                true,

              originalUrl:
                original,

              fullUrl:
                info.best.url,

              source:
                info.best.source,

              score:
                info.best.score,

              /* HIB-V276-NHPLAYER-FINAL-SUBTITLE */
              subtitleURL: hibV250IsNH(original) &&
                typeof info.subtitleURL === "string"
                  ? info.subtitleURL
                  : null,

              chain:
                Array.from(
                  visited
                ),

              pollCount:
                poll
            };

            /* HIB-V271-NHPLAYER-FRESH-CACHE-WRITE */
            if (!hibV250IsNH(original)) {
              hibV213GenericCache.set(original, result);
            }

            if (hibV250IsNH(original)) {
              hibV250Log(original, "SUCCESS", {
                poll: poll,
                media: hibV250SafeURL(result.fullUrl),
                hasVerify: /[?&]verify=/i.test(
                  result.fullUrl || ""
                ),
                source: result.source,
                score: result.score
              });
            }
            else {
              console.log(
                "[HIB v2.1.5 generic background] STRONG MEDIA READY:",
                result
              );
            }

            return result;
          }

          /* HIB394_CANDIDATE_HOLD: a strong, non-wrapper candidate was just
           * seen but has not yet repeated (stable<2). Wait for the next poll
           * to confirm it instead of falling through to outbound-link
           * navigation below, which can discard this candidate for a
           * same-page <a> wrapper around it that scores higher. */
          await hibV213Sleep(
            500
          );

          continue;
        }
        else {
          lastCandidateUrl =
            "";

          candidateStablePolls =
            0;
        }
        /*
         * HIB-V224-SANKAKU-POST-HOLD
         *
         * Sankaku post pages are SPA/media pages. While the requested
         * post is still loading, generic outbound scoring sees the site
         * homepage and recommendation cards as plausible continuations.
         *
         * Never leave the requested /posts/<id> page merely because its
         * media has not appeared yet. Keep polling that exact document.
         *
         * Once video/image media becomes available, the normal strong
         * candidate path above returns it.
         */
        let hibV224HoldSankakuPost =
          false;

        try {
          const hibV224Url =
            new URL(
              info &&
              info.href
                ? info.href
                : current
            );

          hibV224HoldSankakuPost =
            /(^|\.)sankakucomplex\.com$/i.test(
              hibV224Url.hostname
            ) &&
            /^\/posts\/[^/]+\/?$/i.test(
              hibV224Url.pathname
            );
        }
        catch (error) {
          hibV224HoldSankakuPost =
            false;
        }

        if (
          hibV224HoldSankakuPost
        ) {
          if (
            poll === 1 ||
            poll % 5 === 0
          ) {
            console.log(
              "[HIB v2.1.5 generic background] SANKAKU POST HOLD - waiting for requested post media:",
              info &&
              info.href
                ? info.href
                : current
            );
          }

          await hibV213Sleep(
            500
          );

          continue;
        }

        /*
         * If no strong image has appeared after the page has had a moment,
         * follow only the highest-scoring image-like outbound link.
         */
        if (
          poll >= 3 &&
          Array.isArray(
            info.outbound
          ) &&
          info.outbound.length
        ) {
          const next =
            info.outbound.find(
              item =>
                item &&
                item.url &&
                !visited.has(
                  item.url
                )
            );

          if (
            next &&
            next.score >=
              2500
          ) {
            visited.add(
              next.url
            );

            if (
              visited.size >
              4
            ) {
              throw new Error(
                "Generic maximum chain depth of 4 exceeded"
              );
            }

            if (hibV250IsNH(original)) {
              hibV250Log(original, "NAVIGATE", {
                poll: poll,
                destination: hibV250SafeURL(next.url),
                score: next.score
              });
            }
            else {
              console.log(
                "[HIB v2.1.5 generic background] following wrapper outbound:",
                next.score,
                next.url
              );
            }

            await browser.tabs.update(
              tabId,
              {
                url:
                  next.url
              }
            );

            hibV250Log(original, "NAVIGATION ACCEPTED", {
              poll: poll,
              destination: hibV250SafeURL(next.url)
            });

            lastCandidateUrl =
              "";

            candidateStablePolls =
              0;

            await hibV213Sleep(
              500
            );

            continue;
          }
        }
      }

      await hibV213Sleep(
        500
      );
    }

    hibV250Log(original, "TIMEOUT", {
      poll: poll,
      lastDocument: hibV250SafeURL(lastDocumentUrl),
      lastReady: lastInfo ? lastInfo.readyState : "none",
      lastMediaCount:
        lastInfo && Array.isArray(lastInfo.media)
          ? lastInfo.media.length
          : 0
    });

    /*
     * HIB-V252-NHPLAYER-RETAIN-TIMEOUT
     * Diagnostic only: retain NHPlayer on timeout.
     */
    var hibV252RetainOnTimeout = hibV250IsNH(original);

    /*
     * HIB-V265-NHPLAYER-TIMEOUT-METRICS
     * Do not reference an unverified polling counter.
     */
    if (hibV250IsNH(original)) {
      console.warn(
        "[HIB v2.1.5 NHPlayer] TIMEOUT METRICS:",
        JSON.stringify({
          elapsedSeconds: +((Date.now() - started) / 1000).toFixed(2),
          configuredSeconds: hibV265NHTimeoutMs / 1000,
          diagnosticTabExpectedToRemain: true
        })
      );
    }
    throw new Error(
      "Generic resolver timed out after " + (hibV250IsNH(original) ? hibV265NHTimeoutMs / 1000 : 30) + " seconds. Last inspection: " +
      JSON.stringify(
        lastInfo
      )
    );
  }
  finally {
    /* HIB-V267-SUCCESS-RETENTION */
    if (
      hibV252RetainOnTimeout ||
      (hibV250IsNH(original) && hibV267KeepDiagnosticTab)
    ) {
      if (hibV250IsNH(original) && hibV267KeepDiagnosticTab) {
        hibV267LastDiagnosticTabId = tabId;

        console.log(
          "[HIB v2.1.5 NHPlayer] DIAGNOSTIC TAB RETAINED:",
          JSON.stringify({
            tabId: tabId,
            reason: hibV252RetainOnTimeout
              ? "timeout"
              : "resolution finished",
            ownerReleaseRequired: true
          })
        );
      }

      hibV266NetworkMedia.delete(tabId);
      /*
       * HIB-V252-NHPLAYER-RETAIN-TIMEOUT-CLEANUP
       * Outer owner queue releases normally.
       * Only the timed-out NHPlayer tab is preserved.
       */
      console.warn(
        "[HIB v2.1.5 NHPlayer] RETAINED TAB FOR INSPECTION:",
        tabId,
        "Wait for owner RELEASE before selecting"
      );
      /*
       * HIB-V253-NHPLAYER-DETACH-OWNER
       *
       * Preserve the NHPlayer diagnostic tab after timeout.
       * Complete the normal orphan sweep, then release ownership.
       * Release also cancels the 60-second watchdog.
       *
       * The retained tab is no longer subject to resolver
       * activation protection.
       */
      if (hibV218OwnedTabId === tabId) {
        await hibV221SweepNoOpenerOrphans();

        hibV218Release(
          "NHPlayer diagnostic tab detached"
        );

        console.warn(
          "[HIB v2.1.5 NHPlayer] DETACHED:",
          tabId,
          "Safe to inspect manually"
        );
      }
    }
    else {
      try {
        await browser.tabs.remove(tabId);
      }
      catch (error) {}
    }
  }
}

browser.runtime.onMessage.addListener(
  message => {
    if (
      !message ||
      message.type !==
        "hib-v2-resolve-generic"
    ) {
      return undefined;
    }

    const target =
      hibV213NormalizeUrl(
        message.pageUrl
      );

    if (!target) {
      return Promise.resolve({
        ok:
          false,

        error:
          "Invalid generic wrapper URL"
      });
    }

    if (
      hibV213GenericInflight.has(
        target
      )
    ) {
      return hibV213GenericInflight.get(
        target
      );
    }

    const job =
      hibV213ResolveGeneric(
        target
      )
        .catch(error => ({
          ok:
            false,

          error:
            String(error)
        }))
        .finally(() => {
          hibV213GenericInflight.delete(
            target
          );
        });

    hibV213GenericInflight.set(
      target,
      job
    );

    return job;
  }
);

console.log(
  "[HIB v2.1.5 generic background] fallback resolver loaded"
);

/* ===== IMAGE SECTION - STRAY-TAB SAFETY NET (new in rc386) =====
 * Wrapper sites sometimes leave a second tab of their own site behind (a redirect to the site's home page, a window.open that the opener checks cannot see).
 * Tabs born while a resolver owned the slot are remembered; 1.2 s after the LAST resolver is done, every remembered tab that is still open, is NOT the tab the
 * user is looking at, and belongs to the same site (base domain) as a resolver tab, is closed. Nothing is touched while another resolver is running. */
const hibImgBorn = new Set();
const hibImgSites = new Set();
const hibImgBase = host => String(host || "").split(".").slice(-2).join(".");
function hibImgNoteHost(host) { if (host && !/(^|\.)dlsite\.com$/.test(host)) hibImgSites.add(hibImgBase(host)); }   // DLsite is never swept: it stays exactly as in 2.1.5
browser.tabs.onCreated.addListener(tab => { if (hibV218Busy && typeof tab.id === "number") hibImgBorn.add(tab.id); });
let hibImgSweepTimer = null;
function hibImgScheduleSweep() {
  clearTimeout(hibImgSweepTimer);
  hibImgSweepTimer = setTimeout(async () => {
    if (hibV218Busy) return;                                                  // another resolver took the slot: its release sweeps later
    for (const id of Array.from(hibImgBorn)) {
      hibImgBorn.delete(id);
      try {
        const t = await browser.tabs.get(id);
        if (t.active) continue;
        let host = "";
        try { host = new URL(t.url || t.pendingUrl || "").hostname; } catch (e) {}
        if (host && !hibImgSites.has(hibImgBase(host))) continue;             // other sites (the user's own tabs) are left alone
        console.log("[HIB image] closing stray tab:", id, t.url);
        await browser.tabs.remove(id);
      } catch (e) {}
    }
  }, 1200);
}

/* ===== IMAGE SECTION - EXTRA-TAB SWEEP (new in rc386) =====
 * Some wrapper pages open a second tab (window.open / target=_blank, also with noopener, which the 2.1.5 opener check cannot see). While a resolver owns the slot,
 * every tab that the owned tab (or one of its children) opens is closed at once, so no stray tab is left behind when the resolver tab itself closes. */
browser.webNavigation.onCreatedNavigationTarget.addListener(d => {
  if (!hibV218Busy || typeof d.tabId !== "number") return;
  if (/(^|\.)dlsite\.com$/.test(hibV221OwnedHost)) return;                  // DLsite: replacement tabs are adopted, not closed (see the owner listener)
  if (d.sourceTabId === hibV218OwnedTabId || hibV218Children.has(d.sourceTabId)) {
    hibV218Children.add(d.tabId);
    console.log("[HIB image] closing extra tab opened by the resolver:", d.tabId, d.url);
    browser.tabs.remove(d.tabId).catch(() => {});
  }
});

/* ===== IMAGE SECTION - SOURCE-SITE REGISTRAR (new in rc386) =====
 * IMAGE sites have their OWN gate, separate from the video gate: the sites marked as image sites in HIB ("Add Image Site", storage 'hibImageSiteHosts',
 * { host: true }). The video list (enabledSites / siteMediaModes / scan hosts) is never read here. The image page script is registered for every image
 * site and follows the list live (add / remove a site and it appears / disappears at once). */
const hibImgRegs = new Map();
const hibImgNorm = x => String(x || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "").replace(/^www\./, "");
async function hibImgSync() {
  let s = {};
  try { s = await browser.storage.local.get("hibImageSiteHosts"); } catch (e) { return; }
  const wanted = new Set();
  for (const [k, v] of Object.entries(s.hibImageSiteHosts || {})) {
    const h = hibImgNorm(k);
    if (v !== true || !h || !/^[a-z0-9.-]+$/.test(h) || h.includes("..")) continue;
    wanted.add(h);
  }
  for (const [h, reg] of Array.from(hibImgRegs)) {
    if (!wanted.has(h)) { try { await reg.unregister(); } catch (e) {} hibImgRegs.delete(h); }
  }
  for (const h of wanted) {
    if (hibImgRegs.has(h)) continue;
    try {
      hibImgRegs.set(h, await browser.contentScripts.register({
        matches: ["https://" + h + "/*", "https://www." + h + "/*", "http://" + h + "/*", "http://www." + h + "/*"],
        js: [{ file: "hib_shared_image_viewer.js" }, { file: "hib_img_collect.js" }, { file: "hib_img_content.js" }],
        runAt: "document_idle"
      }));
    } catch (e) { console.warn("[HIB image] register failed", h, e); }
  }
  console.log("[HIB image] image sites:", Array.from(wanted));
}
let hibImgSyncTimer = null;
browser.storage.onChanged.addListener((ch, area) => {
  if (area !== "local" || !ch.hibImageSiteHosts) return;
  clearTimeout(hibImgSyncTimer);
  hibImgSyncTimer = setTimeout(hibImgSync, 300);
});
hibImgSync();
/* 3.1.162 diagnostic read: is this host registered as an image site, and is hib_img_content.js actually injected for it - for the "Report a problem"
 * capture (tools.js), the same question hib-rc161-injection-state answers for the video side. */
browser.runtime.onMessage.addListener(message => {
  if (!message || message.type !== "hib-rc162-image-injection-state") return undefined;
  const host = hibImgNorm(message.host);
  return Promise.resolve({ ok: true, host, imageSite: hibImgRegs.has(host) });
});
/* ===== IMAGE SECTION - SELF-HEAL (new in 3.0.7.33) =====
 * hib-img-ensure: asked by a page script (hib_reddit_video.js, which every Reddit page has) when the HIB image/gallery script is NOT in the page although the site is an image site
 * (the page was opened before the site was added, or before the registrations were made after an update / restart). The two image scripts are then put into that tab now, once.
 * Answers {ok, injected} or {ok:false, why}. */
browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== "hib-img-ensure") return undefined;
  return (async () => {
    const tab = sender && sender.tab;
    if (!tab || typeof tab.id !== "number" || sender.frameId) return { ok: false, why: "no tab" };
    let host = ""; try { const u = new URL(String(tab.url)); if (!/^https?:$/.test(u.protocol)) return { ok: false, why: "not a web page" }; host = hibImgNorm(u.hostname); } catch (e) { return { ok: false, why: "bad url" }; }
    let sites = {}; try { sites = (await browser.storage.local.get("hibImageSiteHosts")).hibImageSiteHosts || {}; } catch (e) {}
    const listed = Object.entries(sites).filter(([, v]) => v === true).map(([k]) => hibImgNorm(k));
    if (!listed.includes(host)) return { ok: false, why: "not an image site", host, imageSites: listed };
    try {
      const have = await browser.tabs.executeScript(tab.id, { code: "typeof window.__hibImgCollect", runAt: "document_idle" });
      if (have && have[0] === "function") return { ok: true, injected: false, why: "already there" };
      await browser.tabs.executeScript(tab.id, { file: "hib_shared_image_viewer.js", runAt: "document_idle" });
       await browser.tabs.executeScript(tab.id, { file: "hib_img_collect.js", runAt: "document_idle" });
      await browser.tabs.executeScript(tab.id, { file: "hib_img_content.js", runAt: "document_idle" });
      return { ok: true, injected: true, host };
    } catch (e) { return { ok: false, why: "inject failed: " + String(e).slice(0, 120) }; }
  })();
});
/* ===== IMAGE SECTION - SITE-DOWN PROBE (new in rc386) =====
 * hib-img-probe-site {url}: one plain request (8 s limit) to the wrapper address. down = no answer at all, or 502/503/504/520-530 (Cloudflare "origin down"). */
/* START SITE-DOWN MEMORY: a host the probe found down is remembered for 60 s. The generic resolver neither opens a helper tab for it nor keeps polling one it already
 * has open, so a dead image host cannot keep HIB "scanning" for the whole 30 s (and again on every hover). */
window.hibImgDownHosts = window.hibImgDownHosts || new Map();
window.hibImgMarkDown = url => {
  try {
    const host = new URL(String(url)).hostname;
    window.hibImgDownHosts.set(host, Date.now());
    /* If the resolver tab that holds the single resolver slot is for this very host, close it now: its page cannot answer, and the slot (and so every other
     * image on the page) would otherwise stay blocked until the 60 s watchdog. Closing the owned tab releases the slot through the normal path. */
    const owned = String(hibV221OwnedHost || "").toLowerCase(), h = host.toLowerCase();
    if (typeof hibV218OwnedTabId === "number" && owned && (owned === h || owned.endsWith("." + h) || h.endsWith("." + owned))) {
      const id = hibV218OwnedTabId;
      console.warn("[HIB site-down] closing the resolver tab of a host that does not answer:", host, id);
      hibV218NativeRemove(id).catch(() => {});
    }
  } catch (e) {}
};
window.hibImgIsDown = url => {
  try { const h = new URL(String(url)).hostname, t = window.hibImgDownHosts.get(h); if (t && Date.now() - t < 60000) return true; if (t) window.hibImgDownHosts.delete(h); } catch (e) {}
  return false;
};
/* END SITE-DOWN MEMORY */
/* ===== REDDIT / REDGIFS VIDEO SOURCE (new in 3.0.7.29) =====
 * hib-redgifs-source {url}: a redgifs.com/watch/<id> (or /ifr/<id>) address -> the video file for the HIB player, through RedGIFs' own public API (a temporary token, then
 * the gif's data). Answers {ok, url, sd, poster}. The token and each answer are kept for a while. Nothing else is read. */
let hibRgToken = null;
const hibRgCache = new Map();
async function hibRgAuth(force) {
  if (!force && hibRgToken && Date.now() - hibRgToken.t < 20 * 60000) return hibRgToken.v;
  const r = await fetch("https://api.redgifs.com/v2/auth/temporary", { credentials: "omit" });
  if (!r.ok) throw new Error("auth " + r.status);
  const j = await r.json();
  hibRgToken = { v: String(j && j.token || ""), t: Date.now() };
  if (!hibRgToken.v) throw new Error("no token");
  return hibRgToken.v;
}
async function hibRgViaApi(id) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const token = await hibRgAuth(attempt > 0);
      const r = await fetch("https://api.redgifs.com/v2/gifs/" + id, { credentials: "omit", headers: { Authorization: "Bearer " + token } });
      if (r.status === 401 || r.status === 403) { hibRgToken = null; continue; }
      if (!r.ok) return { error: "api " + r.status };
      const j = await r.json(), u = (j && j.gif && j.gif.urls) || {};
      const hd = String(u.hd || ""), sd = String(u.sd || "");
      const pick = /^https:\/\//.test(hd) ? hd : /^https:\/\//.test(sd) ? sd : "";
      if (!pick) return { error: "no file" };
      return { ok: true, url: pick, sd: /^https:\/\//.test(sd) ? sd : "", poster: String(u.poster || u.thumbnail || "") };
    } catch (e) { if (attempt) return { error: String(e).slice(0, 100) }; }
  }
  return { error: "api refused" };
}
browser.runtime.onMessage.addListener(message => {
  if (!message || message.type !== "hib-redgifs-source") return undefined;
  return (async () => {
    let id = "", page = "";
    try { const u = new URL(String(message.url)); if (/(^|\.)redgifs\.com$/i.test(u.hostname)) { const m = /\/(?:watch|ifr|i)\/([a-z0-9]+)/i.exec(u.pathname); if (m) { id = m[1].toLowerCase(); page = "https://www.redgifs.com/watch/" + id; } } } catch (e) {}
    if (!id) return { ok: false, error: "not a redgifs address" };
    const hit = hibRgCache.get(id);
    if (hit && Date.now() - hit.t < 10 * 60000) return hit.r;
    let res = await hibRgViaApi(id), via = "api";
    if (!res.ok) {                                        /* the API said no: HIB's own generic page resolver (reads the page's og:video) - no autoplay permission needed */
      const apiError = res.error;
      try {
        const g = await hibV213ResolveGeneric(hibV213NormalizeUrl(page));
        const f = g && g.ok ? String(g.fullUrl || "") : "";
        if (/^https:\/\/[^?#]+\.(?:mp4|webm|m3u8)(?:[?#]|$)/i.test(f)) { res = { ok: true, url: f, sd: "", poster: "" }; via = "generic"; }
        else res = { ok: false, error: apiError + "; generic: " + String(g && g.error || "no file").slice(0, 80) };
      } catch (e) { res = { ok: false, error: apiError + "; generic: " + String(e).slice(0, 80) }; }
    }
    res.via = via;
    if (res.ok) hibRgCache.set(id, { t: Date.now(), r: res });
    return res;
  })();
});
/* ===== IMAGE SECTION - DYNAMIC GALLERY SEARCH (new in 3.0.7.18) =====
 * hib-img-dynamic-gallery {url}: the linked page (same site as the asking image-site page) is opened in a background tab, so the browser renders it like
 * any page, and hib_img_collect.js is run in it until the list of pictures stops changing (about 1.8 s without change, 20 s at most). The tab is always closed.
 * HIB 3.1.330/331: briefly making this tab active was tried (some sites serve a degraded image to an unfocused tab) but that yanked the user off whatever
 * page they were actually on, which is too disruptive for something that can run on every single image - reverted to background. The tradeoff: a site that
 * behaves this way may only ever get a lower-tier automatic result here, with the true original reachable by the user clicking through manually.
 * Answers {ok, urls, title}. One search at a time; an answer is kept for 5 minutes. */
const hibImgDynCache = new Map();
let hibImgDynChain = Promise.resolve();
browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== "hib-img-dynamic-gallery") return undefined;
  const run = async () => {
    let target, from;
    try { target = new URL(String(message.url)); from = new URL(String((sender && sender.tab && sender.tab.url) || "")); } catch (e) { return { ok: false, error: "bad url" }; }
    if (!/^https?:$/.test(target.protocol) || target.origin !== from.origin) return { ok: false, error: "other site" };
    const key = target.origin + target.pathname + target.search;
    const hit = hibImgDynCache.get(key);
    if (hit && Date.now() - hit.t < 300000) return hit.r;
    let tab = null, best = null, last = "", still = 0, probed = [];
    const t0 = Date.now();
    /* HIB 3.1.330/331: a real test on sankakucomplex.com showed the exact same image URL return a
     * tiny (392x150) placeholder here but the genuine full-size file when the user opened it
     * themselves - looked consistent with a site serving degraded content to a tab that is open
     * but not visible/focused. 3.1.330 briefly made this tab active to test that theory, but that
     * yanked the user out of whatever page they were actually on, which is too disruptive in
     * practice (video's hibRc108PermissionFlow is a rare, explicit, one-time action; this dynamic
     * search can run on every single image). Reverted to active:false - the tradeoff is accepted:
     * the automatic result may stay at a lower tier on sites that behave this way, with the true
     * original reachable by the user clicking through manually. */
    try {
      tab = await browser.tabs.create({ url: target.href, active: false });
      while (Date.now() - t0 < 20000) {
        await new Promise(r => setTimeout(r, 600));
        let res = null;
        try {
          await browser.tabs.executeScript(tab.id, { file: "hib_shared_image_viewer.js", runAt: "document_idle" });
       await browser.tabs.executeScript(tab.id, { file: "hib_img_collect.js", runAt: "document_idle" });
          const out = await browser.tabs.executeScript(tab.id, { code: "window.__hibImgCollect && window.__hibImgCollect()", runAt: "document_idle" });
          res = out && out[0];
        } catch (e) { res = null; }                                  /* tab still loading / not scriptable yet */
        if (!res || !Array.isArray(res.urls)) continue;
        const sig = res.urls.join("\n");
        if (sig === last) still++; else { still = 0; last = sig; }
        best = res;
        if (res.urls.length && still >= 3 && res.ready === "complete") break;
      }
      /* HIB 3.1.334: the actual 392x150-placeholder bug was not tab visibility at all - it was that this
       * handler used to hand the raw URL list back and let card_still_popup.js probe each one with its
       * own Image() from the GRID page, long after this tab was already closed. A real Sankaku capture
       * showed the exact same URL load full-size for the user (clicked from the post page itself) but
       * placeholder-size here - the difference is WHICH document issues the image request (Referer /
       * session context tied to the page that actually offered the link), not whether the tab is focused.
       * Fix: probe candidates from INSIDE this tab, on its own document, before it closes - matching
       * the context the link actually works in. */
      if (tab && best && Array.isArray(best.urls) && best.urls.length) {
        try {
          const probeCode = `(() => {
            const urls = ${JSON.stringify(best.urls.slice(0, 10))};
            const probeOne = url => new Promise(resolve => {
              const img = new Image();
              let done = false;
              const finish = ok => { if (done) return; done = true; clearTimeout(timer); img.onload = img.onerror = null; resolve(ok ? { url, width: img.naturalWidth, height: img.naturalHeight } : null); };
              const timer = setTimeout(() => finish(false), 8000);
              img.onload = () => finish(true); img.onerror = () => finish(false); img.src = url;
              if (img.complete && img.naturalWidth) finish(true);
            });
            return Promise.all(urls.map(probeOne));
          })()`;
          const out = await browser.tabs.executeScript(tab.id, { code: probeCode, runAt: "document_idle" });
          probed = (out && out[0] || []).filter(Boolean);
        } catch (e) { probed = []; }
      }
    } catch (e) {
      console.warn("[HIB image] dynamic gallery search failed:", e);
    } finally {
      if (tab) browser.tabs.remove(tab.id).catch(() => {});
    }
    const r = best && best.urls.length ? { ok: true, urls: best.urls.slice(0, 300), title: best.title || "", probed } : { ok: false, error: "no pictures" };
    if (r.ok) hibImgDynCache.set(key, { t: Date.now(), r });
    console.log("[HIB image] dynamic gallery search:", key, r.ok ? r.urls.length + " pictures" : r.error, Math.round((Date.now() - t0) / 100) / 10 + " s");
    return r;
  };
  const p = hibImgDynChain.then(run, run);
  hibImgDynChain = p.catch(() => {});
  return p;
});
/* Legacy single-image tab opener removed.
 * Single-image fallback remains in the current page. */
browser.runtime.onMessage.addListener(message => {
  if (!message || message.type !== "hib-img-probe-site") return undefined;
  return (async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(String(message.url), { cache: "no-store", signal: ctl.signal });
      const st = r.status;
      try { r.body && r.body.cancel(); } catch (e) {}                       // only the status line is needed
      const out = { down: st === 502 || st === 503 || st === 504 || (st >= 520 && st <= 530), status: st, dead: st === 404 || st === 410 };
      if (out.down) window.hibImgMarkDown(message.url);
      return out;
    }
    catch (e) { window.hibImgMarkDown(message.url); return { down: true, status: 0 }; }
    finally { clearTimeout(timer); }
  })();
});
})();
/* ===== END IMAGE SECTION - hib_img_background.js ===== */

/* HIB 3.1.322: unused standalone gallery popout removed. All active HIB image paths use hib_shared_image_viewer.js. */

/* HIB 3.1.287 — Getchu scans follow the DLsite image-ready lifecycle.
 * Probe the sample DOM while it is loading, scroll to activate lazy image
 * loading, finish as soon as the sample images have settled, and close ALL
 * tabs opened by this Getchu job (including proxy/container replacements).
 * DLsite's independent two-worker scheduler is unchanged. */
(() => {
  const jobs = new Map();
  const queue = [];
  let running = false;
  const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
  const bounded = (task,ms,operation) => new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('Getchu '+operation+' timeout')),ms);
    Promise.resolve(task).then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); }
    );
  });
  const isHost = host => host === 'getchu.com' || host.endsWith('.getchu.com');
  function normalize(value) {
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:' || !isHost(u.hostname.toLowerCase())) return null;
      // HIB373_GETCHU_SOFT_PHTML: see hib_img_content.js - the main
      // product page is /soft.phtml?id=, not just the sample sub-page.
      let id = (u.pathname.match(/^\/item\/(\d+)\/?$/) || [])[1];
      if (!id && (u.pathname === '/soft_sampleimage.phtml' || u.pathname === '/soft.phtml'))
        id = u.searchParams.get('id');
      if (!id || !/^\d{3,12}$/.test(id)) return null;
      return {id, url:'https://www.getchu.com/soft_sampleimage.phtml?id='+id};
    } catch (_) {return null;}
  }
  function allowed(value,id) {
    try {
      const u=new URL(value);
      return u.protocol==='https:' && isHost(u.hostname.toLowerCase()) &&
        new RegExp('^/brandnew/'+id+'/c'+id+'sample([0-9]+)\\.(?:jpe?g|png|webp)$','i').test(u.pathname);
    } catch (_) {return false;}
  }
  // HIB 3.1.290: USR1 Dynamic-style scoped image traversal.
  // Count ALL matching product sample IMG elements before testing whether
  // they are decoded. Do not discard lazy/unloaded images based on a zero
  // naturalWidth or a temporarily small layout rectangle.
  // Force only product samples eager; visit each pending sample row, then
  // sweep the page bottom once all samples have decoded. Page ads, headers,
  // logos, packages and unrelated images never affect completion.
  function probe(id) {
    return `(() => {
      const id=${JSON.stringify(id)};
      const isHost=h=>h==='getchu.com'||h.endsWith('.getchu.com');
      const pattern=new RegExp('^/brandnew/'+id+'/c'+id+'sample([0-9]+)\\.(?:jpe?g|png|webp)$','i');
      const seen=new Map();
      for(const img of document.querySelectorAll('img')){
        const raw=img.currentSrc||img.getAttribute('data-src')||
          img.getAttribute('data-original')||img.src;
        if(!raw)continue;
        try{
          const u=new URL(raw,location.href),m=pattern.exec(u.pathname);
          if(!m||u.protocol!=='https:'||!isHost(u.hostname.toLowerCase()))continue;
          const number=Number(m[1]);
          if(!Number.isSafeInteger(number))continue;
          const w=img.naturalWidth||0,h=img.naturalHeight||0;
          const loaded=img.complete&&w>=400&&h>=300;
          const candidate={url:u.href,number,loaded,w,h,img};
          const old=seen.get(number);
          if(!old||(!old.loaded&&loaded))seen.set(number,candidate);
          // Lazy sample images are deliberately triggered, not counted as
          // ready until actual decoded dimensions become available.
          if(img.loading==='lazy')img.loading='eager';
        }catch(_){}
      }
      const ordered=[...seen.values()].sort((a,b)=>a.number-b.number);
      const notReady=ordered.find(e=>!e.loaded);
      if(notReady){
        notReady.img.scrollIntoView({block:'center',inline:'nearest'});
        window.dispatchEvent(new Event('scroll'));
      }else if(ordered.length){
        // Equivalent to USR1's last downward coverage pass: ensure images
        // inserted near the bottom are discovered before a stable result.
        const bottom=Math.max(document.documentElement.scrollHeight||0,
          document.body?.scrollHeight||0);
        window.scrollTo(0,bottom);
        window.dispatchEvent(new Event('scroll'));
      }else if(document.readyState!=='loading'){
        window.scrollTo(0,Math.max(document.documentElement.scrollHeight||0,
          document.body?.scrollHeight||0));
      }
      const gated=/attestation|age.?check|age.?verify/i.test(location.pathname)||
        (/年齢認証|18歳以上/.test(document.body?.innerText||'')&&!ordered.length);
      // HIB378_GETCHU_NO_SAMPLES: some products never carry numbered
      // csampleN images at all (voice/novelty-only listings etc.) - only
      // the package cover. Capture it so a fully-loaded, sample-less page
      // can fall back to it instead of running to the 35s timeout with
      // nothing to show.
      let packageUrl=null;
      for(const img of document.querySelectorAll('img')){
        const raw=img.currentSrc||img.getAttribute('data-src')||
          img.getAttribute('data-original')||img.src;
        if(!raw)continue;
        try{
          const u=new URL(raw,location.href);
          if(u.protocol==='https:'&&isHost(u.hostname.toLowerCase())&&
             new RegExp('^/brandnew/'+id+'/rc'+id+'package\\.(?:jpe?g|png|webp)$','i').test(u.pathname)){
            packageUrl=u.href;break;
          }
        }catch(_){}
      }
      // HIB372_GETCHU_VIDEO: scan whatever the page actually serves (any
      // <video>/<source> element), not a hardcoded product id or host -
      // the old code faked a video only for one specific test item.
      let video=null;
      for(const v of document.querySelectorAll('video')){
        const srcs=[v.currentSrc,v.getAttribute('src'),
          ...[...v.querySelectorAll('source')].map(s=>s.currentSrc||s.getAttribute('src'))]
          .filter(Boolean);
        for(const raw of srcs){
          try{
            const u=new URL(raw,location.href);
            if(u.protocol==='https:'&&/\.mp4$/i.test(u.pathname)){video=u.href;break;}
          }catch(_){}
        }
        if(video)break;
      }
      return JSON.stringify({page:location.href,state:document.readyState,gated,
        urls:ordered.map(e=>e.url),ready:ordered.filter(e=>e.loaded).length,
        total:ordered.length,dimensions:ordered.map(e=>[e.number,e.w,e.h,e.loaded]),video,
        package:packageUrl});
    })()`;
  }
  // HIB 3.1.291: Track the *job*, not just the first tab ID. Container/proxy
  // extensions may remove the first tab and open the same sample in another.
  // The message to Sukebei stays pending until scan AND cleanup are complete.
  const activeJobs = new Map();
  globalThis.hib291GetchuState = () => [...activeJobs.values()].map(j => ({
    itemId:j.itemId,phase:j.phase,ownedTabs:[...j.owned],currentTab:j.current,
    openedAt:j.openedAt,detected:j.detected,loaded:j.loaded,
    lastPage:j.lastPage,lastError:j.lastError
  }));
  async function run(target) {
    const snapshot=await bounded(browser.tabs.query({}),2500,'initial tabs.query');
    const existing=new Set(snapshot.map(t=>t.id));
    const owned=new Set();
    const job={itemId:target.id,phase:'creating',owned,current:null,
      openedAt:Date.now(),detected:0,loaded:0,lastPage:'',lastError:''};
    activeJobs.set(target.id,job);
    let tabId=null,best=[],lastSignature='',stable=0,lastReport='',lastError='',zeroStable=0;
    let firstMissingAt=0;
    const deadline=Date.now()+35000;
    function sameTarget(url) {
      const parsed=normalize(url||'');
      if(parsed?.id===target.id)return true;
      try {
        const u=new URL(url||'');
        if(!isHost(u.hostname.toLowerCase()))return false;
        if(u.pathname!=='/php/attestation.html')return false;
        return decodeURIComponent(u.searchParams.get('aurl')||'').includes('id='+target.id);
      }catch(_){return false;}
    }
    function observe(tab) {
      if(!tab||!Number.isInteger(tab.id)||existing.has(tab.id))return;
      if(sameTarget(tab.url||tab.pendingUrl||'')) {
        if(!owned.has(tab.id))console.info('[HIB Getchu] TRACK',target.id,tab.id,tab.url||tab.pendingUrl||'');
        owned.add(tab.id);
      }
    }
    // Observe replacements as they are created, rather than relying on a
    // single tabs.query snapshot after the original tab has disappeared.
    const onCreated=tab=>observe(tab);
    const onUpdated=(id,change,tab)=>observe(tab||{id,url:change.url});
    browser.tabs.onCreated.addListener(onCreated);
    browser.tabs.onUpdated.addListener(onUpdated);
    async function locate() {
      let current=null;
      if(Number.isInteger(tabId)){
        try {current=await bounded(browser.tabs.get(tabId),1200,'tabs.get');}
        catch (_) {}
      }
      if(current && sameTarget(current.url||current.pendingUrl||''))return current;
      const all=await bounded(browser.tabs.query({}),2500,'replacement tabs.query');
      all.forEach(observe);
      // Only a newly created, exact-product tab is adoptable. Never hijack
      // a preexisting Getchu tab or an unrelated browsing session.
      const replacement=all.find(t=>owned.has(t.id)&&sameTarget(t.url||t.pendingUrl||''));
      if(replacement){
        if(tabId!==replacement.id) console.info('[HIB Getchu] ADOPTED',target.id,replacement.id);
        tabId=replacement.id;
        job.current=tabId;
        return replacement;
      }
      return null;
    }
    try {
      const created=await bounded(browser.tabs.create({url:target.url,active:false}),5500,'tabs.create');
      if(!Number.isInteger(created?.id))throw new Error('Getchu tab was not created');
      tabId=created.id;job.current=tabId;owned.add(tabId);
      console.info('[HIB Getchu] OPEN',target.id,tabId);
      job.phase='waiting-for-samples';
      while(Date.now()<deadline){
        const tab=await locate();
        if(!tab){
          if(!firstMissingAt)firstMissingAt=Date.now();
          job.phase='awaiting-replacement';
          if(Date.now()-firstMissingAt>6500)
            throw new Error('Getchu tab disappeared and no matching replacement appeared');
          await pause(300);
          continue;
        }
        firstMissingAt=0;
        job.phase='scanning';
        const current=tab.url||tab.pendingUrl||'';
        job.lastPage=current;
        if(/\/php\/attestation\.html/i.test(current))
          throw new Error('Getchu age verification required');
        if(current.startsWith('https://')&&isHost((new URL(current)).hostname.toLowerCase())){
          try {
            const output=await bounded(browser.tabs.executeScript(tab.id,{code:probe(target.id)}),3500,'image probe');
            const info=JSON.parse(output?.[0]||'null');
            if(info?.gated)throw new Error('Getchu age verification required');
            const found=[...new Set((info?.urls||[]).filter(url=>allowed(url,target.id)))];
            const signature=found.join('\n');
            best=found.length?found:best;
            stable=(found.length>0&&signature===lastSignature)?stable+1:(found.length?1:0);
            lastSignature=signature;
            job.detected=info?.total||0;job.loaded=info?.ready||0;
            const report=JSON.stringify({tab:tab.id,page:info?.page,loaded:info?.ready,
              total:info?.total,valid:found.length,state:info?.state,stable,
              dimensions:info?.dimensions});
            if(report!==lastReport){console.info('[HIB Getchu] IMAGES',target.id,report);lastReport=report;}
            if(found.length>0&&info?.total===found.length&&
               info.ready===info.total&&stable>=3){
              console.info('[HIB Getchu] READY',target.id,found.length,'loaded='+info.ready,
                'video='+(info?.video?'yes':'no'));
              job.phase='ready-cleaning';
              return {ok:true,itemId:target.id,pageUrl:target.url,
                mainUrl:found[0],galleryUrls:found,video:info?.video||null};
            }
            // HIB378_GETCHU_NO_SAMPLES: info.total counts csampleN <img>
            // elements regardless of load state, so total===0 on a fully
            // loaded page means this product genuinely has none - it will
            // never reach the found.length>0 branch above. Fall back to the
            // package cover (also validated by the probe script's own
            // regex) once that reads stable, rather than running out the
            // clock with nothing to show.
            if(found.length===0&&!info?.total&&info?.state==='complete'&&info?.package){
              zeroStable++;
              if(zeroStable>=3){
                console.info('[HIB Getchu] READY',target.id,'0 samples; package cover',
                  'video='+(info?.video?'yes':'no'));
                job.phase='ready-cleaning';
                return {ok:true,itemId:target.id,pageUrl:target.url,
                  mainUrl:info.package,galleryUrls:[info.package],video:info?.video||null};
              }
            } else {
              zeroStable=0;
            }
          }catch(error){
            if(/age verification/i.test(String(error)))throw error;
            const detail=String(error);
            job.lastError=detail;
            if(detail!==lastError){console.warn('[HIB Getchu] PROBE_WAIT',target.id,detail);lastError=detail;}
          }
        }
        await pause(350);
      }
      throw new Error('Getchu sample-image timeout; extracted='+best.length+' last='+lastReport);
    }finally{
      job.phase='cleaning';
      // Re-sweep after closing: an add-on may replace an owned tab during
      // navigation or removal. Never close tabs that predated this job.
      for(let pass=0;pass<3;pass++){
        try {
          const all=await bounded(browser.tabs.query({}),2200,'cleanup tabs.query');
          all.forEach(observe);
          const remaining=all.filter(tab=>owned.has(tab.id));
          if(!remaining.length)break;
          for(const tab of remaining){
            try {await bounded(browser.tabs.remove(tab.id),2200,'tabs.remove');}
            catch(error){console.warn('[HIB Getchu] REMOVE_ERROR',target.id,tab.id,String(error));}
          }
          await pause(250);
        }catch(error){console.warn('[HIB Getchu] CLEANUP_ERROR',target.id,String(error));}
      }
      try {
        const final=await bounded(browser.tabs.query({}),2200,'verify cleanup');
        const remains=final.filter(tab=>owned.has(tab.id));
        if(remains.length)console.warn('[HIB Getchu] TAB_REMAINS',target.id,remains.map(t=>t.id));
        else console.info('[HIB Getchu] CLOSED',target.id,[...owned]);
      }catch(error){console.warn('[HIB Getchu] CLEANUP_VERIFY_ERROR',target.id,String(error));}
      browser.tabs.onCreated.removeListener(onCreated);
      browser.tabs.onUpdated.removeListener(onUpdated);
      job.phase='complete';
      activeJobs.delete(target.id);
    }
  }
  function dispatch(){
    if(running||!queue.length)return;
    running=true;
    const {target,resolve}=queue.shift();
    void (async()=>{
      try{resolve(await run(target));}
      catch(error){console.warn('[HIB Getchu] FAILED',target.id,String(error));resolve({ok:false,error:String(error)});}
      finally{jobs.delete(target.id);running=false;dispatch();}
    })();
  }
  browser.runtime.onMessage.addListener(message=>{
    if(!message||message.type!=='hib-v283-resolve-getchu')return undefined;
    const target=normalize(message.pageUrl);
    if(!target)return Promise.resolve({ok:false,error:'Invalid Getchu product/sample URL'});
    if(jobs.has(target.id))return jobs.get(target.id);
    const job=new Promise(resolve=>{queue.push({target,resolve});dispatch();});
    jobs.set(target.id,job);
    return job;
  });
})();

/* HIB 3.1.286 — Getchu sample images are served through normal browser tabs,
 * but rendering them inside a different source page can be hotlink-restricted.
 * Use the sample gallery as Referer ONLY for Getchu sample JPEG/PNG/WEBP
 * image requests initiated outside Getchu (e.g. Sukebei).  No other hosts,
 * media, navigation or cookies are modified. */
(() => {
  const isGetchu = h => h === 'getchu.com' || h.endsWith('.getchu.com');
  const samplePath = /^\/brandnew\/(\d{3,12})\/c\1sample\d+\.(?:jpe?g|png|webp)$/i;
  browser.webRequest.onBeforeSendHeaders.addListener(details => {
    try {
      const url = new URL(details.url);
      if (url.protocol !== 'https:' || !isGetchu(url.hostname.toLowerCase())) return {};
      const match = samplePath.exec(url.pathname);
      if (!match) return {};
      const source = details.originUrl || details.documentUrl || '';
      let initiator;
      try { initiator = new URL(source); } catch (_) { return {}; }
      if (!/^https?:$/.test(initiator.protocol) || isGetchu(initiator.hostname.toLowerCase())) return {};
      const headers = (details.requestHeaders || []).slice();
      const referer = 'https://www.getchu.com/soft_sampleimage.phtml?id=' + match[1];
      const found = headers.find(h => h.name.toLowerCase() === 'referer');
      if (found) found.value = referer;
      else headers.push({name:'Referer',value:referer});
      return {requestHeaders:headers};
    } catch (_) { return {}; }
  }, {urls:['https://*.getchu.com/brandnew/*'], types:['image']}, ['blocking','requestHeaders']);
})();

/* HIB 3.1.336: Browser-managed CacheStorage for temporary resolved media
 * references. Media bytes remain in Firefox's normal HTTP cache.
 * No media metadata is stored in browser.storage.local.
 * Entries expire after 3 hours (HIB353_SHORTER_TRUST); maximum 1500 entries.
 * The existing hib292-media-get/put/batch message API is preserved. */
(() => {
  const CACHE_NAME = 'hib-media-references-v1';
  const KEY_ROOT = 'https://example.com/__hib_media_references_v1__/';
  const MAX_ENTRIES = 1500;
  const TTL_MS = 3 * 60 * 60 * 1000;
  const fallback = new Map();
  let queue = Promise.resolve();

  const supported = key => typeof key === 'string' && key.length < 4096 &&
    /^(?:dlsite:|imagetwist:|getchu:|imgpv:|xxpics:)/.test(key);

  const acceptable = value => {
    if (typeof value === 'string') return value.length <= 4096;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return Array.isArray(value.galleryUrls) && value.galleryUrls.length <= 300 &&
      value.galleryUrls.every(x => typeof x === 'string' && x.length <= 4096);
  };

  const enqueue = action => {
    const result = queue.then(action, action);
    queue = result.then(() => undefined, () => undefined);
    return result;
  };

  const address = async key => {
    const bytes = new TextEncoder().encode(key);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), b =>
      b.toString(16).padStart(2, '0')).join('');
    return KEY_ROOT + hex;
  };

  const fallbackPut = (key, value) => {
    fallback.delete(key);
    fallback.set(key, { savedAt: Date.now(), value });
    while (fallback.size > MAX_ENTRIES)
      fallback.delete(fallback.keys().next().value);
  };

  const fallbackGet = key => {
    const item = fallback.get(key);
    if (!item) return null;
    if (expired(item) || !acceptable(item.value)) {
      fallback.delete(key);
      return null;
    }
    return item.value;
  };

  const expired = item => !item ||
    typeof item.savedAt !== 'number' ||
    !Number.isFinite(item.savedAt) ||
    item.savedAt > Date.now() ||
    Date.now() - item.savedAt >= TTL_MS;

  const read = async (cache, key) => {
    const url = await address(key);
    const response = await cache.match(url);
    if (!response) return null;
    try {
      const item = await response.json();
      if (expired(item) || !acceptable(item.value)) {
        await cache.delete(url);
        return null;
      }
      return item.value;
    } catch (_) {
      await cache.delete(url);
      return null;
    }
  };

  const prune = async cache => {
    const requests = await cache.keys();
    const survivors = [];

    for (const request of requests) {
      try {
        const response = await cache.match(request);
        const item = response ? await response.json() : null;
        if (expired(item) || !acceptable(item.value)) {
          await cache.delete(request);
        } else {
          survivors.push({ request, savedAt: item.savedAt });
        }
      } catch (_) {
        await cache.delete(request);
      }
    }

    if (survivors.length > MAX_ENTRIES) {
      survivors.sort((a, b) => a.savedAt - b.savedAt);
      for (const item of survivors.slice(0, survivors.length - MAX_ENTRIES))
        await cache.delete(item.request);
    }
  };

  const handle = async message => {
    const type = message.type;

    if (type === 'hib292-media-batch') {
      const keys = Array.isArray(message.keys) ? message.keys.slice(0, 500) : [];
      const result = {};
      try {
        const cache = await caches.open(CACHE_NAME);
        for (const key of keys) {
          if (!supported(key)) continue;
          const value = await read(cache, key);
          if (value !== null) result[key] = value;
        }
      } catch (error) {
        console.warn('[HIB media cache] Batch CacheStorage fallback:', error);
        for (const key of keys)
          if (supported(key)) {
            const value = fallbackGet(key);
            if (value !== null) result[key] = value;
          }
      }
      return result;
    }

    if (!supported(message.key))
      return type === 'hib292-media-put' ? false : null;

    if (type === 'hib292-media-get') {
      try {
        const cache = await caches.open(CACHE_NAME);
        const value = await read(cache, message.key);
        return value !== null ? value : fallbackGet(message.key);
      } catch (error) {
        console.warn('[HIB media cache] Read CacheStorage fallback:', error);
        return fallbackGet(message.key);
      }
    }

    if (!acceptable(message.value)) return false;

    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(
        await address(message.key),
        new Response(JSON.stringify({
          savedAt: Date.now(),
          value: message.value
        }), {
          headers: { 'Content-Type': 'application/json' }
        })
      );
      fallback.delete(message.key);
      await prune(cache);
      return true;
    } catch (error) {
      console.warn('[HIB media cache] Persistent write unavailable; using session fallback:', error);
      fallbackPut(message.key, message.value);
      return true;
    }
  };

  browser.runtime.onMessage.addListener(message => {
    if (!message || !/^hib292-media-(?:get|put|batch)$/.test(message.type))
      return undefined;
    return enqueue(() => handle(message));
  });

  // HIB349_CLEAR_ALL: this CacheStorage is where a product's resolved gallery
  // (including a once-missing DLsite video) is remembered for up to 24h, and
  // it persists across background-script restarts - the toolbar "Clear HIB
  // video cache" button needs to drop it too, or a stale no-video entry would
  // keep winning until its own TTL expired.
  const clearMediaReferenceCache = () => enqueue(async () => {
    fallback.clear();
    try { await caches.delete(CACHE_NAME); } catch (_) {}
    return undefined;
  });

  browser.runtime.onMessage.addListener(message => {
    if (message?.type !== 'hib-rc346-clear-cache') return undefined;
    return clearMediaReferenceCache();
  });

  // HIB351_HISTORY_CLEAR: same reasoning as background.js's hook - this store
  // is extension-private CacheStorage, invisible to Firefox's own "clear
  // cache"/"clear cookies and site data" controls, so ride "Clear Recent
  // History" (the one user-initiated clear Firefox actually tells an
  // extension about) to drop it too.
  // HIB352_PARTIAL_HISTORY: a time-ranged clear ("Last hour", etc.) fires
  // this event with allHistory:false, not just a full "Everything" clear -
  // react to every call, not only the rare all-history case.
  if (browser.history?.onVisitRemoved) {
    browser.history.onVisitRemoved.addListener(() => {
      clearMediaReferenceCache().catch(() => {});
    });
  }

  enqueue(async () => {
    try {
      await prune(await caches.open(CACHE_NAME));
    } catch (error) {
      console.warn('[HIB media cache] Startup cleanup unavailable:', error);
    }
  });

  console.info('[HIB media cache] CacheStorage resolver lookup ready; 3h TTL, 1500-entry limit; no storage.local media metadata');
})();
