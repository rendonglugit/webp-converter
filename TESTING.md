# Validation

Use Node.js 24+, with no dependency installation:

```sh
node scripts/build.mjs
node --test tests/*.test.mjs
node scripts/benchmark.mjs 1024
node scripts/benchmark.mjs 2048
```

The regression suite covers PNG bit depth, indexed color type, chunk CRCs,
DEFLATE payloads, palettes, partial and full transparency, dithering, periodic
palette sampling, quality analysis, source path priority, and collision suffixes.
It also exercises the bundled app's import queue, all-or-nothing import failures,
duplicate paths, review closure, ordinary keep/accept controls, stale settings,
reprocessing, oversized image rejection, worker cleanup and cancellation.
ZIP tests include STORE/DEFLATE, data descriptors, UTF-8 paths, corrupt CRCs,
truncated directories, unsupported/encrypted/ZIP64/multi-volume archives,
unsafe paths, size limits and aborts.

The workflow tests execute the generated application in a VM with simulated
DOM, decoder and worker boundaries. They complement browser checks rather than
claiming cross-browser coverage.

Browser checks performed against the standalone page served on localhost:

- Imported a DEFLATE ZIP containing PNG assets, an APNG and a text file.
- Confirmed review closure left two images pending and ZIP download disabled.
- Accepted one image, kept the other, and confirmed normal comparison exposed
  both keep and accept controls.
- Downloaded the ZIP and independently checked all four paths. The kept PNG,
  APNG and text file matched original bytes; the accepted PNG used bit depth 8
  and indexed color type 3.
- Changed output format and verified stale results could not be downloaded.
- Reprocessed with the bundled lossless WebP encoder and retained the APNG.
- Imported BZIP2 ZIP input and observed an explicit whole-import failure.
- Cancelled an active 2048 × 2048 PNG conversion and observed immediate return
  to an unlocked workspace with the original image retained and export available.
- No browser console errors were recorded in these flows.

## Memory benchmark

The seeded, opaque, high-color input in `scripts/benchmark.mjs` is intentionally
hard to quantize. Results below are local Node.js process measurements, not browser
heap measurements or promises for other machines. The default quality guard can
retain the original for this input.

| Input | Earlier implementation | Current implementation |
| --- | --- | --- |
| 1024 × 1024 | 7.7 s; 601 MiB peak RSS | 1.6 s; 142 MiB peak RSS |
| 2048 × 2048 | Not measured | 5.7 s; 212 MiB peak RSS |

The current PNG-8 limit is 4,194,304 pixels and 16,384 per side. Palette building
uses at most 32,768 sampled pixels and a bounded histogram, followed by typed
row-buffer mapping. PNG workers have a 60-second timeout and terminate on cancel.

Direct `file://` navigation is blocked by the automated test browser. The generated
single-file scripts and embedded worker are validated by the regression suite;
manual offline opening and other browser engines remain separate compatibility
checks. Metadata/color-profile preservation and animated output encoding are
outside the current conversion feature.
