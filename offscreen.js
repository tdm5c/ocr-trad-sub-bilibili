// Offscreen document: runs PaddleOCR (onnxruntime-web, WASM) fully offline from lib/.

const BASE = chrome.runtime.getURL('');
let queue = Promise.resolve(); // OCR one image at a time

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target !== 'bocr-offscreen' || msg.type !== 'ocr') return;
  queue = queue.then(async () => {
    try {
      await PPOCR.init(BASE);
      const blob = await (await fetch(msg.image)).blob();
      const bmp = await createImageBitmap(blob);
      const r = await PPOCR.recognize(bmp);
      bmp.close();
      reply({ text: r.text, confidence: r.confidence });
    } catch (e) {
      reply({ error: String(e?.message || e) });
    }
  });
  return true;
});

PPOCR.init(BASE).catch((e) => console.error('[BOCR] Could not load PaddleOCR:', e)); // preload the models
