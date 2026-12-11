// ==UserScript==
// @name         AirPlay Anywhere
// @namespace    airplay-anywhere
// @version      1.1.0
// @description  Adds an AirPlay button to every video (Safari), removes site blocks on AirPlay, and can force native HLS so streams actually play on the TV.
// @match        *://*/*
// @run-at       document-start
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @sandbox      JavaScript
// ==/UserScript==

/*
 * HOW IT WORKS
 *  - Hover over any video: an AirPlay button appears in its top-right corner (also in fullscreen).
 *    It fades in and out together with the player's own controls. If it can't find the player's
 *    controls, it behaves like they usually do: shows while the mouse moves over the video or the
 *    video is paused, hides when the mouse stops for a moment or leaves the video.
 *  - Option+A: AirPlay the main video on the page (the playing / biggest one).
 *  - Sites that set disableRemotePlayback or x-webkit-airplay="deny" get those removed.
 *  - "Native HLS mode" (Tampermonkey menu, per site): many sites stream through MediaSource
 *    (hls.js etc.), which AirPlay usually can't send, so the button "does nothing". This mode
 *    hides MediaSource from the site so its player falls back to Safari's own HLS playback,
 *    which AirPlays properly. It's off by default because some sites (e.g. YouTube) need MediaSource.
 *  - "Open stream": if a stream URL (.m3u8) was spotted, opens it in a plain Safari tab, which
 *    always has a working AirPlay button.
 *
 * AirPlay for web video only exists in Safari. In Chrome/Firefox this script can only tell you so.
 */

(function () {
  'use strict';

  const PAGE = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const IS_TOP = window.top === window;
  const MIN_W = 200, MIN_H = 110;   // ignore thumbnails and tiny ad videos
  const IDLE_MS = 2500;             // no player controls found: hide after the mouse rests this long
  const TICK_MS = 150;              // how often to re-check the player's controls
  const HAS_AIRPLAY = 'WebKitPlaybackTargetAvailabilityEvent' in window ||
                      'WebKitPlaybackTargetAvailabilityEvent' in PAGE;

  const gmGet = (k, d) => { try { return typeof GM_getValue === 'function' ? GM_getValue(k, d) : d; } catch (_) { return d; } };
  const gmSet = (k, v) => { try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (_) {} };

  // ---------------------------------------------------------------------------
  // Which site is this? (the top-level site, even when we're inside a player iframe)
  // ---------------------------------------------------------------------------
  function topHost() {
    if (IS_TOP) return location.hostname;
    try { return window.top.location.hostname; } catch (_) {}
    const ao = location.ancestorOrigins;
    if (ao && ao.length) { try { return new URL(ao[ao.length - 1]).hostname; } catch (_) {} }
    try { return new URL(document.referrer).hostname; } catch (_) {}
    return location.hostname;
  }
  const SITE = topHost();
  const NATIVE = gmGet('nativeHlsSites', []).includes(SITE);

  // ---------------------------------------------------------------------------
  // Native HLS mode: hide MediaSource so players use Safari's built-in HLS
  // ---------------------------------------------------------------------------
  const MSE_NAMES = ['MediaSource', 'ManagedMediaSource', 'WebKitMediaSource'];
  function blockMediaSource() {
    for (const k of MSE_NAMES) {
      try { delete PAGE[k]; } catch (_) {}
      try { if (PAGE[k]) PAGE[k] = undefined; } catch (_) {}
    }
    // Belt and braces, in case PAGE is a sandbox wrapper rather than the real page window.
    try {
      const s = document.createElement('script');
      s.textContent = '(' + function (names) {
        for (const k of names) {
          try { delete window[k]; } catch (e) {}
          try { if (window[k]) window[k] = undefined; } catch (e) {}
        }
      } + ')(' + JSON.stringify(MSE_NAMES) + ');';
      (document.head || document.documentElement).appendChild(s);
      s.remove();
    } catch (_) {}
  }
  if (NATIVE) blockMediaSource();

  // ---------------------------------------------------------------------------
  // Spot .m3u8 stream URLs the page requests (for the "Open stream" fallback)
  // ---------------------------------------------------------------------------
  const sniffed = []; // { url, t }
  function noteUrl(u) {
    try {
      if (u && typeof u === 'object') u = u.url || u.href || '';
      u = String(u);
      if (!/\.m3u8(?:[?#]|$)/i.test(u)) return;
      const abs = new URL(u, location.href).href;
      if (!/^https?:/i.test(abs) || sniffed.some(s => s.url === abs)) return;
      sniffed.push({ url: abs, t: performance.now() });
      if (sniffed.length > 50) sniffed.shift();
    } catch (_) {}
  }
  try {
    const origFetch = PAGE.fetch;
    if (typeof origFetch === 'function') {
      PAGE.fetch = function (input) { noteUrl(input); return origFetch.apply(PAGE, arguments); };
    }
  } catch (_) {}
  try {
    const XP = PAGE.XMLHttpRequest && PAGE.XMLHttpRequest.prototype;
    const origOpen = XP && XP.open;
    if (origOpen) XP.open = function (method, url) { noteUrl(url); return origOpen.apply(this, arguments); };
  } catch (_) {}

  // ---------------------------------------------------------------------------
  // Find videos and unblock AirPlay on them
  // ---------------------------------------------------------------------------
  const videos = new Set();
  const avail = new WeakMap();      // video -> true/false (AirPlay devices available?)
  const loadStart = new WeakMap();  // video -> time its current source started loading

  function unlock(v) {
    try {
      if (v.hasAttribute('disableremoteplayback')) v.removeAttribute('disableremoteplayback');
      if (v.disableRemotePlayback) v.disableRemotePlayback = false;
      if (v.getAttribute('x-webkit-airplay') !== 'allow') v.setAttribute('x-webkit-airplay', 'allow');
    } catch (_) {}
  }

  function track(v) {
    unlock(v);
    if (videos.has(v)) return;
    videos.add(v);
    v.addEventListener('loadstart', () => loadStart.set(v, performance.now()));
    // Listening to this event is also what tells Safari to start looking for AirPlay devices.
    v.addEventListener('webkitplaybacktargetavailabilitychanged', e => {
      avail.set(v, e.availability === 'available');
      if (v === current) refresh();
    });
    v.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => {
      if (v === current) refresh();
    });
  }

  function scan(root, deep) {
    try { root.querySelectorAll('video').forEach(track); } catch (_) {}
    if (!deep) return;
    try {
      root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) scan(el.shadowRoot, true); });
    } catch (_) {}
  }

  function startObserver() {
    new MutationObserver(muts => {
      for (const m of muts) {
        if (m.type === 'attributes') {
          if (m.target.tagName === 'VIDEO') unlock(m.target);
          continue;
        }
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (n.tagName === 'VIDEO') track(n);
          else if (n.firstElementChild) n.querySelectorAll('video').forEach(track);
        }
      }
    }).observe(document.documentElement, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ['disableremoteplayback', 'x-webkit-airplay'],
    });
  }

  const isMse = v => !!v.srcObject || (v.currentSrc || v.src || '').startsWith('blob:');

  function streamFor(v) {
    const t = loadStart.get(v) || 0;
    const s = sniffed.find(s => s.t >= t - 100);
    return s ? s.url : null;
  }

  function visibleRect(v) {
    if (!v.isConnected) { videos.delete(v); return null; }
    const r = v.getBoundingClientRect();
    if (r.width < MIN_W || r.height < MIN_H) return null;
    if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return null;
    return r;
  }

  function videoAt(x, y) {
    let best = null, bestArea = 0;
    for (const v of [...videos]) {
      const r = visibleRect(v);
      if (!r || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const area = r.width * r.height;
      if (area > bestArea) { best = v; bestArea = area; }
    }
    return best;
  }

  function mainVideo() {
    let best = null, bestScore = 0;
    for (const v of [...videos]) {
      const r = visibleRect(v);
      if (!r) continue;
      const score = r.width * r.height * (v.paused ? 1 : 10);
      if (score > bestScore) { best = v; bestScore = score; }
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // AirPlay
  // ---------------------------------------------------------------------------
  let mseHintShown = false;
  function airplay(v) {
    if (!HAS_AIRPLAY) {
      toast('AirPlay for web videos only works in Safari. This browser cannot send video to AirPlay. ' +
            'Use Safari, or Control Center > Screen Mirroring.', 9000);
      return;
    }
    unlock(v);
    try {
      if (typeof v.webkitShowPlaybackTargetPicker === 'function') {
        v.webkitShowPlaybackTargetPicker();
      } else if (v.remote && typeof v.remote.prompt === 'function') {
        v.remote.prompt().catch(err => toast('AirPlay failed: ' + err.message));
      }
    } catch (err) {
      toast('Safari refused to open AirPlay: ' + err.message);
    }
    if (isMse(v) && !NATIVE && !mseHintShown) {
      mseHintShown = true;
      toast('This site streams video in a way AirPlay often cannot send. If the TV stays black, ' +
            'open the Tampermonkey menu and turn on \"Native HLS mode\" for ' + SITE +
            (streamFor(v) ? ', or click \"Open stream\".' : '.'), 12000);
    }
  }

  // ---------------------------------------------------------------------------
  // Overlay UI (inside a closed shadow root so the site's CSS can't touch it)
  // ---------------------------------------------------------------------------
  let host, bar, apBtn, streamBtn, toastEl, toastTimer = 0;
  let current = null;                       // the video the button belongs to right now
  let px = -1, py = -1, lastMove = 0;       // last mouse position in this frame (-1 = mouse is elsewhere)

  const SVG_NS = 'http://www.w3.org/2000/svg';
  function airplayIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const screen = document.createElementNS(SVG_NS, 'path');
    screen.setAttribute('d', 'M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1');
    screen.setAttribute('fill', 'none');
    screen.setAttribute('stroke', 'currentColor');
    screen.setAttribute('stroke-width', '2');
    screen.setAttribute('stroke-linecap', 'round');
    screen.setAttribute('stroke-linejoin', 'round');
    const tri = document.createElementNS(SVG_NS, 'path');
    tri.setAttribute('d', 'M12 14.5l5.5 6.5h-11z');
    tri.setAttribute('fill', 'currentColor');
    svg.append(screen, tri);
    return svg;
  }

  const CSS = `
    .bar { position: fixed; display: flex; gap: 6px; pointer-events: auto; opacity: 1;
           transition: opacity .25s ease;
           font: 600 13px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif; }
    .bar.off { opacity: 0; pointer-events: none; }
    .bar[hidden], button[hidden], .toast[hidden] { display: none; }
    button { all: unset; box-sizing: border-box; height: 40px; min-width: 40px; padding: 0 9px;
             border-radius: 20px; display: flex; align-items: center; justify-content: center; gap: 6px;
             background: rgba(20,20,20,.72); color: #fff; cursor: pointer;
             -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
             box-shadow: 0 2px 10px rgba(0,0,0,.35); transition: background .15s, opacity .15s; }
    button:hover { background: rgba(0,0,0,.92); }
    button.live { background: #0a84ff; }
    button.dim { opacity: .55; }
    svg { width: 22px; height: 22px; display: block; }
    .toast { position: fixed; left: 50%; bottom: 32px; transform: translateX(-50%);
             max-width: min(560px, 90vw); padding: 12px 16px; border-radius: 12px;
             background: rgba(20,20,20,.94); color: #fff; pointer-events: auto; cursor: pointer;
             font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
             box-shadow: 0 4px 20px rgba(0,0,0,.4); }
  `;

  function buildUI() {
    host = document.createElement('airplay-anywhere-ui');
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = CSS;

    bar = document.createElement('div');
    bar.className = 'bar';
    bar.hidden = true;

    streamBtn = document.createElement('button');
    streamBtn.textContent = 'Open stream \u2197';
    streamBtn.title = 'Open the raw video stream in a new Safari tab (its player always has AirPlay)';
    streamBtn.hidden = true;

    apBtn = document.createElement('button');
    apBtn.appendChild(airplayIcon());

    bar.append(streamBtn, apBtn);

    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    toastEl.hidden = true;
    toastEl.addEventListener('click', () => { toastEl.hidden = true; });

    root.append(style, bar, toastEl);

    // Keep clicks on our buttons away from the site's player (so it doesn't pause/play).
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'touchstart']) {
      bar.addEventListener(type, e => e.stopPropagation());
    }
    apBtn.addEventListener('click', e => { e.preventDefault(); if (current) airplay(current); });
    streamBtn.addEventListener('click', e => {
      e.preventDefault();
      const url = streamBtn.dataset.url;
      if (url) window.open(url, '_blank', 'noopener');
    });

    mountHost();
  }

  // In fullscreen only the fullscreen element is drawn, so the overlay has to live inside it.
  function mountHost() {
    if (!host) return;
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    const parent = fs && !/^(VIDEO|IFRAME)$/.test(fs.tagName) ? fs : document.documentElement;
    if (parent && host.parentNode !== parent) parent.appendChild(host);
  }

  function toast(msg, ms = 6000) {
    if (!toastEl) return;
    mountHost();
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
  }

  function place() {
    if (!current || !bar) return;
    const r = current.getBoundingClientRect();
    const bw = bar.offsetWidth || 40;
    const top = Math.max(8, r.top + 12);
    const left = Math.max(8, Math.min(innerWidth - bw - 8, r.right - bw - 12));
    bar.style.top = top + 'px';
    bar.style.left = left + 'px';
  }

  function refresh() {
    if (!current || !bar) return;
    const v = current;
    const live = !!v.webkitCurrentPlaybackTargetIsWireless;
    const a = avail.get(v);
    apBtn.classList.toggle('live', live);
    apBtn.classList.toggle('dim', a === false && !live);
    apBtn.title = !HAS_AIRPLAY ? 'AirPlay only works in Safari'
      : live ? 'Playing on AirPlay. Click to switch or stop.'
      : a === false ? 'No AirPlay devices found yet (click to try anyway)'
      : 'AirPlay this video (Option+A)';
    const s = isMse(v) ? streamFor(v) : null;
    streamBtn.hidden = !s;
    streamBtn.dataset.url = s || '';
    place();
  }

  // ---------------------------------------------------------------------------
  // Showing and hiding: follow the player's own controls
  // ---------------------------------------------------------------------------
  const controlsCache = new WeakMap(); // video -> { el, box, rel, h, t }

  // The player's box: the biggest ancestor of the video that is still about the video's size.
  function playerBox(v) {
    const vr = v.getBoundingClientRect();
    let box = null;
    for (let n = v.parentElement, i = 0; n && n !== document.body && i < 8; n = n.parentElement, i++) {
      const r = n.getBoundingClientRect();
      if (r.width > vr.width * 1.2 + 4 || r.height > vr.height * 1.35 + 4) break;
      box = n;
    }
    return box;
  }

  // Is this element actually visible? (not display:none, hidden, faded out, or slid out of place)
  function looksShown(el, c, v) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    if (c && v) {
      const offset = r.top - v.getBoundingClientRect().top;
      if (Math.abs(offset - c.rel) > c.h * 0.6) return false;
    }
    for (let n = el, i = 0; n && n.nodeType === 1 && i < 15; n = n.parentElement, i++) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.2) return false;
      if (c && n === c.box) break;
    }
    return true;
  }

  // Find the player's control bar: an element named like "controls", running along the bottom
  // of the video, most of its width. Only locked onto while it's visible, so we learn where it sits.
  function findControls(v) {
    const now = performance.now();
    const cached = controlsCache.get(v);
    if (cached && (cached.el ? cached.el.isConnected : now - cached.t < 1000)) return cached;
    const entry = { el: null, box: null, rel: 0, h: 0, t: now };
    const box = playerBox(v);
    if (box) {
      const vr = v.getBoundingClientRect();
      let best = -Infinity;
      for (const el of box.querySelectorAll('[class*="control" i], [id*="control" i]')) {
        if (el.contains(v)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < vr.width * 0.4 || r.height < 16 || r.height > vr.height * 0.45) continue;
        if (r.bottom < vr.top + vr.height * 0.5 || r.top > vr.bottom + 80) continue;
        if (!looksShown(el, null, null)) continue;
        if (r.bottom > best) {
          best = r.bottom;
          Object.assign(entry, { el, box, rel: r.top - vr.top, h: r.height });
        }
      }
    }
    controlsCache.set(v, entry);
    return entry;
  }

  function pointerIn(r) {
    return px >= 0 && px >= r.left && px <= r.right && py >= r.top && py <= r.bottom;
  }

  function cursorHidden() {
    if (px < 0) return false;
    const el = document.elementFromPoint(px, py);
    return !!el && getComputedStyle(el).cursor === 'none';
  }

  function wanted(v) {
    const r = visibleRect(v);
    if (!r) return false;
    const now = performance.now();
    // Don't vanish out from under the mouse while someone is reaching for the button.
    if (!bar.classList.contains('off') && pointerIn(bar.getBoundingClientRect()) && now - lastMove < 5000) return true;
    // The mouse is moving over the video: players always bring their controls back for that,
    // so show right away instead of waiting for their fade-in.
    if (pointerIn(r) && now - lastMove < 400) return true;
    const c = findControls(v);
    if (c.el) {
      // Follow the player's controls. While playing, also give up after 5 s without the mouse
      // moving, in case what we found is a bar that never hides.
      return looksShown(c.el, c, v) && (v.paused || now - lastMove < 5000);
    }
    // No controls found: behave like a typical player.
    return pointerIn(r) && !cursorHidden() && (v.paused || now - lastMove < IDLE_MS);
  }

  let ticker = 0, offSince = 0;

  function setVisible(on) {
    if (on) { mountHost(); bar.hidden = false; }
    bar.classList.toggle('off', !on);
  }

  function tick() {
    const v = current;
    if (!v || !v.isConnected) return release();
    const on = wanted(v);
    setVisible(on);
    if (on) { refresh(); offSince = 0; return; }
    if (!offSince) offSince = performance.now();
    else if (performance.now() - offSince > 1500 && !pointerIn(v.getBoundingClientRect())) release();
  }

  function release() {
    clearInterval(ticker);
    ticker = 0;
    current = null;
    offSince = 0;
    if (bar) setVisible(false);
  }

  function watch(v) {
    if (!bar) return;
    if (v !== current) { current = v; offSince = 0; }
    if (!ticker) ticker = setInterval(tick, TICK_MS);
    tick();
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------
  let pending = false;
  addEventListener('pointermove', e => {
    px = e.clientX; py = e.clientY; lastMove = performance.now();
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      const v = videoAt(px, py);
      if (v) watch(v);
      else if (current) tick();
    });
  }, { capture: true, passive: true });

  // The mouse left this page (or this embedded player).
  addEventListener('mouseout', e => {
    if (!e.relatedTarget) { px = py = -1; if (current) tick(); }
  }, { capture: true, passive: true });

  addEventListener('scroll', () => place(), { capture: true, passive: true });
  addEventListener('resize', () => place(), { passive: true });

  for (const type of ['fullscreenchange', 'webkitfullscreenchange']) {
    document.addEventListener(type, () => { mountHost(); setTimeout(place, 100); });
  }

  // Option+A: AirPlay the main video in this frame.
  addEventListener('keydown', e => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyA') return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const v = mainVideo();
    if (!v) return;
    e.preventDefault();
    e.stopPropagation();
    airplay(v);
  }, true);

  // Tampermonkey menu: per-site Native HLS mode.
  if (IS_TOP && typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand(
      (NATIVE ? 'Turn OFF Native HLS mode for ' : 'Turn on Native HLS mode for ') + SITE +
      (NATIVE ? '' : ' (fixes AirPlay that does nothing)'),
      () => {
        const list = gmGet('nativeHlsSites', []);
        const i = list.indexOf(SITE);
        if (i >= 0) list.splice(i, 1); else list.push(SITE);
        gmSet('nativeHlsSites', list);
        location.reload();
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Start
  // ---------------------------------------------------------------------------
  function init() {
    buildUI();
    scan(document, true);
    setInterval(() => scan(document, true), 3000);
  }

  if (document.documentElement) startObserver();
  else document.addEventListener('readystatechange', startObserver, { once: true });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
