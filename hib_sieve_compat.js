/*
 * HIB Sieve Compatibility Foundation
 *
 * Reads native Imagus sieve definitions.
 * Matching only: executable resolver scripts are preserved, not run.
 * No storage writes, network requests, or authentication handling.
 */
(function (root) {
  "use strict";

  function parse(source) {
    const raw = typeof source === "string" ? JSON.parse(source) : source;

    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new TypeError("Expected an Imagus sieve object");
    }

    return Object.entries(raw).map(([name, rule]) => {
      if (!rule || typeof rule !== "object") {
        throw new TypeError("Invalid sieve: " + name);
      }

      if (typeof rule.link !== "string" || !rule.link.trim()) {
        throw new TypeError("Missing link expression: " + name);
      }

      const expression = new RegExp(rule.link);

      return {
        name,
        link: rule.link,
        url: typeof rule.url === "string" ? rule.url : "",
        res: typeof rule.res === "string" ? rule.res : "",
        note: typeof rule.note === "string" ? rule.note : "",
        expression
      };
    });
  }

  function match(rules, input) {
    const url = new URL(input);
    // Imagus sieves are written against the bare host (no "www."), matching how Imagus itself
    // normalizes a page's address before testing it against a sieve's 'link' expression.
    const host = url.host.replace(/^www\./i, "");
    const target = host + url.pathname + url.search + url.hash;

    for (const rule of rules) {
      const captures = rule.expression.exec(target);

      if (captures) {
        return {
          name: rule.name,
          url: input,
          captures: Array.from(captures),
          resolver: rule.res,
          urlExpression: rule.url
        };
      }
    }

    return null;
  }

  
  /*
   * Normalize URLs returned by an Imagus-style sieve.
   *
   * Accepts nested groups of alternatives. An initial # is an
   * Imagus selection marker; #sankaku_header is a sieve annotation.
   * Neither belongs in the actual image request URL.
   *
   * This function never executes the imported sieve script.
   */
  function mediaCandidates(result) {
    const found = [];
    const seen = new Set();

    function visit(value) {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }

      if (typeof value !== "string") return;

      let candidate = value.trim();

      if (candidate.startsWith("#http")) {
        candidate = candidate.slice(1);
      }

      candidate = candidate.replace(/#sankaku_header$/i, "");

      let url;
      try {
        url = new URL(candidate);
      } catch (_) {
        return;
      }

      if (url.protocol !== "https:" && url.protocol !== "http:") {
        return;
      }

      if (seen.has(url.href)) return;
      seen.add(url.href);

      const path = url.pathname.toLowerCase();

      let quality = "unknown";
      if (/\/data\/sample\//.test(path)) {
        quality = "sample";
      } else if (/\/data\/preview\//.test(path)) {
        quality = "preview";
      } else if (/\/data\/(?!sample\/|preview\/)/.test(path)) {
        quality = "original";
      }

      found.push({
        url: url.href,
        quality,
        order: found.length
      });
    }

    visit(result);

    const priority = {
      original: 0,
      unknown: 1,
      sample: 2,
      preview: 3
    };

    return found.sort((a, b) =>
      priority[a.quality] - priority[b.quality] ||
      a.order - b.order
    );
  }

  function sankakuApiCandidates(api) {
    if (!api || typeof api !== "object") return [];

    const candidates = [];

    if (typeof api.file_url === "string" && api.file_url) {
      candidates.push(api.file_url);
    }

    if (typeof api.sample_url === "string" && api.sample_url) {
      candidates.push(api.sample_url);
    }

    return mediaCandidates(candidates);
  }

  /*
   * HIB 3.1.303: the real Imagus Reborn sieve for sankakucomplex.com/idolcomplex.com/sankaku.app
   * (user-supplied, two variants - plain and one carrying a manually pasted access token) does
   * all of its actual work in its 'res' script, which this module deliberately never executes
   * (an imported JSON sieve is untrusted data - running arbitrary script from it would be a real
   * code-execution hole). Instead this is a safe, native, hand-written reproduction of exactly
   * that script's API-call path: fetch https://[i.]sankakuapi.com/posts/<id>/ (an 'i.' prefix for
   * idolcomplex) with the user's own accessToken as a Bearer header, then rank file_url/sample_url
   * via sankakuApiCandidates (above) exactly as the real sieve does. This only ever runs when a
   * sieve the user imported actually matches the current URL with this capture shape - it is not
   * a hostname check hardcoded into the shared player or site-detection code, and other imported
   * sieves (for other sites) are still matched-only until a native resolver for their API exists.
   */
  function sankakuCaptureInfo(captures) {
    const prefix = captures && captures[1];
    const postId = captures && captures[3];

    if (typeof prefix !== "string" || typeof postId !== "string" || !postId) {
      return null;
    }

    if (!/^(?:(?:chan\.)?sankaku|idol)$/i.test(prefix)) {
      return null;
    }

    return { isIdol: /^idol$/i.test(prefix), postId };
  }

  // A manually pasted accessToken lives as a plain string literal inside the (unexecuted) 'res'
  // text of the "_Sankaku_Token" sieve variant. Pulling it out is a plain string match, never eval.
  function extractManualToken(resScript) {
    if (typeof resScript !== "string") return null;
    const m = /manual_token\s*=\s*(['"])((?:(?!\1).)+)\1/.exec(resScript);
    return m ? m[2] : null;
  }

  async function resolveSankaku(captures, token) {
    const info = sankakuCaptureInfo(captures);
    if (!info || typeof fetch !== "function") return null;

    const apiUrl = "https://" + (info.isIdol ? "i." : "") + "sankakuapi.com/posts/" + info.postId + "/";
    const headers = {};
    if (typeof token === "string" && token) headers.Authorization = "Bearer " + token;

    let json;
    try {
      const r = await fetch(apiUrl, { headers, credentials: "omit" });
      if (!r.ok) return null;
      json = await r.json();
    } catch (_) {
      return null;
    }

    if (!json || (typeof json.file_url !== "string" && typeof json.sample_url !== "string")) {
      return null;
    }

    /* HIB 3.1.327: used to return just ranked[0] (file_url, normally the original) - but a real
     * capture showed file_url resolving to a 392x150 placeholder/broken image while sample_url
     * would have been the genuine, much larger one. The real Imagus sieve's own (unexecuted) res
     * script calls the s.sankakucomplex.com host "dead" and falls back to sample for exactly this
     * reason, just only in its page-scrape fallback path, not its API path - this confirms the
     * same unreliability also affects file_url from the API. Returning the whole ranked list lets
     * the caller actually PROBE each candidate and use the first one that loads at a real size,
     * instead of trusting the field name alone. */
    return sankakuApiCandidates(json);
  }

  const api = Object.freeze({
    parse,
    match,
    mediaCandidates,
    sankakuApiCandidates,
    sankakuCaptureInfo,
    extractManualToken,
    resolveSankaku
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  if (root) {
    root.HIBSieveCompat = api;
  }
})(
  /* HIB 3.1.308: a Firefox content script's globalThis is not always the same object as its page
   * window - a value attached via globalThis can be invisible to window.HIBSieveCompat checks
   * from other scripts/devtools in that same tab. window is the reliable target in that context;
   * globalThis/this stay as fallbacks only for the plain-Node (require()) path used in testing. */
  typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this)
);
