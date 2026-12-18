# Handoff: mobile crash exposure in diagnostics

**Goal:** when the game hard-crashes on iPhone again, the next `?diagnostics` export must
show *what was happening and how big things were* at the moment of death — not just a final
heartbeat. This task adds instrumentation and crash-export usability. It does **not** try to
fix the crash itself.

The diagnostics recorder is documented in `docs/mobile-debugging.md`; keep that doc in sync.

## What happened (evidence from the 2026-12-18 iPhone captures)

Two sessions ended in an unclean shutdown (`ended: false`, no `pagehide`, moved to `crashes[]`
by `adoptPriorSessions`). Both were **iOS WebKit + WebGL**, and both died right after login
while the world was loading:

| | Crash A — FxiOS/WebGL | Crash B — Safari standalone/WebGL |
|---|---|---|
| Session | `mxt6td6r` | `mxt72dft` |
| Login accepted | +19.10 s | +19.76 s |
| Last heartbeat | +19.77 s, `LOADING_GAME`, 57 fps | +30.95 s, `LOGGED_IN`, 30 fps |
| New session started | +1.66 s after last heartbeat | +1.68 s after last heartbeat |
| Errors / context lost / hangs / long tasks | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| Canvas backing store | 2424×1170 @ dpr 3 (~2.84 Mpx) | 2424×1170 @ dpr 3 (~2.84 Mpx) |

No `uncaught-error`, `unhandled-rejection`, `webglcontextlost`, `context-creation-error` or
`hang` was recorded, and the last heartbeat was healthy. This looks like an iOS WebKit
process kill (jetsam/OOM or native WebKit/ANGLE crash) during world load, not a JS exception.
Why we cannot confirm it today:

1. **No memory visibility on iOS.** `RenderSample.heap` comes from `performance.memory`
   (`RenderMonitor.readHeapMb`), which Safari/WebKit does not expose, so `heap`/`heapMB` are
   always absent in iPhone captures. The recorder is blind to the most likely cause.
2. **Useful resource stats exist in `RenderStats` but are never sampled.** `geometryGpuBytes`,
   `texturesLoaded`, `texturesTotal` are populated by the renderers but dropped by
   `RenderMonitor.emitSample`.
3. **Console spam can push load milestones out of the 1,500-event ring**, and the most
   crash-relevant moment (last events before death) is not guaranteed to be persisted if the
   page dies between flushes.
4. **The export is too large to copy on a phone.** `exportJson()` includes the current
   session (up to 400 KB), `previous`, and up to 5 crash snapshots (250 KB each). What reached
   chat was truncated before `recovery` and `crashes[]`, so the crash entries were missing.
5. **Quota pressure can erase crash evidence.** `writeStoredCrashes` deletes the whole
   `crashes` key if writing the ring fails, so a tight `localStorage` quota can lose all crash
   records instead of degrading to a smaller snapshot.

## Success criteria

After this work, a crash + reload + `?diagnostics` on an iPhone should give:

- One-tap **compact crash digest** (< ~64 KB pretty-printed) containing the crashed session's
  summary, `recovery`, environment, phases, last stages/crumbs, last events and last samples —
  small enough to paste into chat without truncation.
- Per-second samples that include **memory/resource proxies that work on WebKit**: geometry
  bytes, texture count loaded/total, canvas/scene backing bytes, loaded/visible maps, cache
  bytes, image/minimap image count, JS heap only when the browser exposes it.
- The **last action/stage before death** (login → widgets → map loading → first scene → …) in a
  small ring that console spam cannot evict, persisted every heartbeat/milestone.
- High-water marks and threshold warnings (`geometry`, `canvas`, `textures`, `heap`) in the
  summary so the crash snapshot says how large things got before the process vanished.
- A small crash digest that survives quota pressure.
- No steady-state cost: no per-frame object allocations, existing 1 s sampling cadence kept;
  all new fields optional so existing stored sessions still parse.

## Implementation plan

Files are under `client/`. Read `docs/mobile-debugging.md` first.

### 1. Wire existing resource stats into samples, heartbeat and summary

- `client/game/render/RenderStats.ts` already has `geometryGpuBytes`, `texturesLoaded`,
  `texturesTotal`, `width/height`, `sceneWidth/sceneHeight`, `visibleMaps`, `loadedMaps`,
  `trianglesSubmitted`, `drawBatches`. WebGL fills them in `client/render/render/settings.ts`
  (~lines 270–306); WebGPU fills geometry in `WebGPURenderer.ts` (~1154) and texture counts
  in its settings equivalent — verify it does; fill gaps if a renderer leaves any at 0.
- Extend `RenderSample` in `client/game/diagnostics/DiagnosticsTypes.ts` with optional fields,
  e.g.:
  - `geoBytes?: number` (from `stats.geometryGpuBytes`)
  - `texLoaded?: number`, `texTotal?: number` (from `stats.texturesLoaded/Total`)
  - `canvasBytes?: number` (`stats.width * stats.height * 4`, or actual backing store × 4)
  - `sceneBytes?: number` (`stats.sceneWidth * stats.sceneHeight * 4`)
  - `cacheMb?: number`, `imgCount?: number` (see step 2)
- Include these in `RenderMonitor.emitSample()` (`client/game/diagnostics/RenderMonitor.ts`)
  and show them in `DiagnosticsReport.tsx` (`RenderSamples` table and `format.ts`
  `summaryLines`).
- Extend `DiagnosticsHeartbeat` with the latest values (e.g. `geoMB`, `texLoaded`,
  `canvasMB`, `maps`, `loadedMaps`) and `DiagnosticsSummary` with peaks (e.g. `maxGeoMB`,
  `maxTexLoaded`, `maxCanvasMB`, `maxMaps`, `maxLoadedMaps`). Update `applySummary`/
  `noteRenderSample`/`heartbeat` in `DiagnosticsStore.ts`. Keep heartbeat JSON tiny.
- Verify `noteRenderSample` sets `summary.maxFrameMs`; keep existing behavior.

### 2. Add a cheap resource probe that works without `performance.memory`

Find the authoritative counters already present (do not duplicate big structures):

- **Cache bytes:** loaded cache / sparse store (see `Caches.ts`, `SparseMemoryStore`,
  `OsrsClient.loadedCache`). Track total bytes downloaded/held in memory. If not exposed, add a
  getter rather than scanning arrays each second.
- **Image/minimap bytes or count:** `OsrsClient.minimapImageUrls` / image caches (search
  `minimapImageUrls`, `minimapImageAccess`). Count is enough; bytes if available.
- **Texture memory estimate (optional):** `loadedTextureIds` / texture dimensions if easy;
  otherwise `texturesLoaded/Total` is enough.
- **JS heap:** keep `readHeapMb()` when `performance.memory` exists; add
  `jsHeapLimitMB` to environment when present. Do not rely on it on iOS.
- Add `collectEnvironment()` (`DiagnosticsCapture.ts`) fields where available:
  `navigator.deviceMemory`, `performance.memory.jsHeapSizeLimit`, WebGL context attributes
  (`gl.getContextAttributes()`: antialias/alpha/depth/stencil/preserveDrawingBuffer) and a few
  meaningful limits/extensions, recorded once at `webgl-init`/`gpu-info`. Verify the WebGPU
  `device.lost` and uncaptured-error hooks exist; add if missing.

### 3. Crash breadcrumbs and world-load milestones

- Add a small `crumbs?: DiagEvent[]` ring (e.g. 40–60 entries) to `DiagnosticsSessionData`,
  persisted inside each session snapshot. `DiagnosticsStore.mark` appends to it for important
  kinds only, so console/`Loc add` spam cannot push them out: phases, `game-state`, login,
  renderer init/switch, scene-ready, resize, memory thresholds, warnings/errors, recovery.
  Keep each crumb small (t, k, m, trimmed `d`).
- Add explicit milestones around entering the world in `OsrsClient.ts` / login flow where
  missing (there is `scene-ready` at ~6417 and `game-state` changes at ~6370; check what is
  missing): login response received, widgets opened, first map square loaded, loaded-map
  count milestones (1/5/10/25/50), first rendered frame after login, renderer/actor counts.
  Call `diagFlush()` on each milestone (or immediately after `diagMark`) so the snapshot on
  disk is current at the risky moment.
- In `RenderMonitor`/`DiagnosticsStore`, when `loadedMaps` or `visibleMaps` changes since the
  last sample, record a compact sample or milestone event (at most once per second) with the
  new counts and byte fields.

### 4. Memory threshold alarms and high-water marks

- Track new-session highs in `DiagnosticsStore`. When a metric first crosses a threshold,
  emit one `"memory-threshold"` warn event (with metric, value, threshold) and flush. Keep a
  set of fired thresholds so the log does not spam. Suggested thresholds (tune to what looks
  normal on desktop): geometry 64/128/256/512 MB; canvas 16/64/128 MB; `texLoaded`
  250/500/1000/2000; JS heap 128/256/512 MB where available; cache MB 64/128/256.
- Show peaks and thresholds in the crash/summary UI (`summaryLines`).

### 5. Make crash evidence survive and be copyable

- **Compact crash digest:** add something like
  `exportDigest(sessionId?: string)` / `__osrsDiagnostics.crashDigestJson()` returning only
  the chosen crash (or current/previous): `id`, `env`, `recovery`, `summary`, `phases`,
  `crumbs`, last ~60 events, last ~15 samples. Pretty-print and measure; target < 64 KB.
  Add a **"Copy crash digest"** button in `DiagnosticsReport.tsx` (and keep full Copy JSON /
  Download JSON). Consider word/array counts; do not include full event history in the digest.
- **Dedicated small crash key:** always persist a tiny digest (< ~32 KB) in its own
  `localStorage` key (e.g. `osrs.mobilediag.v1.lastDigest`) on every heartbeat/milestone, so
  quota failure of `active`/`crashes` cannot lose the last crash evidence. When adopting an
  unclean session, prefer/merge that digest if the full active snapshot is missing or was
  trimmed. Add the new key to `DIAG_KEYS` and `clearSavedSessions`.
- **Quota degradation:** change `writeStoredCrashes`/`serializeCrashesForStorage` so a failed
  write retries with a trimmed compact snapshot instead of removing `crashes`/`lastCrash`.
  Make sure tests cover a storage that throws `QuotaExceededError` above a size limit.
- Keep existing `v: 1` shape backward compatible: new fields optional, old stored sessions
  still accepted by `isSessionData` and rendered.

### 6. UI

`client/components/DiagnosticsDebugOverlay/DiagnosticsReport.tsx` and `format.ts`:

- Show new memory fields in the sample table and a compact "Memory peaks" block in the summary.
- For a crashed session, put a **"Last actions before crash"** section (`crumbs`, newest last)
  near the top, above the full event log.
- Add **Copy crash digest** action; report the digest size or truncation-free copy in the
  status line.
- Keep the layout phone-friendly (scrollable tables, no new per-frame work).

## Tests and verification

- Extend `client/tests/mobile-diagnostics.test.ts` (Node + tsx):
  - `RenderMonitor` sample carries `geoBytes`, `texLoaded`, `texTotal`, `canvasBytes`,
    `sceneBytes` from a populated `RenderStats`; summary peaks update; heartbeat mirrors them.
  - `crumbs` survive heavy console event spam (e.g. > `maxEvents` console marks) and are
    trimmed to the cap; important marks append.
  - threshold alarms fire once per threshold, not every sample.
  - compact digest excludes old events and stays bounded; includes `recovery`, crumbs and
    last samples.
  - quota-limited storage keeps a usable crash digest / crash snapshot instead of deleting
    `crashes`.
  - existing tests still pass (`unclean page becomes crash`, ring/persistence budget, etc.).
- Commands:
  - `cd client && yarn test mobile-diagnostics`
  - `cd client && yarn typecheck`
- Manual check (when a dev server/phone is available):
  1. Open `/?diagnostics`, log in, let the world render, then force-kill the app/close the tab
     from the app switcher (or navigate away in a way that skips `pagehide`) so a session is
     left `ended: false`.
  2. Reopen `/?diagnostics`; confirm **Last crash** shows recovery, crumbs, memory columns and
     peaks, and **Copy crash digest** produces a pasteable JSON well under 64 KB.
  3. Confirm no gameplay/FPS regression from the new instrumentation (sampling only 1/s).

## Constraints

- Diagnostics is always-on and hidden (`DiagnosticsPlugin`); do not add user-facing prompts,
  server uploads, or network telemetry. Everything stays in `localStorage`.
- Do not change gameplay or renderer behavior; this is observability only. If a renderer is
  not populating a stat, fix the stat reporting, not rendering.
- Keep mobile writes cheap: heartbeat is every 1 s; avoid serializing large strings more than
  today, avoid per-frame allocations, cap message/crumb sizes.
- Do not break existing exports/consumers of `DiagnosticsExport`: add fields/helpers
  additively. Update `docs/mobile-debugging.md` ("What is recorded", "Handoff format") with the
  new fields, crumbs, digest and `__osrsDiagnostics` helpers.

## Out of scope / notes for the implementer

- Do not chase or fix the underlying crash in this task; the goal is making the next one
  explainable. (Hypotheses to keep in mind: iOS jetsam/OOM while loading maps at 2424×1170
  dpr-3 canvas, or a native WebKit/ANGLE crash. A crash log from iOS Analytics Data would
  confirm; the new metrics should show which counters spike in the last samples.)
- Existing unrelated warnings seen in captures: `Invalid map count 17036`, missing mobile
  sub-interfaces `161:76` / `161:3` — leave them alone.
