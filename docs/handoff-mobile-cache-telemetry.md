# Missing Mobile Diagnostics Implementations

## 1. Minimap image byte accounting

**Problem:** `imgCount` counts cached minimap image URLs, but `imgBytes`/`imgDecBytes` only include world-map tiles and renderer texture-cache images. Minimap PNG blobs contribute no bytes.

**Changes:**

- `client/game/worker/MinimapData.ts`
  - Add `minimapDecodedBytes?: number[]` to `MinimapData`.
  - Add helper:
    ```ts
    export function minimapDecodedByteLength(
        sceneSizeX: number,
        sceneSizeY: number,
        borderSize: number,
    ): number {
        const width = Math.max(0, (sceneSizeX - borderSize * 2) * 4);
        const height = Math.max(0, (sceneSizeY - borderSize * 2) * 4);
        return width * height * 4;
    }
    ```

- `client/render/loader/SdMapData.ts`
  - Add `minimapDecodedBytes?: number[]` to `SdMapData`.

- `client/render/loader/SdMapDataLoader.ts`
  - Populate `minimapDecodedBytes` in both minimap-producing paths (`minimapOnly` and full `SdMapData`).
  - Use `minimapDecodedByteLength(scene.sizeX, scene.sizeY, usedBorderSize)` when `OffscreenCanvas` is available; use `4` per level for the 1x1 transparent PNG fallback.
  - Include `minimapDecodedBytes` in returned `MinimapData` and `SdMapData`.

- `client/game/GameRenderer.ts` (`requestMinimapImage`), `client/render/render/minimap.ts` (`registerMinimapData`), and `client/render/webgpu/ui/WebGPUUi.ts` (`registerMinimapData`)
  - Pass `blob.size` and `data/mapData.minimapDecodedBytes?.[level]` as additional args to `OsrsClient.setMinimapImageUrl`.

- `client/game/OsrsClient.ts`
  - Add:
    ```ts
    private minimapImageBytes: Map<number, number> = new Map();
    private minimapImageDecodedBytes: Map<number, number> = new Map();
    ```
  - Extend signature:
    ```ts
    setMinimapImageUrl(
        mapX: number,
        mapY: number,
        url: string | undefined,
        level: number = 0,
        encodedBytes?: number,
        decodedBytes?: number,
    ): void
    ```
  - Store finite positive byte values; delete per-map entries when replacing, pruning, or clearing.
  - In `getDiagnosticResourceSnapshot()`:
    - Add summed `minimapImageBytes` to `imgBytes` alongside world-map bytes.
    - Add summed `minimapImageDecodedBytes` to `imgDecBytes` alongside world-map and texture-cache decoded bytes.
    - Keep existing `imgCount` accounting.

- Tests:
  - Update `client/tests/minimap-floors.test.ts` expected floor keys to include `minimapDecodedBytes`.
  - Add a test verifying encoded/decoded bytes reach `getDiagnosticResourceSnapshot()`, replacement removes old bytes, multiple floors sum, and clearing removes them.

## 2. Sub-second JS5 Range batch / peak accounting

**Problem:** Once-per-second samples miss short, large JS5 fetches, their duration, and concurrent request peaks.

**Changes:**

- `client/rs/cache/js5/Js5RangeClient.ts`
  - Export:
    ```ts
    export type RangeBatchReport = {
        byteOffset: number;
        bytes: number;
        groups: number;
        elapsedMs: number;
        active: number;
        pending: number;
        downloadedBytes: number;
        fetchedGroups: number;
    };
    ```
  - Add `batchListeners` set and:
    ```ts
    onBatch(listener: (report: RangeBatchReport) => void): () => void
    ```
  - In `fetchBatch`, after finishing batch groups, notify listeners with:
    - `byteOffset: batch.start`
    - `bytes: bytes.byteLength`
    - `groups: batch.groups.length`
    - `elapsedMs: Math.round(performance.now() - startedAt)`
    - `active: this.activeFetches`
    - `pending: this.pending.size`
    - `downloadedBytes: this.downloadedBytes`
    - `fetchedGroups: this.fetchedGroups`
  - Guard listener calls with try/catch; keep existing profile logging.

- `client/game/OsrsClient.ts` (`initCache`, when wiring `Js5RangeClient`)
  - Import `isHandheldDevice` from `DeviceUtil`.
  - Only on handhelds, subscribe `js5.onBatch`:
    - `notable` when any of:
      - `batch.bytes >= 512 * 1024`
      - `batch.elapsedMs >= 250`
      - `batch.active >= 2`
      - `batch.pending >= 4`
    - Message:
      ```ts
      `JS5 batch ${Math.max(1, Math.round(batch.bytes / 1024))}KB in ${batch.elapsedMs}ms` +
      ` (${batch.groups} groups, active ${batch.active}, pending ${batch.pending})`
      ```
    - Data: `bytes`, `mb` (2-decimal MB), `groups`, `elapsedMs`, `active`, `pending`, `downloadedMB` (2-decimal), `fetchedGroups`.
    - `diagMark(notable ? "js5-peak" : "js5-batch", message, data, "info")`.
    - If notable, call `diagFlush()`.

- `client/game/diagnostics/DiagnosticsPolicy.ts`
  - Add `"js5-peak"` to `CRUMB_KINDS`; keep `"js5-batch"` out of crumbs so routine batches stay in the event ring only.

- Tests:
  - Update `client/tests/js5-range-batching.test.ts` to assert `onBatch` reports one completed batch with `bytes: 512 * 520`, `groups: 1`, `pending: 1`, `downloadedBytes: 512 * 520`, and `elapsedMs >= 0`.
  - Add a test that `js5-peak` enters `crumbs` while `js5-batch` does not.
