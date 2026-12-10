import assert from "node:assert/strict";
import {
    isConstrainedPhone,
    readPhoneTierOverride,
    resolveConstrainedPhone,
} from "../common/utils/DeviceUtil";

const IPHONE =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPADOS_DESKTOP =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const ANDROID =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) " +
    "Chrome/126.0.0.0 Mobile Safari/537.36";
const WINDOWS =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
    "Chrome/126.0.0.0 Safari/537.36";

assert.equal(resolveConstrainedPhone(IPHONE), true, "an iPhone is the constrained phone tier");
assert.equal(resolveConstrainedPhone(IPADOS_DESKTOP), false,
    "iPadOS desktop mode must not be mistaken for an iPhone");
assert.equal(resolveConstrainedPhone(ANDROID), false, "Android keeps its existing handheld behaviour");
assert.equal(resolveConstrainedPhone(WINDOWS), false, "a desktop stays full");

assert.equal(resolveConstrainedPhone(WINDOWS, "phone"), true, "?tier=phone forces the phone path");
assert.equal(resolveConstrainedPhone(IPHONE, "full"), false, "?tier=full opts an iPhone out");
assert.equal(resolveConstrainedPhone(IPHONE, undefined), true, "no override keeps the UA rule");

assert.equal(readPhoneTierOverride("?tier=phone"), "phone");
assert.equal(readPhoneTierOverride("?tier=full"), "full");
assert.equal(readPhoneTierOverride("?tier=tablet"), undefined, "unknown tiers do not narrow the gate");
assert.equal(readPhoneTierOverride("?mobile=1"), undefined, "?mobile=1 alone is not the phone tier");
assert.equal(readPhoneTierOverride(undefined), undefined);

// Node has no navigator.window UA, so the module's default must stay off.
assert.equal(isConstrainedPhone(), false);

console.log("phone tier: iPhone only, iPadOS desktop excluded, tier overrides");
