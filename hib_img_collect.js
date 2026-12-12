/* ===== IMAGE SECTION - DYNAMIC PICTURE COLLECTOR (hib_img_collect.js, new in 3.0.7.18) =====
 * One generic routine, no site list: it finds the pictures a page really shows. It runs
 *  - inside image-site pages (to open the HIB gallery for the pictures on the page itself), and
 *  - inside a background tab the HIB image background opens for a linked page (the "dynamic search": the page is rendered by the browser, so pages that
 *    build their content with scripts work the same as plain ones).
 * A picture counts when it is shown at a real size (not an icon / avatar / logo), is not a thumbnail that links to ANOTHER page, and is not in the site's
 * navigation / footer. When a picture sits inside a link to a picture file, that FULL file is taken instead of the thumbnail. Thumbnail folders
 * (/thumbnail/data/..) are mapped to the full file. Every picture is listed once, in page order. Nothing is changed on the page. */
(() => {
  if (window.__hibImgCollect) return;
  const IMG = /\.(?:jpe?g|png|gif|webp|avif|bmp)(?:[?#]|$)/i;
  const SKIP_NAME = /(?:^|[\/_.-])(?:avatar|avatars|icon|icons|logo|sprite|spinner|loading|placeholder|emoji|emoticon|favicon|banner-ad|pixel|blank|spacer)(?:[\/_.-]|$)/i;
  window.__hibImgCollect = function (withElements) {
    const base = location.href;
    const abs = v => { try { return new URL(v, base).href; } catch (e) { return ""; } };
    /* 3.0.7.23: obscured copies. preview.redd.it serves the picture of an adult post blurred (...?blur=..); its original is i.redd.it/<same file name>.
     * Any other address that asks for a blur has that parameter removed. */
    const full = u => {
      try {
        const x = new URL(u);
        x.pathname = x.pathname.replace(/^\/thumbnail(?=\/data\/)/i, "");
        if (x.hostname.toLowerCase() === "preview.redd.it") return "https://i.redd.it" + x.pathname;
        if (x.searchParams.has("blur")) { x.searchParams.delete("blur"); }
        return x.href;
      } catch (e) { return u; }
    };
    const same = u => { try { const x = new URL(u), y = new URL(base); return x.origin === y.origin && x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, ""); } catch (e) { return false; } };
    const key = u => { try { return new URL(u).pathname.toLowerCase(); } catch (e) { return u; } };
    const largest = img => {
      const ss = img.getAttribute("srcset");
      if (ss) {
        let best = "", bw = -1;
        for (const part of ss.split(",")) {
          const [u, d] = part.trim().split(/\s+/);
          const w = d && /w$/.test(d) ? parseFloat(d) : d && /x$/.test(d) ? parseFloat(d) * 1000 : 0;
          if (u && w >= bw) { best = u; bw = w; }
        }
        if (best) return best;
      }
      for (const a of ["data-original", "data-full", "data-large", "data-src", "data-lazy-src", "data-lazy"]) { const v = img.getAttribute(a); if (v && !/^data:/i.test(v)) return v; }
      return img.currentSrc || img.src || "";
    };
    const items = [], seen = new Set();
    const add = (u, el) => {
      u = full(abs(u));
      if (!/^https?:/i.test(u) || !IMG.test(u)) return;
      let path = ""; try { path = new URL(u).pathname; } catch (e) {}
      if (SKIP_NAME.test(path)) return;
      const k = key(u);
      if (seen.has(k)) return;
      seen.add(k);
      items.push({ url: u, el });
    };
    for (const img of document.querySelectorAll("img")) {
      if (img.closest("nav, footer, header nav, [role='navigation'], [role='banner']")) continue;
      const r = img.getBoundingClientRect();
      const big = (r.width >= 120 && r.height >= 80) || img.naturalWidth >= 400;
      if (!big) continue;
      const link = img.closest("a[href]");
      if (link) {
        const href = abs(link.getAttribute("href"));
        if (IMG.test(href)) { add(href, img); continue; }                          /* the full file the thumbnail links to */
        if (href && !same(href) && !/^javascript:|^#/.test(link.getAttribute("href"))) continue;   /* a thumbnail of ANOTHER page (related / next posts) */
      }
      add(largest(img), img);
    }
    /* HIB 3.1.330: id="highres"/id="original" is a separate, standalone link (its own "Original:"
     * label, not wrapping the displayed <img>) on several gallery-style sites - a generic markup
     * convention like the others already listed here, not a site-specific rule. Without it, a page
     * that shows a reduced-size <img> and puts the true original only behind this kind of link was
     * invisible to this collector entirely. */
    for (const a of document.querySelectorAll("a.fileThumb[href], a.image-link[href], a[data-fancybox][href], a[data-lightbox][href], a[id=\"highres\"][href], a[id=\"original\"][href]")) add(a.getAttribute("href"), a.querySelector("img") || a);
    if (!items.length) { const m = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]'); if (m) add(m.content, null); }
    return withElements ? items : { urls: items.map(i => i.url), title: document.title || "", ready: document.readyState };
  };
})();
