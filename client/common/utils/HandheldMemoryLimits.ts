import { isHandheldDevice } from "./DeviceUtil";

/**
 * Handheld-only caps for long-lived audio, UI and sparse-cache memory. iOS WebKit kills a
 * standalone PWA after a few minutes of play when these caches keep growing. Desktop keeps
 * its existing budgets; tests pass `handheld` explicitly.
 */

export const DESKTOP_ITEM_ICON_TEXTURE_LIMIT = 2048;
export const HANDHELD_ITEM_ICON_TEXTURE_LIMIT = 256;

export function itemIconTextureLimit(handheld: boolean = isHandheldDevice): number {
    return handheld ? HANDHELD_ITEM_ICON_TEXTURE_LIMIT : DESKTOP_ITEM_ICON_TEXTURE_LIMIT;
}

export const DESKTOP_ITEM_SPRITE_CACHE_LIMIT = 2048;
export const HANDHELD_ITEM_SPRITE_CACHE_LIMIT = 256;

export function itemSpriteCacheLimit(handheld: boolean = isHandheldDevice): number {
    return handheld ? HANDHELD_ITEM_SPRITE_CACHE_LIMIT : DESKTOP_ITEM_SPRITE_CACHE_LIMIT;
}

export interface ModelTextureCacheLimits {
    maxEntries: number;
    maxBytes: number;
}

export function modelTextureCacheLimits(
    handheld: boolean = isHandheldDevice,
): ModelTextureCacheLimits {
    return handheld
        ? { maxEntries: 96, maxBytes: 4 * 1024 * 1024 }
        : { maxEntries: Number.POSITIVE_INFINITY, maxBytes: Number.POSITIVE_INFINITY };
}

export interface SoundEffectMemoryLimits {
    maxCachedEntries: number;
    maxCachedBytes: number;
    maxSimultaneousSources: number;
}

export function soundEffectMemoryLimits(
    handheld: boolean = isHandheldDevice,
): SoundEffectMemoryLimits {
    return handheld
        ? {
              maxCachedEntries: 32,
              maxCachedBytes: 2 * 1024 * 1024,
              maxSimultaneousSources: 16,
          }
        : {
              maxCachedEntries: 100,
              maxCachedBytes: Number.POSITIVE_INFINITY,
              maxSimultaneousSources: 32,
          };
}

export interface MusicSynthMemoryLimits {
    maxPatchCacheEntries: number;
    clearSamplesOnStop: boolean;
}

export function musicSynthMemoryLimits(
    handheld: boolean = isHandheldDevice,
): MusicSynthMemoryLimits {
    return handheld
        ? { maxPatchCacheEntries: 16, clearSamplesOnStop: true }
        : { maxPatchCacheEntries: 50, clearSamplesOnStop: false };
}

export const DESKTOP_OVERLAY_CANVAS_TEXTURE_LIMIT = 256;
export const HANDHELD_OVERLAY_CANVAS_TEXTURE_LIMIT = 64;

export function overlayCanvasTextureLimit(handheld: boolean = isHandheldDevice): number {
    return handheld
        ? HANDHELD_OVERLAY_CANVAS_TEXTURE_LIMIT
        : DESKTOP_OVERLAY_CANVAS_TEXTURE_LIMIT;
}

/** Resident sparse dat2 cap; evicted chunks are read back from persisted ranges. */
export const HANDHELD_SPARSE_CACHE_BUDGET_MB = 48;
export const HANDHELD_SPARSE_CACHE_BUDGET_BYTES =
    HANDHELD_SPARSE_CACHE_BUDGET_MB * 1_048_576;

export function sparseCacheBudgetBytes(
    handheld: boolean = isHandheldDevice,
): number | undefined {
    return handheld ? HANDHELD_SPARSE_CACHE_BUDGET_BYTES : undefined;
}
