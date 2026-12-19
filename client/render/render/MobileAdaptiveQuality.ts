/**
 * Handheld scene-resolution adaptation. Phones share one fixed blend of device and canvas
 * resolution across Medium/High; when the actual frame time stays above the target budget the
 * scene drains down a step at a time, and recovers once frames are comfortably fast again.
 * The interface stays at its native resolution. Desktop never reads this scale.
 */

const MIN_SCENE_SCALE = 0.5;
const MAX_SCENE_SCALE = 1;
const REDUCE_STEP = 0.85;
const RESTORE_STEP = 1.08;
const SLOW_FRAME_RATIO = 1.25;
const FAST_FRAME_RATIO = 0.75;
const WINDOW_MS = 1000;
const SLOW_WINDOWS_TO_REDUCE = 2;
const FAST_WINDOWS_TO_RESTORE = 4;

let sceneScale = MAX_SCENE_SCALE;
let windowStart: number | undefined;
let windowFrames = 0;
let windowFrameSum = 0;
let slowWindows = 0;
let fastWindows = 0;

export function getMobileAdaptiveSceneScale(): number {
    return sceneScale;
}

export function resetMobileAdaptiveQuality(): void {
    sceneScale = MAX_SCENE_SCALE;
    windowStart = undefined;
    windowFrames = 0;
    windowFrameSum = 0;
    slowWindows = 0;
    fastWindows = 0;
}

/** Record one rendered handheld frame; `fpsLimit` is the effective cap (0 = uncapped). */
export function recordMobileFrameTime(
    frameMs: number,
    fpsLimit: number,
    now: number = performance.now(),
): void {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 1000) return;
    if (windowStart === undefined) {
        windowStart = now;
        windowFrames = 0;
        windowFrameSum = 0;
    }
    windowFrames++;
    windowFrameSum += frameMs;
    if (now - windowStart < WINDOW_MS || windowFrames <= 0) return;

    const average = windowFrameSum / windowFrames;
    windowStart = now;
    windowFrames = 0;
    windowFrameSum = 0;

    const cappedFps = fpsLimit > 0 ? Math.min(fpsLimit, 60) : 60;
    const targetMs = 1000 / cappedFps;
    if (average > targetMs * SLOW_FRAME_RATIO) {
        slowWindows++;
        fastWindows = 0;
        if (slowWindows >= SLOW_WINDOWS_TO_REDUCE) {
            slowWindows = 0;
            sceneScale = Math.max(MIN_SCENE_SCALE, sceneScale * REDUCE_STEP);
        }
        return;
    }
    if (average < targetMs * FAST_FRAME_RATIO) {
        fastWindows++;
        slowWindows = 0;
        if (fastWindows >= FAST_WINDOWS_TO_RESTORE) {
            fastWindows = 0;
            sceneScale = Math.min(MAX_SCENE_SCALE, sceneScale * RESTORE_STEP);
        }
        return;
    }
    slowWindows = 0;
    fastWindows = 0;
}

/** Test seam for deterministic scenarios. */
export function _setMobileAdaptiveSceneScaleForTests(scale: number): void {
    sceneScale = Math.max(MIN_SCENE_SCALE, Math.min(MAX_SCENE_SCALE, scale));
}
