const $ = (id) => document.getElementById(id);
const KEYS = Object.keys(BOCR_DEFAULTS).filter((k) => $(k));

// ---------- Interface language ----------
let uiLang = BOCR_DEFAULTS.uiLang;
const T = (key, vars) => bocrT(uiLang, key, vars);
function applyI18n() {
  document.documentElement.lang = uiLang;
  for (const b of document.querySelectorAll('#uiLangs button')) b.classList.toggle('on', b.dataset.lang === uiLang);
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = T(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-lang-name]')) el.textContent = bocrLangName(uiLang, el.dataset.langName);
  fillTargets();
  fillSources();
}
// "Translate to": the 8 main languages first, then the others sorted by name (in the interface language)
function fillTargets() {
  fillLangSelect($('targetLang'), BOCR_TARGET_LANGS.slice(BOCR_MAIN_TARGETS), false);
}
// "Video language": Auto-detect, the 8 main languages, then other languages the OCR can read (OCR level ≥ 1)
function fillSources() {
  fillLangSelect($('sourceLang'), BOCR_TARGET_LANGS.slice(BOCR_MAIN_TARGETS).filter((l) => l[3] >= 1), true);
}
function fillLangSelect(sel, others, withAuto) {
  const keep = sel.value;
  const opt = (code) => { const o = document.createElement('option'); o.value = code; o.textContent = bocrLangName(uiLang, code); return o; };
  const main = BOCR_TARGET_LANGS.slice(0, BOCR_MAIN_TARGETS).map(([c]) => opt(c));
  const rest = others.map(([c]) => opt(c)).sort((a, b) => a.textContent.localeCompare(b.textContent, uiLang));
  const sep = () => { const o = document.createElement('option'); o.disabled = true; o.textContent = '──────────'; return o; };
  sel.replaceChildren(...(withAuto ? [opt('auto'), sep()] : []), ...main, sep(), ...rest);
  if (keep) sel.value = keep;
}
// The OCR model (Chinese PaddleOCR) reads many languages poorly or not at all → warn based on the OCR level
function updateWarn(cfg) {
  const lang = BOCR_TARGET_LANGS.find((l) => l[0] === cfg.sourceLang);
  const level = lang ? lang[3] : 2;   // 'auto' → no warning
  const warn = $('ocrWarn');
  warn.style.display = level < 2 && cfg.source !== 'cc' ? 'block' : 'none';
  warn.textContent = T(level === 1 ? 'warn.ocrPartial' : 'warn.ocrNone', { lang: bocrLangName(uiLang, cfg.sourceLang) });
}

function render(cfg) {
  for (const k of KEYS) {
    const el = $(k);
    if (el.type === 'checkbox') el.checked = !!cfg[k];
    else el.value = cfg[k];
    if ($(k + 'V')) $(k + 'V').textContent = cfg[k];
  }
  if (cfg.uiLang && cfg.uiLang !== uiLang) {
    uiLang = cfg.uiLang;
    applyI18n();
    renderHistory();
  }
  updateWarn(cfg);
}

function save(obj) {
  // Keep the box inside the video: left + width ≤ 100%
  const left = 'cropLeft' in obj ? obj.cropLeft : Number($('cropLeft').value);
  const width = 'cropWidth' in obj ? obj.cropWidth : Number($('cropWidth').value);
  if (left + width > 100) {
    if ('cropLeft' in obj) obj.cropWidth = 100 - left; else obj.cropLeft = 100 - width;
  }
  render({ ...readForm(), ...obj });
  chrome.storage.sync.set(obj);
}

function readForm() {
  const v = {};
  for (const k of KEYS) {
    const el = $(k);
    v[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
  }
  return v;
}

$('ver').textContent = 'v' + chrome.runtime.getManifest().version; // shows which version is running
applyI18n();
chrome.storage.sync.get(BOCR_DEFAULTS, render);
// Interface language buttons next to the title
for (const b of document.querySelectorAll('#uiLangs button')) {
  b.addEventListener('click', () => {
    chrome.storage.sync.set({ uiLang: b.dataset.lang });
    render({ ...readForm(), uiLang: b.dataset.lang });
  });
}

for (const k of KEYS) {
  const el = $(k);
  const ev = el.type === 'range' ? 'input' : 'change';
  el.addEventListener(ev, () => save({ [k]: readForm()[k] }));
}

$('center').addEventListener('click', () => {
  const w = Number($('cropWidth').value);
  save({ cropLeft: Math.round((100 - w) / 2) });
});

// ---------- Tab ----------
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => {
  document.querySelectorAll('.tab, .page').forEach((e) => e.classList.remove('on'));
  t.classList.add('on');
  $(t.dataset.p).classList.add('on');
}));

// ---------- Subtitle history ----------
let tabId = null, tabInfo = null, histList = [];

// m:ss.mmm (or h:mm:ss.mmm)
function fmt(t) {
  if (t == null) return '--:--.---';
  const ms = Math.round(t * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60;
  const sec = Math.floor(ms / 1000) % 60, r = ms % 1000;
  const mmss = `${m}:${String(sec).padStart(2, '0')}.${String(r).padStart(3, '0')}`;
  return h ? `${h}:${String(m).padStart(2, '0')}${mmss.slice(mmss.indexOf(':'))}` : mmss;
}
// hh:mm:ss,mmm cho .srt
function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}
// Video key (BV… + part number ?p=) to show/export only the lines of the open video
function videoKey(url) {
  try {
    const u = new URL(url);
    return u.pathname.replace(/^\/[a-z-]+\/video\//i, '/video/').replace(/\/$/, '') + '|' + (u.searchParams.get('p') || '1');
  }
  catch { return url; }
}
const currentList = () => tabInfo ? histList.filter((h) => !h.url || videoKey(h.url) === videoKey(tabInfo.url)) : histList;

// Lines for the .srt, sorted by time; end = when the subtitle disappeared
// or when the next line starts (at most 10 seconds if unknown)
function srtCues() {
  const list = currentList().filter((h) => h.t != null).slice().sort((a, b) => a.t - b.t);
  return list.map((h, i) => {
    const next = list[i + 1];
    let end = h.end ?? (next ? next.t : h.t + 4);
    if (next) end = Math.min(end, next.t);
    end = Math.min(end, h.t + 10);
    if (end <= h.t + 0.2) end = h.t + 0.2;
    return { start: h.t, end, orig: h.orig, trans: h.trans };
  });
}
function buildSrt(bilingual) {
  return srtCues().map((c, i) =>
    `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${bilingual ? c.orig + '\n' : ''}${c.trans}\n`
  ).join('\n');
}
function download(text, bilingual) {
  const title = (tabInfo?.title || 'video')
    .replace(/_哔哩哔哩_bilibili$/, '').replace(/^\(\d+\)\s*/, '')
    .replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'video';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'application/x-subrip;charset=utf-8' }));
  const src = $('sourceLang').value === 'auto' ? 'orig' : $('sourceLang').value;
  a.download = `${title}.${bilingual ? `${src}-${cfgLang()}` : cfgLang()}.srt`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const cfgLang = () => $('targetLang')?.value || 'vi';

function renderHistory() {
  const box = $('hist');
  const list = currentList();
  $('histCount').textContent = list.length ? T('hist.count', { n: list.length }) : '';
  if (!list.length) {
    box.textContent = '';
    const empty = document.createElement('div');
    empty.className = 'empty'; empty.textContent = T('hist.empty');
    box.appendChild(empty);
    return;
  }
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.textContent = '';
  for (const h of list) {
    const div = document.createElement('div');
    div.className = 'h';
    const zh = document.createElement('div'); zh.className = 'zh';
    const tm = document.createElement('span'); tm.className = 'tm';
    tm.textContent = fmt(h.t) + (h.end != null ? ' → ' + fmt(h.end) : '');
    zh.append(tm, h.orig);
    const vi = document.createElement('div'); vi.className = 'vi'; vi.textContent = h.trans;
    div.append(zh, vi);
    div.addEventListener('click', () => tabId != null && chrome.tabs.sendMessage(tabId, { type: 'bocr-seek', t: h.t }).catch(() => {}));
    box.appendChild(div);
  }
  if (atBottom || !box.dataset.init) { box.scrollTop = box.scrollHeight; box.dataset.init = 1; }
}

async function loadHistory() {
  if (tabId == null) return;
  const list = await chrome.runtime.sendMessage({ type: 'bocr-get-history', tabId });
  if (JSON.stringify(list) !== JSON.stringify(histList)) { histList = list || []; renderHistory(); }
}

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  tabId = tab?.id ?? null;
  tabInfo = tab || null;
  loadHistory();
  loadStatus();
  setInterval(() => { loadHistory(); loadStatus(); }, 1000); // live updates while the popup is open
});

// ---------- Extension status in the current tab ----------
const SUPPORTED = /^https:\/\/([^/]+\.)?bilibili\.com\//;
async function loadStatus() {
  const box = $('status'), btn = $('reinject');
  const show = (text, bad = false, canReinject = false) => {
    box.textContent = text; box.classList.toggle('bad', bad);
    btn.style.display = canReinject ? 'block' : 'none';
  };
  if (tabId == null) return show('');
  if (!SUPPORTED.test(tabInfo?.url || '')) return show(T('status.unsupported'));
  let s = null;
  try { s = await chrome.tabs.sendMessage(tabId, { type: 'bocr-status' }); } catch {}
  if (!s) return show(T('status.none'), true, true);           // no script answered
  if (!s.videoPage) return show(`${s.site} · ${T('status.notVideo')}`);
  let text = `${s.site} · ${s.mode} · ${s.step || '…'}`;
  if (s.mode === 'CC') text += ' — ' + T('status.ccHidesBox');
  if (s.err) text += ` · ⚠ ${s.err}`;
  show(text, !!s.err);
}
$('reinject').addEventListener('click', async () => {
  const cs = chrome.runtime.getManifest().content_scripts[0];
  try { await chrome.scripting.executeScript({ target: { tabId }, files: cs.js }); } catch (e) { $('status').textContent = String(e.message || e); }
  setTimeout(loadStatus, 800);
});

function flash(id, text) {
  const el = $(id), old = el.textContent;
  el.textContent = text;
  setTimeout(() => (el.textContent = old), 1500);
}
$('copyHist').addEventListener('click', async () => {
  const text = currentList().map((h) => `[${fmt(h.t)}] ${h.orig}\n${h.trans}`).join('\n\n');
  await navigator.clipboard.writeText(text);
  flash('copyHist', T('btn.copied'));
});
$('srtVi').addEventListener('click', () => { if (currentList().length) download(buildSrt(false), false); });
$('srtBi').addEventListener('click', () => { if (currentList().length) download(buildSrt(true), true); });
$('clearHist').addEventListener('click', async () => {
  if (tabId == null || !confirm(T('confirm.clear'))) return;
  await chrome.runtime.sendMessage({ type: 'bocr-clear-history', tabId });
  histList = []; renderHistory();
});
