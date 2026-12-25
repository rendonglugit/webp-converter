# Image Asset Optimizer · WebP / PNG-8

Drop in a folder or a ZIP of images, convert to WebP or quantize PNG to indexed PNG-8 — with adjustable quality, true lossless mode, and the original directory structure preserved.

Everything runs locally in your browser. **Images are never uploaded**, and the page makes no network requests at all.

**English** | [简体中文](README.zh-CN.md)

## Live

https://rendonglugit.github.io/webp-converter/

## Why this exists

Android Studio has a handy *Converting Images to WebP* dialog, but it only serves Android projects. Everyone else — designers, front-end devs, content folks — still ends up dragging images one at a time into online converters that ask you to upload your assets to someone else's server.

This is that dialog, rebuilt for the browser. Drop files in, pick a quality, download a ZIP. Nothing to install, nothing to upload.

## Features

| | |
|---|---|
| **Input** | Drag a folder, drag a ZIP, or pick files manually |
| **Output** | Individual `.webp` / `.png` files, or a single ZIP |
| **PNG-8** | 64 / 128 / 256 colors, optional Floyd–Steinberg dithering, alpha palette, quality fallback |
| **Lossy** | Quality 0–100, defaults to 75 |
| **Lossless** | True lossless (libwebp VP8L) — pixel-identical output |
| **Compare** | Split slider, side-by-side, or a pixel-difference map — zoom to 100/200/400% to inspect artifacts |
| **Review mode** | Optional per-image confirmation; unreviewed results block export. Normal comparison also supports keep/accept |
| **Skip rules** | Keep original if WebP ends up larger; skip nine-patch `.9.png`; skip images with alpha |
| **Structure** | ZIP paths are preserved — unzip and drop it straight into your project |
| **Non-images** | `.xml` / `.json` / `.txt` etc. are passed through untouched |
| **Formats** | PNG · JPG · JPEG · BMP · GIF (preserved by default) · AVIF · WebP |

## Usage

1. Drag a folder or ZIP onto the page (or click **Choose folder**)
2. Select WebP or PNG-8 and set the parameters on the left; use **重新处理** (Reprocess) after changes
3. Check the size deltas; click **Compare** (or any row) to inspect before/after
4. Click **Download ZIP**

Inside the ZIP, `assets/icons/a.png` becomes `assets/icons/a.webp`. PNG-8 keeps `assets/icons/a.png` as PNG. Non-PNG inputs are kept unchanged in PNG-8 mode. Output naming resolves collisions without dropping originals.

### Inspecting a conversion

The compare view has three modes and four zoom levels:

- **Split** — drag the divider to wipe between original and WebP
- **Side by side** — both images at once, for judging overall fidelity
- **Difference map** — per-pixel delta as a heatmap, plus average error, peak error and the share of pixels that changed

Zooming to 200% or 400% is the practical way to spot blockiness in gradients and ringing around text. When the image is larger than the viewport, drag to pan.

Keyboard: `←` `→` to step through images, `0` to reset zoom, `Esc` to close.

## Offline use

The whole tool is **one HTML file** with the WebP encoder and PNG-8 quantizer embedded inside.

Save `index.html`, double-click it, and it works — no internet required. Sending it to a colleague means sending one file.

## Browser support

Recent versions of Chrome, Edge, Safari and Firefox.

- If the browser can encode WebP natively, it uses that (faster)
- Otherwise it switches to the bundled libwebp engine automatically
- The badge in the top-right always shows which engine is actually in use

## How it works

- **No runtime downloads** — vendored encoders, no CDN or package installation needed
- **PNG-8 encoding** — image-q 4.0.0 in a disposable Web Worker; an indexed PNG writer produces IHDR color type 3 with PLTE/tRNS and native DEFLATE compression
- **WebP encoding** — Canvas `toBlob('image/webp')` when available; falls back to the embedded libwebp WASM for lossless mode or when native support is missing
- **ZIP reading** — hand-rolled central-directory parser on top of the native `DecompressionStream('deflate-raw')`, handling both UTF-8 and GBK filenames
- **ZIP writing** — hand-rolled STORE-mode writer (WebP is already compressed, so re-compressing would only add cost)
- **Size** — approximately 615 KB, including all encoders

## PNG-8 quality guard

PNG quantization is usually lossy. The default minimum score is 95 (0–100). It measures visible RGB error composited on both black and white, with a separate transparent-region score; the lower score is used. It is a pixel fidelity guard, not SSIM, a libimagequant score, or a guarantee of perceived quality. Preview gradients, text and translucent edges before export. Below-threshold candidates remain available for comparison but cannot be accepted; ZIP export keeps the original bytes. PNG-8 processes PNG images only. GIF, APNG and animated WebP are preserved by default; users must explicitly opt in to flatten animation to a still frame. Converted files do not retain source metadata or color profiles.

PNG-8 allows 4,194,304 pixels and 16,384 pixels per side. Palette sampling is bounded to 32,768 pixels with row-buffered dithering, keeping memory bounded without allocating one object per source pixel. PNG-8 cancellation terminates its worker immediately; WebP cancellation stops after the current image. Unfinished images retain their original bytes.

Changing encoding settings or skip rules marks previous results stale and blocks downloads until reprocessing. Closing review leaves candidates unconfirmed. Use Compare to resume, or keep all pending originals.

## Import and export boundaries

Imports are serialized through validation, insertion and conversion. A failure rejects the whole import instead of silently adding part of a batch. ZIP reading validates central/local headers, decompressed sizes and CRC; encryption, unsupported compression, multi-volume ZIP and ZIP64 fail explicitly. Supported methods are STORE and DEFLATE.

Limits: 128 MiB per ZIP, 64 MiB per decompressed entry, 256 MiB total decompressed/workspace/export bytes, and 10,000 workspace files. Unsafe paths and duplicate input paths reject the batch. Existing target-format paths take priority over converted names; other collisions get numbered suffixes. Update project references yourself when WebP conversion changes extensions.

## Development

Edit `src/`, then run with Node.js 24+ (no dependency install):

```sh
node scripts/build.mjs
node --test tests/*.test.mjs
node scripts/benchmark.mjs 1024
```

The build emits the same standalone page to `index.html` (GitHub Pages compatibility) and `dist/index.html`. `src/template.html` contains the UI, `src/app.js` the shared batch/review workflow, `src/encoders/` the independent encoders, and `src/core/` quality analysis and export planning. `vendor/image-q/` contains pinned MIT source and its license. Runtime requires recent browsers with Web Workers, Canvas, CompressionStream and DecompressionStream for compressed ZIP import. GitHub Actions builds, runs regression tests and checks the committed standalone output on main pushes and pull requests.

The first stage adds PNG-8 to the existing workbench. Automatic format recommendation, simultaneous original/PNG-8/WebP comparison, and platform presets are future work.

## License

- This tool: MIT — see [LICENSE](LICENSE)
- Bundled WebP encoder: libwebp (BSD-3-Clause, Copyright (c) 2010 Google Inc.), built via [@jsquash/webp](https://github.com/jamsinclair/jSquash) (Apache-2.0)

- Bundled PNG quantizer: image-q v4.0.0 (MIT, Igor Bezkrovnyi). Selected to retain permissive distribution; libimagequant was evaluated but is not bundled.

If you redistribute this file, keep the attribution in [NOTICE](NOTICE).
