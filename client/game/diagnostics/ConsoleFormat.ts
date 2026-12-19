export type ClientLogLevel = "debug" | "log" | "info" | "warn" | "error";

const MAX_ENTRY_CHARS = 2000;
const MAX_ITEMS = 20;
const MAX_DEPTH = 2;

/**
 * Console lines that carry what the player typed, up to where the text starts: chat, friends
 * chat and ::commands (sendChat logs each one twice), and what goes into a name or text dialog.
 * Diagnostics keep the line, so it still shows that a message went, but not what it said.
 */
const TYPED_TEXT: readonly RegExp[] = [
    /^\[sendChat\] [^"]*(?=")/,
    /^\[InputDialog\] (?:Name|String) dialog submitted: (?=")/,
    /^\[InputDialog\] Complete: type=(?:name|obj|string), value=/,
];

/** A console line with anything the player typed left out. */
export function withoutTypedText(text: string): string {
    for (const pattern of TYPED_TEXT) {
        const kept = pattern.exec(text)?.[0];
        if (kept !== undefined) return `${kept}(text left out)`;
    }
    return text;
}

/** A console call's arguments as one line: `%c` styles dropped, objects shortened. */
export function formatLogArgs(args: readonly unknown[]): string {
    let rest = args;
    let head = "";
    if (typeof args[0] === "string" && args[0].includes("%c")) {
        const styles = args[0].split("%c").length - 1;
        head = args[0].replace(/%c/g, "");
        rest = args.slice(1 + styles);
        if (rest.length === 0) return truncate(head);
    }
    const parts = rest.map((value) => describe(value, 0));
    return truncate(head ? `${head} ${parts.join(" ")}` : parts.join(" "));
}

function truncate(text: string): string {
    return text.length > MAX_ENTRY_CHARS ? `${text.slice(0, MAX_ENTRY_CHARS - 1)}…` : text;
}

function describe(value: unknown, depth: number): string {
    try {
        if (typeof value === "string") return depth === 0 ? value : JSON.stringify(shorten(value));
        if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
        if (value === null || typeof value !== "object") return String(value);
        if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
        const name = Object.prototype.toString.call(value).slice(8, -1);
        if (ArrayBuffer.isView(value)) return `${name}(${(value as unknown as ArrayLike<unknown>).length ?? value.byteLength})`;
        if (value instanceof Map || value instanceof Set) return `${name}(${value.size})`;
        if (Array.isArray(value)) {
            if (depth >= MAX_DEPTH) return `Array(${value.length})`;
            const items = value.slice(0, MAX_ITEMS).map((item) => describe(item, depth + 1));
            if (value.length > MAX_ITEMS) items.push(`… ${value.length - MAX_ITEMS} more`);
            return `[${items.join(", ")}]`;
        }
        if (depth >= MAX_DEPTH) return `{${name}}`;
        const keys = Object.keys(value);
        const fields = keys
            .slice(0, MAX_ITEMS)
            .map((key) => `${key}: ${describe((value as Record<string, unknown>)[key], depth + 1)}`);
        if (keys.length > MAX_ITEMS) fields.push(`… ${keys.length - MAX_ITEMS} more`);
        const constructorName = (value as { constructor?: { name?: string } }).constructor?.name;
        const prefix = constructorName && constructorName !== "Object" ? `${constructorName} ` : "";
        return `${prefix}{${fields.join(", ")}}`;
    } catch {
        return "[unreadable]";
    }
}

function shorten(text: string): string {
    return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}
