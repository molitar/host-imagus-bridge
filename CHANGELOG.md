# Changelog

## 3.2.406 — signed by Mozilla: DASH download, DASH HEVC picture, resolution rules

### Downloads
* **DASH videos can be downloaded** (on-demand, unprotected streams), at the resolution you are watching. With the optional FFmpeg Companion you get one MKV file; without it, separate video and audio files.
* A dropped connection or a temporary server error no longer ends a DASH download.
* The download check mark stays for as long as the player is open. Click it to get the download button back.

### Playback
* A DASH HEVC video that played sound with a black picture now shows the picture. HIB tries the browser's own decoder first and decodes in software if that fails (software decoding uses more CPU).

### Resolution
* Auto picks your *Preferred quality*, or the closest resolution to it.
* The resolution menu turns red only when you are below your Preferred quality and the video offers that quality or higher.
* Changing Preferred quality applies to a player that is already open.

### Cards
* A short clip on a card labelled Preview, Trailer, Teaser or Sample can be played when nothing longer is found.
* Reddit text posts show the pictures from the post's text.

### Other
* dash.js is now the unmodified 4.7.4 release file (the earlier copy contained a few stray characters).

## 3.2.396 — pre-release: Auto resolution with per-site lock, slow-file playback, wrapped links (upgrades 3.2.395; same add-on ID, same name)

Installs over 3.2.395, 3.1.394 and 3.1.0 and keeps your settings. **Pre-release:** not signed by Mozilla yet, see [Installing a Preview Build](https://github.com/molitar/host-imagus-bridge/wiki/Installing-a-Preview-Build).

Build 396 collects the test builds made after 3.2.395, mostly on resolution choice, playback of slow or damaged files, and scans.

### Resolution: Auto by default, your pick per site
* **The resolution menu opens on Auto,** which picks the resolution closest to your global *Preferred quality*. Auto has no glow.
* **A resolution you pick by hand is kept for that site** and shown with a **red glow** (it is locked). Picking **Auto** again unlocks it. Before, the last resolution a site played was saved for it, so a site whose video only had 720p stayed on 720p for every later video, overriding your 4K preference.
* When a locked resolution is missing from a video, the nearest one plays and the menu's hover text says so.
* **Every resolution a page offers is listed,** also on players that only add their list of sources a few seconds after the page loads (the scan reads it once more before it closes).
* Some players list a "higher quality" that is really a link to the full video page; HIB now follows it and lists that page's real files, and drops files the site has since removed.
* If the resolution picked automatically does not play, the one that was playing before is used again. The toolbar popup's per-site resolution choice is back ("Auto (Preferred quality)" by default).

### Playback of slow or damaged files
* **Resuming a video at a saved spot starts sooner:** the part of the file around that spot is prepared first instead of waiting for the whole file.
* A jump that gets stuck switches to HIB's own copy of the file; the cache now holds a whole episode, so the start of the file is no longer thrown away.
* **When the video's own server is the problem** (stops sending, refuses requests) the player says so instead of waiting silently; requests slow down when a server answers "too many requests".
* A saved video address whose server never answers no longer leaves the player waiting for good.
* Subtitles are loaded on the first play again (a call had stopped running).

### Scans and cards
* **During a scan HIB closes only pop-ups opened by the scanned page,** no longer other add-ons' own windows (for example a page checker's scan window).
* Addresses handed over by a page's own data are checked before they count as working.
* Video posts show their first frame (or one from the middle) as the card picture when they have no picture of their own, and a post's own picture is preferred over larger pictures of related posts.

### Links and pictures
* **Wrapped links are understood:** a link that carries the real address inside its own address, base64-encoded (`/aHR0cHM6Ly9...`) or URL-encoded (`?url=https%3A%2F%2F...`), is read as the address it carries, so it previews like the direct link. Links pointing back to the same site (share buttons) are left alone.
* While the toolbar panel is open, hovering the page behind it does nothing.

### Other
* When a page gives the player no title, the download asks for a file name instead of using something like the video's length.
* Tools: **Clear Site Test Data** also clears saved per-site resolutions (for testing a site from scratch).

## 3.2.395 — pre-release: picture viewer focus, video-first site switch, safer scans (upgrades 3.1.394; same add-on ID, same name)

Installs over 3.1.394 and 3.1.0 and keeps your settings. **Pre-release:** not signed by Mozilla yet, see [Installing a Preview Build](https://github.com/molitar/host-imagus-bridge/wiki/Installing-a-Preview-Build).

Build 395 is the result of many test builds after 3.1.394, mostly on the picture viewer, right-click handling and scanning.

### Sites: video first, images by choice
* **Turning HIB on for a site now turns on video only.** Pictures stay with Imagus Reborn until you choose *Add Image Site* (toolbar popup) or tick *Image* (Manage Sites). Before, the switch turned on both, and *Add* in Manage Sites added images only. Sites you already have keep their settings.
* **Images-only sites work on video cards too:** with images on and video off, a right-click on a video card opens its real picture (the episode's poster) in the HIB viewer.

### Picture viewer
* **Right-click and the wheel follow focus:**
  * Left-click the picture: the wheel zooms, right-click resets the zoom.
  * Move onto the window frame, the title bar or the page outside the window: the wheel resizes the window, right-click closes it. Focus now returns to the window there even when the picture is zoomed larger than the window.
  * While the viewer is open, the wheel outside it no longer scrolls the page behind.
* **Clicks no longer reach the page behind the viewer.** A right-click on the viewer could open the video of whatever card was behind it.
* **The viewer no longer closes when you let go of the right button** that opened it.
* **Imagus Reborn leaves HIB's viewer alone:** it no longer opens its own popup of the viewer's picture (seen as a second window behind the viewer, or after closing).
* Removed an old leftover (from before HIB had its own viewer) that handed card pictures to Imagus.

### Scanning
* **The scan never follows links to other sites.** Its auto-click could click a partner link (for example "Watch ...") and open that site in new tabs, again and again.
* Pop-up and pop-under tabs opened during a scan are closed even when they appear just after the scan ends.
* If an advert sends the scan tab to another site, the scan tab is sent back once, and focus returns to your tab if the scan tab grabs it.
* Right-clicks HIB takes for a card are not passed on to the page (adverts that listen for the button release can no longer open).
* A video file that does not answer (404 or a web page instead of video) is reported as dead instead of waiting.

### Player and cards
* Cards made of an embedded player (iframe) open on a left-click as well as a right-click.
* Large MP4 files no longer freeze the tab while HIB reads them.
* Episode subtitle files stored beside the stream are found for more players.

## 3.1.394 — pre-release: plays almost any file, audio level, sieves, FFmpeg Companion (upgrades 3.1.0; same add-on ID, same name)

Installs over 3.1.0 and keeps your settings. **Pre-release:** not signed by Mozilla yet, see [Installing a Preview Build](https://github.com/molitar/host-imagus-bridge/wiki/Installing-a-Preview-Build).

### Permissions
* **history** (new): HIB's own caches are emptied when you clear browsing history in Firefox, including time-ranged clears.
* **clipboardWrite** (new): the Capture Diagnostics buttons copy their report to the clipboard.
* **nativeMessaging** (new, **optional**): only asked for if you install the optional FFmpeg companion. Nothing changes without it.
* HIB no longer injects scripts on every site. It only loads its image scripts on sites marked as image sites, and its video scripts on sites marked as video sites.

### New features

### Video player
* **Plays almost any file.** HEVC/H.265 video (MP4, MOV, MKV) plays when the browser cannot decode it, with a software fallback. Dolby Vision files use the graphics card when it can. Sound in AC-3, E-AC-3, DTS and PCM now plays (the browser cannot do these by itself).
* **Plain videos on any page** (a `<video>` with a file address) open in the HIB player with a right-click, including the page's own player with its controls.
* **Hide** setting in the player's title bar: how many seconds before the control bar hides.
* **Resolution switch keeps your place.** Choosing another resolution continues at the same time instead of restarting. Quality lists are read from the site's own player and quality menu, and your *Preferred Quality* (Tools, or per site in Manage Sites) is applied. The playing resolution is always shown.
* **Audio level control:** the old boost slider is now centred at 100%. Drag left to turn a loud site down (to 1%), drag right to boost (to 400%). The middle snaps back to 100%; double-click to reset.
* **Subtitles:** the size you set is remembered per site. Found subtitle tracks survive an add-on restart. A− / A+ are greyed out when the subtitles are burned into the picture.
* **Download as one MKV file** (with the optional FFmpeg companion): video, sound and the subtitles you have loaded in one file, named after the episode and site.
* **"Needs HIB" badges** on page videos: a small mark shows when the browser cannot play the picture or the sound itself (or the file is very heavy, or stalls in the page's player), and whether HIB will play it or offer a download. Videos the browser plays fine get no badge.

### Cards and scanning
* **Faster scans** (about 5 seconds on most sites), with a quicker "this page has no video of its own" decision.
* The scan window closes **pop-ups and pop-unders** that a site opens during a scan.
* New kinds of cards are found: button cards, carousels, player frames (iframes) and plain videos.
* **Card picker:** drag the picker window, preview detected cards, *Undo card type*, and a confirm box before *Clear*.
* **Saved card types ignore highlight styling** (for example the red frame a site puts on the newest episode), so all episode cards keep working when the highlight moves.

### Pictures and gallery
* **Imagus Reborn sieves can be imported** (Tools → Image Sieve Rules) so new sites can be supported without changing HIB.
* **New picture viewer:** stays centred, zooms from the centre, shows the title and picture size, full-screen and close buttons in the corner, and hold right-click to reset zoom. It waits until the full-size picture is found instead of showing a smaller one first.
* Reddit single pictures and GIFs open in HIB.
* Image hosts: fixes for ImageTwist, pixhost, ouo.io (now ouo.press), Getchu and DLsite (video as the last gallery slot, correct product categories).

### Settings and safety
* **Automatic settings backup** to a bookmark folder: once a day and after your site list or card rules change. The newest 40 are kept, and an empty site list is never saved over a good backup.
* **Clear HIB video cache** now really empties the disk cache. Cache entries last 3 hours instead of 24.
* **Capture Diagnostics** buttons for the player, cards and pictures copy a report you can paste into a bug report.

### Bug fixes
* The gallery no longer opens on top of the video player when both react to the same right-click, even when the gallery search finishes later.
* A right-click on a page's own `<video controls>` opens the HIB player (Firefox sends no button-down event there).
* Advert clips are no longer taken as the episode. Videos playing a minute or more are never treated as banners, and a much shorter clip beside a long one is skipped.
* Servers that answer "too many requests" (HTTP 429) get fewer connections and a pause instead of being treated as dead.
* Learned video cards no longer show the video's fallback text ("your browser doesn't support…") as their title.
* Preview freezing no longer pauses the page's own player.
* Large WebM files that hit a decode error recover by asking for a fresh address.
* Viewer toolbar no longer moves or resizes when you zoom.
* The import button for sieves works (use the link to open Tools in its own tab for the file picker).
* Many smaller fixes to the hover spinner, the "−" cached mark, and ImageTwist spinners that never cleared.

### Known limits
* The FFmpeg companion is a separate, optional download.
* Very high resolution HEVC (4K/8K) in software can be slower than real time; graphics-card decoding is used when available.

## 3.1.0 — a better gallery and video player (upgrades 3.0.3; same add-on ID, same name)

This version also contains 3.0.3 (which was published on GitHub only) and every change up to the 3.0.7 test builds. It installs over 3.0.x; your settings are kept. **No new permissions.**

### New: the media gallery
* **HIB's own gallery opens with a right-click** on a site marked as an image site, in place of the Imagus Reborn gallery. It has **Previous and Next arrows**, a picture counter, Escape or a close button, and the **mouse wheel resizes it** the way Imagus Reborn does. Imagus keeps its normal hover behaviour; Shift + right-click gives the browser's own menu.
* **Dynamic search.** The linked page is opened in a background tab, rendered by the browser, and every real picture on it is listed once, in page order, so pages built with scripts work too. The tab is always closed.
* **One picture per number.** A page that lists the same sample picture under several addresses (resize paths, .jpg and .webp copies) now shows it once.
* **Quick picture, full file as an upgrade.** A thumbnail shows at once and the full file replaces it when it loads and is larger.
* A deleted picture's placeholder (imgur's "deleted" picture) is no longer shown as a result, and a site stylesheet cannot hide the gallery picture.

### New: the video player
* **Resume survives a reload.** The playing position is kept for the episode while the tab lives, including a reload or a move inside the same tab.
* **A shorter seek lock.** The slider and the Left / Right keys wait for about 20 seconds of the video to be cached ahead, not for the whole copy.
* **Faster start.** The player window appears at once for a verified source, and a site HIB already knows goes straight to its player type.
* **Smarter subtitles.** Plain-text subtitles are joined and wrapped evenly (the box uses up to 92% of the player width), and a track that mixes two languages shows only the one you want.
* **A temporary tab cache** keeps video pieces for the tab you are watching so backward seeks and resumes are quick. It is bounded, never holds pages, passwords or cookies, and is emptied when you navigate, reload or close the tab, and at browser start.
* **Direct-file reconnect and resume prefetch,** and the quality you choose for a site is remembered for that site.
* While the player is open, hovering cards behind it starts nothing, so scans do not pile up. Sponsor and advert clips are never taken as the episode.

### New: Reddit
* **Reddit-hosted videos and RedGIFs links** open in the HIB player with a right-click, and GIF posts and gallery posts work too. For a RedGIFs link HIB asks RedGIFs' public API for the video file; nothing else is read or stored.

### Fixed (from 3.0.3)
* **Links Imagus does not recognise could never reach HIB's resolver.** After Imagus had its chance and showed nothing, such links that look like image wrappers can now use HIB's fallback.
* Text-only links with opaque addresses are eligible, an address that yielded no verified picture is not tried again for 30 minutes, an advert clip no longer beats the real picture, and the spinner stops when the picture is ready.

### Unchanged
Everything else is as in 3.0.3. See the [Tutorial for pictures, the gallery and the player](https://github.com/molitar/host-imagus-bridge/wiki/Tutorial-Pictures-Gallery-and-Player).

## 3.0.3 — generic image-link fallback (upgrades 3.0.2; same add-on ID, same name)

### Fixed
* **Links Imagus does not recognise could never reach HIB's resolver.** After Imagus had its chance (2.5 s) and showed nothing, HIB reported "native preview not found" but then refused to continue, so only links with a confirmed Imagus failure were resolved. A finished grace period with no preview now allows the fallback for links that look like image wrappers. Successful Imagus previews, hover cancellation (a right-click no longer needs the pointer to stay on the link) and the existing confirmed-failure handling are unchanged.
* **Text-only links with opaque addresses were ignored.** A link such as `https://imghost.example/o1mqu95aitxh` has no picture and no image-looking path, so it was never considered. Such links are now eligible when they are external, have one to three path parts that are not listing words (dir, folder, download, file, user, search, tag, watch ...), end in an opaque 8-24 character id that contains a digit, have short link text, and are not inside navigation. No host names are involved.
* **Bounded discovery.** An address that yielded no verified picture is not tried again for 30 minutes, and a site with three misses is left alone until one of its links succeeds. Nothing is rewritten unless the background resolver finds media and the browser verifies it; this fallback accepts pictures only.
* **Advert clips no longer beat the picture.** A banner-sized video (for example 300x250), a video without a layout box, or a muted looping video wrapped in a link to another site is ranked far below real pictures, so a wrapper page's advert clip is not chosen instead of the full image.
* **The spinner never stopped.** After the picture was found, the spinner beside the link stayed. It is now removed when the link is ready.

### Unchanged
Everything else is as in 3.0.2. Normal left-click navigation, DLsite and IMGPV handling, `.html` image links and video discovery are untouched. No new permissions.

## 3.0.2 — bug fixes (upgrades 3.0.1; same add-on ID, same name)

### Fixed
* **Autoplay warning shows at once.** When Firefox blocks autoplay for a site, the warning ("Autoplay is still blocked for this site…") now appears as soon as you hover a card (after the hover delay) instead of several seconds later, after a hidden scan window had been opened and closed. Allow audio and video for the site (address bar icon), then hover again.
* **The exclamation mark is back for a dead source.** A card whose link is dead (404 page), whose site is down, or whose video / player type is not supported now shows the exclamation mark again. The apostrophe is only for a landing page (a page with no video of its own) and for a card waiting for the autoplay permission. (3.0.1 showed the apostrophe for dead sources too.)
* **Pick Card borders are 4 px.** The cyan outline that follows the pointer while picking a card, and the outlines of "Preview Detected Cards", are 4 px wide again, so you can see what is highlighted.
* **Diagnostics mode is off when its section is hidden.** Hiding the Developer section (Tools) now switches Diagnostics mode off; the card outline is the thin 1 px dash in normal use and the diagnostic window no longer appears by itself.
* **Slow servers.** Some sites send each connection slower than the video plays. The local copy now keeps filling (with extra connections) while playback stalls, and a jump can be served from the part already copied. Fast servers behave as before.

### Unchanged
Everything else is as in 3.0.1. No new permissions.

## 3.0.1 — several bug fixes (upgrades 3.0.0; same add-on ID, same name)

### Fixed
* **Lowest quality on sites that offer several resolutions.** Players built on the KVS engine (for example rule34video) list every resolution in the page's player settings but only load the one they start with, so HIB played the lowest (360p). HIB now reads that list, finds the other resolutions and plays the best one.
* **Resolution choice in the player.** On those sites a *Resolution* selector (360p / 480p / 720p / 1080p) appears in the control bar; choosing one reopens the video at the same position. For HLS streams that carry several qualities a *Quality* selector (Auto / 1080p / 720p / 360p) appears as well, and the stream now **starts at its best quality** (Auto begins at the lowest and looked blocky). Both selectors are mouse-only: the arrow keys never change the quality, they keep meaning volume (↑ / ↓) and jump (← / →).
* **Seek lock overran.** While HIB makes a full copy of a single-file video the time line is locked for at most 45 seconds. It could stay locked about 50 seconds; it now ends at 45 seconds, **or as soon as 45 seconds are already buffered ahead of the play position**, and is checked twice a second.
* **A video would not open when a streaming site hands out a broken mirror.** Some sites (for example hstream.moe) serve a video from several mirror hosts and pick one at random; one mirror can answer with a web page instead of the video manifest. HIB now recognises that (the address check requires a real manifest), drops the bad address instead of remembering it, scans again (the site picks another mirror) and, if the player itself cannot read the manifest, asks for a fresh link up to three times.
* **Styled (ASS) subtitles were too big and A− / A+ did nothing for them.** A− / A+ now resize styled subtitles as well (15 % per click, saved), and they start at 70 % of the authored size.
* **Subtitles missing until the player was reopened.** If no subtitle track has appeared a few seconds after the player opens, HIB looks again (up to three times) for the address that is really playing, so the CC button no longer stays greyed out.
* **Slow servers.** Some sites (for example rule34video) send each connection slower than the video plays. HIB now measures the speed and, when the stream cannot keep up, its local copy keeps filling while playback stalls and uses extra connections, and jumps can be served from the part already copied. Fast servers behave as before.
* **Diagnostics mode** is switched off whenever the hidden Developer section is hidden, so the thick 4 px card outline and the automatic diagnostic window only appear while you have switched them on. In normal use the card outline is a thin 1 px dash.
* **Volume percentage** now sits next to the volume bar instead of floating far to the right.
* **Subtitle / audio / video file names** (see the download button below) are made from the episode title shown in the player; when that title is only "Episode 4", the series name is taken from the page address (`/watch/kanojo-no-tomodachi/` → "Kanojo No Tomodachi - Episode 4").

### Also in this release
* **Optional Download button** (Tools → *Beta features* → *Download button in the player*, **off by default**). Saves the video, **only the subtitle language you are watching**, and a separate sound file when the stream has one. Nothing is joined or converted. Saving is done by the add-on's background page (the downloads API is not available inside the player frame).
* **Hand-over to the Universal Media Downloader add-on (optional).** HIB's player plays the video in its own frame, whose requests Firefox hides from other add-ons. If the *Universal Media Downloader* add-on (ID `umd@molitar.local`) is installed, the player tells it the address it is playing and the title; if it is not installed nothing happens and nothing is sent anywhere else.

### Unchanged
Everything else is as in 3.0.1. No new permissions.

## 3.0.0 — major release (upgrades 2.1.5; same add-on ID, same name)

3.0.0 is a different class of add-on from 2.1.5. **2.1.5 opened pictures** (wrapped-image links) and left video to Imagus Reborn's player. **3.0.0 adds HIB's own video player, video scanning, styled subtitles and a full Tools page**, and keeps the picture features.

> Review before publishing. Items marked ✔ were checked while preparing this release (code, or run in Firefox with the release package); the rest come from the build history and the code.

---

### 1. Video — new

**Finding and opening videos**
* ✔ **Hover a card → ready mark → right-click**: HIB scans the page behind the card and marks it with a **−** when the video is verified. Right-click opens the HIB player on top of the page (no new tab). `Ctrl + Right Shift` does the same for the card under the pointer; `Ctrl + right-click` stays with Imagus Reborn.
* ✔ **Hover delay** setting, 1–10 seconds (toolbar popup).
* ✔ **Scan Site for Videos**: a video site is registered for good only after a real playback has been verified, so a wrong guess never sticks. Learned rules are kept per site (player type: plain HTML5/MP4, HLS, DASH, and the common player libraries).
* ✔ **Pick Card**: point at the cards HIB should treat as videos on a page it did not recognise.
* During a scan HIB can press a player's play button (or its "Continue watching?" prompt) to get the stream started, accepts a stream as soon as its manifest is verified, and re-uses what it learned for a known episode so the next open is fast.
* Hot-link protected hosts: HIB sends the right *Referer* for addresses it has already verified.

**The HIB player**
* ✔ Plays **MP4, HLS and DASH**; seek bar with buffered range, cache progress, volume with percentage, mute, full screen.
* ✔ **Keyboard**: space = play/pause, ← / → = jump (5, 10, 15, 20, 25 or 30 s — your choice), ↑ / ↓ = volume (step set in the title bar).
* ✔ **Resume**: HIB remembers where you stopped each episode.
* ✔ **Bar** slider: control-bar opacity.
* Video pieces are kept in **memory only** (one video at a time) and cleared when the player closes; nothing is saved to disk.
* ✔ Player title bar shows only the version number — no "TEST" wording in the release.

**Subtitles**
* ✔ **Styled ASS / SSA subtitles drawn with libass** (colours, fonts, sizes, positions, fades), plus **SRT and VTT**.
* ✔ HIB finds a video's subtitles from the files the page loads, the files the page itself lists, and the usual names next to the video file; every track found is offered with its language ("English (styled)", …).
* ✔ **CC** switches subtitles on/off; **A− / A+** change their size.
* ✔ **Default subtitle language** (toolbar popup): English, first available, off, or one of 15 other languages.
* Language detection reads file names and folders strictly, so a foreign-language track is no longer picked as English.
* Long subtitle lines are no longer split into three because the caption box was too narrow.
* ✔ **Fonts**: a default font (Figtree, SIL Open Font License) is bundled in the add-on; if the video page loads its own fonts, HIB hands those to the renderer too. HIB no longer asks any fixed website for a font.

### 2. Beta features (Tools → *Beta features*) — both **off by default**
* ✔ **Capture streams that have no direct address** — for pages such as Mega or Google Drive whose video has no address HIB can read directly. Turn it on, reload the video page, start the video, then right-click the card as usual. It acts only on sites you added. Ordinary MP4, HLS and DASH videos play the same with it on or off (tested). *Upgrading from an earlier test build: a value you already stored is kept.*
* ✔ **HEVC video support** — for HEVC (H.265) videos. Firefox plays them with a decoder already on your computer. With the option on, HIB checks for one and, if none is found, points you to the Microsoft Store ("HEVC Video Extensions"). HIB installs nothing.

### 3. Pictures (carried over from 2.1.5, reworked)
* Sites are **yours**: Manage Sites has an **Image** and a **Video** checkbox per site (2.1.5 shipped with a fixed list of site permissions).
* Picture links are resolved through one controlled queue (at most one HIB helper tab at a time; helper tabs that pages open are closed); a generic fallback resolver and an isolated resolver for link-shortener pages are included.
* The resolver no longer starves other requests, and the hover spinner no longer hangs on pages with many links.
* Gallery size (automatic fit, fit screen, original, custom) is set in Tools.
* The picture popup itself still comes from Imagus Reborn.
* ✔ **Wrapper pages that change their layout.** Resolvers keep their exact address pattern for a known host (fastest), and when that finds nothing they now fall back to a **shared picture finder** that reads the common signals on the page: the schema.org `ImageObject`, `og:image` / `twitter:image` / `image_src`, large images (including lazy-load and `srcset`), links to a picture, and picture addresses inside the page's own scripts. Thumbnails, logos, icons and banners are ignored and a picture is checked (image type, not tiny) before it is used. When a fallback is used, the log (and the Report Issue file) says **"LAYOUT CHANGED"**, so a site change is noticed. In a test on eight different wrapper layouts the generic resolver now finds the picture on all eight (it handled six before) and still rejects a page with no real picture; on the real imgpv pages the fallback alone also finds the picture. Applies to imgpv and to the generic (unknown-host) resolver; the ouo.io, xxpics and turboimg resolvers keep their exact patterns.

### 4. Tools and toolbar — new
* ✔ **Manage Sites**: the short list of sites HIB may act on, with a plain-language note on what HIB loads and what it does not.
* ✔ **Save / Restore Settings inside the toolbar**: dated backups kept as **bookmarks** in one HIB folder you choose (default *Other Bookmarks / Host Imagus Bridge Backups*). Restore lists only HIB backups, newest first, with the number of sites in each. No file chooser, no copy and paste; a backup survives reinstalling the add-on. Restoring removes a setting that the backup covers but did not contain, so an obsolete value cannot linger. HIB touches only bookmarks whose title starts with `HIB settings `.
* ✔ **Report Issue** and **Submit Request → Request Site / Request Feature**: open a pre-filled GitHub issue and save a diagnostic report on your computer for you to attach. Nothing is posted by HIB; address query parts are removed; cookies, logins and passwords are never collected.
* ✔ **Media display size** (gallery / video) and **Preferred source** (automatic, MP4, HLS).
* Developer diagnostics are hidden and off in the public build (unlock: click the Tools title five times or press Alt + Shift + D).

### 5. Permissions — what changed since 2.1.5 (Firefox may ask you to approve them when updating)

| | 2.1.5 | 3.0.0 |
|---|---|---|
| All-sites access | yes (`https://*/*`, `http://*/*` plus a fixed site list) | yes (`<all_urls>`); the page scripts act only on sites you added |
| tabs, storage, webRequest, webRequestBlocking | yes | yes |
| **bookmarks** | – | **new** — settings backup only (`HIB settings …` bookmarks) |
| **downloads** | – | **new** — only files you ask for (report file, settings backup, diagnostic capture) |
| **webNavigation** | – | **new** — close stray helper tabs |
| **cookies** | – | **new** — read a protected video's own cookie for its key; clear oversized link-shortener cookies |
| **activeTab, alarms, unlimitedStorage** | – | **new** — toolbar actions, in-memory cache timer, large settings |
| Data collection | – | declared *none* |

Not requested: management (other add-ons / themes), clipboard. Minimum Firefox: 115.

### 6. Privacy
* HIB works **only on the sites you add**. It sends nothing to its developer or to any server of its own; no tracking, analytics or account.
* The Mozilla build contains no remote code and no network request to a fixed font site.

### 7. Fixed since the last test builds
* ✔ The toolbar popup header showed "TEST" after the version number — removed.
* Subtitle language and caption-width issues (above).
* Several hover / resolve problems on picture pages (spinner hanging, link not found, helper tab not opening).
* ✔ **imgpv.com pages work again.** imgpv changed its wrapper pages in November 2026: the full picture is no longer a `/cgi-bin/dl.cgi/…` download link but `sN.imgpv.com/i/NNNNN/<id>.jpg`, named in the page's schema.org `ImageObject` (and `og:image`). HIB now reads that (both forms are accepted; `_t` thumbnails are never used) and no longer waits for the slow page to finish loading. Tested on three real imgpv links: each resolved in about 1 s; before, each failed after 20–60 s.
* ✔ **A picture host that is down no longer blocks everything else.** When HIB finds the host of a link is not answering (the red "site down" tag), it now stops that resolve at once, closes the helper tab it had opened for it, frees the single resolver slot, removes the spinner and leaves that host alone for a minute (queued requests for the same host open no tab at all), so you can open another image straight away. Before, the dead link held the slot for a full minute; in a test the next (working) link now answers in about 11 s instead of 60 s.

* **Manage Sites**: a site can no longer be left with neither Image nor Video ticked (that made its row vanish, so unticking Image first looked like "it unticks itself"); the page now explains it and says to tick the other box first. Quick consecutive clicks no longer draw the list twice.

### 8. Not in the Mozilla build
* The HEVC *software* decoder (WebAssembly lab and its lab pages): its source is not available, so only the computer's own decoder is used.
* "Play with HIB" (one-time takeover from the toolbar) has no button in this release; its code is not reachable from the interface.

### 9. Third-party code in the package
dash.js 4.7.4 (BSD-3), hls.js 1.7.3 (Apache-2.0), @jellyfin/libass-wasm 4.2.4 — official files (libass ISC, FreeType FTL, HarfBuzz MIT, FriBidi LGPL-2.1+, and others as listed by that package), Figtree font (SIL OFL 1.1).

## 2.1.5 - 2026-10-13

Polish for the built-in image gallery. This version is signed by Mozilla.

### Improved

- **Automatic gallery size now fills the window.** The gallery frame uses the available browser window (with a narrow margin) and the picture keeps its proportions, instead of shrinking to the image's own size. Preset sizes (960x540 up to 4K) and custom sizes work as before.
- **Previous / next arrows sit on top of the image** (semi-transparent, brighter on hover) instead of outside the frame, so they no longer need extra room on narrow windows. They have screen-reader labels ("Previous image", "Next image").
- Version labels in the extension's console messages now read 2.1.5.

## 2.1.0 - 2026-10-13

A major improvement in how Host Imagus Bridge works with Imagus Reborn. This is a release candidate: Mozilla signing is pending and full runtime regression testing is still required.

### Highlights

- **Imagus-first handling:** existing working Sieves are respected.
- **Gray-spinner fallback:** HIB recognises a confirmed Imagus JavaScript resolver failure (`R_js`) and, when supported gallery images are already resolved, opens its own viewer.
- **Native gallery:** multiple resolved images can be browsed directly, with previous/next, an image counter, and Escape or a close button, without needing a custom Sieve.
- **Spinner dismissal:** Imagus's failed loading indicator is dismissed when the HIB gallery takes over.
- **Improved DLsite integration:** product preview images are resolved and assembled into navigable galleries.
- **Video and subtitle workflows:** continued support for embedded video resolution (AnimeID, NHPlayer) and subtitle handoff.
- **Configurable media preferences:** new gallery display-size settings (automatic, 960x540 up to 4K, or custom) and saved video size preferences.
- **Cleaner popup:** obsolete development diagnostic controls removed.
- **Cleaner packaging:** development backups and installer scripts are no longer part of the distributable extension.

### Installation

Unsigned build: install in Firefox Developer Edition, Nightly or ESR with `xpinstall.signatures.required` set to `false`, or load temporarily from `about:debugging`. Imagus Reborn must be installed.
