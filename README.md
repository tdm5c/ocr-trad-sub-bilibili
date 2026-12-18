# OCR Trad Sub (Bilibili)

Chrome extension that translates **Bilibili** video subtitles live, right on top of the video.
Free, no account or API key needed.

## What it does

- **CC subtitles** (the 字幕 button in the player): reads the player's subtitle text and translates it.
- **Burned-in subtitles**: recognises the text on the frame (OCR) locally with PaddleOCR, then translates it.
- Shows the translation over the video, optionally with the original line and a few previous lines.
- Per-tab subtitle history: click a line to jump to that moment in the video; export as `.srt`
  (translation only or bilingual).
- Interface in 7 languages: English, Français, Tiếng Việt, 中文, Español, Português, Русский.
- Source language: auto-detect, 8 main languages (English, French, Vietnamese, Simplified Chinese,
  Traditional Chinese, Spanish, Portuguese, Russian) and other languages the OCR can read (German, Italian,
  Dutch, Polish, Turkish, Indonesian…).
- About 40 target languages; the 8 main ones are listed first.
- Translators: Google (fast), Bing (better), or "Fast + good" (shows Google's translation first, then
  replaces it with Bing's).
- The translation never covers the player's CC subtitles or controls: when CC is showing, the translation
  sits just above the CC line.
- The popup shows the extension's status in the current tab (running or not, CC or OCR, errors if any),
  with a **Restart on this tab** button when the extension is not running.

## Installation

1. Download this repo (**Code → Download ZIP**, then unzip it) or `git clone` it.
2. Open `chrome://extensions` in Chrome (or Edge, Brave… any Chromium browser).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder (the one that contains `manifest.json`).
5. Click the puzzle icon 🧩 in the toolbar and pin 📌 the extension so it is easy to open.
6. Open a Bilibili video. If the tab was already open, press F5.

To update: download the new version over the old folder, then click ↻ on the extension's card in
`chrome://extensions`. Each Chrome profile needs its own install.

## How to use

Click the extension icon to open the settings panel. Pick the interface language with the
EN · FR · VI · 中文 · ES · PT · RU buttons next to the title.

- **Video with CC subtitles:** turn CC on in the player. The extension translates the CC automatically.
- **Video with burned-in subtitles:** turn on **Alignment / diagnostic mode**. A green box and a diagnostic panel
  appear on the video. Move the sliders until the green box holds the whole subtitle line (the small picture in
  the panel is exactly what gets OCR'd), then turn alignment mode off.
- Choose the **Video language** and the language to **Translate to**.
- **Subtitle history** tab: review translated lines, click one to jump to it, download `.srt`.
  The history is lost when the tab is closed.
- **Nothing shows on the video?** Check the status line at the top of the popup. If it says the extension is not
  running in this tab, click **Restart on this tab** (or press F5). If it says "translation is off", tick
  **Enable translation** again.

Tip: turn off danmaku (the scrolling comments) on Bilibili so the OCR does not read them by mistake.

## Limitations

- The bundled OCR model is the Chinese one. It reads Simplified Chinese and English well; Traditional Chinese is
  missing some characters (e.g. 說 聽 錢 從); other Latin-script languages (French, German…) are readable but lose
  some accents and words often run together; it **cannot read** burned-in Vietnamese, Russian, Japanese, Korean,
  Arabic, Thai… CC subtitles work in any language. The popup warns you when the OCR reads your chosen source
  language poorly.
- Machine translation works line by line, without context, so terminology can be wrong.
- Bing is reached through the `bing.com/translator` web page; if Microsoft changes that page, the extension
  falls back to Google.
- Low-quality video (e.g. 480p when not logged in to Bilibili) gives blurrier text and less accurate OCR.

## Privacy

- OCR runs entirely on your computer; video frames are never sent anywhere.
- Only the **subtitle text** is sent to Google Translate or Bing Translator for translation.
- The extension collects and sends no other data. The subtitle history lives only in the browser's temporary
  storage and is deleted when the tab is closed. Settings are stored in Chrome (synced with your Chrome account
  if you have sync turned on).

This extension is not affiliated with Bilibili, Google or Microsoft.

## License

The extension's own code is released under the [MIT License](LICENSE).

Bundled third-party components keep their own licenses: ONNX Runtime Web (MIT) and the PaddleOCR PP-OCRv4
models (Apache-2.0); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
