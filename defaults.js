// Default settings, shared by content.js and popup.js
var BOCR_DEFAULTS = {
  enabled: true,
  uiLang: 'en',       // interface language: 'vi' | 'en' | 'fr' | 'zh' | 'es' | 'pt' | 'ru'
  source: 'auto',     // subtitle source: 'auto' (CC if present, otherwise OCR) | 'cc' | 'ocr'
  cropTop: 80,        // % of video height: subtitle area starts here
  cropHeight: 18,     // % of video height: subtitle area height
  cropLeft: 0,        // % of video width: subtitle area left edge
  cropWidth: 100,     // % of video width: subtitle area width
  textColor: 'none',  // for change detection: 'none' = any bright text | 'white' | 'yellow'
  threshold: 170,     // minimum brightness counted as text (0-255)
  sourceLang: 'auto', // video language: 'auto' (detect) or a code from BOCR_TARGET_LANGS
  targetLang: 'vi',   // translate to: a code from BOCR_TARGET_LANGS
  translator: 'fast', // 'fast' = Google first, then replaced by Bing | 'bing' | 'google' (falls back on error)
  showOriginal: true, // also show the original line (OCR mode)
  historyLines: 1,    // previous lines shown faded above the current one (0-3)
  autoPause: false,   // pause the video when a new line arrives before the previous one is translated
  position: 'cover',  // 'cover' = over the original subtitle, 'above' = above it
  showBox: false,     // alignment / diagnostic mode
  interval: 300       // ms between two frame samples
};

// Languages: [internal code, Google code, Bing code, OCR level].
// OCR level (Chinese PaddleOCR model, ppocr_keys_v1 dictionary): 2 = reads well, 1 = readable but loses accents /
// runs words together (Latin script, Traditional Chinese), 0 = unreadable (its letters are not in the dictionary).
// "Translate to" = every language; "Video language" = the 8 main languages + languages with OCR level ≥ 1.
// Traditional Chinese: the dictionary has ~90% of common characters (missing e.g. 說 聽 錢 從) → level 2, but weaker than Simplified.
// The first BOCR_MAIN_TARGETS languages = the 7 interface languages (same order as the popup buttons) + Traditional
// Chinese right after Simplified; they are listed first.
var BOCR_MAIN_TARGETS = 8;
var BOCR_TARGET_LANGS = [
  ['en', 'en', 'en', 2], ['fr', 'fr', 'fr', 1], ['vi', 'vi', 'vi', 0], ['zh', 'zh-CN', 'zh-Hans', 2], ['zh-TW', 'zh-TW', 'zh-Hant', 2],
  ['es', 'es', 'es', 1], ['pt', 'pt', 'pt', 1], ['ru', 'ru', 'ru', 0],
  ['ja', 'ja', 'ja', 0], ['ko', 'ko', 'ko', 0], ['th', 'th', 'th', 0],
  ['id', 'id', 'id', 1], ['ms', 'ms', 'ms', 1], ['fil', 'tl', 'fil', 1], ['km', 'km', 'km', 0], ['lo', 'lo', 'lo', 0],
  ['my', 'my', 'my', 0], ['hi', 'hi', 'hi', 0], ['bn', 'bn', 'bn', 0], ['ta', 'ta', 'ta', 0], ['ur', 'ur', 'ur', 0],
  ['ar', 'ar', 'ar', 0], ['he', 'iw', 'he', 0], ['fa', 'fa', 'fa', 0], ['tr', 'tr', 'tr', 1],
  ['uk', 'uk', 'uk', 0], ['pl', 'pl', 'pl', 1], ['cs', 'cs', 'cs', 1], ['de', 'de', 'de', 1],
  ['nl', 'nl', 'nl', 1], ['it', 'it', 'it', 1], ['ro', 'ro', 'ro', 1],
  ['hu', 'hu', 'hu', 1], ['el', 'el', 'el', 0], ['sv', 'sv', 'sv', 1], ['da', 'da', 'da', 1], ['no', 'no', 'nb', 1],
  ['fi', 'fi', 'fi', 1], ['sw', 'sw', 'sw', 1]
];
