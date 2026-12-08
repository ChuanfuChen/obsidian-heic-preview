# HEIC Preview

![heic-preview-cover](heic-preview-cover.png)

**English** · [简体中文](README.zh-CN.md) · [☕ Sponsor](#sponsor)

Preview `.heic` and `.heif` images in Obsidian as if they were PNGs — click to open, zoom, pan, and embed them in your notes.

Obsidian draws images with Chromium, which ships **no HEVC/HEIF decoder** (patent licensing). Without help, a `.heic` file opens as a blank tab and `![[photo.heic]]` renders as a dead file card. This plugin bundles [libheif](https://github.com/strukturag/libheif) — including the libde265 decoder — compiled to **WebAssembly**, and decodes images right inside Obsidian:

- No network requests, no upload, no telemetry
- No external binary, no dependency on macOS `sips`, ImageMagick or QuickLook
- Everything ships inside the single `main.js`

## Features

| | |
| --- | --- |
| **Open like a native image** | Click a `.heic` / `.heif` / `.hif` file in the file explorer and it opens in a real image view instead of a blank tab. |
| **Zoom & pan** | Wheel or trackpad pinch, anchored at the cursor (0.02×–40×). Drag to pan. Double-click toggles between *fit to window* and *100%*. Keyboard: `+` `-` `0` `1`. |
| **Embeds** | `![[photo.heic]]`, `![[photo.heic\|300]]`, `![[photo.heic\|300x200]]` and `![](photo.heic)` all render as real images. Click an embedded image to open the file. |
| **Convert to PNG** | Command palette and file context menu: converts the current HEIC to a lossless PNG next to the original. |
| **Fast re-open** | In-memory LRU (192 MB) plus an on-disk cache (512 MB by default). Second open is instant, even after restarting Obsidian. |
| **Popout windows** | Works in Obsidian popout windows, not just the main window. |
| **Graceful failure** | A corrupt file shows an inline error and does not break the decoder for the rest of the session. |

## Installation

### From the community directory

Once the plugin is published: **Settings → Community plugins → Browse**, search for **HEIC Preview**.

### Manual

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest).
2. Put them in `<your-vault>/.obsidian/plugins/heic-preview/`.
3. Reload Obsidian and enable the plugin in **Settings → Community plugins**.

> The folder name must match the `id` in `manifest.json`.

### BRAT (beta)

Add `ChuanfuChen/obsidian-heic-preview` as a beta plugin in [BRAT](https://github.com/TfTHacker/obsidian42-brat).

## Usage

**Open a file** — click it in the file explorer, or run *Open in new tab* from the file menu.

**Embed in a note**

```markdown
![[IMG_0042.heic]]
![[IMG_0042.heic|300]]
![[IMG_0042.heic|300x200]]
![](attachments/IMG_0042.heic)
```

**Convert** — right-click a HEIC file → *Convert to PNG*, or use the command palette.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| Output format | Auto | Alpha channel → PNG, otherwise JPEG. |
| JPEG quality | 0.92 | Only applies to JPEG output. |
| Max edge | Unlimited | Downscale before rendering; useful for very large photos. |
| Take over note embeds | On | Turn off to fall back to the plain file-link card. |
| Show info badge | On | Dimensions, file size and output format in the corner. |
| Disk cache | On | Cached decodes survive restarts. |
| Disk cache limit | 512 MB | Oldest entries are pruned first. |

The cache key includes path, mtime, file size, output format, quality and max edge, so **changing any output setting invalidates old entries** instead of serving stale images.

## How it works

```
.heic bytes
  → libheif (WebAssembly, bundled) → RGBA pixels
  → canvas → PNG / JPEG
  → Blob → object URL
  → <img>, indistinguishable from a real PNG to Chromium
```

A few decisions worth knowing:

- **`libheif-js/wasm-bundle` instead of `heic2any`**: `heic2any` decodes in a Web Worker, which is fragile under Obsidian's CSP and bundling; `heic-decode` requires Node's `fs`. The wasm bundle inlines the `.wasm` as base64, so the build output is a single `main.js` — exactly what an Obsidian plugin may ship.
- **Decoding is serialized**: WASM decoding blocks the renderer thread. A queue keeps a note with ten embedded HEICs from freezing the UI, and concurrent requests for the same file share one promise.
- **The view is self-drawn**: Obsidian's built-in image view ties its zoom/pan to its own `<img>` loading path, which HEIC cannot satisfy. This plugin uses a `FileView` plus `transform`, reproducing the native interactions.
- **Two embedding paths**: `![[a.heic]]` is rendered by Obsidian as a file card (the extension is not in its image list), while `![](a.heic)` renders a broken `<img>`. A markdown post-processor plus a `MutationObserver` cover both, including Live Preview.

## Compatibility and limitations

- **Desktop only** — the bundle keeps libheif's Node branch (`require('fs')`), so `isDesktopOnly` is `true`.
- **First decode costs** ~80–150 ms for a 12 MP photo and ~0.4–1 s for a 48 MP one; afterwards it comes from cache.
- **Color** — output is 8-bit sRGB. HDR/10-bit/wide-gamut HEICs are tone-mapped down; fine for reading, not for color-critical work.
- **HEIC sequences** — only the primary image is decoded, not the animation.
- **Extension conflicts** — if another plugin also registers `heic`, whichever loads last wins.

## Development

```bash
npm install
npm run dev        # watch build
npm run build      # typecheck + minified production build
npm run lint       # official eslint-plugin-obsidianmd rule set (0 errors)
```

Integration tests run the **built plugin inside a real Chromium** with a minimal Obsidian API shim (decode → pixel comparison → view rendering → zoom → embed replacement → PNG export → disk cache → corrupt-file recovery):

```bash
npm i -D playwright && npx playwright install chromium
npm test
```

`test/fixtures/real1.heic` is optional; the iPhone-photo case is skipped when it is absent.

<a id="sponsor"></a>

## Sponsor

This plugin is free, MIT-licensed and free of telemetry. Sponsorship is optional and unlocks nothing — it just buys me coffee.

**Alipay / WeChat Pay (China)**

| Alipay 支付宝 | WeChat Pay 微信支付 |
| :---: | :---: |
| <img src="assets/sponsor/alipay.png" width="220" alt="Alipay QR code"> | <img src="assets/sponsor/wechat.png" width="220" alt="WeChat Pay QR code"> |

Scan with the matching app. On a desktop, just point your phone at the screen. Alipay and WeChat Pay only — cards and bank transfers are not supported.

Every amount is appreciated, none is expected. Thanks for using the plugin.

## License

Plugin code is [MIT](LICENSE).

`main.js` bundles **libheif-js**, a WebAssembly build of libheif, licensed under **LGPL-3.0**. Redistribution terms, the bundled version and how to obtain the corresponding source are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
