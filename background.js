// Service worker: runs OCR (in the offscreen document) and translation (free Google / Bing endpoints).

const OFFSCREEN_URL = 'offscreen.html';
let creating = null;

async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)]
  });
  if (ctx.length) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: ['WORKERS'],
      justification: 'Run PaddleOCR (onnxruntime-web, WASM) to read video subtitles'
    }).finally(() => { creating = null; });
  }
  await creating;
}

// ---------- Cleaning OCR output ----------
const CJK = /[㐀-鿿豈-﫿]/g;

const LATIN = /\p{Script=Latin}/gu;
const LETTER = /\p{L}/gu;

// from = video language: an OCR line must contain enough of that language's characters, otherwise it is noise
function cleanText(text, from = 'zh') {
  const t = (text || '')
    .split('\n').map(s => s.trim()).filter(Boolean).join(' ')
    // drop extra spaces between Chinese characters
    .replace(/(?<=[㐀-鿿＀-￯　-〿])\s+(?=[㐀-鿿＀-￯　-〿])/g, '')
    // drop junk characters
    .replace(/[|_~`^\\<>{}\[\]=+*#@$%&]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const count = (re) => (t.match(re) || []).length;
  if (from === 'zh' || from === 'zh-TW') return count(CJK) >= 2 ? t : '';
  if (from === 'auto') return count(LETTER) >= 2 ? t : '';
  return count(LATIN) >= 3 ? t : '';   // besides Chinese, the OCR model only reads Latin script (en, fr, de…)
}

// ---------- Language codes for each translator ----------
importScripts('defaults.js');   // BOCR_TARGET_LANGS
const GOOGLE_CODE = { auto: 'auto' }, BING_CODE = { auto: 'auto-detect' };
for (const [code, g, b] of BOCR_TARGET_LANGS) { GOOGLE_CODE[code] = g; BING_CODE[code] = b; }
const srcLang = (l) => (l in GOOGLE_CODE ? l : 'auto');
const dstLang = (l) => (l in GOOGLE_CODE && l !== 'auto' ? l : 'vi');

// ---------- Translation ----------
// Two free engines, no key needed. The chosen one runs first; on error the other one is used.
const cache = new Map();
const ENGINES = { bing: translateBing, google: translateGoogle };
const ENGINE_NAME = { bing: 'Bing', google: 'Google' };

// from: source language (a code or 'auto'), tl: target language
async function translate(text, tl, engine = 'bing', from = 'zh') {
  if (from === tl) return { text, engine: 'none' }; // same language → keep the original line
  const order = engine === 'google' ? ['google', 'bing'] : ['bing', 'google'];
  const errors = [];
  for (const e of order) {
    const key = `${e}|${from}|${tl}|${text}`;
    if (cache.has(key)) return { text: cache.get(key), engine: e };
    try {
      const out = (await ENGINES[e](text, tl, from)).trim();
      if (!out) throw new Error('empty result');
      cache.set(key, out);
      if (cache.size > 2000) cache.delete(cache.keys().next().value);
      return { text: out, engine: e };
    } catch (err) {
      errors.push(`${ENGINE_NAME[e]}: ${err.message || err}`);
    }
  }
  throw new Error(errors.join(' | '));
}

// --- Google: gtx endpoint; if blocked (429), the dict-chrome-ex endpoint ---
async function translateGoogle(text, tl, from = 'zh') {
  const q = encodeURIComponent(text), t = GOOGLE_CODE[tl], sl = GOOGLE_CODE[from];
  try {
    const r = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${t}&dt=t&q=${q}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    return (j[0] || []).map(x => x[0]).join('');
  } catch (e) {
    const r = await fetch(`https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=${sl}&tl=${t}&q=${q}`);
    if (!r.ok) throw new Error(`HTTP ${r.status} (gtx: ${e.message})`);
    const j = await r.json();
    // shape ["translation"] or [["translation","source language"]]
    return Array.isArray(j[0]) ? j[0][0] : j[0];
  }
}

// --- Bing (Microsoft Translator) qua trang bing.com/translator ---
let bingSession = null; // { IG, IID, key, token, expires }

async function getBingSession(force = false) {
  if (!force && bingSession && Date.now() < bingSession.expires) return bingSession;
  const r = await fetch('https://www.bing.com/translator', { credentials: 'include' });
  if (!r.ok) throw new Error(`trang translator HTTP ${r.status}`);
  const html = await r.text();
  const IG = html.match(/IG:"([^"]+)"/)?.[1];
  const IID = html.match(/data-iid="([^"]+)"/)?.[1] || 'translator.5028';
  const ab = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)/);
  if (!IG || !ab) throw new Error('could not get a Bing token');
  const ttl = Math.min(Number(ab[3]) || 3600000, 3600000);
  bingSession = { IG, IID, key: ab[1], token: ab[2], expires: Date.now() + ttl - 60000 };
  return bingSession;
}

async function translateBing(text, tl, from = 'zh', retry = true) {
  const s = await getBingSession(!retry);
  const r = await fetch(`https://www.bing.com/ttranslatev3?isVertical=1&IG=${s.IG}&IID=${s.IID}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ fromLang: BING_CODE[from], to: BING_CODE[tl], text, token: s.token, key: s.key })
  });
  const body = await r.text();
  let j = null;
  try { j = JSON.parse(body); } catch {}
  const out = Array.isArray(j) && j[0]?.translations?.[0]?.text;
  if (out) return out;
  if (retry) return translateBing(text, tl, from, false); // token expired → get a new one, retry once
  throw new Error(`HTTP ${r.status} ${body.slice(0, 80)}`);
}

// ---------- Requests from the content script ----------
// OCR one image → cleaned line (not yet translated)
async function handleOcr(msg) {
  await ensureOffscreen();
  const ocr = await chrome.runtime.sendMessage({ target: 'bocr-offscreen', type: 'ocr', image: msg.image });
  if (!ocr || ocr.error) return { error: ocr?.error || 'no response', stage: 'ocr' };

  const raw = (ocr.text || '').replace(/\s+/g, ' ').trim();
  const confidence = Math.round(ocr.confidence || 0);
  const base = { raw, confidence };
  if (confidence < 45) return { ...base, reason: 'lowConf' };   // content.js turns the reason code into text

  const original = cleanText(ocr.text, srcLang(msg.from));
  if (!original) return { ...base, reason: 'noText' };
  return { ...base, original };
}

async function handleText(msg) {
  const text = (msg.text || '').trim();
  if (!text) return {};
  try {
    const tr = await translate(text, dstLang(msg.targetLang), msg.engine, srcLang(msg.from));
    return { original: text, translated: tr.text, engine: tr.engine };
  } catch (e) {
    return { original: text, translated: text, error: String(e?.message || e), stage: 'tr' };
  }
}

// ---------- Subtitle history (per tab, kept in storage.session) ----------
const HIST_MAX = 500;
let histChain = Promise.resolve(); // write one at a time so no line is lost when results arrive together
const histKey = (tabId) => `hist_${tabId}`;

function addHistory(sender, msg, res) {
  const tabId = sender?.tab?.id;
  if (tabId == null || !res?.original || !res?.translated) return;
  histChain = histChain.then(async () => {
    const key = histKey(tabId);
    const list = (await chrome.storage.session.get(key))[key] || [];
    // Better translation of an existing line ("Fast + good" mode: Bing replaces Google)
    if (msg.replace) {
      const old = list.slice(-15).reverse().find((h) => h.orig === res.original);
      if (old) { old.trans = res.translated; await chrome.storage.session.set({ [key]: list }); return; }
    }
    // Same line OCR'd again (e.g. the background behind it changed) → keep the original start time
    if (list.slice(-5).some((h) => h.orig === res.original && (msg.t == null || h.t == null || Math.abs(h.t - msg.t) < 15))) return;
    const item = { t: msg.t ?? null, orig: res.original, trans: res.translated, url: sender.tab.url };
    // Translations run in parallel and may finish out of order → insert by video time
    let i = list.length;
    if (item.t != null) while (i > 0 && list[i - 1].t != null && list[i - 1].t > item.t && list.length - i < 10) i--;
    list.splice(i, 0, item);
    if (list.length > HIST_MAX) list.splice(0, list.length - HIST_MAX);
    await chrome.storage.session.set({ [key]: list });
  }).catch((e) => console.warn('[BOCR] history', e));
}

// Subtitle disappeared at t → set the end time of the latest line that started before t
function addGap(sender, t) {
  const tabId = sender?.tab?.id;
  if (tabId == null || typeof t !== 'number') return;
  histChain = histChain.then(async () => {
    const key = histKey(tabId);
    const list = (await chrome.storage.session.get(key))[key] || [];
    for (let i = list.length - 1; i >= 0 && i >= list.length - 10; i--) {
      const h = list[i];
      if (h.t != null && h.t < t) {
        if (h.end == null || h.end > t) { h.end = t; await chrome.storage.session.set({ [key]: list }); }
        return;
      }
    }
  }).catch((e) => console.warn('[BOCR] gap', e));
}

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(histKey(tabId)));

// Extension reloaded / updated → the old script in open tabs is dead. Inject again so no F5 is needed.
chrome.runtime.onInstalled.addListener(async () => {
  const cs = chrome.runtime.getManifest().content_scripts[0];
  for (const tab of await chrome.tabs.query({ url: cs.matches })) {
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: cs.js }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === 'bocr-get-history') {
    chrome.storage.session.get(histKey(msg.tabId)).then((v) => reply(v[histKey(msg.tabId)] || []));
    return true;
  }
  if (msg?.type === 'bocr-warmup') {   // warm up when a video page opens
    ensureOffscreen().catch(() => {});
    getBingSession().catch(() => {});
    reply({});
    return;
  }
  if (msg?.type === 'bocr-hist-gap') {
    addGap(sender, msg.t);
    reply({});
    return;
  }
  if (msg?.type === 'bocr-clear-history') {
    chrome.storage.session.remove(histKey(msg.tabId)).then(() => reply(true));
    return true;
  }
  const fn = msg?.type === 'bocr-ocr' ? handleOcr
    : msg?.type === 'bocr-translate' ? handleText : null;
  if (!fn) return;
  fn(msg).then((res) => { addHistory(sender, msg, res); reply(res); },
    (e) => reply({ error: String(e?.message || e) }));
  return true;
});
