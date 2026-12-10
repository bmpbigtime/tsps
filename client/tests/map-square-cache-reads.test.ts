import assert from "node:assert/strict";
import {
    isMapSquareCacheReadsEnabled,
    readSquare,
    setMapSquareCacheReadsEnabled,
} from "../game/worker/MapSquareCache";

async function main(): Promise<void> {
    let indexedDbTouched = false;
    Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        get() {
            indexedDbTouched = true;
            throw new Error("safe mode must not open IndexedDB");
        },
    });

    setMapSquareCacheReadsEnabled(false);
    assert.equal(isMapSquareCacheReadsEnabled(), false);
    assert.equal(await readSquare("anything"), undefined);
    assert.equal(indexedDbTouched, false, "a disabled read returns before opening the database");

    setMapSquareCacheReadsEnabled(true);
    assert.equal(isMapSquareCacheReadsEnabled(), true);
    console.log("map-square-cache reads: safe mode bypasses IndexedDB entirely");
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
