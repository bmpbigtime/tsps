import assert from "node:assert/strict";

import {
    DESKTOP_ITEM_ICON_TEXTURE_LIMIT,
    DESKTOP_ITEM_SPRITE_CACHE_LIMIT,
    DESKTOP_OVERLAY_CANVAS_TEXTURE_LIMIT,
    HANDHELD_ITEM_ICON_TEXTURE_LIMIT,
    HANDHELD_ITEM_SPRITE_CACHE_LIMIT,
    HANDHELD_OVERLAY_CANVAS_TEXTURE_LIMIT,
    itemIconTextureLimit,
    itemSpriteCacheLimit,
    modelTextureCacheLimits,
    musicSynthMemoryLimits,
    overlayCanvasTextureLimit,
    soundEffectMemoryLimits,
} from "../common/utils/HandheldMemoryLimits";
import { SoundEffectSystem } from "../game/audio/SoundEffectSystem";
import { RealtimeMidiSynth } from "../game/audio/music/realtime/RealtimeMidiSynth";
import { storeModelRenderCacheEntry, touchModelRenderCache } from "../widgets/gl/ModelRenderCache";

// The device facts are resolved at module load (Node has no handheld platform), so the
// helpers are exercised with explicit handheld/desktop flags here.
assert.equal(itemIconTextureLimit(true), HANDHELD_ITEM_ICON_TEXTURE_LIMIT);
assert.equal(itemIconTextureLimit(false), DESKTOP_ITEM_ICON_TEXTURE_LIMIT);
assert.ok(HANDHELD_ITEM_ICON_TEXTURE_LIMIT < DESKTOP_ITEM_ICON_TEXTURE_LIMIT);

assert.equal(itemSpriteCacheLimit(true), HANDHELD_ITEM_SPRITE_CACHE_LIMIT);
assert.equal(itemSpriteCacheLimit(false), DESKTOP_ITEM_SPRITE_CACHE_LIMIT);
assert.ok(HANDHELD_ITEM_SPRITE_CACHE_LIMIT < DESKTOP_ITEM_SPRITE_CACHE_LIMIT);

assert.equal(overlayCanvasTextureLimit(true), HANDHELD_OVERLAY_CANVAS_TEXTURE_LIMIT);
assert.equal(overlayCanvasTextureLimit(false), DESKTOP_OVERLAY_CANVAS_TEXTURE_LIMIT);

const desktopModel = modelTextureCacheLimits(false);
const handheldModel = modelTextureCacheLimits(true);
assert.equal(desktopModel.maxEntries, Number.POSITIVE_INFINITY);
assert.equal(desktopModel.maxBytes, Number.POSITIVE_INFINITY);
assert.ok(handheldModel.maxEntries > 0 && Number.isFinite(handheldModel.maxEntries));
assert.ok(handheldModel.maxBytes > 0 && Number.isFinite(handheldModel.maxBytes));

const desktopAudio = soundEffectMemoryLimits(false);
const handheldAudio = soundEffectMemoryLimits(true);
assert.deepEqual(desktopAudio, {
    maxCachedEntries: 100,
    maxCachedBytes: Number.POSITIVE_INFINITY,
    maxSimultaneousSources: 32,
});
assert.ok(handheldAudio.maxCachedEntries < desktopAudio.maxCachedEntries);
assert.ok(handheldAudio.maxCachedBytes < desktopAudio.maxCachedBytes);
assert.ok(handheldAudio.maxSimultaneousSources < desktopAudio.maxSimultaneousSources);

const desktopMusic = musicSynthMemoryLimits(false);
const handheldMusic = musicSynthMemoryLimits(true);
assert.equal(desktopMusic.clearSamplesOnStop, false);
assert.equal(handheldMusic.clearSamplesOnStop, true);
assert.ok(handheldMusic.maxPatchCacheEntries < desktopMusic.maxPatchCacheEntries);

// --- Sound effect decoded cache: LRU entries and byte budget --------------------------------
{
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
    system.decode(1, raw(10), true); // touch the oldest
    system.decode(4, raw(10), true);
    assert.deepEqual([...system.decodedCache.keys()], ["3@trimmed", "1@trimmed", "4@trimmed"]);
    assert.equal(system.getAudioMemoryBytes(), 3 * 10 * 4);

    const byteSystem: any = new SoundEffectSystem(loader, {
        maxCachedEntries: 100,
        maxCachedBytes: 200,
        maxSimultaneousSources: 2,
    });
    byteSystem.decode(1, raw(40), true); // 160 bytes
    byteSystem.decode(2, raw(30), true); // +120 = 280, evicts 1
    assert.equal(byteSystem.decodedCache.has("1@trimmed"), false);
    assert.equal(byteSystem.getAudioMemoryBytes(), 120, "byte cap evicts the oldest decoded PCM");

    // The sound just decoded is protected even if it alone exceeds the byte cap.
    byteSystem.decode(3, raw(100), true); // 400 > 200, evicts 2, keeps 3
    assert.deepEqual([...byteSystem.decodedCache.keys()], ["3@trimmed"]);
    assert.equal(byteSystem.getAudioMemoryBytes(), 400);

    // Active source cap.
    const stopped: number[] = [];
    let sourceId = 0;
    const source = () => ({
        id: ++sourceId,
        addEventListener() {},
        stop() {
            stopped.push(this.id);
        },
        disconnect() {},
    });
    for (let i = 0; i < 3; i++) system.registerSource(source() as any);
    assert.equal(system.activeSources.length, 2);
    assert.deepEqual(stopped, [1], "handheld-style simultaneous source cap stops the oldest");

    // prepareBuffer copies the decoded PCM directly instead of allocating a temporary clone.
    const copied: unknown[] = [];
    const channelData = new Float32Array([0.25, -0.25]);
    const ctx = {
        createBuffer: () => ({ copyToChannel: (data: unknown) => copied.push(data) }),
    };
    const decoded = {
        sampleRate: 22050,
        channelData,
        duration: 0,
        loopStartSec: 0,
        loopEndSec: 0,
        onsetSec: 0,
    };
    system.prepareBuffer(decoded, ctx);
    assert.equal(copied.length, 1);
    assert.equal(copied[0], channelData, "prepareBuffer does not clone the cached channel");
}

// --- Model texture cache: LRU + byte cap ----------------------------------------------------
{
    const deleted: string[] = [];
    const glr = {
        deleteTexture: (key: string) => {
            deleted.push(key);
            return true;
        },
    };
    const cache = new Map<string, { tex: object; offsetX: number; offsetY: number; w: number; h: number }>();
    const entry = (w: number, h: number) => ({
        tex: {},
        offsetX: 0,
        offsetY: 0,
        w,
        h,
    });
    const limits = { maxEntries: 2, maxBytes: 1000 };

    storeModelRenderCacheEntry(cache, "a", entry(10, 5), glr, limits); // 200 bytes
    storeModelRenderCacheEntry(cache, "b", entry(10, 5), glr, limits); // 400 bytes
    touchModelRenderCache(cache, "a"); // order b, a
    storeModelRenderCacheEntry(cache, "c", entry(10, 5), glr, limits); // size 3 -> evict b
    assert.deepEqual([...cache.keys()], ["a", "c"]);
    assert.deepEqual(deleted, ["b"], "entry cap deletes the oldest GL texture");

    storeModelRenderCacheEntry(cache, "big", entry(20, 20), glr, limits); // 1600 bytes -> evicts a, c
    assert.deepEqual([...cache.keys()], ["big"], "byte cap evicts until under budget");
    assert.deepEqual(deleted, ["b", "a", "c"]);

    const desktopCache = new Map<string, ReturnType<typeof entry>>();
    for (let i = 0; i < 5; i++) {
        storeModelRenderCacheEntry(desktopCache, `d${i}`, entry(1000, 1000), glr, desktopModel);
    }
    assert.equal(desktopCache.size, 5, "desktop model cache stays unbounded");
}

// --- Music synth: handheld patch cache and sample clearing on stop ---------------------------
{
    const synth = new RealtimeMidiSynth({} as any, musicSynthMemoryLimits(true));
    assert.equal((synth as any).maxPatchCacheSize, handheldMusic.maxPatchCacheEntries);
    assert.equal((synth as any).clearSamplesOnStop, true);
    const messages: any[] = [];
    (synth as any).workletNode = {
        port: {
            postMessage(message: unknown) {
                messages.push(message);
            },
        },
        disconnect() {},
    };
    (synth as any).loadedSamples.add(7);
    synth.stop();
    assert.equal((synth as any).loadedSamples.size, 0, "handheld stop drops the sample set");
    assert.deepEqual(
        messages.map((message) => message.type),
        ["stopAll", "clearSamples"],
    );
    const processor = (RealtimeMidiSynth.prototype as any).getWorkletProcessorCode.call(synth);
    assert.ok(processor.includes('case "clearSamples"'));
    assert.ok(processor.includes("this.samples.clear()"));

    const desktopSynth = new RealtimeMidiSynth({} as any, musicSynthMemoryLimits(false));
    (desktopSynth as any).workletNode = (synth as any).workletNode;
    (desktopSynth as any).loadedSamples.add(7);
    messages.length = 0;
    desktopSynth.stop();
    assert.equal((desktopSynth as any).loadedSamples.size, 1, "desktop keeps its sample set");
    assert.deepEqual(messages.map((message) => message.type), ["stopAll"]);
}

console.log("handheld memory caps: audio and UI limits, eviction and cleanup");
