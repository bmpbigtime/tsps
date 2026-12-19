import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// Handhelds pause rendering and client ticks while hidden. Desktop keeps the existing
// background-timeout rendering path.
function runScenario(mobile: boolean): void {
    const result = spawnSync(process.execPath, ["--import", "tsx", "-e", `
        const assert = require("node:assert/strict");
        const mobile = ${mobile};
        Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
            userAgent: mobile
                ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"
                : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/156.0.0.0 Safari/537.36",
            maxTouchPoints: mobile ? 5 : 0,
        } });
        const matchMedia = () => ({ matches: false });
        globalThis.matchMedia = matchMedia;
        globalThis.window = { location: { search: "" }, matchMedia, addEventListener() {} };
        Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis.window });

        let hidden = false;
        const visibilityListeners = [];
        const documentStub = {
            get hidden() { return hidden; },
            get visibilityState() { return hidden ? "hidden" : "visible"; },
            createElement: () => ({ style: {} }),
            addEventListener: (type, listener) => {
                if (type === "visibilitychange") visibilityListeners.push(listener);
            },
            removeEventListener: (type, listener) => {
                const i = visibilityListeners.indexOf(listener);
                if (i >= 0) visibilityListeners.splice(i, 1);
            },
        };
        Object.defineProperty(globalThis, "document", { configurable: true, value: documentStub });

        let nextRaf = 0;
        const rafCallbacks = new Map();
        let cancelledRaf = 0;
        globalThis.requestAnimationFrame = (cb) => {
            const id = ++nextRaf;
            rafCallbacks.set(id, cb);
            return id;
        };
        globalThis.cancelAnimationFrame = (id) => {
            cancelledRaf++;
            rafCallbacks.delete(id);
        };
        let timeoutCalls = 0;
        globalThis.setTimeout = () => { timeoutCalls++; return 1; };
        globalThis.clearTimeout = () => {};
        globalThis.self = globalThis;

        async function main() {
            const { Renderer } = await import("./game/render/Renderer");
            class TestRenderer extends Renderer {
                pauses = 0;
                resumes = 0;
                renders = 0;
                async init() {}
                cleanUp() {}
                render() { this.renders++; }
                onVisibilityPause() { this.pauses++; }
                onVisibilityResume() { this.resumes++; }
            }
            const renderer = new TestRenderer();
            renderer.start();
            assert.equal(rafCallbacks.size, 1, "visible start schedules one RAF");
            const fireVisibility = () => { for (const listener of [...visibilityListeners]) listener(); };
            const fireRaf = (time) => {
                const entry = [...rafCallbacks.entries()][0];
                assert.ok(entry, "a frame callback is scheduled");
                rafCallbacks.delete(entry[0]);
                entry[1](time);
            };

            hidden = true;
            fireVisibility();
            if (mobile) {
                assert.equal(timeoutCalls, 0, "a hidden phone does not schedule timeout rendering");
                assert.equal(cancelledRaf, 1, "the pending RAF is cancelled");
                assert.equal(renderer.pauses, 1, "the renderer pauses its tick loop");
                assert.equal(renderer.resumes, 0);
                renderer.frameCallback(performance.now());
                assert.equal(renderer.renders, 0, "no frame renders while the phone is hidden");
            } else {
                assert.equal(timeoutCalls, 1, "desktop keeps the background timeout scheduler");
                assert.equal(renderer.pauses, 0, "desktop is not paused");
            }

            const beforeResume = performance.now();
            hidden = false;
            fireVisibility();
            if (mobile) {
                assert.equal(renderer.resumes, 1, "visible resumes rendering");
                assert.equal(renderer.pauses, 1);
                assert.equal(rafCallbacks.size, 1, "resume schedules a foreground RAF");
                assert.ok(renderer.stats.lastFrameTime >= beforeResume,
                    "timing is reset at resume instead of carrying the hidden gap");
                fireRaf(performance.now() + 100);
                assert.equal(renderer.renders, 1);
                assert.ok(renderer.stats.frameTime < 1000,
                    "the first foreground frame after a long background pause has no huge delta");
            } else {
                assert.equal(renderer.pauses, 0, "desktop unchanged");
                assert.equal(renderer.resumes, 0, "desktop unchanged");
            }
            renderer.stop();
        }
        void main();
    `], { encoding: "utf8" });
    assert.equal(result.status, 0, `${mobile ? "mobile" : "desktop"}: ${result.stderr || result.stdout}`);
}

runScenario(true);
runScenario(false);
console.log("mobile background pause: handhelds pause hidden rendering/ticks, desktop keeps background");