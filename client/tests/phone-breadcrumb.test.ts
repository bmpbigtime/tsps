import assert from "node:assert/strict";
import { test } from "node:test";

class MemoryStorage {
    private readonly values = new Map<string, string>();
    get length(): number { return this.values.size; }
    clear(): void { this.values.clear(); }
    getItem(key: string): string | null { return this.values.get(key) ?? null; }
    key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
    removeItem(key: string): void { this.values.delete(key); }
    setItem(key: string, value: string): void { this.values.set(key, String(value)); }
}

const storage = new MemoryStorage();
(globalThis as any).localStorage = storage;
Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
        userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
            "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
        maxTouchPoints: 5,
    },
});
(globalThis as any).window = {
    location: { search: "?tier=phone&debug=trail" },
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
    const breadcrumb = await import("../game/performance/PhoneBreadcrumb");

    breadcrumb.initPhoneBreadcrumb();
    let state = breadcrumb.getPhoneBreadcrumbState();
    assert.equal(state.enabled, true, "the phone tier enables the trail");
    assert.equal(state.safeMode, false, "the first run is not safe mode");
    assert.equal(state.crashCount, 0);
    assert.equal(state.debugTrail, true, "?debug=trail exposes the trail");
    assert.ok(state.trail.some((entry) => entry.e === "session-start"));

    breadcrumb.phoneBreadcrumb("map-request", "50,53");
    assert.ok(breadcrumb.getPhoneBreadcrumbState().trail.some(
        (entry) => entry.e === "map-request" && entry.d === "50,53",
    ));

    breadcrumb.markPhoneFirstFrame(7);
    breadcrumb.markPhoneCleanExit("test");
    state = breadcrumb.getPhoneBreadcrumbState();
    assert.ok(state.trail.some((entry) => entry.e === "first-frame" && entry.d === "frame=7"));
    assert.ok(state.trail.some((entry) => entry.e === "clean-exit"));
    assert.match(breadcrumb.formatPhoneTrail(), /session-start/);

    // A clean world session must not count as a crash.
    breadcrumb.resetPhoneBreadcrumbForTests();
    breadcrumb.initPhoneBreadcrumb();
    state = breadcrumb.getPhoneBreadcrumbState();
    assert.equal(state.crashCount, 0, "clean exits do not increment the crash counter");
    assert.equal(state.safeMode, false);

    // Two pre-first-frame deaths in a row enter safe mode on the next launch.
    storage.clear();
    breadcrumb.resetPhoneBreadcrumbForTests();
    breadcrumb.initPhoneBreadcrumb();
    breadcrumb.phoneBreadcrumb("map-build", "50,53");
    breadcrumb.resetPhoneBreadcrumbForTests();
    breadcrumb.initPhoneBreadcrumb();
    state = breadcrumb.getPhoneBreadcrumbState();
    assert.equal(state.crashCount, 1, "the first abnormal exit is counted");
    assert.equal(state.safeMode, false, "one abnormal exit does not change quality yet");

    breadcrumb.phoneBreadcrumb("map-build", "50,53");
    breadcrumb.resetPhoneBreadcrumbForTests();
    breadcrumb.initPhoneBreadcrumb();
    state = breadcrumb.getPhoneBreadcrumbState();
    assert.equal(state.crashCount, 2);
    assert.equal(state.safeMode, true, "a repeated pre-world death starts safe mode");

    // Explicit opt out and opt in for device testing.
    (globalThis as any).window.location.search = "?tier=phone&safe=0";
    breadcrumb.resetPhoneBreadcrumbForTests();
    breadcrumb.initPhoneBreadcrumb();
    state = breadcrumb.getPhoneBreadcrumbState();
    assert.equal(state.safeMode, false, "?safe=0 leaves safe mode");
    assert.equal(state.crashCount, 0, "?safe=0 also clears the crash counter");

    (globalThis as any).window.location.search = "?tier=phone&safe=1";
    breadcrumb.resetPhoneBreadcrumbForTests();
    breadcrumb.initPhoneBreadcrumb();
    assert.equal(breadcrumb.isPhoneSafeMode(), true, "?safe=1 forces safe mode for a test");

    console.log("phone breadcrumb: session trail, clean exit and abnormal-exit safe mode");
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
