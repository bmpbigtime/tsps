import { useEffect, useState } from "react";
import {
    formatPhoneTrail,
    getPhoneBreadcrumbState,
    type PhoneBreadcrumbState,
} from "./PhoneBreadcrumb";

/**
 * The only phone-phase UI: a one-line safe-mode notice, and the crash trail behind
 * `?debug=trail`. It is fixed and non-interactive so it never changes hit testing.
 */
export function PhoneStatusOverlay(): JSX.Element | null {
    const [state, setState] = useState<PhoneBreadcrumbState>(() => getPhoneBreadcrumbState());

    useEffect(() => {
        if (!state.enabled) return;
        const refresh = () => setState(getPhoneBreadcrumbState());
        refresh();
        window.addEventListener("osrs-phone-status", refresh);
        // The trail is only visible on request; refresh it while it is on screen.
        const interval = state.debugTrail ? window.setInterval(refresh, 1000) : undefined;
        return () => {
            window.removeEventListener("osrs-phone-status", refresh);
            if (interval !== undefined) window.clearInterval(interval);
        };
    }, [state.enabled, state.debugTrail]);

    if (!state.enabled || (!state.safeMode && !state.debugTrail)) return null;

    return (
        <div
            style={{
                position: "fixed",
                top: 0,
                left: 0,
                zIndex: 10_000,
                maxWidth: "96vw",
                maxHeight: "55vh",
                overflow: "auto",
                pointerEvents: "none",
                fontFamily: "monospace",
                fontSize: 11,
                lineHeight: 1.35,
                color: "#f4f4f4",
                background: "rgba(0, 0, 0, 0.72)",
                padding: state.debugTrail ? "6px 8px" : "2px 8px",
                whiteSpace: "pre",
            }}
        >
            {state.safeMode ? <div>Low-memory mode</div> : null}
            {state.debugTrail ? <pre style={{ margin: 0 }}>{formatPhoneTrail()}</pre> : null}
        </div>
    );
}
