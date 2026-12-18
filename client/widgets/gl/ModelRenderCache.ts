import type { ModelTextureCacheLimits } from "../../common/utils/HandheldMemoryLimits";
import type { GLRenderer } from "./renderer";

export interface ModelRenderCacheEntryLike {
    w: number;
    h: number;
}

/** Mark an existing model texture as most recently used. */
export function touchModelRenderCache<T>(cache: Map<string, T>, key: string): void {
    const entry = cache.get(key);
    if (entry === undefined) return;
    cache.delete(key);
    cache.set(key, entry);
}

/**
 * Store a model render and keep the cache inside its entry/byte budget (handheld caps only;
 * desktop limits are infinite). Evicted keys own their GL texture, so delete it as well.
 */
export function storeModelRenderCacheEntry<T extends ModelRenderCacheEntryLike>(
    cache: Map<string, T>,
    key: string,
    entry: T,
    glr: Pick<GLRenderer, "deleteTexture">,
    limits: ModelTextureCacheLimits,
): void {
    cache.delete(key);
    cache.set(key, entry);
    if (!Number.isFinite(limits.maxEntries) && !Number.isFinite(limits.maxBytes)) return;
    const maxEntries = Math.max(1, limits.maxEntries);
    const maxBytes = Math.max(0, limits.maxBytes);
    let bytes = 0;
    if (Number.isFinite(maxBytes)) {
        for (const cached of cache.values()) {
            bytes += Math.max(0, (cached.w | 0) * (cached.h | 0) * 4);
        }
    }
    while (
        cache.size > 1 &&
        (cache.size > maxEntries || (Number.isFinite(maxBytes) && bytes > maxBytes))
    ) {
        const oldestKey = cache.keys().next().value as string | undefined;
        if (oldestKey === undefined || oldestKey === key) break;
        const oldest = cache.get(oldestKey);
        cache.delete(oldestKey);
        if (oldest) bytes -= Math.max(0, (oldest.w | 0) * (oldest.h | 0) * 4);
        glr.deleteTexture(oldestKey);
    }
}
