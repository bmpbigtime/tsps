import { useEffect } from "react";

import {
    isHandheldDevice,
    shouldFreezeViewportForVirtualKeyboard,
} from "../common/utils/DeviceUtil";

function readViewportCssSize(): { width: number; height: number } {
    if (typeof window === "undefined") {
        return { width: 0, height: 0 };
    }

    const viewport = window.visualViewport;
    if (viewport) {
        return {
            width: Math.max(1, viewport.width),
            height: Math.max(1, viewport.height),
        };
    }

    return {
        width: Math.max(1, window.innerWidth),
        height: Math.max(1, window.innerHeight),
    };
}

export function useViewportCssVars(): void {
    useEffect(() => {
        if (typeof window === "undefined" || typeof document === "undefined") {
            return;
        }

        const root = document.documentElement;
        let rafId: number | undefined;
        let debounceId: ReturnType<typeof setTimeout> | undefined;
        let lastApplied: { width: number; height: number } | undefined;

        const applyViewportMetrics = () => {
            const { width, height } = readViewportCssSize();
            // Keep the app at its pre-keyboard size while the on-screen keyboard is open;
            // otherwise the whole layout (and the canvas-rendered login panel) collapses
            // into the sliver of viewport left above the keyboard. The mobile chat sits at
            // the top of the gameframe, so the full-size app already keeps it visible.
            if (shouldFreezeViewportForVirtualKeyboard(lastApplied, { width, height })) {
                return;
            }
            lastApplied = { width, height };
            root.style.setProperty("--app-vw", `${width}px`);
            root.style.setProperty("--app-vh", `${height}px`);
        };

        const runApply = () => {
            if (rafId !== undefined) {
                cancelAnimationFrame(rafId);
            }
            rafId = requestAnimationFrame(() => {
                rafId = undefined;
                applyViewportMetrics();
            });
        };

        const scheduleApply = (immediate: boolean = false) => {
            if (!isHandheldDevice || immediate) {
                if (debounceId !== undefined) {
                    clearTimeout(debounceId);
                    debounceId = undefined;
                }
                runApply();
                return;
            }
            // iOS rotates/settles the visual viewport over several updates. Applying each
            // intermediate width resizes the canvas and widget layers repeatedly.
            if (debounceId !== undefined) clearTimeout(debounceId);
            debounceId = setTimeout(() => {
                debounceId = undefined;
                runApply();
            }, 120);
        };
        const onViewportEvent = () => scheduleApply(false);
        const onVisibilityChange = () => {
            if (document.visibilityState === "visible" || !document.hidden) {
                scheduleApply(!isHandheldDevice);
            }
        };

        scheduleApply(true);

        window.addEventListener("resize", onViewportEvent);
        window.addEventListener("orientationchange", onViewportEvent);
        window.addEventListener("pageshow", onViewportEvent);
        document.addEventListener("visibilitychange", onVisibilityChange);
        // Re-evaluate when focus leaves an editable element (keyboard closing).
        document.addEventListener("focusout", onViewportEvent);

        const viewport = window.visualViewport;
        viewport?.addEventListener("resize", onViewportEvent);
        viewport?.addEventListener("scroll", onViewportEvent);

        return () => {
            window.removeEventListener("resize", onViewportEvent);
            window.removeEventListener("orientationchange", onViewportEvent);
            window.removeEventListener("pageshow", onViewportEvent);
            document.removeEventListener("visibilitychange", onVisibilityChange);
            document.removeEventListener("focusout", onViewportEvent);
            viewport?.removeEventListener("resize", onViewportEvent);
            viewport?.removeEventListener("scroll", onViewportEvent);
            if (rafId !== undefined) {
                cancelAnimationFrame(rafId);
            }
            if (debounceId !== undefined) {
                clearTimeout(debounceId);
            }
            root.style.removeProperty("--app-vw");
            root.style.removeProperty("--app-vh");
        };
    }, []);
}
