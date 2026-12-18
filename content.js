// Runs in Bilibili pages.
// - If the video shows CC subtitles (HTML text): read that text and translate it.
// - Otherwise: crop the burned-in subtitle area from the frame, filter it, send it to OCR + translation.
(() => {
  // ---------- Site-specific parts (player, CC subtitles) ----------
  const SITES = {
    bilibili: {
      name: 'Bilibili',
      isVideoPage: () => true,
      video: ['.bpx-player-video-wrap video', '#bilibili-player video', 'video'],
      host: '.bpx-player-video-area',
      // New player: .bili-subtitle-x-subtitle-panel-major-group = main line,
      // ...-minor-group = second line (bilingual) → skipped. The other selectors are for the old player.
      cc: ['.bili-subtitle-x-subtitle-panel-major-group', '.bpx-player-subtitle-panel-text',
        '.bpx-player-subtitle-item-text', '.bili-subtitle-x-subtitle-panel-text'],
      ccSkip: '.bili-subtitle-x-subtitle-panel-minor-group',
      ccWrap: '.bpx-player-subtitle-wrap, .bili-subtitle-x-subtitle-panel',
      ccHint: 'hint.bili',
      layerZ: 100,
      // BV… + part number ?p=
      pageKey: () => location.pathname.replace(/^\/[a-z-]+\/video\//i, '/video/').replace(/\/$/, '')
        + '|' + (new URLSearchParams(location.search).get('p') || '1')
    }
  };
  const SITE = SITES.bilibili;

  const INSTANCE = Math.random().toString(36).slice(2); // unique id of this script instance
  let cfg = { ...BOCR_DEFAULTS };
  const T = (key, vars) => bocrT(cfg.uiLang, key, vars); // text in the interface language
  const LN = (code) => bocrLangName(cfg.uiLang, code);    // language name
  let timer = null;
  // Ordered parallel processing: each request has a sequence number; an older result never replaces a newer one.
  let warmed = false;     // whether the background was asked to warm up (OCR model, Bing token)
  let reqSeq = 0;         // latest request number
  let shownSeq = 0;       // request number of what is on screen
  let inflight = 0;       // requests waiting for a result
  const MAX_INFLIGHT = 6; // safety limit: at most 6 pending lines (≈ a few seconds)
  let dead = false;
  let lastOcrSig = null;  // signature of the last OCR'd frame
  let pendingSig = null;  // frame just changed; wait one tick for it to settle before OCR
  let samples = [];       // recent samples {t, sig}, to trace back when a subtitle appeared
  let devT = null;        // when the frame started to differ from the previous line (lower bound for the start time)
  const SAMPLE_KEEP = 40;  // ≈ 12 seconds at 300 ms per tick
  // Auto-pause when translation falls behind
  let autoPaused = false, autoPauseSince = 0, ourAction = false;
  const AUTO_PAUSE_MAX = 8000; // pause for at most 8 seconds
  let lastCC = null;      // last CC line translated
  let pageKey = null;     // open video (switching video inside the SPA → start over)
  let lastCCTime = null;  // video time (s) when CC text was last seen
  const CC_HOLD = 15;     // stay in CC mode for 15 s of video after the last CC line
  let layer, box, sub, subHist, subOrig, subTrans, dbg, preview;
  let recent = [];        // recently translated lines {seq, orig, trans}, including ones that were never shown
  let seekBound = null;   // video with a 'seeking' listener attached
  const st = { ocrCount: 0, dropped: 0, video: '-', mode: '-', ink: 0, step: '', raw: '', conf: '', err: '' };

  const OUT_W = 1280;     // width of the image sent to OCR
  const SIG_W = 128, SIG_H = 24;
  const DIFF_T = 3;       // difference threshold for "subtitle changed"
  const MIN_INK = 0.002;  // minimum share of "text" pixels; below it = no subtitle

  const crop = document.createElement('canvas');
  const cropCtx = crop.getContext('2d', { willReadFrequently: true });
  const mask = document.createElement('canvas');
  const maskCtx = mask.getContext('2d', { willReadFrequently: true });
  const tiny = document.createElement('canvas');
  tiny.width = SIG_W; tiny.height = SIG_H;
  const tinyCtx = tiny.getContext('2d', { willReadFrequently: true });

  // Subtitle area (in % of the video size), always kept inside the video
  function region() {
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));
    const top = clamp(cfg.cropTop, 0, 98), left = clamp(cfg.cropLeft, 0, 95);
    return {
      top, left,
      height: clamp(cfg.cropHeight, 2, 100 - top),
      width: clamp(cfg.cropWidth, 5, 100 - left)
    };
  }

  // ---------- Overlay ----------
  function findVideo() {
    if (!SITE.isVideoPage()) return null;
    for (const sel of SITE.video) {
      const v = document.querySelector(sel);
      if (v) return v;
    }
    return null;
  }
  function findHost(el) {
    return el.closest(SITE.host) || el.parentElement;
  }

  function ensureLayer(video) {
    const host = findHost(video);
    if (layer && host.contains(layer)) return host;
    layer?.remove();
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

    layer = document.createElement('div');
    layer.id = 'bocr-layer';
    Object.assign(layer.style, {
      position: 'absolute', pointerEvents: 'none', zIndex: SITE.layerZ, overflow: 'hidden'
    });

    box = document.createElement('div');
    Object.assign(box.style, {
      position: 'absolute', border: '2px dashed #39ff14',
      boxSizing: 'border-box'
    });

    sub = document.createElement('div');
    Object.assign(sub.style, {
      position: 'absolute', display: 'none',
      flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      textAlign: 'center', color: '#fff', lineHeight: 1.3,
      fontFamily: '"Segoe UI", Roboto, Arial, sans-serif', fontWeight: 600,
      textShadow: '0 0 3px #000, 0 0 3px #000, 1px 1px 2px #000'
    });
    subHist = document.createElement('div');   // previous lines (faded, small)
    Object.assign(subHist.style, { opacity: 0.6, fontWeight: 400, marginBottom: '2px', width: '100%' });
    subOrig = document.createElement('div');
    Object.assign(subOrig.style, { color: '#ffe066', fontWeight: 400, opacity: 0.9 });
    subTrans = document.createElement('div');
    sub.append(subHist, subOrig, subTrans);

    // Diagnostic panel (only shown in alignment mode)
    dbg = document.createElement('div');
    Object.assign(dbg.style, {
      position: 'absolute', left: '8px', top: '8px', maxWidth: '60%',
      background: 'rgba(0,0,0,0.75)', color: '#39ff14', font: '12px/1.45 Consolas, monospace',
      padding: '6px 8px', borderRadius: '4px', whiteSpace: 'pre-wrap', display: 'none'
    });
    preview = document.createElement('canvas');
    Object.assign(preview.style, {
      display: 'block', marginTop: '6px', width: '100%', maxWidth: '420px',
      background: '#fff', border: '1px solid #39ff14'
    });
    const dbgText = document.createElement('div');
    dbg.append(dbgText, preview);
    dbg.textEl = dbgText;

    layer.append(box, sub, dbg);
    if (seekBound !== video) {
      seekBound = video;
      video.addEventListener('seeking', () => resetState());
      video.addEventListener('play', () => { if (!ourAction) autoPaused = false; }); // the user pressed play
    }
    host.appendChild(layer);
    return host;
  }

  // Actual visible video area (without the black bars from object-fit: contain)
  function placeLayer(video, host) {
    const vr = video.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    const ar = video.videoWidth / video.videoHeight || 16 / 9;
    let w = vr.width, h = vr.height;
    if (w / h > ar) w = h * ar; else h = w / ar;
    Object.assign(layer.style, {
      left: `${vr.left - hr.left + (vr.width - w) / 2}px`,
      top: `${vr.top - hr.top + (vr.height - h) / 2}px`,
      width: `${w}px`, height: `${h}px`
    });

    box.style.display = cfg.showBox && st.mode === 'OCR' ? 'block' : 'none';
    const R = region();
    Object.assign(box.style, {
      top: `${R.top}%`, height: `${R.height}%`, left: `${R.left}%`, width: `${R.width}%`, right: 'auto'
    });
    // Translation follows the box width (at least 40% of the video width, centered on the box)
    const sw = Math.max(R.width, 40), sl = Math.min(100 - sw, Math.max(0, R.left + R.width / 2 - sw / 2));
    Object.assign(sub.style, { left: `${sl}%`, width: `${sw}%`, right: 'auto', boxSizing: 'border-box' });

    const fs = Math.max(14, h * 0.045);
    subTrans.style.fontSize = `${fs}px`;
    subOrig.style.fontSize = `${fs * 0.7}px`;
    subHist.style.fontSize = `${fs * 0.72}px`;

    // Player CC is showing (in any mode) → put the translation above the CC line, never over it
    const ccEl = findCCElement();
    if (ccEl) {
      const lr = layer.getBoundingClientRect(), cr = ccEl.getBoundingClientRect();
      Object.assign(sub.style, {
        top: 'auto', bottom: `${Math.max(0, lr.bottom - cr.top + 4)}px`, minHeight: 0,
        background: 'rgba(0,0,0,0.6)', borderRadius: '6px', padding: '2px 8px'
      });
    } else if (cfg.position === 'cover') {
      Object.assign(sub.style, {
        top: 'auto', bottom: `${100 - R.top - R.height}%`, minHeight: `${R.height}%`,
        background: 'rgba(0,0,0,0.92)', borderRadius: '6px', padding: '2px 8px'
      });
    } else {
      Object.assign(sub.style, {
        top: 'auto', bottom: `${100 - R.top + 1}%`, minHeight: 0,
        background: 'transparent', padding: 0
      });
    }
  }

  function showSub(orig, trans, pending = false) {
    if (!sub) return;
    if (!trans && !pending) { sub.style.display = 'none'; return; }
    // While waiting for the translation, always show the original (so it is never blank)
    const showOrig = orig && st.mode === 'OCR' && (cfg.showOriginal || pending); // the original CC is already shown by the player
    subOrig.textContent = showOrig ? orig : '';
    subOrig.style.display = showOrig ? 'block' : 'none';
    subTrans.textContent = pending ? T('ov.translating') : trans;
    subTrans.style.opacity = pending ? 0.55 : 1;
    subTrans.style.fontStyle = pending ? 'italic' : 'normal';
    renderHistLines(orig);
    sub.style.display = 'flex';
  }

  // Remember every translated line (in order of appearance), to show above the current one
  function remember(seq, orig, trans) {
    if (!trans) return;
    const old = recent.find(r => r.orig === orig);
    if (old) { old.trans = trans; return; }
    recent.push({ seq, orig, trans });
    recent.sort((a, b) => a.seq - b.seq);
    if (recent.length > 20) recent.shift();
  }
  function renderHistLines(currentOrig = subOrig?.dataset.orig) {
    if (!subHist) return;
    if (currentOrig !== undefined) subOrig.dataset.orig = currentOrig;
    const n = Math.max(0, Math.min(3, Number(cfg.historyLines) || 0));
    const prev = n ? recent.filter(r => r.seq <= shownSeq && r.orig !== currentOrig).slice(-n) : [];
    subHist.textContent = '';
    for (const r of prev) {
      const line = document.createElement('div');
      line.textContent = r.trans;
      subHist.appendChild(line);
    }
    subHist.style.display = prev.length ? 'block' : 'none';
  }

  function renderDebug() {
    if (!dbg) return;
    dbg.style.display = cfg.showBox ? 'block' : 'none';
    if (!cfg.showBox) return;
    dbg.textEl.textContent =
      `[${SITE.name} OCR] ${T('dbg.mode')}: ${st.mode}   video: ${st.video}   ${T('dbg.tr')}: ${st.engine || '-'}` +
      `   (${LN(cfg.sourceLang)} → ${LN(cfg.targetLang)})\n` +
      (st.mode === 'OCR' ? `${T('dbg.ink')}: ${(st.ink * 100).toFixed(2)}% (${T('dbg.need')} ≥ ${MIN_INK * 100}%)   OCR: ${st.ocrMs ?? '-'}ms   ${T('dbg.tr')}: ${st.trMs ?? '-'}ms\n` : '') +
      `${T('dbg.state')}: ${st.step}   (${T('dbg.waiting')}: ${inflight}, ${T('dbg.histOnly')}: ${st.dropped})\n` +
      (st.raw ? `${T('dbg.read')}: ${st.raw}${st.conf !== '' ? `  (${T('dbg.conf')} ${st.conf})` : ''}\n` : '') +
      (st.err ? `${T('dbg.error')}: ${st.err}` : '');
    preview.style.display = st.mode === 'OCR' ? 'block' : 'none';
    if (st.mode === 'OCR' && crop.width) {
      preview.width = crop.width; preview.height = crop.height;
      preview.getContext('2d').drawImage(crop, 0, 0);
    }
  }

  // ---------- CC subtitles (the player's HTML text, selectors from SITE) ----------
  function ccElements() {
    if (!SITE.isVideoPage()) return [];
    for (const sel of SITE.cc) {
      const els = [...document.querySelectorAll(sel)]
        .filter(el => el.offsetParent !== null && el.textContent.trim()
          && !(SITE.ccSkip && el.closest(SITE.ccSkip)));
      if (els.length) return els;
    }
    return [];
  }
  function findCCElement() {
    return ccElements()[0] || null;
  }
  function readCC() {
    return ccElements().map(el => el.textContent.trim()).join(' ').replace(/\s+/g, ' ');
  }

  // ---------- Image processing ----------
  // Crop the subtitle area (original colours → sent to PaddleOCR) and build a bright-text mask
  // (black and white, only used to detect whether the subtitle changed).
  function grabAndBinarize(video) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const R = region();
    const sx = Math.round(vw * R.left / 100), sy = Math.round(vh * R.top / 100);
    const sw = Math.max(8, Math.min(vw - sx, Math.round(vw * R.width / 100)));
    const sh = Math.max(8, Math.min(vh - sy, Math.round(vh * R.height / 100)));
    const scale = OUT_W / vw; // keep the text size stable whatever the box width
    crop.width = mask.width = Math.max(8, Math.round(sw * scale));
    crop.height = mask.height = Math.max(8, Math.round(sh * scale));
    cropCtx.imageSmoothingQuality = 'high';
    cropCtx.drawImage(video, sx, sy, sw, sh, 0, 0, crop.width, crop.height);

    const img = cropCtx.getImageData(0, 0, crop.width, crop.height); // throws SecurityError if the canvas is tainted
    const ink = textMask(img, crop.width, crop.height, 4);
    maskCtx.putImageData(img, 0, 0);
    return ink;
  }

  // Turn the image into a mask: black (text) / white (background); returns the share of text pixels.
  function textMask(img, W, H, RAD) {
    const d = img.data, thr = cfg.threshold, mode = cfg.textColor;
    const N = W * H;
    const L = new Uint8Array(N);
    for (let p = 0, i = 0; p < N; p++, i += 4) L[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    // Keep only "subtitle-like" pixels: bright enough / right colour AND a dark outline nearby (≤ RAD px).
    // Large bright areas (white shirts, walls, chalkboards) have no dark outline inside → dropped,
    // so a moving background is not mistaken for a subtitle change.
    const EDGE = 60;
    let ink = 0;
    for (let p = 0, i = 0; p < N; p++, i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2], lum = L[p];
      let on;
      if (mode === 'white') {
        on = lum >= thr && Math.max(r, g, b) - Math.min(r, g, b) < 70;
      } else if (mode === 'yellow') {
        on = r >= thr - 20 && g >= thr - 40 && b < r - 60;
      } else {
        on = lum >= thr;
      }
      if (on) {
        const x = p % W, y = (p - x) / W, lo = lum - EDGE;
        on = (x >= RAD && L[p - RAD] < lo) || (x < W - RAD && L[p + RAD] < lo)
          || (y >= RAD && L[p - RAD * W] < lo) || (y < H - RAD && L[p + RAD * W] < lo);
      }
      if (on) ink++;
      d[i] = d[i + 1] = d[i + 2] = on ? 0 : 255;
      d[i + 3] = 255;
    }
    return ink / N;
  }

  // ---------- CC line change time: a MutationObserver fires as soon as the player changes the text ----------
  let ccObs = null, ccObsTarget = null, ccChangeT = null;
  function watchCC(el) {
    const target = el.closest(SITE.ccWrap) || el.parentElement;
    if (!target || target === ccObsTarget) return;
    ccObs?.disconnect();
    ccObsTarget = target;
    ccObs = new MutationObserver(() => { const v = findVideo(); if (v) ccChangeT = v.currentTime; });
    ccObs.observe(target, { subtree: true, childList: true, characterData: true });
  }
  function ccTime() {
    const t = ccChangeT;
    ccChangeT = null;
    return t != null ? Math.round(t * 1000) / 1000 : currentTime();
  }


  function signature() {
    tinyCtx.drawImage(mask, 0, 0, SIG_W, SIG_H);
    const d = tinyCtx.getImageData(0, 0, SIG_W, SIG_H).data;
    const s = new Uint8Array(SIG_W * SIG_H);
    for (let i = 0; i < s.length; i++) s[i] = d[i * 4];
    return s;
  }

  function diff(a, b) {
    let t = 0;
    for (let i = 0; i < a.length; i++) t += Math.abs(a[i] - b[i]);
    return t / a.length;
  }

  // Show the result of request seq, unless something newer is already shown
  function present(seq, orig, trans, pending = false) {
    if (!pending) remember(seq, orig, trans);
    if (seq < shownSeq) {            // late line: not shown as the main line, but added to the previous lines
      st.dropped++;
      if (sub && sub.style.display !== 'none') renderHistLines();
      return false;
    }
    shownSeq = seq;
    showSub(orig, trans, pending);
    return true;
  }
  // Clear the subtitle now (e.g. it disappeared) and void pending results
  function clearSub() {
    shownSeq = ++reqSeq;
    showSub('', '');
  }
  // Seek / switch video → drop the old state. newVideo: also forget the previous video's CC mode.
  function resetState(newVideo = false) {
    recent = []; samples = []; devT = null; autoPaused = false;
    clearSub();
    lastOcrSig = pendingSig = lastCC = null;
    if (newVideo) { lastCCTime = null; ccChangeT = null; st.raw = ''; st.conf = ''; st.err = ''; }
  }

  async function ask(msg) {
    try {
      const res = await chrome.runtime.sendMessage(msg);
      st.err = res?.error ? `${res.stage === 'tr' ? T('err.tr') : 'OCR'}: ${res.error}` : '';
      if (res?.engine) st.engine = { bing: 'Bing', google: 'Google' }[res.engine] || '-';
      return res || {};
    } catch (e) {
      if (String(e).includes('Extension context invalidated')) {
        dead = true; stop();
        st.err = T('err.reload');
      } else {
        st.err = String(e?.message || e);
      }
      return {};
    }
  }

  // Subtitle start/end time (seconds, rounded to ms). The subtitle changed somewhere between two
  // samples, so step back half a tick to keep the error within ± half a tick (≈ ±150 ms).
  function eventTime(t) {
    if (t == null) return null;
    return Math.round(Math.max(0, t - Math.max(150, cfg.interval) / 2000) * 1000) / 1000;
  }
  function currentTime() {
    const v = findVideo();
    return v ? eventTime(v.currentTime) : null;
  }
  // When the current frame started to look like sig: walk back through the stored samples and take
  // the midpoint between the last sample that still differs and the first one that matches
  // (the subtitle changed somewhere between two samples → error ≈ ± half a tick).
  function runStart(sig) {
    let i = samples.length - 1;
    if (i < 0) return null;
    while (i > 0 && diff(samples[i - 1].sig, sig) < DIFF_T * 1.5) i--;
    const t = i > 0 ? (samples[i - 1].t + samples[i].t) / 2 : samples[i].t;
    return Math.round(t * 1000) / 1000;
  }

  // ---------- Auto-pause when translation falls behind ----------
  function autoPause(video) {
    if (!cfg.autoPause || autoPaused || video.paused || inflight === 0) return;
    ourAction = true; video.pause(); ourAction = false;
    autoPaused = true; autoPauseSince = Date.now();
    st.step = T('step.paused');
  }
  function maybeResume() {
    if (!autoPaused) return;
    const v = findVideo();
    if (!v || !cfg.autoPause) { autoPaused = false; return; }
    if (inflight === 0 || Date.now() - autoPauseSince > AUTO_PAUSE_MAX) {
      autoPaused = false;
      if (v.paused) { ourAction = true; v.play().catch(() => {}).finally(() => { ourAction = false; }); }
    }
  }

  // Tell the history: the subtitle disappeared at time t (end time in the .srt)
  function sendGap(t) {
    if (t != null) ask({ type: 'bocr-hist-gap', t });
  }

  // Popup → click a line in the history → seek the video to that time
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (dead) return;                       // a retired script instance does not answer
    if (msg?.type === 'bocr-status') {      // the popup asks for the tab's status
      reply({
        site: SITE.name, videoPage: SITE.isVideoPage(), enabled: cfg.enabled, showBox: cfg.showBox,
        mode: st.mode, step: st.step, video: st.video, err: st.err,
        overlay: !!layer && document.contains(layer) && layer.style.display !== 'none'
      });
      return;
    }
    if (msg?.type !== 'bocr-seek') return;
    const v = findVideo();
    if (v && typeof msg.t === 'number') v.currentTime = Math.max(0, msg.t + 0.2); // start times are ±0.15 s → +0.2 s always lands on the right line
  });

  // ---------- Main loop ----------
  // Any error in a tick is shown (diagnostic panel + popup status line) instead of being swallowed
  async function tick() {
    try {
      await tickInner();
    } catch (e) {
      st.err = 'JS: ' + (e?.message || e);
      st.step = T('step.err');
      console.error('[BOCR]', e);
    }
  }

  async function tickInner() {
    // Only one script instance runs per page: if the extension was reloaded (this one is dead) or the script
    // was injected again, the old instance stops and removes its overlay, leaving the newest one.
    // The marker lives in the extension's isolated world, never in the page's DOM.
    if (!dead && (!chrome.runtime?.id || globalThis.__bocrInstance !== INSTANCE)) {
      dead = true; stop(); layer?.remove();
      return;
    }
    if (dead || !cfg.enabled) return;
    if (document.hidden) { st.step = T('step.hidden'); return; }   // Chrome considers the tab hidden → do nothing
    const video = findVideo();
    if (!video) {
      // No video (home page, search page…) → hide the translation
      if (layer) layer.style.display = 'none';
      st.video = T('video.none');
      st.step = T('video.none');
      return;
    }
    if (layer) layer.style.display = '';
    if (!warmed) { warmed = true; ask({ type: 'bocr-warmup' }); }
    const key = SITE.pageKey();
    if (key !== pageKey) {              // switched to another video without a page reload
      if (pageKey !== null) { resetState(true); st.step = T('step.newVideo'); }
      pageKey = key;
    }
    st.video = video.videoWidth ? `${video.videoWidth}×${video.videoHeight}` : T('video.loading');
    maybeResume();
    const host = ensureLayer(video);

    // Pick the subtitle source. In auto mode: CC visible → use CC, and stay in CC mode for
    // CC_HOLD more seconds (video time) so a pause between two lines does not switch to OCR.
    const ccEl = findCCElement();
    if (ccEl) { lastCCTime = video.currentTime; watchCC(ccEl); }
    const ccRecent = lastCCTime !== null && Math.abs(video.currentTime - lastCCTime) < CC_HOLD;
    const mode = cfg.source === 'cc' ? 'CC' : cfg.source === 'ocr' ? 'OCR' : ccRecent ? 'CC' : 'OCR';
    if (mode !== st.mode) {             // mode changed → clear the old translation, start over
      clearSub();
      lastCC = lastOcrSig = pendingSig = null;
      st.raw = ''; st.conf = ''; st.err = '';
      st.step = T('step.mode', { mode });
      st.mode = mode;
    }
    placeLayer(video, host);

    try {
      if (st.mode === 'CC') await tickCC();
      else await tickOCR(video);
    } finally {
      renderDebug();
    }
  }

  async function tickCC() {
    const text = readCC();
    if (text === lastCC) return;
    if (text && inflight >= MAX_INFLIGHT) return; // busy → retry next tick (lastCC unchanged)
    lastCC = text;
    if (!text) {
      clearSub();
      sendGap(ccTime());
      st.raw = '';
      st.step = lastCCTime === null
        ? T('step.ccNone', { hint: T(SITE.ccHint) })
        : T('step.ccWait');
      return;
    }
    const video = findVideo();
    if (video) autoPause(video);
    const seq = ++reqSeq;
    inflight++;
    st.step = T('step.ccTr'); st.raw = text; st.conf = '';
    translateFlow(seq, text, ccTime(), () => { inflight--; maybeResume(); });
  }

  // Translate one line. 'fast' mode: show Google's translation at once (~0.2 s), then replace it with Bing's (~1.2 s).
  // onFirst is called once the first translation is in (to decrease inflight / resume the video).
  async function translateFlow(seq, original, t, onFirst) {
    const from = cfg.sourceLang;
    const fast = cfg.translator === 'fast';
    const t1 = performance.now();
    const tr = await ask({ type: 'bocr-translate', text: original, targetLang: cfg.targetLang,
      engine: fast ? 'google' : cfg.translator, t, from });
    st.trMs = Math.round(performance.now() - t1);
    const first = tr.translated || original; // translation failed → still show the original
    if (present(seq, original, first)) st.step = T(tr.translated ? 'step.done' : 'step.trFail');
    onFirst();
    renderDebug();
    if (!fast || !tr.translated || tr.engine === 'none') return; // same language → nothing to translate
    const tr2 = await ask({ type: 'bocr-translate', text: original, targetLang: cfg.targetLang,
      engine: 'bing', t, replace: true, from });
    if (tr2.translated && tr2.translated !== first && seq >= shownSeq) {
      present(seq, original, tr2.translated);
      st.step = T('step.doneBing');
      renderDebug();
    } else if (tr2.translated) {
      remember(seq, original, tr2.translated);
    }
  }

  // Why the background discarded an OCR result (code → text in the interface language)
  function reasonText(code) {
    return code === 'lowConf' ? T('reason.lowConf') : T('reason.noText', { lang: LN(cfg.sourceLang) });
  }

  async function tickOCR(video) {
    if (video.readyState < 2 || !video.videoWidth) { st.step = T('step.waitVideo'); return; }

    try {
      st.ink = grabAndBinarize(video);
    } catch (e) {
      st.step = T('step.noFrame');
      st.err = T('err.canvas');
      showSub('', '⚠ ' + st.err);
      return;
    }
    const sig = signature();
    if (!samples.length || samples[samples.length - 1].t !== video.currentTime) {
      samples.push({ t: video.currentTime, sig });
      if (samples.length > SAMPLE_KEEP) samples.shift();
    }
    if (lastOcrSig && diff(sig, lastOcrSig) < DIFF_T) return;            // unchanged
    if (!pendingSig || diff(sig, pendingSig) >= DIFF_T) {                 // just changed → wait for it to settle
      if (!pendingSig && samples.length > 1) {   // first difference from the previous line: midpoint of the two latest samples
        devT = (samples[samples.length - 2].t + samples[samples.length - 1].t) / 2;
      }
      pendingSig = sig;
      return;
    }
    if (st.ink >= MIN_INK && inflight >= MAX_INFLIGHT) return; // busy → retry next tick
    pendingSig = null;
    lastOcrSig = sig;

    // When this line first appeared: trace back (works with a moving background), but never earlier than
    // when the frame started to differ from the previous line (so two similar lines do not merge).
    let t = runStart(sig) ?? eventTime(video.currentTime);
    if (devT != null && devT > t && devT <= video.currentTime) t = Math.round(devT * 1000) / 1000;
    devT = null;
    if (st.ink >= MIN_INK) autoPause(video);  // new line while the previous one is still translating → pause
    if (st.ink < MIN_INK) {
      clearSub();
      sendGap(t);
      st.step = T('step.noInk');
      st.raw = ''; st.conf = '';
      return;
    }

    const seq = ++reqSeq;
    inflight++;
    st.step = T(st.ocrCount++ ? 'step.ocr' : 'step.ocrFirst');
    // Step 1: OCR → show the original right away (with "translating…")
    const t0 = performance.now();
    ask({ type: 'bocr-ocr', image: crop.toDataURL('image/png'), from: cfg.sourceLang }).then(async (res) => {
      st.ocrMs = Math.round(performance.now() - t0);
      const original = res.original || '';
      if (seq >= shownSeq) {
        st.raw = res.raw ?? '';
        st.conf = res.confidence ?? '';
        st.step = original ? T('step.ocrDone') : res.reason ? reasonText(res.reason) : T(st.err ? 'step.err' : 'step.noInk');
      }
      if (!original) {                       // no text → clear the subtitle (unless something newer is shown)
        inflight--;
        maybeResume();
        present(seq, '', '');
        renderDebug();
        return;
      }
      present(seq, original, '', true);
      renderDebug();

      // Step 2: translate (the background saves it to the history)
      await translateFlow(seq, original, t, () => { inflight--; maybeResume(); });
    });
  }

  function start() {
    stop();
    if (dead) return;
    if (cfg.enabled) {
      timer = setInterval(tick, Math.max(150, cfg.interval));
    }
    else {
      st.step = T('step.disabled');
      showSub('', ''); if (box) box.style.display = 'none'; if (dbg) dbg.style.display = 'none';
    }
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  console.info('[BOCR] content script running on', location.href);
  globalThis.__bocrInstance = INSTANCE;                                    // the newest instance is the one that runs
  document.querySelectorAll('#bocr-layer').forEach((el) => el.remove()); // overlay left over by an old instance
  chrome.storage.sync.get(BOCR_DEFAULTS, (v) => { cfg = { ...BOCR_DEFAULTS, ...v }; st.step = T('step.start'); start(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(changes)) cfg[k] = newValue;
    lastOcrSig = pendingSig = lastCC = null; // settings changed → process again
    if (sub) clearSub();
    start();
  });
})();
