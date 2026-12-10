import assert from "node:assert/strict";

class MemoryStorage {
    private readonly values = new Map<string, string>();
    get length(): number { return this.values.size; }
    clear(): void { this.values.clear(); }
    getItem(key: string): string | null { return this.values.get(key) ?? null; }
    key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
    removeItem(key: string): void { this.values.delete(key); }
    setItem(key: string, value: string): void { this.values.set(key, String(value)); }
}

(globalThis as any).localStorage = new MemoryStorage();
Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
        userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
            "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        maxTouchPoints: 5,
        hardwareConcurrency: 6,
    },
});
(globalThis as any).window = {
    location: { search: "?tier=phone&safe=1" },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
};
(globalThis as any).document = {
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
};

async function main(): Promise<void> {
    const { ConfigManager } = await import("../runelite/client/config/ConfigManager");
    const {
        computePerformancePolicy,
        getPerformanceFacts,
        getWorkerPerformancePolicy,
        initPerformancePolicy,
    } = await import("../game/performance/PerformancePolicy");
    const breadcrumb = await import("../game/performance/PhoneBreadcrumb");

    const facts = getPerformanceFacts();
    assert.equal(facts.constrainedPhone, true);
    assert.equal(facts.handheld, true, "?tier=phone gets the handheld caps on desktop too");

    const config = new ConfigManager();
    const safe = computePerformancePolicy(config, { facts, probe: false });
    assert.equal(safe.safeMode, true);
    assert.equal(safe.drawDistanceCap, 8);
    assert.equal(safe.lodThresholdCap, 4);
    assert.equal(safe.workerCount, 1);
    assert.equal(safe.mapSquareCacheLimit, 1);
    assert.equal(safe.mapSquareCacheReads, false, "safe mode skips IndexedDB hits");
    assert.equal(safe.mapRadiusCap, 1);
    assert.equal(safe.mapExpandedLoadingCap, 0);
    assert.equal(safe.sceneMsaaSamples, 0);
    assert.equal(safe.sceneResolution, 0.5);

    initPerformancePolicy(config);
    assert.deepEqual(getWorkerPerformancePolicy(), {
        mapSquareCacheLimit: 1,
        mapSquareCacheReads: false,
        sceneChunkMaxSquares: 1,
        sceneChunkMaxBytes: 16 << 20,
    });

    // The gate is phone-only: the same sticky safe-mode flag must not touch a desktop preset.
    const desktopFacts = {
        ...facts,
        handheld: false,
        constrainedPhone: false,
        phone: false,
        ios: false,
        signature: "safe-mode-desktop",
    };
    const desktop = computePerformancePolicy(config, { facts: desktopFacts, probe: false });
    assert.equal(desktop.safeMode, false);
    assert.equal(desktop.mapSquareCacheReads, true);
    assert.equal(desktop.mapRadiusCap, 0);
    assert.equal(desktop.mapExpandedLoadingCap, -1);

    // Leaving safe mode restores the normal phone preset without a code change.
    (globalThis as any).window.location.search = "?tier=phone&safe=0";
    breadcrumb.resetPhoneBreadcrumbForTests();
    breadcrumb.initPhoneBreadcrumb();
    const normal = computePerformancePolicy(config, { facts, probe: false });
    assert.equal(normal.safeMode, false);
    assert.equal(normal.mapSquareCacheReads, true);
    assert.equal(normal.drawDistanceCap, 12);
    assert.equal(normal.mapRadiusCap, 0);

    console.log("phone safe mode: phone-only preset, workspace caps and cache-read switch");
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
