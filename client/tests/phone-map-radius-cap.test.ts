import assert from "node:assert/strict";
import { test } from "node:test";
import { MapManager } from "../game/MapManager";

const camera = { getPosX: () => 3232, getPosZ: () => 3232 } as any;
const bounds = (manager: MapManager<any>) => {
    const xs = new Set<number>();
    const ys = new Set<number>();
    for (const id of manager.getGridMapIdsSnapshot()) {
        xs.add(id >> 8);
        ys.add(id & 0xff);
    }
    return { xs: [...xs].sort((a, b) => a - b), ys: [...ys].sort((a, b) => a - b) };
};

test("safe-mode map radius cap keeps a phone at a 3x3 square grid", () => {
    const normal = new MapManager<any>(4, () => {});
    normal.update(3232, 3232, camera, 0, 3);
    assert.equal(normal.getGridMapIdsSnapshot().length, 49, "radius 3 is a 7x7 square grid");

    const capped = new MapManager<any>(4, () => {});
    capped.setMaxMapRadius(1);
    capped.update(3232, 3232, camera, 0, 3);
    assert.deepEqual(bounds(capped), {
        xs: [49, 50, 51],
        ys: [49, 50, 51],
    });
});

test("safe mode removes expanded scenery padding outside the scene window", () => {
    const uncapped = new MapManager<any>(4, () => {});
    uncapped.update(3232, 3232, camera, 0, 1, 3200, 3200, 5, 90);
    assert.equal(uncapped.getGridMapIdsSnapshot().length, 16, "five expanded levels reach 4x4 squares");

    const capped = new MapManager<any>(4, () => {});
    capped.setMaxExpandedMapLoading(0);
    capped.update(3232, 3232, camera, 0, 1, 3200, 3200, 5, 90);
    assert.deepEqual(bounds(capped), {
        xs: [50, 51],
        ys: [50, 51],
    });
});

test("unlimited defaults leave the existing grid shape alone", () => {
    const manager = new MapManager<any>(4, () => {});
    manager.setMaxMapRadius(0);
    manager.setMaxExpandedMapLoading(-1);
    manager.update(3232, 3232, camera, 0, 2);
    assert.equal(manager.getGridMapIdsSnapshot().length, 25);
});

console.log("phone map radius: safe-mode square and expanded-loading caps");
