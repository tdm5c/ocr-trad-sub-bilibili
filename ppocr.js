// PaddleOCR (PP-OCRv4, Chinese) running on onnxruntime-web, fully offline.
// Usage: await PPOCR.init(baseUrl); const r = await PPOCR.recognize(canvas);
// Load lib/ort/ort.wasm.min.js first (global `ort`).
var PPOCR = (() => {
  let det, rec, keys, ready = null;

  const DET_MAX_SIDE = 960;
  const DET_THRESH = 0.3, BOX_THRESH = 0.6, UNCLIP = 1.6;
  const REC_H = 48, REC_MAX_W = 1600;

  async function init(base) {
    if (ready) return ready;
    ready = (async () => {
      ort.env.wasm.wasmPaths = base + 'lib/ort/';
      ort.env.wasm.numThreads = 1; // extensions are not crossOriginIsolated → no multithreading
      const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      const [d, r, k] = await Promise.all([
        ort.InferenceSession.create(base + 'lib/ppocr/ch_PP-OCRv4_det_infer.onnx', opt),
        ort.InferenceSession.create(base + 'lib/ppocr/ch_PP-OCRv4_rec_infer.onnx', opt),
        fetch(base + 'lib/ppocr/ppocr_keys_v1.txt').then(x => x.text())
      ]);
      det = d; rec = r;
      keys = k.split(/\r?\n/);
      if (keys[keys.length - 1] === '') keys.pop();
      keys.push(' '); // use_space_char
    })().catch(e => { ready = null; throw e; });
    return ready;
  }

  function canvas(w, h) {
    const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    return [c, c.getContext('2d', { willReadFrequently: true })];
  }

  // ---------- Text detection (DB) ----------
  async function detect(src) {
    const W = src.width, H = src.height;
    let s = Math.min(1, DET_MAX_SIDE / Math.max(W, H));
    const w = Math.max(32, Math.round(W * s / 32) * 32);
    const h = Math.max(32, Math.round(H * s / 32) * 32);
    const [c, g] = canvas(w, h);
    g.drawImage(src, 0, 0, w, h);
    const px = g.getImageData(0, 0, w, h).data;
    const N = w * h, input = new Float32Array(3 * N);
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    for (let p = 0, i = 0; p < N; p++, i += 4) {
      // BGR channel order, as cv2 in PaddleOCR
      input[p] = (px[i + 2] / 255 - mean[0]) / std[0];
      input[N + p] = (px[i + 1] / 255 - mean[1]) / std[1];
      input[2 * N + p] = (px[i] / 255 - mean[2]) / std[2];
    }
    const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
    const prob = out[det.outputNames[0]].data;

    // Connected components on the probability map → rectangles
    const seen = new Uint8Array(N), stack = new Int32Array(N), boxes = [];
    for (let s0 = 0; s0 < N; s0++) {
      if (seen[s0] || prob[s0] <= DET_THRESH) continue;
      let top = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, sum = 0, cnt = 0;
      stack[top++] = s0; seen[s0] = 1;
      while (top) {
        const p = stack[--top], x = p % w, y = (p / w) | 0;
        sum += prob[p]; cnt++;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && !seen[p - 1] && prob[p - 1] > DET_THRESH) { seen[p - 1] = 1; stack[top++] = p - 1; }
        if (x < w - 1 && !seen[p + 1] && prob[p + 1] > DET_THRESH) { seen[p + 1] = 1; stack[top++] = p + 1; }
        if (y > 0 && !seen[p - w] && prob[p - w] > DET_THRESH) { seen[p - w] = 1; stack[top++] = p - w; }
        if (y < h - 1 && !seen[p + w] && prob[p + w] > DET_THRESH) { seen[p + w] = 1; stack[top++] = p + w; }
      }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (Math.min(bw, bh) < 3 || sum / cnt < BOX_THRESH) continue;
      const d = (bw * bh * UNCLIP) / (2 * (bw + bh)); // "unclip", as in DBPostProcess
      const sx = W / w, sy = H / h;
      boxes.push({
        x: Math.max(0, (x0 - d) * sx), y: Math.max(0, (y0 - d) * sy),
        x2: Math.min(W, (x1 + 1 + d) * sx), y2: Math.min(H, (y1 + 1 + d) * sy),
        detScore: sum / cnt
      });
    }
    return boxes;
  }

  // ---------- Text recognition (CRNN/SVTR + CTC) ----------
  async function recognizeBox(src, b) {
    const bw = b.x2 - b.x, bh = b.y2 - b.y;
    const w = Math.min(REC_MAX_W, Math.max(REC_H, Math.ceil(REC_H * bw / bh)));
    const [c, g] = canvas(w, REC_H);
    g.drawImage(src, b.x, b.y, bw, bh, 0, 0, w, REC_H);
    const px = g.getImageData(0, 0, w, REC_H).data;
    const N = w * REC_H, input = new Float32Array(3 * N);
    for (let p = 0, i = 0; p < N; p++, i += 4) {
      input[p] = (px[i + 2] / 255 - 0.5) / 0.5;
      input[N + p] = (px[i + 1] / 255 - 0.5) / 0.5;
      input[2 * N + p] = (px[i] / 255 - 0.5) / 0.5;
    }
    const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, REC_H, w]) });
    const t = out[rec.outputNames[0]];
    const [, T, C] = t.dims, data = t.data;
    let text = '', scoreSum = 0, n = 0, prev = -1;
    for (let i = 0; i < T; i++) {
      let best = 0, bp = -1;
      for (let j = 0; j < C; j++) { const v = data[i * C + j]; if (v > bp) { bp = v; best = j; } }
      if (best !== 0 && best !== prev) { text += keys[best - 1] ?? ''; scoreSum += bp; n++; }
      prev = best;
    }
    return { text: text.trim(), score: n ? scoreSum / n : 0 };
  }

  async function recognize(src, { minScore = 0.6 } = {}) {
    const boxes = await detect(src);
    const lines = [];
    for (const b of boxes) {
      const r = await recognizeBox(src, b);
      if (r.text && r.score >= minScore) lines.push({ ...r, box: b });
    }
    // Sort top → bottom, left → right (same line if centers differ by < half the height)
    lines.sort((a, b) => {
      const ha = a.box.y2 - a.box.y, ca = a.box.y + ha / 2, cb = b.box.y + (b.box.y2 - b.box.y) / 2;
      return Math.abs(ca - cb) < ha / 2 ? a.box.x - b.box.x : ca - cb;
    });
    const text = lines.map(l => l.text).join(' ');
    const confidence = lines.length ? 100 * lines.reduce((s, l) => s + l.score, 0) / lines.length : 0;
    return { text, confidence, lines, boxes: boxes.length };
  }

  return { init, recognize };
})();
