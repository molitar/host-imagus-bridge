"use strict";
/* 3.1.126 AUTOMATIC SETTINGS BACKUP (the daily backup of the 3.0.x test builds, rebuilt for the release line).
 * Writes the same bookmark the Tools page "Save settings" writes ("HIB settings YYYY-MM-DD HH:MM" in the chosen backup bookmarks folder; Restore on the Tools page lists it):
 *   - once a day (checked at start-up and every 30 minutes; a backup is made when the newest automatic one is more than 20 hours old),
 *   - and a few minutes after the site list / card rules change (at most one change-backup per 30 minutes),
 *   - the newest 40 backups are kept (the Tools page keeps the same number).
 * SAFETY: an EMPTY site list is never saved (so a lost site list cannot replace the good backups), and the backup folder is only ever touched by bookmarks whose title starts with "HIB settings ". */
(() => {
  const BK_PREFIX = 'HIB settings ';
  const BK_DEFAULT_NAME = 'Host Imagus Bridge Backups';
  const GZ = 'data:application/gzip;base64,';
  const KEEP = 40;
  const ALARM = 'hib-auto-backup';
  // HIB376_BACKUP_DEV_UNLOCK: hibDevUnlocked gates the Tools page's hidden
  // "Developer section" (5-click unlock), and hibDiagMode is forcibly reset
  // to false on every tools.js load whenever hibDevUnlocked isn't true (see
  // tools.js) - so losing hibDevUnlocked alone (as the earlier storage wipe
  // did) silently disables Diagnostics mode and the Capture button again on
  // every reload, even after a restore, unless this is backed up too.
  // HIB377_BACKUP_AUDIT: proactive pass over every browser.storage.local
  // key read across tools.js/manage_sites.js/activation_popup.js, diffed
  // against this list - found several more real gaps the same way the
  // sieve/dev-unlock ones were found reactively, before the user hit them.
  const config = ['hibHoverVideoDelaySeconds','hibV210VideoDisplaySize','hibV210GalleryDisplaySize','hibTestVideoPlaybackDefaults','hibVideoPreferredSource','hibTestVideoQualityPreference','hibFastScan','hibPlayerBarOpacity','hibPlayerJumpSeconds','hibPlayerHideSeconds','hibDevUnlocked','hibDiagMode','hibHevcEnabled','hibRC360CaptureEnabled','hibDownloadEnabled','hibFfmpegCompanionEnabled','hibFfmpegDir','hibFfmpegMaxH','hibFfmpegEncoder','hibSubtitleLang','hibFormatBadgesOff'];
  // HIB374_BACKUP_SIEVE: hibSieveDefinitionsV1 (tools.js's Sieve import/export
  // store) was never in this list, so the daily/auto backup silently never
  // covered it - a restore could bring every site/card setting back but not
  // the sieve definitions, which is exactly what happened.
  const keys = ['enabledSites','siteMediaModes','hibRc139ScanVideoHosts','hibImageSiteHosts','hibRc161LearnedCardRules','hibRc158CardLayouts','hibRc199SiteDedupe','hibRc202BlockGalleryVideo','hibRc78VideoProfiles','hibRc133VerifiedSiteRules','hibRc284KnownPlayerEngines','hibGalleryDisplaySize','hibVolumeStep','hibSieveDefinitionsV1',...config];
  const watched = ['enabledSites','siteMediaModes','hibRc139ScanVideoHosts','hibImageSiteHosts','hibRc161LearnedCardRules','hibRc158CardLayouts','hibRc199SiteDedupe','hibRc202BlockGalleryVideo','hibRc78VideoProfiles','hibRc133VerifiedSiteRules','hibSieveDefinitionsV1'];
  const sensitive = /token|secret|password|credential|auth|cookie|api.?key/i;
  let busy = false, debounce = null;
  const toB64 = u8 => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(t); };
  const gzipText = async text => { const cs = new CompressionStream('gzip'); const w = cs.writable.getWriter(); w.write(new TextEncoder().encode(text)); w.close(); return new Uint8Array(await new Response(cs.readable).arrayBuffer()); };
  const hasSites = st => {
    const n = v => Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 0);
    return n(st.enabledSites) + n(st.siteMediaModes) + n(st.hibRc139ScanVideoHosts) + n(st.hibImageSiteHosts) > 0;
  };
  const folderExists = async id => { try { const [n] = await browser.bookmarks.get(id); return !!n && n.url === undefined; } catch (_) { return false; } };
  async function folderId() {
    const saved = (await browser.storage.local.get('hibBackupFolderId')).hibBackupFolderId;
    if (saved && await folderExists(saved)) return saved;
    const tree = await browser.bookmarks.getTree();
    const other = tree[0].children.find(c => c.id === 'unfiled_____' || /other bookmarks/i.test(c.title)) || tree[0].children[0];
    const kids = await browser.bookmarks.getChildren(other.id);
    const f = kids.find(x => x.url === undefined && x.title === BK_DEFAULT_NAME) || await browser.bookmarks.create({ parentId: other.id, title: BK_DEFAULT_NAME });
    await browser.storage.local.set({ hibBackupFolderId: f.id });
    return f.id;
  }
  async function backup(why) {
    if (busy) return { ok: false, skipped: 'busy' };
    busy = true;
    try {
      const storage = await browser.storage.local.get(keys);
      if (!hasSites(storage)) { console.info('[HIB BACKUP]', { status: 'SKIPPED_EMPTY_SITE_LIST', why }); return { ok: false, skipped: 'empty' }; }
      const safe = Object.fromEntries(Object.entries(storage).filter(([k]) => !sensitive.test(k)));
      const d = new Date(), pad = n => String(n).padStart(2, '0');
      const stamp = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
      const record = JSON.stringify({ format: 'HIB-settings', schemaVersion: 1, createdAt: d.toISOString(), trackedKeys: keys, settings: safe, auto: why });
      const url = GZ + toB64(await gzipText(record));
      if (url.length > 60000) throw new Error('settings too large for a bookmark');
      const fid = await folderId();
      const kids = await browser.bookmarks.getChildren(fid);
      const same = kids.find(x => x.url && x.title === BK_PREFIX + stamp);
      if (same) await browser.bookmarks.update(same.id, { url }); else await browser.bookmarks.create({ parentId: fid, title: BK_PREFIX + stamp, url });
      const mine = (await browser.bookmarks.getChildren(fid)).filter(x => x.url && x.title.startsWith(BK_PREFIX)).sort((a, b) => b.dateAdded - a.dateAdded);
      for (const old of mine.slice(KEEP)) await browser.bookmarks.remove(old.id);
      await browser.storage.local.set({ hibAutoBackupAt: Date.now() });
      console.info('[HIB BACKUP]', { status: 'SAVED', why, stamp, bytes: url.length });
      return { ok: true, stamp };
    } catch (e) {
      console.warn('[HIB BACKUP]', { status: 'FAILED', why, error: String((e && e.message) || e) });
      return { ok: false, error: String((e && e.message) || e) };
    } finally { busy = false; }
  }
  async function dailyCheck() {
    try {
      const last = (await browser.storage.local.get('hibAutoBackupAt')).hibAutoBackupAt || 0;
      if (Date.now() - last > 20 * 3600 * 1000) await backup('daily');
    } catch (_) {}
  }
  try { browser.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 30 }); } catch (_) {}
  browser.alarms.onAlarm.addListener(a => { if (a.name === ALARM) void dailyCheck(); });
  browser.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (!watched.some(k => k in ch)) return;
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const last = (await browser.storage.local.get('hibAutoBackupAt')).hibAutoBackupAt || 0;
      if (Date.now() - last > 30 * 60 * 1000) void backup('change');
    }, 5 * 60 * 1000);
  });
  browser.runtime.onMessage.addListener(msg => { if (msg && msg.type === 'hib-auto-backup-now') return backup('manual-test'); return undefined; });
  setTimeout(() => void dailyCheck(), 20000);   // start-up check
})();
