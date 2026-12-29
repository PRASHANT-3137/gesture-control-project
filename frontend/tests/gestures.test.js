import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// Minimal stand-ins for the browser objects that state.js uses
globalThis.window = { innerWidth: 1920, innerHeight: 1080 };
globalThis.document = { getElementById: () => ({ getContext: () => ({}) }) };

const { state } = await import("../js/state.js");
const { classifyGestureRaw, validateHandAndDistance } = await import("../js/gestures.js");

// Builds 21 landmarks. up = extended fingers (index, middle, ring, pinky)
function hand({ up = [true, true, true, true], thumb = [0.25, 0.65], tipY = 0.38 } = {}) {
    const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.8 }));
    [0.44, 0.50, 0.56, 0.62].forEach((x, i) => {
        const mcp = 5 + i * 4;
        lm[mcp] = { x, y: i === 1 ? 0.60 : 0.62 };
        lm[mcp + 1] = { x, y: 0.52 };
        lm[mcp + 3] = { x, y: up[i] ? tipY : 0.65 };
    });
    lm[4] = { x: thumb[0], y: thumb[1] };
    return lm;
}

const classify = (lm) => classifyGestureRaw(lm, 640, 480).key;
const twice = (lm) => { classify(lm); return classify(lm); };
const twoFingers = [true, true, false, false];

beforeEach(() => Object.assign(state, {
    isPinchingLeft: false, isPinchingRight: false, isCursorDragging: false,
    pinchConsecutiveCount: 0, fistStartTime: 0,
    prevScrollMidpointY: null, smoothScrollMidpointY: null
}));

test("open hand moves", () => assert.equal(twice(hand()), "move"));
test("thumb + index is left click", () => assert.equal(twice(hand({ thumb: [0.44, 0.39] })), "click_left"));
test("thumb + middle is right click", () => assert.equal(twice(hand({ thumb: [0.50, 0.39] })), "click_right"));

test("pinch holds slightly past the start distance", () => {
    state.isPinchingLeft = true;
    assert.equal(classify(hand({ thumb: [0.44, 0.4675] })), "click_left");
});

test("two fingers are ready to scroll", () => assert.equal(classify(hand({ up: twoFingers })), "scroll_idle"));

test("two fingers moving up scrolls up", () => {
    classify(hand({ up: twoFingers, tipY: 0.34 }));
    assert.equal(classify(hand({ up: twoFingers, tipY: 0.26 })), "scroll_up");
});

test("two fingers moving down scrolls down", () => {
    classify(hand({ up: twoFingers, tipY: 0.34 }));
    assert.equal(classify(hand({ up: twoFingers, tipY: 0.42 })), "scroll_down");
});

test("held fist drags", async () => {
    const fist = hand({ up: [false, false, false, false] });
    assert.equal(classify(fist), "move");
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(classify(fist), "drag");
});

test("no landmarks means no hand", () =>
    assert.equal(validateHandAndDistance({ landmarks: [] }).reason, "NO_HAND"));
