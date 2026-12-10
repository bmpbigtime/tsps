import { isConstrainedPhone } from "../../common/utils/DeviceUtil";

/**
 * Phase 0 of the phone rendering work: a tiny synchronous trail that survives WebContent
 * process death, plus an abnormal-exit counter that starts the next launch in a lighter mode.
 *
 * The page cannot read its own JS heap or worker memory, so the trail records the main-thread
 * milestones around them: login, square requests, worker completion, publish and first frame.
 * Only phones (or `?tier=phone`) touch storage or install listeners.
 */

const TRAIL_KEY = "osrs.phone.trail.v1";
const SESSION_KEY = "osrs.phone.session.v1";
const CRASH_KEY = "osrs.phone.crashes.v1";
const SAFE_KEY = "osrs.phone.safe-mode.v1";

/** Enough history for several squares at three marks each, without a large synchronous write. */
const MAX_TRAIL_ENTRIES = 160;
/** Two consecutive pre-world deaths before safe mode; one can be a user reload on the title screen. */
const SAFE_MODE_AFTER_CRASHES = 2;
/** A session that draws the world and stays up this long proves it is healthy again. */
export const PHONE_STABLE_AFTER_MS = 60_000;

export interface PhoneTrailEntry {
    /** Epoch milliseconds. */
    t: number;
    /** Stable event name, e.g. "map-request". */
    e: string;
    /** Optional compact detail (square id, duration, counts). */
    d?: string;
}

interface PhoneSessionRecord {
    startedAt: number;
    firstFrame: boolean;
    cleanExit: boolean;
}

export interface PhoneBreadcrumbState {
    enabled: boolean;
    safeMode: boolean;
    crashCount: number;
    debugTrail: boolean;
    trail: readonly PhoneTrailEntry[];
}

const phoneGate = isConstrainedPhone();
const debugTrail = readDebugTrail();

let initialized = false;
let safeMode = false;
let crashCount = 0;
let trail: PhoneTrailEntry[] = [];
let session: PhoneSessionRecord | undefined;
let stableTimer: ReturnType<typeof setTimeout> | undefined;
let exitHooksInstalled = false;

function readDebugTrail(): boolean {
    try {
        const search = typeof window !== "undefined" ? window.location?.search : undefined;
        if (!search) return false;
        const params = new URLSearchParams(search);
        // `?trail=1` shows the trail without also mounting the Leva debug panel.
        return params.get("debug") === "trail" || params.get("trail") === "1";
    } catch {
        return false;
    }
}

function storage(): Storage | undefined {
    try {
        return typeof localStorage !== "undefined" ? localStorage : undefined;
    } catch {
        // Safari private browsing and blocked storage throw on access.
        return undefined;
    }
}

function readString(key: string): string | undefined {
    try {
        return storage()?.getItem(key) ?? undefined;
    } catch {
        return undefined;
    }
}

function writeString(key: string, value: string): void {
    try {
        storage()?.setItem(key, value);
    } catch {}
}

function removeString(key: string): void {
    try {
        storage()?.removeItem(key);
    } catch {}
}

function readJson<T>(key: string): T | undefined {
    const raw = readString(key);
    if (!raw) return undefined;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return undefined;
    }
}

function writeJson(key: string, value: unknown): void {
    try {
        writeString(key, JSON.stringify(value));
    } catch {}
}

function readStoredTrail(): PhoneTrailEntry[] {
    const stored = readJson<PhoneTrailEntry[]>(TRAIL_KEY);
    if (!Array.isArray(stored)) return [];
    return stored
        .filter((entry): entry is PhoneTrailEntry =>
            !!entry && typeof entry.t === "number" && typeof entry.e === "string",
        )
        .slice(-MAX_TRAIL_ENTRIES);
}

function writeStoredTrail(): void {
    writeJson(TRAIL_KEY, trail);
}

function notifyStatusChanged(): void {
    if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
    try {
        window.dispatchEvent(new Event("osrs-phone-status"));
    } catch {}
}

/** Append a milestone. Cheap enough for map events; a no-op when the phone gate is off. */
export function phoneBreadcrumb(event: string, detail?: string | number): void {
    if (!phoneGate) return;
    if (!initialized) initPhoneBreadcrumb();
    const entry: PhoneTrailEntry = { t: Date.now(), e: event };
    if (detail !== undefined) entry.d = String(detail);
    trail.push(entry);
    if (trail.length > MAX_TRAIL_ENTRIES) trail.splice(0, trail.length - MAX_TRAIL_ENTRIES);
    writeStoredTrail();
    if (debugTrail) {
        // eslint-disable-next-line no-console
        console.info(`[phone-trail] ${event}${entry.d ? ` ${entry.d}` : ""}`);
    }
}

function scheduleStableCheck(): void {
    if (stableTimer !== undefined) return;
    stableTimer = setTimeout(() => {
        stableTimer = undefined;
        if (!session?.firstFrame || session.cleanExit) return;
        const wasSafe = safeMode;
        crashCount = 0;
        writeString(CRASH_KEY, "0");
        safeMode = false;
        removeString(SAFE_KEY);
        phoneBreadcrumb("stable", `safeWas=${wasSafe}`);
        notifyStatusChanged();
    }, PHONE_STABLE_AFTER_MS);
}

export function markPhoneFirstFrame(frameCount: number = 0): void {
    if (!phoneGate) return;
    if (!initialized) initPhoneBreadcrumb();
    if (!session || session.firstFrame) return;
    session.firstFrame = true;
    writeJson(SESSION_KEY, session);
    phoneBreadcrumb("first-frame", `frame=${frameCount | 0}`);
    scheduleStableCheck();
}

/**
 * pagehide/visibilitychange only count as clean once the world was drawn. A process killed
 * during the pre-first-frame build never sends them, which is exactly the failure we count.
 */
export function markPhoneCleanExit(reason: string): void {
    if (!phoneGate || !session || !session.firstFrame || session.cleanExit) return;
    session.cleanExit = true;
    writeJson(SESSION_KEY, session);
    phoneBreadcrumb("clean-exit", reason);
    if (stableTimer !== undefined) {
        clearTimeout(stableTimer);
        stableTimer = undefined;
    }
}

function installExitHooks(): void {
    if (exitHooksInstalled || typeof window === "undefined") return;
    exitHooksInstalled = true;
    window.addEventListener("pagehide", () => markPhoneCleanExit("pagehide"));
    if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "hidden") markPhoneCleanExit("hidden");
        });
    }
}

/**
 * Read the previous session and start a new one. Called from the app entry point and lazily by
 * `isPhoneSafeMode()` so the performance preset can see safe mode whichever loads first.
 */
export function initPhoneBreadcrumb(): void {
    if (!phoneGate || initialized) return;
    initialized = true;

    const previous = readJson<PhoneSessionRecord>(SESSION_KEY);
    const storedCrashes = Number(readString(CRASH_KEY) ?? "0");
    crashCount = Number.isFinite(storedCrashes) ? Math.max(0, storedCrashes | 0) : 0;

    // The brief's rule: an exit before both the first frame and a clean-exit mark is abnormal.
    const abnormal = !!previous && !previous.cleanExit && !previous.firstFrame;
    if (abnormal) {
        crashCount++;
        writeString(CRASH_KEY, String(crashCount));
    }

    let safeParam: string | null = null;
    try {
        const search = typeof window !== "undefined" ? window.location?.search : undefined;
        safeParam = search ? new URLSearchParams(search).get("safe") : null;
    } catch {}

    if (safeParam === "0") {
        crashCount = 0;
        writeString(CRASH_KEY, "0");
        safeMode = false;
        removeString(SAFE_KEY);
    } else if (safeParam === "1") {
        safeMode = true;
        writeString(SAFE_KEY, "1");
    } else {
        safeMode = readString(SAFE_KEY) === "1" || crashCount >= SAFE_MODE_AFTER_CRASHES;
    }

    session = { startedAt: Date.now(), firstFrame: false, cleanExit: false };
    writeJson(SESSION_KEY, session);
    trail = readStoredTrail();
    phoneBreadcrumb(
        "session-start",
        `prev=${previous ? (abnormal ? "abnormal" : previous.cleanExit ? "clean" : "after-frame") : "none"}` +
            ` crashes=${crashCount} safe=${safeMode}`,
    );
    installExitHooks();
}

/** True only on a constrained phone whose last launch(es) died before drawing the world. */
export function isPhoneSafeMode(): boolean {
    if (!phoneGate) return false;
    if (!initialized) initPhoneBreadcrumb();
    return safeMode;
}

export function getPhoneBreadcrumbState(): PhoneBreadcrumbState {
    if (!phoneGate) {
        return { enabled: false, safeMode: false, crashCount: 0, debugTrail, trail: [] };
    }
    if (!initialized) initPhoneBreadcrumb();
    return { enabled: true, safeMode, crashCount, debugTrail, trail: trail.slice() };
}

export function formatPhoneTrail(): string {
    const state = getPhoneBreadcrumbState();
    if (!state.enabled) return "";
    const start = state.trail[0]?.t ?? Date.now();
    return state.trail
        .map((entry) => {
            const seconds = ((entry.t - start) / 1000).toFixed(1);
            return `${seconds}s ${entry.e}${entry.d ? ` ${entry.d}` : ""}`;
        })
        .join("\n");
}

/** Test seam: forget the in-memory session/trail so the next init reads storage again. */
export function resetPhoneBreadcrumbForTests(): void {
    if (stableTimer !== undefined) {
        clearTimeout(stableTimer);
        stableTimer = undefined;
    }
    initialized = false;
    safeMode = false;
    crashCount = 0;
    trail = [];
    session = undefined;
    exitHooksInstalled = false;
}
