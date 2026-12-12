"use strict";
/* HIB 3.1.114 - DIAGNOSTICS ONLY (no behaviour change).
 * The scan's decision lines (known-site lookup RC284, engine probe RC150, stored player type RC346, resolver passes 3.1.114, retained window RC276 / ack RC279,
 * landing RC297) are console lines in the BACKGROUND console. They are copied, shortened, into the one-card trace of the "Capture report" (events RC386_BG_*),
 * so one report shows both what the page did and what the scan decided and when. */
(() => {
  const re = /^\[HIB (RC284|RC150|RC346|RC297|RC131|RC276|RC279|RC108|RC111|3\.1\.(?:114|115))\b/;
  for (const k of ['info', 'warn']) {
    const orig = console[k].bind(console);
    console[k] = (...a) => {
      try {
        if (typeof a[0] === 'string' && re.test(a[0]) && typeof globalThis.rc386Push === 'function') {
          const tag = a[0].replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
          const body = a.slice(1).map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ').slice(0, 480);
          globalThis.rc386Push('RC386_BG_' + tag, { text: body });
        }
      } catch (_) {}
      orig(...a);
    };
  }
})();
