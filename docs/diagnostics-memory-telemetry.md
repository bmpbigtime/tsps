# Follow-up: deeper diagnostic telemetry (round 2)

This is a second handoff for the diagnostics handler, separate from
`docs/handoff-crash-exposure.md` (round 1, already implemented). Round 1 gave us
geometry/texture/image/cache counters, crumbs, thresholds, digest export and a quota-safe crash key.
The 2026-12-18 16:52 in-game kill (`mxt87grp`) shows what is still missing.

On-device iOS crash logs do **not** populate on this test phone, so we cannot wait for a
`WebContent` jetsam/native report. The diagnostics handler itself must carry enough evidence to
tell whether a kill is JS heap, GPU memory, images/UI/audio/WASM, cache growth, or a native
WebKit crash.

## What the full `mxt87grp` export already showed

- Safari standalone, WebGL, low preset, 30 fps cap; `LOGGED_IN`.
- Last seconds: 28.5–30 fps, 5–7 ms JS, no error/hang/long task/context loss. Killed externally.
- Last heartbeat (+80.49 s): `geoMB 47.09`, `texLoaded 216/248`, `maps 2/2`,
  `cacheMB 81.69`, `imgCount 41`, `imgMB 4.92`, `canvasMB 4.81`, `sceneMB 1.2`.
- Cache climbed 42 MB → 81.7 MB across the 80 s session (on-demand sparse groups; policy
  `cachePrefetch:false`). Geometry jumped 15.9 → 49.4 MB when one map loaded ~3 s before death.
- No heap value on iOS; no byte breakdown for textures, render targets, UI layers, audio, WASM,
  decoded bitmaps.
- `crashes[]` also contains `mxt6dlzx`, which was just backgrounded on the login screen for
  ~6 minutes (`hidden` at +7.9 s, last heartbeat +11.7 s, `silentMs 352141`) and evicted by iOS.
  It is currently counted and displayed as a crash.
- The login auto-run UiScaleDiagnostic dump (`UiScaleDiagnostic.ts:534`) writes a very large
  console block into the event log.

## Goals

1. Track **bytes by subsystem**, not just counts, for everything the renderer/UI allocate.
2. Record **named allocation events with sizes** (especially map geometry, textures, framebuffers,
   image bursts, cache growth) in `crumbs` so the last seconds before death name the culprit.
3. Carry **cache composition/activity** so a rising `cacheMB` is explainable.
4. **Classify background eviction separately from crashes** so the crash list is trustworthy.
5. Stop **console floods** from displacing useful events.
6. Keep all round-1 guarantees: optional fields, v1 compatibility, compact heartbeat, digest
   budget, no per-frame allocations, no behavior change.

## 1. Byte-level resource accounting

Add byte counters and wire them through `RenderSample` → `DiagnosticsSamples.ts` peaks/heartbeat →
`DiagnosticsSummary` → `DiagnosticsReport.tsx`/`format.ts` → digest.

### GPU / renderer bytes

Create a small `GpuMemoryTracker` (new module, e.g. `client/game/diagnostics/GpuMemoryTracker.ts`)
with counters updated only on resource create/delete/resize (never per frame), and expose its
snapshot through `getDiagnosticResourceSnapshot()` (`client/game/OsrsClient.ts:7360`) or a new
renderer probe wired at `GameRenderer.ts:278` (`diagnosticsMonitor.setResourceProbe(...)`).

Suggested categories and fields:

| Sample field | What it counts |
| --- | --- |
| `geoBytes` (existing) | Map-square/actor geometry already tracked in `RenderStats.geometryGpuBytes`; do not double count |
| `gpuTexBytes` / `gpuTexMB` | GPU textures: main world texture array (`TEXTURE_SIZE` 128 × layers, `client/render/render/textures/array.ts`; WebGPU `WorldResources.ts`), water/material textures, actor pose textures, draw-id remap, minimap textures, HD textures if enabled, plus mip chain (~×4/3 when mipmaps present) |
| `gpuFbBytes` / `gpuFbMB` | Renderbuffers and framebuffer attachments: scene color/depth, resolve targets, held-scene buffer, minimap target, shaderFx target/texture, MSAA targets (`client/render/render/init/framebuffers.ts`, `shaderFx.ts`, `webgpu/msaaTargets.ts`, `heldScene.ts`, etc.) |
| `gpuBufBytes` / `gpuBufMB` | Vertex/index/uniform/storage buffers other than map geometry (actors, UI, dynamic buffers) |
| `canvasBytes`/`sceneBytes` (existing) | JS-visible backing-store estimates; keep labeled as estimates, do not add them into a GPU total without commenting overlap |

Implementation notes:
- WebGL: route texture/buffer/renderbuffer/framebuffer creation through a thin accounting wrapper
  around the PicoGL app factory (the app is created in the render init code; `picogl` itself is a
  dependency, do not edit `node_modules`). Also cover `PicoTexture` in
  `client/picogl/PicoTexture.ts` and `createTextureArray` in `client/render/render/textures/array.ts`
  because those are custom/patched. Track deletes/resizes (`webglcontextlost` cleanup should reset
  or mark totals stale).
- WebGPU: mirror the same counters around `device.createTexture/createBuffer/createRenderbuffer`
  (or instrument the few resource modules: `WorldResources.ts`, `WebGPURenderer.ts`,
  `msaaTargets.ts`, `heldScene.ts`, `actors/actorGpu.ts`) and compute bytes from descriptors.
- Never query `gl.getParameter` per frame; only account at allocation time.

### Non-GPU byte proxies (what JS can actually measure on iOS)

Extend `getDiagnosticResourceSnapshot()` (currently only sums sparse dat2 `allocatedBytes`, cache
files, and world-map image bytes) with:

- **Cache breakdown**: `cacheSparseAllocatedBytes`, `cacheFileBytes`, split so a `cacheMB` rise can
  be attributed. Add number of in-flight/queued JS5 range requests and groups fetched since start
  if cheaply available from `Js5RangeClient`/worker pool (`client/game/Caches.ts`, `Js5RangeClient`).
- **Decoded images, not just file bytes**: today `imgBytes` is `worldMap.worldMapImageBytes`.
  Add decoded-pixel estimates (`width × height × 4`) for minimap tiles/URLs
  (`OsrsClient.minimapImageUrls`, `worldMap.worldMapImageTiles`), renderer `__textureCache`
  (`urlImages`/`spriteCanvas` if exposed), and other large `HTMLImageElement`/`ImageBitmap` caches.
  Keep existing `imgBytes`/`imgMB` name if tests rely on it; add `imgDecBytes`.
- **UI / widget layers**: total byte estimate of offscreen canvas/bitmap layers cached by
  `WidgetManager`/widget rendering (search offscreen layer/canvas caches); count + bytes.
- **Audio**: decoded/loaded sound & music buffers (`MusicSystem`, `SoundEffectSystem`,
  `VorbisWasm`); count + bytes if the buffers are retained, otherwise a labelled estimate.
- **WASM**: sum `WebAssembly.Memory.buffer.byteLength` for all live WASM instances (compression,
  vorbis, bzip, etc.) if accessible from their wrappers.
- **JS heap**: keep `readHeapMb()` when `performance.memory` exists (Chromium); iOS stays
  undefined — that is expected, do not fake it.

Suggested new `DiagnosticResourceSnapshot` fields:
`cacheSparseAllocatedBytes`, `cacheFileBytes`, `imgDecBytes`, `uiLayers`, `uiBytes`, `audioBytes`,
`wasmBytes`, `gpuTexBytes`, `gpuFbBytes`, `gpuBufBytes` (or pass GPU counters via RenderStats).

Add thresholds in `DiagnosticsPolicy.ts` (keep first-crossing-only):
`gpuTexMB`, `gpuFbMB`, `gpuBufMB`, `imgDecMB`, `uiMB`, `audioMB`, `wasmMB` (e.g. 64/128/256/512
scaled per metric). Keep heartbeat compact: add only the main few (`geoMB`, `texMB`, `fbMB`,
`imgMB`, `cacheMB`, `wasmMB`), not every counter.

## 2. Named allocation events in crumbs

The 77.3 s +33 MB geometry jump is only visible as an aggregate; if that allocation upload is what
kills the process, its event should be in `crumbs`. Add coalesced events (do not log per small
object/per frame) with sizes and resulting totals, and `store.flush()` after each:

- `geo-alloc` / `geo-free` — per map square load/remove/unload: `mapX`, `mapY`, `bytes`, `geoMB`,
  `loadedMaps`. Instrument where map squares allocate/dispose geometry (`WebGLMapSquare.ts`,
  MapManager in `GameRenderer`, and WebGPU `WebGPUMapSquare.ts`/`WebGPURenderer.ts`). Flush when
  `bytes >= 2 MB` or total jumps by ≥ 4 MB; coalesce smaller ones.
- `tex-upload` / `tex-resize` — main texture array created/resized or bulk layer upload completes
  (layers, new layer count, bytes, `gpuTexMB`).
- `fb-resize` — render target/framebuffer reallocation on canvas/scene size change (old/new w×h,
  bytes, `gpuFbMB`).
- `image-burst` — decoded/minimap/world-map images added (count, decoded bytes) coalesced to at
  most once per second and only when count grows by ≥ 5 or bytes by ≥ 1 MB.
- `cache-growth` — `cacheMB` rose by ≥ 8 MB or ≥ 4 MB/s since last event: include sparse allocated
  vs cache-file components, delta, in-flight JS5 requests, fetched groups count.
- `ui-layer-alloc` / `audio-decode` / `wasm-grow` — when those byte counters grow by ≥ 4 MB.
- Add all new kinds to `CRUMB_KINDS` in `DiagnosticsPolicy.ts` (and compact `d` values fit the
  small crumb caps). They must survive console spam in `crumbs`.

## 3. Cache composition and activity

- The environment shows `cachePrefetch:false`, so `cacheMB` 42→81.7 MB is on-demand group loading
  (maps/models/animations/audio), not the bulk prefetch. Still record `prefetchActive` and
  `prefetchRemainingBytes` for completeness (`Caches.ts` `prefetchIndexRegions`), since
  `?noPrefetch=1` and policies could change.
- Add a `cache-alloc`/`cache-growth` breadcrumb as above and a heartbeat/sample `cacheSparseMB`
  and `cacheFilesMB` split. If `Js5RangeClient` tracks active requests/bytes, expose
  `js5InFlight` and `js5FetchedBytes` in the sample/snapshot.
- Do not change caching behavior in this task.

## 4. Crash vs background eviction

- Heartbeat must know visibility: add `hidden?: boolean` (from `document.hidden`) and
  `visibilityState?: string` to `DiagnosticsHeartbeat`; set them in
  `DiagnosticsStore.heartbeat()` from the capture/visibility hook or `RenderMonitor`'s `hidden()`.
  This is tiny and already written every second.
- Track the last visible timestamp / hidden-since in the session (e.g. `lastVisibleAt`,
  `hiddenSince`, or derive from existing `visibility` events).
- Extend `DiagnosticsRecovery` with classification, e.g.:
  ```ts
  classification?: "foreground-unclean" | "background-eviction" | "unknown";
  hiddenAtLastHeartbeat?: boolean;
  hiddenMs?: number;
  ```
  Rule: if the session was hidden at/before the last heartbeat and/or the kill happened after a
  long hidden period (example `mxt6dlzx`: hidden +7.9 s, last heartbeat +11.7 s, `silentMs`
  352 s), classify as `background-eviction`; otherwise `foreground-unclean`.
- Behavior: background evictions must **not** be presented as "Crash data retained" and must not
  be selected as the default `lastCrash`/digest "crash". Either keep them in `crashes[]` with the
  classification and skip them in crash UI/digest selection, or store them outside the crash ring
  (keep in `previous`/a separate retained list). The UI should show a neutral "Session ended while
  backgrounded" note if inspected. Add a test reproducing the hidden → heartbeat → long silence →
  reload flow.
- `DiagnosticsReport.tsx` / `format.ts`: show the classification in the summary/recovery line.

## 5. Console-flood protection

Two fixes:

- **Stop the unconditional login dump** in `client/ui/UiScaleDiagnostic.ts` `waitForLogin()`
  (around lines 534–560): do not run `dump()/testScales()/large()` automatically on every login;
  only install `__uiDiag` (and its one-line installed message) and require an explicit call, or
  gate the auto-dump behind an explicit URL flag such as `?uidiag=1`. The huge output currently
  burns the event budget.
- **Bound console capture** in `DiagnosticsCapture.ts`'s console wrapper: truncate each console
  message for the event log (e.g. 400–500 chars with a marker), collapse consecutive identical
  messages or rate-limit to a per-second budget, and when suppressed emit one
  `console-suppressed` summary (`count`, sample first line). Preserve all `warn`/`error` and
  user-relevant logs; rate-limit mostly `log`/`info`/`debug`. Keep errors flushing immediately.
  Crumbs already exist for important events; this protects the full event ring and snapshot size.

## Tests

Extend `client/tests/mobile-diagnostics.test.ts` and
`client/tests/mobile-diagnostics-crash-exposure.test.ts` (and add tests for any new tracker):
- Samples/heartbeat/summary carry new byte fields when the probe/tracker reports them; peaks and
  thresholds fire once per metric/threshold.
- Viewer/tracker accounting adds and subtracts on create/delete/resize for textures, buffers,
  renderbuffers/framebuffers (unit-test the tracker, not real WebGL).
- Allocation events (`geo-alloc`, `cache-growth`, etc.) appear in `crumbs`, include sizes, are
  flushed, and survive heavy console spam.
- Console capture rate-limits/truncates floods and still keeps warnings/errors.
- A hidden session with long silence is classified `background-eviction`, is not returned as the
  default crash, and does not show "Crash data retained"; a foreground unclean session remains a
  crash as before. Quota-limited storage keeps the crash digest.
- Digest size stays within its caps (`MAX_DIGEST_CHARS` 60 KB pretty, stored digest ≤ 28 KB).

Commands: `cd client && yarn test mobile-diagnostics` and `cd client && yarn typecheck`.

## Manual verification

On iPhone Safari PWA `?diagnostics` / `?renderer=webgl`:
1. Log in, play/move to trigger several map square loads; confirm digest shows non-zero
   `gpuTexMB`, `gpuFbMB`, `gpuBufMB`, decoded image MB, cache sparse/file split, and crumbs contain
   `geo-alloc`/`cache-growth` events with sizes.
2. Lock the screen / switch away on the login screen for a couple of minutes, return/reopen;
   confirm it is classified as background eviction, not a crash.
3. Confirm login no longer writes the giant UiScaleDiagnostic dump to the event log, and a
   console-heavy action does not evict recent crumbs/milestones.
4. Confirm compact digest still copies/pastes well under the chat size limit.

## Constraints / out of scope

- No gameplay, rendering, cache or prefetch behavior changes; counters only.
- No server uploads; everything stays in `localStorage`.
- Do not add unverified guesses as if they were measurements; label estimates (e.g. decoded image
  pixels, UI layer bytes) clearly in field names/docs.
- Keep `v: 1` compatibility, optional fields and existing `RenderSample` names used by tests/UI.
- Update `docs/mobile-debugging.md` with the new fields, classifications and recovery rules.
- Out of scope: fixing the crash itself. Do not edit `node_modules` or generated content.
