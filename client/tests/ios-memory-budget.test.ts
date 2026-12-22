import assert from "node:assert/strict";
import test from "node:test";

import { ConfigManager } from "../runelite/client/config/ConfigManager";
import { PerformanceConfig, PerformanceMode } from "../game/performance/PerformanceConfig";
import {
    computePerformancePolicy,
    type PerformanceFacts,
} from "../game/performance/PerformancePolicy";
import {
    IOS_MB,
    buildIosMemoryBudgetProfile,
    configureIosMemoryBudget,
    iosMemoryBudget,
    resolveIosMemoryBudget,
    resolveIosMemoryTier,
    resetIosMemoryBudgetForTests,
    _setIosMemoryBudgetProfileForTests,
} from "../game/performance/IosMemoryBudget";
import { MapManager, type MapSquare } from "../game/MapManager";
import { getMapSquareId } from "../rs/map/MapFileIndex";
import { SoundEffectSystem } from "../game/audio/SoundEffectSystem";

const iosPhone: PerformanceFacts = {
    handheld: true, ios: true, phone: true, coarsePointer: true,
    cores: 4, coresKnown: true, deviceMemoryGb: 4, signature: "ios-phone-4c-4gb",
};
const iosModern: PerformanceFacts = {
    handheld: true, ios: true, phone: true, coarsePointer: true,
    cores: 8, coresKnown: true, deviceMemoryGb: 8, signature: "ios-phone-8c-8gb",
};
// iPhone 13: six cores, no Device Memory API value on iOS Safari.
const iosIphone13: PerformanceFacts = {
    handheld: true, ios: true, phone: true, coarsePointer: true,
    cores: 6, coresKnown: true, signature: "ios-iphone13-4gb",
};
const androidPhone: PerformanceFacts = {
    handheld: true, ios: false, phone: true, coarsePointer: true,
    cores: 4, coresKnown: true, deviceMemoryGb: 4, signature: "android-phone-4c-4gb",
};
const desktop: PerformanceFacts = {
    handheld: false, ios: false, phone: false, coarsePointer: false,
    cores: 8, coresKnown: true, deviceMemoryGb: 16, signature: "desktop-8c-16gb",
};

function policyFor(mode: PerformanceMode, facts: PerformanceFacts, profile?: string) {
    const config = new ConfigManager();
    config.setConfigValue(PerformanceConfig, "mode", mode);
    if (profile) config.setConfigValue(PerformanceConfig, "iosMemoryProfile", profile);
    return computePerformancePolicy(config, { facts, probe: false });
}

test("iOS budget only activates on iOS and tiers scale with device facts/override", () => {
    assert.equal(resolveIosMemoryBudget(desktop), undefined);
    assert.equal(resolveIosMemoryBudget(androidPhone), undefined);

    const constrained = resolveIosMemoryBudget(iosPhone)!;
    const high = resolveIosMemoryBudget(iosModern)!;
    assert.equal(constrained.tier, "constrained");
    assert.equal(high.tier, "high");
    assert.ok(high.totalBytes > constrained.totalBytes, "higher tier gets a larger total budget");
    assert.ok(high.categoryCaps.geometry > constrained.categoryCaps.geometry);
    assert.ok(high.sparseCacheBytes > constrained.sparseCacheBytes);
    assert.ok(high.maxResidentMaps > constrained.maxResidentMaps);

    assert.equal(resolveIosMemoryTier(iosPhone, "high").tier, "high");
    assert.equal(resolveIosMemoryBudget({ ...iosPhone, coresKnown: false, deviceMemoryGb: undefined })!.tier,
        "standard");
    // An override is ignored on non-iOS platforms because they never enter this feature.
    assert.equal(resolveIosMemoryBudget(androidPhone, "high"), undefined);
});

test("PerformancePolicy applies iOS tier caps and leaves Android/desktop unchanged", () => {
    const iosConstrained = policyFor(PerformanceMode.HIGH, iosPhone);
    const iosHigh = policyFor(PerformanceMode.HIGH, iosModern);
    assert.ok(iosConstrained.iosMemoryBudget);
    assert.equal(iosConstrained.iosMemoryBudget!.tier, "constrained");
    assert.equal(iosConstrained.mapSquareCacheLimit, 48);
    assert.equal(iosConstrained.sceneChunkMaxSquares, 1);
    assert.equal(iosConstrained.sceneChunkMaxBytes, 16 * IOS_MB);
    assert.equal(iosConstrained.drawDistanceCap, 8);
    assert.equal(iosConstrained.lodThresholdCap, 4);

    assert.equal(iosHigh.iosMemoryBudget!.tier, "high");
    assert.equal(iosHigh.mapSquareCacheLimit, 128);
    assert.equal(iosHigh.sceneChunkMaxSquares, 2);
    assert.equal(iosHigh.sceneChunkMaxBytes, 48 * IOS_MB);
    assert.equal(iosHigh.drawDistanceCap, 16);
    assert.equal(iosHigh.lodThresholdCap, 8);

    const androidHigh = policyFor(PerformanceMode.HIGH, androidPhone);
    assert.equal(androidHigh.iosMemoryBudget, undefined);
    assert.equal(androidHigh.mapSquareCacheLimit, 64, "Android keeps its existing handheld cap");
    assert.equal(androidHigh.drawDistanceCap, 160, "Android keeps the preset draw distance");
    assert.equal(androidHigh.lodThresholdCap, 160);
    assert.equal(androidHigh.hudMaxHz, 0);
    assert.equal(androidHigh.hudSizeCacheMs, 0);
    assert.equal(androidHigh.oneMapSquarePerFrame, false);
    assert.equal(androidHigh.reducedOverlayWork, false);
    assert.equal(androidHigh.unanimatedPlayerCount, 200);
    assert.equal(androidHigh.maxPlayersPerMap, Number.POSITIVE_INFINITY);

    const desktopHigh = policyFor(PerformanceMode.HIGH, desktop);
    assert.equal(desktopHigh.iosMemoryBudget, undefined);
    assert.equal(desktopHigh.mapSquareCacheLimit, 256);
    assert.equal(desktopHigh.drawDistanceCap, 160);

    const config = new ConfigManager();
    config.setConfigValue(PerformanceConfig, "mode", PerformanceMode.HIGH);
    config.setConfigValue(PerformanceConfig, "drawDistance", 120);
    const explicitIos = computePerformancePolicy(config, { facts: iosPhone, probe: false });
    assert.equal(explicitIos.drawDistanceCap, 8, "explicit draw distance cannot exceed the iOS tier cap");
    assert.equal(explicitIos.explicitDrawDistance, 8);
    const explicitAndroid = computePerformancePolicy(config, { facts: androidPhone, probe: false });
    assert.equal(explicitAndroid.drawDistanceCap, 120, "Android's explicit draw-distance behavior is unchanged");

    const forcedHigh = policyFor(PerformanceMode.LOW, iosPhone, "high");
    assert.equal(forcedHigh.iosMemoryBudget?.tier, "high");
    assert.equal(forcedHigh.iosMemoryBudget?.source, "override");
    assert.equal(forcedHigh.iosMemoryBudget?.sparseCacheBytes, 64 * IOS_MB);

    const iphone13 = policyFor(PerformanceMode.LOW, iosIphone13);
    assert.equal(iphone13.iosMemoryBudget!.tier, "standard");
    assert.equal(iphone13.drawDistanceCap, 8,
        "iPhone 13 keeps an 8-tile view so a corner cannot retain four full 64-tile squares");
    assert.equal(iphone13.mapViewMarginTiles, 1);
    assert.equal(iphone13.iosMemoryBudget!.sceneChunkMaxBytes, 16 * IOS_MB);
    assert.equal(iphone13.iosMemoryBudget!.totalBytes, 176 * IOS_MB);
    assert.equal(desktopHigh.mapViewMarginTiles, 8, "desktop keeps its 8-tile streaming margin");
    assert.equal(androidHigh.mapViewMarginTiles, 8, "Android keeps its 8-tile streaming margin");
});

test("ledger admits/evicts optional memory and sheds before lowering scene scale", () => {
    resetIosMemoryBudgetForTests();
    const profile = buildIosMemoryBudgetProfile("constrained", "override");
    _setIosMemoryBudgetProfileForTests(profile);
    let shedCalls = 0;
    let lastRequired = 0;

    iosMemoryBudget.setUsage("geometry", profile.categoryCaps.geometry);
    assert.equal(iosMemoryBudget.admit("geometry", 4 * IOS_MB), false,
        "an allocation above the geometry share cannot bypass the cap");
    assert.equal(iosMemoryBudget.snapshot().blockedAllocations, 1);

    // With a shedder able to release geometry bytes, the same request is admitted.
    const unregister = iosMemoryBudget.registerShedder("test-maps", "geometry", (requiredBytes) => {
        shedCalls++;
        lastRequired = requiredBytes;
        return requiredBytes;
    });
    assert.equal(iosMemoryBudget.admit("geometry", 4 * IOS_MB), true);
    assert.equal(shedCalls, 1);
    assert.ok(lastRequired >= 4 * IOS_MB);
    assert.ok(iosMemoryBudget.snapshot().usageBytes.geometry < profile.categoryCaps.geometry);
    unregister();
    iosMemoryBudget.resetForTests();
    resetIosMemoryBudgetForTests();

    const pressureProfile = buildIosMemoryBudgetProfile("constrained", "override");
    _setIosMemoryBudgetProfileForTests(pressureProfile);
    // Fill categories up to their shares without any shedder registered.
    iosMemoryBudget.setUsage("textures", pressureProfile.categoryCaps.textures);
    iosMemoryBudget.setUsage("cache", pressureProfile.categoryCaps.cache);
    const stats = {
        geometryGpuBytes: pressureProfile.categoryCaps.geometry,
        loadedMaps: 4,
        width: 2000, height: 2000, sceneWidth: 2000, sceneHeight: 2000,
    };
    iosMemoryBudget.observeFrame(stats, 0);
    const first = iosMemoryBudget.snapshot().sceneScale;
    assert.ok(iosMemoryBudget.snapshot().totalBytes > pressureProfile.softBytes,
        "test setup must exceed the soft limit");
    iosMemoryBudget.observeFrame(stats, 600);
    const reduced = iosMemoryBudget.snapshot().sceneScale;
    assert.ok(reduced < first, "sustained pressure lowers the scene scale");
    assert.equal(iosMemoryBudget.snapshot().pressureEvents, 1);

    // Drop usage under the restore threshold and let several quiet windows recover the scale.
    iosMemoryBudget.setUsage("textures", 0);
    iosMemoryBudget.setUsage("cache", 0);
    const quietStats = { ...stats, geometryGpuBytes: 0, width: 10, height: 10, sceneWidth: 0, sceneHeight: 0 };
    for (let i = 0; i < 5; i++) {
        iosMemoryBudget.observeFrame(quietStats, 1_200 + i * 600);
    }
    assert.ok(iosMemoryBudget.snapshot().sceneScale > reduced, "the scene scale recovers under budget");
    assert.ok(iosMemoryBudget.snapshot().sceneScale <= 1);

    // Offscreen loads are deferred while over the soft limit.
    const beforeDefer = iosMemoryBudget.snapshot().deferredOffscreenLoads;
    assert.equal(iosMemoryBudget.shouldDeferOffscreenMapLoad(), false);
    for (const [category, cap] of Object.entries(pressureProfile.categoryCaps)) {
        iosMemoryBudget.setUsage(category as keyof typeof pressureProfile.categoryCaps, cap);
    }
    assert.equal(iosMemoryBudget.shouldDeferOffscreenMapLoad(), true);
    assert.equal(iosMemoryBudget.snapshot().deferredOffscreenLoads, beforeDefer + 1);

    iosMemoryBudget.resetForTests();
    resetIosMemoryBudgetForTests();
});

test("soft shedding does not repeatedly evict cache when geometry alone keeps total over budget", () => {
    resetIosMemoryBudgetForTests();
    const profile = buildIosMemoryBudgetProfile("constrained", "override");
    _setIosMemoryBudgetProfileForTests(profile);
    let cache = 20 * IOS_MB;
    let shedCalls = 0;
    iosMemoryBudget.setUsage("cache", cache);
    iosMemoryBudget.registerShedder("cache-test", "cache", (requiredBytes) => {
        shedCalls++;
        const freed = Math.min(cache, requiredBytes);
        cache -= freed;
        return freed;
    });
    const stats = { geometryGpuBytes: 140 * IOS_MB, loadedMaps: 1, width: 0, height: 0, sceneWidth: 0, sceneHeight: 0 };
    // 140 MB geometry alone is already over the 136 MB soft limit.
    iosMemoryBudget.observeFrame(stats, 0);
    assert.equal(shedCalls, 1);
    assert.equal(cache, 0);

    // A small cache refill must not trigger another eviction immediately.
    cache = 5 * IOS_MB;
    iosMemoryBudget.setUsage("cache", cache);
    iosMemoryBudget.observeFrame(stats, 600);
    assert.equal(shedCalls, 1, "refills inside the hysteresis window do not churn the cache");

    // A substantial refill can be shed again once it matters.
    cache = 20 * IOS_MB;
    iosMemoryBudget.setUsage("cache", cache);
    iosMemoryBudget.observeFrame(stats, 1_200);
    assert.equal(shedCalls, 2);
    resetIosMemoryBudgetForTests();
});

test("geometry over its category cap sheds optional cache even when the total is under the soft limit", () => {
    resetIosMemoryBudgetForTests();
    const profile = buildIosMemoryBudgetProfile("standard", "override");
    _setIosMemoryBudgetProfileForTests(profile);
    let cache = 24 * IOS_MB;
    let shedCalls = 0;
    iosMemoryBudget.setUsage("geometry", profile.categoryCaps.geometry + 12 * IOS_MB);
    iosMemoryBudget.setUsage("cache", cache);
    iosMemoryBudget.registerShedder("cache-test", "cache", (requiredBytes) => {
        shedCalls++;
        const freed = Math.min(cache, requiredBytes);
        cache -= freed;
        return freed;
    });
    const stats = {
        geometryGpuBytes: profile.categoryCaps.geometry + 12 * IOS_MB,
        loadedMaps: 3, width: 0, height: 0, sceneWidth: 0, sceneHeight: 0,
    };
    assert.ok(iosMemoryBudget.totalBytes() < profile.softBytes, "test setup stays under the total soft cap");
    iosMemoryBudget.observeFrame(stats, 0);
    assert.equal(shedCalls, 1, "geometry over its share still requests optional memory");
    assert.ok(cache < 24 * IOS_MB);
    assert.equal(iosMemoryBudget.shouldDeferOffscreenMapLoad(), true,
        "offscreen preloads wait while geometry is over its category cap");
    resetIosMemoryBudgetForTests();
});

test("iOS map streaming margin keeps neighboring full squares out until they are nearly in view", () => {
    const manager = new MapManager(4, () => {});
    const camera = { getPosX: () => 3212, getPosZ: () => 3382 } as any;
    manager.update(3212, 3382, camera, 0, 1, -1, -1, 0, 8, undefined, 1);
    assert.equal((manager as any).isMapWithin(getMapSquareId(49, 52), 8), false,
        "the west square is 12 tiles away, beyond the 8 + 1 margin");
    assert.equal((manager as any).isMapWithin(getMapSquareId(50, 53), 8), false,
        "the north square at 10 tiles is outside the 8-tile view and is not resident");
    manager.update(3212, 3383, camera, 1, 1, -1, -1, 0, 8, undefined, 1);
    assert.equal((manager as any).isMapWithin(getMapSquareId(50, 53), 8), true,
        "one tile of lead loads the north square as its edge enters the view");
    manager.update(3212, 3382, camera, 2, 1, -1, -1, 0, 8);
    assert.equal((manager as any).isMapWithin(getMapSquareId(49, 52), 8), true,
        "without the iOS policy margin the desktop 8-tile padding still applies");
});

test("ledger is a no-op outside iOS", () => {
    resetIosMemoryBudgetForTests();
    _setIosMemoryBudgetProfileForTests(undefined);
    iosMemoryBudget.setUsage("geometry", 500 * IOS_MB);
    assert.equal(iosMemoryBudget.snapshot().active, false);
    assert.equal(iosMemoryBudget.admit("geometry", 500 * IOS_MB), true);
    assert.equal(iosMemoryBudget.observeFrame({
        geometryGpuBytes: 500 * IOS_MB, loadedMaps: 20,
        width: 1000, height: 1000, sceneWidth: 1000, sceneHeight: 1000,
    }), 1);
    assert.equal(iosMemoryBudget.shouldDeferOffscreenMapLoad(), false);
    configureIosMemoryBudget(undefined);
});

test("MapManager sheds offscreen/retained maps but never active or world-entity maps", () => {
    const removed: number[] = [];
    const map = (x: number, y: number, bytes: number): MapSquare => ({
        mapX: x, mapY: y, geometryGpuBytes: bytes,
        canRender: () => true,
        delete: () => removed.push(getMapSquareId(x, y)),
    });
    const manager = new MapManager(1, () => {});
    const active = map(2, 2, 5 * IOS_MB);
    const offscreen = map(9, 9, 7 * IOS_MB);
    const world = map(8, 8, 3 * IOS_MB);
    const activeId = getMapSquareId(2, 2);
    const offscreenId = getMapSquareId(9, 9);
    const worldId = getMapSquareId(8, 8);
    manager.mapSquares.set(activeId, active);
    manager.mapSquares.set(offscreenId, offscreen);
    manager.mapSquares.set(worldId, world);
    manager.worldEntityMapIds.add(worldId);
    (manager as any).activeGridMapIdSet.add(activeId);
    (manager as any).viewX = 2 * 64 + 32;
    (manager as any).viewZ = 2 * 64 + 32;

    const freed = manager.shedOffscreenMaps(2);
    assert.equal(freed, 7 * IOS_MB);
    assert.deepEqual(removed, [offscreenId]);
    assert.ok(manager.mapSquares.has(activeId), "active square stays");
    assert.ok(manager.mapSquares.has(worldId), "world entity square stays");
    assert.equal(manager.mapSquares.has(offscreenId), false);
});

test("audio decode reports retained bytes to the iOS ledger and clears on dispose", () => {
    resetIosMemoryBudgetForTests();
    _setIosMemoryBudgetProfileForTests(buildIosMemoryBudgetProfile("constrained", "override"));
    const raw = { sampleRate: 22050, samples: new Int8Array(4000), start: 0, end: 0 };
    const loader = { decodesOffThread: false, load: () => raw, available: () => true } as any;
    const system = new SoundEffectSystem(loader);
    const decoded = (system as any).decode(1, raw, true);
    assert.ok(decoded);
    assert.ok(iosMemoryBudget.snapshot().usageBytes.audio > 0);
    system.dispose();
    assert.equal(iosMemoryBudget.snapshot().usageBytes.audio, 0);
    resetIosMemoryBudgetForTests();
});

console.log("ios memory budget: tiering, policy caps, ledger admissions/shedding and audio accounting");
