import assert from "node:assert/strict";
import test from "node:test";

import {
    HANDHELD_OVERLAY_CANVAS_TEXTURE_LIMIT,
    HANDHELD_SPARSE_CACHE_BUDGET_MB,
    HANDHELD_SPARSE_CACHE_BUDGET_BYTES,
    itemIconTextureLimit,
    itemSpriteCacheLimit,
    modelTextureCacheLimits,
    musicSynthMemoryLimits,
    overlayCanvasTextureLimit,
    soundEffectMemoryLimits,
    sparseCacheBudgetBytes,
} from "../common/utils/HandheldMemoryLimits";
import { ConfigManager } from "../runelite/client/config/ConfigManager";
import { PerformanceConfig, PerformanceMode } from "../game/performance/PerformanceConfig";
import { computePerformancePolicy, type PerformanceFacts } from "../game/performance/PerformancePolicy";
import { SparseDat2 } from "../rs/cache/store/SparseDat2";
import { SoundEffectSystem } from "../game/audio/SoundEffectSystem";
import { RealtimeMidiSynth } from "../game/audio/music/realtime/RealtimeMidiSynth";
import { storeModelRenderCacheEntry, touchModelRenderCache } from "../widgets/gl/ModelRenderCache";
import {
    _setMobileAdaptiveSceneScaleForTests,
    getMobileAdaptiveSceneScale,
    recordMobileFrameTime,
    resetMobileAdaptiveQuality,
} from "../render/render/MobileAdaptiveQuality";

const phone: PerformanceFacts = {
    handheld: true, ios: true, phone: true, coarsePointer: true,
    cores: 4, coresKnown: true, deviceMemoryGb: 4, signature: "caps-phone",
};
const android: PerformanceFacts = {
    handheld: true, ios: false, phone: true, coarsePointer: true,
    cores: 4, coresKnown: true, deviceMemoryGb: 4, signature: "caps-android",
};
const desktop: PerformanceFacts = {
    handheld: false, ios: false, phone: false, coarsePointer: false,
    cores: 8, coresKnown: true, deviceMemoryGb: 8, signature: "caps-desktop",
};

function policyFor(mode: PerformanceMode, facts: PerformanceFacts) {
    const config = new ConfigManager();
    config.setConfigValue(PerformanceConfig, "mode", mode);
    return computePerformancePolicy(config, { facts, probe: false });
}

test("iOS caps apply to every preset while Android and desktop stay unchanged", () => {
    for (const mode of [PerformanceMode.LOW, PerformanceMode.MEDIUM, PerformanceMode.HIGH]) {
        const policy = policyFor(mode, phone);
        assert.equal(policy.drawDistanceCap <= 12, true, `${mode} map window cap`);
        assert.equal(policy.lodThresholdCap <= 6, true, `${mode} LOD cap`);
        assert.equal(policy.oneMapSquarePerFrame, true, `${mode} one square per frame`);
        assert.equal(policy.hudMaxHz > 0 && policy.hudMaxHz <= 25, true, `${mode} HUD rate cap`);
        assert.equal(policy.hudSizeCacheMs >= 500, true, `${mode} HUD size cache`);
        assert.equal(policy.reducedOverlayWork, true, `${mode} reduced overlay work`);
        assert.equal(policy.unanimatedPlayerCount <= 25, true, `${mode} animated player cap`);
        assert.equal(policy.maxPlayersPerMap <= 32, true, `${mode} map player cap`);
    }
    const androidHigh = policyFor(PerformanceMode.HIGH, android);
    assert.equal(androidHigh.iosMemoryBudget, undefined);
    assert.equal(androidHigh.drawDistanceCap, 160, "Android High keeps its preset draw distance");
    assert.equal(androidHigh.lodThresholdCap, 160);
    assert.equal(androidHigh.oneMapSquarePerFrame, false);
    assert.equal(androidHigh.hudMaxHz, 0);
    assert.equal(androidHigh.hudSizeCacheMs, 0);
    assert.equal(androidHigh.reducedOverlayWork, false);
    assert.equal(androidHigh.unanimatedPlayerCount, 200);
    assert.equal(androidHigh.maxPlayersPerMap, Number.POSITIVE_INFINITY);

    const desktopHigh = policyFor(PerformanceMode.HIGH, desktop);
    assert.equal(desktopHigh.drawDistanceCap, 160);
    assert.equal(desktopHigh.lodThresholdCap, 160);
    assert.equal(desktopHigh.oneMapSquarePerFrame, false);
    assert.equal(desktopHigh.hudMaxHz, 0);
    assert.equal(desktopHigh.hudSizeCacheMs, 0);
    assert.equal(desktopHigh.reducedOverlayWork, false);
    assert.equal(desktopHigh.unanimatedPlayerCount, 200);
    assert.equal(desktopHigh.maxPlayersPerMap, Number.POSITIVE_INFINITY);
});

test("iOS memory helper caps are lower and Android/desktop limits are unchanged", () => {
    assert.ok(itemIconTextureLimit(true) < itemIconTextureLimit(false));
    assert.ok(itemSpriteCacheLimit(true) < itemSpriteCacheLimit(false));
    assert.ok(overlayCanvasTextureLimit(true) < overlayCanvasTextureLimit(false));
    assert.equal(overlayCanvasTextureLimit(true), HANDHELD_OVERLAY_CANVAS_TEXTURE_LIMIT);

    const handheldModel = modelTextureCacheLimits(true);
    const desktopModel = modelTextureCacheLimits(false);
    assert.ok(Number.isFinite(handheldModel.maxEntries) && Number.isFinite(handheldModel.maxBytes));
    assert.equal(desktopModel.maxEntries, Number.POSITIVE_INFINITY);
    assert.equal(desktopModel.maxBytes, Number.POSITIVE_INFINITY);

    const handheldAudio = soundEffectMemoryLimits(true);
    const desktopAudio = soundEffectMemoryLimits(false);
    assert.ok(handheldAudio.maxCachedEntries < desktopAudio.maxCachedEntries);
    assert.ok(handheldAudio.maxCachedBytes < desktopAudio.maxCachedBytes);
    assert.ok(handheldAudio.maxSimultaneousSources < desktopAudio.maxSimultaneousSources);
    assert.equal(desktopAudio.maxCachedBytes, Number.POSITIVE_INFINITY);

    const handheldMusic = musicSynthMemoryLimits(true);
    const desktopMusic = musicSynthMemoryLimits(false);
    assert.equal(handheldMusic.clearSamplesOnStop, true);
    assert.equal(desktopMusic.clearSamplesOnStop, false);
    assert.ok(handheldMusic.maxPatchCacheEntries < desktopMusic.maxPatchCacheEntries);

    assert.equal(sparseCacheBudgetBytes(true), HANDHELD_SPARSE_CACHE_BUDGET_BYTES);
    assert.equal(HANDHELD_SPARSE_CACHE_BUDGET_MB, 48);
    assert.equal(sparseCacheBudgetBytes(false), undefined);
});

test("sparse dat2 evicts least-recently-used chunks and reports evictions", () => {
    const chunkBytes = SparseDat2.CHUNK_BYTES;
    const dat2 = new SparseDat2(chunkBytes * 3, false);
    const chunk = new Uint8Array(chunkBytes);
    dat2.write(0, chunk);
    dat2.write(chunkBytes, chunk);
    dat2.write(chunkBytes * 2, chunk);
    // Chunk 0 is now most recently used, so chunk 1 is the oldest.
    assert.ok(dat2.view(0, 1));
    const evicted: number[] = [];
    dat2.onEvict((index) => evicted.push(index));
    const freed = dat2.evictOldest(chunkBytes * 2);
    assert.equal(freed, chunkBytes);
    assert.deepEqual(evicted, [1]);
    assert.equal(dat2.allocatedBytes, chunkBytes * 2);
    assert.equal(dat2.hasRange(chunkBytes, 1), false, "the evicted chunk reports a miss for refetch");
});

test("audio decoded cache is LRU and byte-bounded on iOS limits", () => {
    const raw = (length: number) => ({
        sampleRate: 22050,
        samples: new Int8Array(length),
        start: 0,
        end: 0,
    });
    const loader = { decodesOffThread: false, load: () => undefined } as any;
    const system: any = new SoundEffectSystem(loader, {
        maxCachedEntries: 3,
        maxCachedBytes: Number.POSITIVE_INFINITY,
        maxSimultaneousSources: 2,
    });
    for (const id of [1, 2, 3]) system.decode(id, raw(10), true);
    system.decode(1, raw(10), true);
    system.decode(4, raw(10), true);
    assert.deepEqual([...system.decodedCache.keys()], ["3@trimmed", "1@trimmed", "4@trimmed"]);

    const byteSystem: any = new SoundEffectSystem(loader, {
        maxCachedEntries: 100,
        maxCachedBytes: 200,
        maxSimultaneousSources: 2,
    });
    byteSystem.decode(1, raw(40), true);
    byteSystem.decode(2, raw(30), true);
    assert.equal(byteSystem.decodedCache.has("1@trimmed"), false, "byte cap evicted the oldest");
    assert.equal(byteSystem.getAudioMemoryBytes(), 120);
});

test("model texture cache honours entry/byte limits and deletes evicted GL textures", () => {
    const deleted: string[] = [];
    const glr = { deleteTexture: (key: string) => { deleted.push(key); return true; } };
    const cache = new Map<string, { w: number; h: number; offsetX: number; offsetY: number }>();
    const entry = (w: number, h: number) => ({ w, h, offsetX: 0, offsetY: 0 });
    const limits = { maxEntries: 2, maxBytes: 1000 };
    storeModelRenderCacheEntry(cache, "a", entry(10, 5), glr, limits);
    storeModelRenderCacheEntry(cache, "b", entry(10, 5), glr, limits);
    touchModelRenderCache(cache, "a");
    storeModelRenderCacheEntry(cache, "c", entry(10, 5), glr, limits);
    assert.deepEqual([...cache.keys()], ["a", "c"]);
    assert.deepEqual(deleted, ["b"]);
    storeModelRenderCacheEntry(cache, "big", entry(20, 20), glr, limits);
    assert.deepEqual([...cache.keys()], ["big"]);
    assert.deepEqual(deleted, ["b", "a", "c"]);

    const desktopCache = new Map<string, ReturnType<typeof entry>>();
    for (let i = 0; i < 5; i++) {
        storeModelRenderCacheEntry(desktopCache, `d${i}`, entry(1000, 1000), glr, modelTextureCacheLimits(false));
    }
    assert.equal(desktopCache.size, 5, "desktop model cache remains unbounded");
});

test("mobile adaptive scene quality reduces on sustained slow frames and recovers when fast", () => {
    resetMobileAdaptiveQuality();
    // Sustained 20 FPS under a 60 FPS cap: two slow windows drain one step.
    let t = 0;
    for (let i = 0; i < 70; i++) {
        t += 50;
        recordMobileFrameTime(50, 60, t);
    }
    assert.ok(getMobileAdaptiveSceneScale() < 1, "slow frame time reduces the iOS scene scale");
    assert.ok(getMobileAdaptiveSceneScale() >= 0.5, "the adaptive scale has a floor");

    resetMobileAdaptiveQuality();
    _setMobileAdaptiveSceneScaleForTests(0.6);
    t = 0;
    for (let i = 0; i < 450; i++) {
        t += 10;
        recordMobileFrameTime(10, 0, t);
    }
    assert.ok(getMobileAdaptiveSceneScale() > 0.6, "comfortably fast frames restore the scene scale");
    assert.ok(getMobileAdaptiveSceneScale() <= 1, "restoration never exceeds native");
    resetMobileAdaptiveQuality();
});

test("iOS music synth clears worklet samples on stop; desktop keeps them", () => {
    const messages: any[] = [];
    const workletNode = {
        port: { postMessage(message: unknown) { messages.push(message); } },
        disconnect() {},
    };
    const synth = new RealtimeMidiSynth({} as any, musicSynthMemoryLimits(true)) as any;
    assert.equal(synth.maxPatchCacheSize, 16);
    assert.equal(synth.clearSamplesOnStop, true);
    synth.workletNode = workletNode;
    synth.loadedSamples.add(7);
    synth.stop();
    assert.equal(synth.loadedSamples.size, 0);
    assert.deepEqual(messages.map((message) => message.type), ["stopAll", "clearSamples"]);

    const desktopSynth = new RealtimeMidiSynth({} as any, musicSynthMemoryLimits(false)) as any;
    desktopSynth.workletNode = workletNode;
    desktopSynth.loadedSamples.add(7);
    messages.length = 0;
    desktopSynth.stop();
    assert.equal(desktopSynth.loadedSamples.size, 1);
    assert.deepEqual(messages.map((message) => message.type), ["stopAll"]);
});

console.log("iOS handheld caps: policy, memory helpers, eviction and audio cleanup");