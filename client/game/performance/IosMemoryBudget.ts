/**
 * iOS-only total memory budget. iOS WebKit kills the whole PWA (jetsam) when its
 * resident footprint grows past an OS limit the page cannot see or raise, so the
 * client has to stay below a conservative ceiling of its own. Android and desktop
 * never activate this ledger.
 *
 * A device tier picks the ceiling and a share for each subsystem. The ledger sums
 * reported resident bytes, invokes registered shedders when it crosses the soft
 * limit, and narrows the rendered scene before the process reaches the OS kill
 * threshold. Tier selection uses the facts iOS does expose (cores, deviceMemoryGb
 * where present) plus an explicit override for devices that report misleading
 * hardware information.
 */

export type IosMemoryTier = "constrained" | "standard" | "high";
export type IosMemoryOverride = "auto" | IosMemoryTier;

export type IosMemoryCategory =
    | "geometry"
    | "textures"
    | "framebuffers"
    | "ui"
    | "cache"
    | "audio"
    | "wasm";

export interface IosMemoryFacts {
    ios: boolean;
    cores: number;
    coresKnown: boolean;
    deviceMemoryGb?: number;
}

export interface IosMemoryBudgetProfile {
    active: true;
    tier: IosMemoryTier;
    source: "auto" | "override";
    totalBytes: number;
    softBytes: number;
    categoryCaps: Record<IosMemoryCategory, number>;
    mapSquareCacheLimit: number;
    sceneChunkMaxSquares: number;
    sceneChunkMaxBytes: number;
    sparseCacheBytes: number;
    maxResidentMaps: number;
    drawDistanceCap: number;
    lodThresholdCap: number;
    /** Extra tiles beyond the render distance that still count as visible for map streaming. */
    mapViewMarginTiles: number;
}

export const IOS_MB = 1_048_576;

const CATEGORY_SHARES: Record<IosMemoryCategory, number> = {
    geometry: 0.32,
    textures: 0.2,
    framebuffers: 0.14,
    ui: 0.12,
    cache: 0.14,
    audio: 0.04,
    wasm: 0.04,
};

interface TierDefinition {
    totalMb: number;
    mapSquareCacheLimit: number;
    sceneChunkMaxSquares: number;
    sceneChunkMaxMb: number;
    sparseCacheMb: number;
    maxResidentMaps: number;
    drawDistanceCap: number;
    lodThresholdCap: number;
    mapViewMarginTiles: number;
}

// Tiers are deliberately conservative for iOS WebKit, where the OS ceiling is unknown.
// The high tier still gives recent Pro/iPad hardware room well above the constrained phone.
const TIERS: Record<IosMemoryTier, TierDefinition> = {
    constrained: {
        totalMb: 144,
        mapSquareCacheLimit: 48,
        sceneChunkMaxSquares: 1,
        sceneChunkMaxMb: 16,
        // Keep the known-good 48 MB sparse cache floor; the runtime ledger still bounds it
        // and this tier shrinks geometry/map window instead.
        sparseCacheMb: 48,
        maxResidentMaps: 32,
        drawDistanceCap: 8,
        lodThresholdCap: 4,
        // A dense Lumbridge square is 15-34 MB of GPU geometry. Keeping an 8-tile streaming
        // margin on top of the view made four full squares (up to 85 MB) resident on an
        // iPhone 13. Keep at most one tile of lead; a neighbor streams when the view reaches it.
        mapViewMarginTiles: 1,
    },
    standard: {
        totalMb: 176,
        mapSquareCacheLimit: 64,
        sceneChunkMaxSquares: 1,
        sceneChunkMaxMb: 16,
        sparseCacheMb: 48,
        maxResidentMaps: 48,
        // The trace's standard-tier iPhone 13 kept 12 tiles of view and four full map squares.
        drawDistanceCap: 8,
        lodThresholdCap: 6,
        mapViewMarginTiles: 1,
    },
    high: {
        totalMb: 256,
        mapSquareCacheLimit: 128,
        sceneChunkMaxSquares: 2,
        sceneChunkMaxMb: 48,
        sparseCacheMb: 64,
        maxResidentMaps: 80,
        drawDistanceCap: 16,
        lodThresholdCap: 8,
        mapViewMarginTiles: 2,
    },
};

const SOFT_LIMIT_RATIO = 0.85;
const SCENE_SCALE_MIN = 0.5;
const SCENE_SCALE_MAX = 1;
const SCENE_REDUCE_STEP = 0.85;
const SCENE_RESTORE_STEP = 1.08;
const EVAL_INTERVAL_MS = 500;
const OVER_WINDOWS_TO_REDUCE = 2;
const UNDER_WINDOWS_TO_RESTORE = 4;
const UNDER_LIMIT_RATIO = 0.7;
const SOFT_SHED_HYSTERESIS_BYTES = 8 * IOS_MB;

function bytesForMb(mb: number): number {
    return Math.ceil(mb * IOS_MB);
}

export function resolveIosMemoryTier(
    facts: IosMemoryFacts,
    override: IosMemoryOverride = "auto",
): { tier: IosMemoryTier; source: "auto" | "override" } {
    if (override !== "auto") return { tier: override, source: "override" };
    const memory = facts.deviceMemoryGb;
    if (memory !== undefined && Number.isFinite(memory)) {
        if (memory >= 6) return { tier: "high", source: "auto" };
        if (memory >= 4) {
            // Memory is rounded; a 4 GB phone with a four-core class CPU is the baseline.
            if (facts.coresKnown && facts.cores <= 4) return { tier: "constrained", source: "auto" };
            return { tier: "standard", source: "auto" };
        }
        return { tier: "constrained", source: "auto" };
    }
    if (!facts.coresKnown) return { tier: "standard", source: "auto" };
    if (facts.cores >= 8) return { tier: "high", source: "auto" };
    if (facts.cores >= 6) return { tier: "standard", source: "auto" };
    return { tier: "constrained", source: "auto" };
}

export function buildIosMemoryBudgetProfile(
    tier: IosMemoryTier,
    source: "auto" | "override" = "auto",
): IosMemoryBudgetProfile {
    const def = TIERS[tier];
    const totalBytes = bytesForMb(def.totalMb);
    const categoryCaps = {} as Record<IosMemoryCategory, number>;
    for (const category of Object.keys(CATEGORY_SHARES) as IosMemoryCategory[]) {
        categoryCaps[category] = Math.floor(totalBytes * CATEGORY_SHARES[category]);
    }
    return {
        active: true,
        tier,
        source,
        totalBytes,
        softBytes: Math.floor(totalBytes * SOFT_LIMIT_RATIO),
        categoryCaps,
        mapSquareCacheLimit: def.mapSquareCacheLimit,
        sceneChunkMaxSquares: def.sceneChunkMaxSquares,
        sceneChunkMaxBytes: bytesForMb(def.sceneChunkMaxMb),
        sparseCacheBytes: bytesForMb(def.sparseCacheMb),
        maxResidentMaps: def.maxResidentMaps,
        drawDistanceCap: def.drawDistanceCap,
        lodThresholdCap: def.lodThresholdCap,
        mapViewMarginTiles: def.mapViewMarginTiles,
    };
}

/** Only iOS activates the budget; tests pass `ios: false` for every other platform. */
export function resolveIosMemoryBudget(
    facts: IosMemoryFacts,
    override: IosMemoryOverride = "auto",
): IosMemoryBudgetProfile | undefined {
    if (!facts.ios) return undefined;
    const { tier, source } = resolveIosMemoryTier(facts, override);
    return buildIosMemoryBudgetProfile(tier, source);
}

export interface IosMemoryBudgetStats {
    geometryGpuBytes: number;
    loadedMaps: number;
    width: number;
    height: number;
    sceneWidth: number;
    sceneHeight: number;
}

export interface IosMemoryBudgetSnapshot {
    active: boolean;
    profile?: Omit<IosMemoryBudgetProfile, "active">;
    usageBytes: Record<IosMemoryCategory, number>;
    peakBytes: Record<IosMemoryCategory, number>;
    totalBytes: number;
    peakTotalBytes: number;
    softBytes: number;
    pressureEvents: number;
    shedEvents: number;
    blockedAllocations: number;
    deferredOffscreenLoads: number;
    sceneScale: number;
}

interface ShedderEntry {
    category: IosMemoryCategory;
    shed(requiredBytes: number): number;
}

type BudgetEvent =
    | { kind: "shed"; category: IosMemoryCategory; id: string; requestedBytes: number; freedBytes: number }
    | { kind: "pressure"; totalBytes: number; softBytes: number; sceneScale: number }
    | { kind: "blocked"; category: IosMemoryCategory; bytes: number; totalBytes: number; limitBytes: number }
    | { kind: "recovered"; totalBytes: number; sceneScale: number };

function emptyUsage(): Record<IosMemoryCategory, number> {
    return {
        geometry: 0,
        textures: 0,
        framebuffers: 0,
        ui: 0,
        cache: 0,
        audio: 0,
        wasm: 0,
    };
}

function toNonNegativeBytes(value: number): number {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.ceil(value);
}

export class IosMemoryBudgetController {
    private profile?: IosMemoryBudgetProfile;
    private usage = emptyUsage();
    private peak = emptyUsage();
    private peakTotal = 0;
    private shedders = new Map<string, ShedderEntry>();
    private listeners = new Set<(event: BudgetEvent) => void>();
    private sceneScale = SCENE_SCALE_MAX;
    private nextEvaluationMs = 0;
    private overWindows = 0;
    private underWindows = 0;
    private pressureEvents = 0;
    private shedEvents = 0;
    private blockedAllocations = 0;
    private deferredOffscreenLoads = 0;
    private lastSoftShedTotal = 0;
    private lastStats?: IosMemoryBudgetStats;
    private profileKey = "";

    configure(profile: IosMemoryBudgetProfile | undefined): void {
        const nextKey = profile
            ? `${profile.tier}:${profile.source}:${profile.totalBytes}`
            : "";
        this.profile = profile;
        if (nextKey === this.profileKey) return;
        this.profileKey = nextKey;
        this.usage = emptyUsage();
        this.peak = emptyUsage();
        this.peakTotal = 0;
        this.sceneScale = SCENE_SCALE_MAX;
        this.nextEvaluationMs = 0;
        this.overWindows = 0;
        this.underWindows = 0;
        this.pressureEvents = 0;
        this.shedEvents = 0;
        this.blockedAllocations = 0;
        this.deferredOffscreenLoads = 0;
        this.lastSoftShedTotal = 0;
        this.lastStats = undefined;
    }

    get active(): boolean {
        return this.profile !== undefined;
    }

    getProfile(): IosMemoryBudgetProfile | undefined {
        return this.profile;
    }

    getSceneScale(): number {
        return this.profile ? this.sceneScale : SCENE_SCALE_MAX;
    }

    totalBytes(): number {
        let total = 0;
        for (const key of Object.keys(this.usage) as IosMemoryCategory[]) total += this.usage[key];
        return total;
    }

    setUsage(category: IosMemoryCategory, bytes: number): void {
        if (!this.profile) return;
        const next = toNonNegativeBytes(bytes);
        if (next === this.usage[category]) return;
        this.usage[category] = next;
        if (next > this.peak[category]) this.peak[category] = next;
        const total = this.totalBytes();
        if (total > this.peakTotal) this.peakTotal = total;
    }

    noteDelta(category: IosMemoryCategory, deltaBytes: number): void {
        if (!this.profile) return;
        this.setUsage(category, this.usage[category] + deltaBytes);
    }

    /** Called once per rendered frame; cheap field copies plus a throttled ledger evaluation. */
    observeFrame(stats: IosMemoryBudgetStats, now: number = performance.now()): number {
        if (!this.profile) return SCENE_SCALE_MAX;
        this.lastStats = stats;
        this.setUsage("geometry", stats.geometryGpuBytes);
        const width = toNonNegativeBytes(stats.width);
        const height = toNonNegativeBytes(stats.height);
        const sceneWidth = toNonNegativeBytes(stats.sceneWidth);
        const sceneHeight = toNonNegativeBytes(stats.sceneHeight);
        // Canvas + scene colour target with a resolve/depth allowance. It is an estimate:
        // the limit is enforced conservatively by the whole budget, not this number alone.
        const framebufferBytes =
            (width * height + sceneWidth * sceneHeight * 2) * 4;
        this.setUsage("framebuffers", framebufferBytes);
        if (now < this.nextEvaluationMs) return this.sceneScale;
        this.nextEvaluationMs = now + EVAL_INTERVAL_MS;
        this.evaluate();
        return this.sceneScale;
    }

    private evaluate(): void {
        const profile = this.profile;
        if (!profile) return;
        const total = this.totalBytes();
        const geometryOver = this.usage.geometry - profile.categoryCaps.geometry;
        if (total > profile.softBytes || geometryOver > 0) {
            this.overWindows++;
            this.underWindows = 0;
            this.enforceSoft();
            if (this.overWindows >= OVER_WINDOWS_TO_REDUCE) {
                this.overWindows = 0;
                this.pressureEvents++;
                const next = Math.max(SCENE_SCALE_MIN, this.sceneScale * SCENE_REDUCE_STEP);
                if (next !== this.sceneScale) {
                    this.sceneScale = next;
                    this.emit({
                        kind: "pressure",
                        totalBytes: this.totalBytes(),
                        softBytes: profile.softBytes,
                        sceneScale: this.sceneScale,
                    });
                }
            }
            return;
        }
        this.lastSoftShedTotal = 0;
        if (total < profile.softBytes * UNDER_LIMIT_RATIO) {
            this.overWindows = 0;
            this.underWindows++;
            if (this.underWindows >= UNDER_WINDOWS_TO_RESTORE) {
                this.underWindows = 0;
                const next = Math.min(SCENE_SCALE_MAX, this.sceneScale * SCENE_RESTORE_STEP);
                if (next !== this.sceneScale) {
                    this.sceneScale = next;
                    this.emit({
                        kind: "recovered",
                        totalBytes: total,
                        sceneScale: this.sceneScale,
                    });
                }
            }
            return;
        }
        this.overWindows = 0;
        this.underWindows = 0;
    }

    /** Sheds optional caches/offscreen maps until the reported total and geometry fit their limits. */
    enforceSoft(force: boolean = false): number {
        const profile = this.profile;
        if (!profile) return 0;
        const total = this.totalBytes();
        const totalOver = total - profile.softBytes;
        const geometryOver = this.usage.geometry - profile.categoryCaps.geometry;
        const pressure = Math.max(totalOver, geometryOver);
        if (pressure <= 0) {
            this.lastSoftShedTotal = 0;
            return 0;
        }
        // If shedding could not relieve pressure (for example visible geometry alone is
        // over it), do not repeatedly evict the cache as it refills. The scene-scale pressure
        // path above continues to shrink framebuffers until the total recovers.
        if (!force && this.lastSoftShedTotal > 0 &&
            total <= this.lastSoftShedTotal + SOFT_SHED_HYSTERESIS_BYTES) {
            return 0;
        }
        const freed = this.shed(Math.max(0, pressure));
        const after = this.totalBytes();
        const afterPressure = Math.max(after - profile.softBytes, this.usage.geometry - profile.categoryCaps.geometry);
        this.lastSoftShedTotal = afterPressure > 0 ? after : 0;
        return freed;
    }

    /**
     * Admission check for an allocation. Reclaims optional memory first, then answers whether
     * the requested bytes fit both the category cap and the total. This does not reserve the
     * bytes; the caller reports the real allocation through `setUsage` once it exists.
     */
    admit(category: IosMemoryCategory, bytes: number): boolean {
        const profile = this.profile;
        if (!profile) return true;
        const requested = toNonNegativeBytes(bytes);
        if (requested === 0) return true;
        const required = this.requiredReduction(category, requested);
        if (required > 0) this.shed(required);
        const fitsCategory = this.usage[category] + requested <= profile.categoryCaps[category];
        const fitsTotal = this.totalBytes() + requested <= profile.totalBytes;
        if (!fitsCategory || !fitsTotal) {
            this.blockedAllocations++;
            this.emit({
                kind: "blocked",
                category,
                bytes: requested,
                totalBytes: this.totalBytes(),
                limitBytes: profile.totalBytes,
            });
            return false;
        }
        return true;
    }

    private requiredReduction(category: IosMemoryCategory, bytes: number): number {
        const profile = this.profile;
        if (!profile) return 0;
        const categoryOver = this.usage[category] + bytes - profile.categoryCaps[category];
        const totalOver = this.totalBytes() + bytes - profile.totalBytes;
        return Math.max(0, categoryOver, totalOver);
    }

    private shed(requiredBytes: number): number {
        let remaining = toNonNegativeBytes(requiredBytes);
        let freedTotal = 0;
        for (const [id, entry] of this.shedders) {
            if (remaining <= 0) break;
            const before = this.usage[entry.category];
            let freed = 0;
            try {
                freed = toNonNegativeBytes(Number(entry.shed(remaining)) || 0);
            } catch (error) {
                console.warn(`[ios-memory] shedder ${id} failed`, error);
            }
            const reported = this.usage[entry.category];
            // A shedder may also report its post-eviction usage; never let a lower report be
            // overwritten back upward, and never subtract twice.
            const next = Math.min(reported, Math.max(0, before - freed));
            this.usage[entry.category] = next;
            const actualFreed = before - next;
            if (actualFreed <= 0) continue;
            remaining -= actualFreed;
            freedTotal += actualFreed;
            this.shedEvents++;
            this.emit({
                kind: "shed",
                category: entry.category,
                id,
                requestedBytes: remaining + actualFreed,
                freedBytes: actualFreed,
            });
        }
        return freedTotal;
    }

    registerShedder(
        id: string,
        category: IosMemoryCategory,
        shed: (requiredBytes: number) => number,
    ): () => void {
        this.shedders.set(id, { category, shed });
        return () => {
            if (this.shedders.get(id)?.shed === shed) this.shedders.delete(id);
        };
    }

    shouldDeferOffscreenMapLoad(): boolean {
        const profile = this.profile;
        if (!profile) return false;
        const defer = this.totalBytes() >= profile.softBytes ||
            this.usage.geometry >= profile.categoryCaps.geometry;
        if (defer) this.deferredOffscreenLoads++;
        return defer;
    }

    subscribe(listener: (event: BudgetEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private emit(event: BudgetEvent): void {
        for (const listener of this.listeners) {
            try {
                listener(event);
            } catch {}
        }
    }

    snapshot(): IosMemoryBudgetSnapshot {
        const profile = this.profile;
        return {
            active: profile !== undefined,
            profile: profile
                ? {
                      tier: profile.tier,
                      source: profile.source,
                      totalBytes: profile.totalBytes,
                      softBytes: profile.softBytes,
                      categoryCaps: { ...profile.categoryCaps },
                      mapSquareCacheLimit: profile.mapSquareCacheLimit,
                      sceneChunkMaxSquares: profile.sceneChunkMaxSquares,
                      sceneChunkMaxBytes: profile.sceneChunkMaxBytes,
                      sparseCacheBytes: profile.sparseCacheBytes,
                      maxResidentMaps: profile.maxResidentMaps,
                      drawDistanceCap: profile.drawDistanceCap,
                      lodThresholdCap: profile.lodThresholdCap,
                      mapViewMarginTiles: profile.mapViewMarginTiles,
                  }
                : undefined,
            usageBytes: { ...this.usage },
            peakBytes: { ...this.peak },
            totalBytes: this.totalBytes(),
            peakTotalBytes: this.peakTotal,
            softBytes: profile?.softBytes ?? 0,
            pressureEvents: this.pressureEvents,
            shedEvents: this.shedEvents,
            blockedAllocations: this.blockedAllocations,
            deferredOffscreenLoads: this.deferredOffscreenLoads,
            sceneScale: this.getSceneScale(),
        };
    }

    resetForTests(): void {
        this.configure(undefined);
        this.shedders.clear();
        this.listeners.clear();
        this.profileKey = "";
        this.profile = undefined;
    }
}

export const iosMemoryBudget = new IosMemoryBudgetController();

let exposedDebugApi = false;
let lastLoggedProfileKey = "";

/** Installs the ledger selected by the Performance policy (undefined disables it). */
export function configureIosMemoryBudget(profile: IosMemoryBudgetProfile | undefined): void {
    iosMemoryBudget.configure(profile);
    if (typeof window === "undefined") return;
    if (!exposedDebugApi) {
        exposedDebugApi = true;
        try {
            (window as unknown as {
                __osrsIosMemoryBudget?: {
                    snapshot: () => IosMemoryBudgetSnapshot;
                    profile: () => IosMemoryBudgetProfile | undefined;
                };
            }).__osrsIosMemoryBudget = {
                snapshot: () => iosMemoryBudget.snapshot(),
                profile: () => iosMemoryBudget.getProfile(),
            };
        } catch {}
    }
    if (!profile) {
        lastLoggedProfileKey = "";
        return;
    }
    const key = `${profile.tier}:${profile.source}:${profile.totalBytes}`;
    if (key === lastLoggedProfileKey) return;
    lastLoggedProfileKey = key;
    console.info("[ios-memory] active budget", {
        tier: profile.tier,
        source: profile.source,
        totalMB: Math.round(profile.totalBytes / IOS_MB),
        softMB: Math.round(profile.softBytes / IOS_MB),
        categoryCapsMB: Object.fromEntries(
            Object.entries(profile.categoryCaps).map(([name, bytes]) => [
                name,
                Math.round(bytes / IOS_MB),
            ]),
        ),
    });
}

export function getIosMemoryBudgetProfile(): IosMemoryBudgetProfile | undefined {
    return iosMemoryBudget.getProfile();
}

export function getIosMemoryBudgetSceneScale(): number {
    return iosMemoryBudget.getSceneScale();
}

export function observeIosMemoryBudgetFrame(
    stats: IosMemoryBudgetStats,
    now: number = performance.now(),
): void {
    iosMemoryBudget.observeFrame(stats, now);
}

export function shouldDeferIosOffscreenMapLoad(): boolean {
    return iosMemoryBudget.shouldDeferOffscreenMapLoad();
}

export function resetIosMemoryBudgetForTests(): void {
    iosMemoryBudget.resetForTests();
    lastLoggedProfileKey = "";
}

/** Test seam for deterministic device profiles. */
export function _setIosMemoryBudgetProfileForTests(profile: IosMemoryBudgetProfile | undefined): void {
    iosMemoryBudget.configure(profile);
}
