import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { getPrediction } from "./mlLabel.js";
import { classifyGestureRaw } from "./gestures.js";

const MIN_CONFIDENCE = 0.8;   // needed to START a gesture
const CONFIRM_FRAMES = 3;     // frames in a row to start or end a gesture
const FREEZE_AFTER_MS = 200;  // cursor stays still this long after a pinch

let active = "move", candidate = null, count = 0, missed = 0, freezeUntil = 0;

export function resetMlGesture() {
    active = "move"; candidate = null; count = 0; missed = 0; freezeUntil = 0;
}

const make = (type, label, key, extra = {}) =>
    ({ type, button: null, direction: null, label, key, ...extra });

function scroll(lm) {
    const y = (lm[8].y + lm[12].y) / 2;
    state.smoothScrollMidpointY = state.smoothScrollMidpointY === null
        ? y : 0.4 * y + 0.6 * state.smoothScrollMidpointY;
    if (state.prevScrollMidpointY === null) state.prevScrollMidpointY = state.smoothScrollMidpointY;
    const deltaY = state.smoothScrollMidpointY - state.prevScrollMidpointY;
    const step = CONFIG.scrollDeltaThreshold;
    if (Math.abs(deltaY) > step) {
        const direction = deltaY < 0 ? "up" : "down";
        state.prevScrollMidpointY += deltaY < 0 ? -step : step;
        return make("scroll", "Gesture: Scroll " + direction, "scroll_" + direction,
            { direction, deltaY, freeze: true });
    }
    return make("scroll", "Gesture: Scrolling (Ready)", "scroll_idle", { deltaY: 0, freeze: true });
}

export function classifyWithModel(lm, video, canvas, now) {
    const result = getPrediction(lm, video.videoWidth, video.videoHeight);
    if (!result) return classifyGestureRaw(lm, canvas.width, canvas.height);  // model not loaded

    const seen = ["left_pinch", "right_pinch", "fist", "scroll"].includes(result.label)
        ? result.label : "move";

    if (active !== "move") {
        missed = seen === active ? 0 : missed + 1;
        if (missed >= CONFIRM_FRAMES) {
            if (active.endsWith("pinch")) freezeUntil = now + FREEZE_AFTER_MS;
            active = "move"; candidate = null; count = 0; missed = 0;
            state.fistStartTime = 0;
        }
    } else if (seen !== "move" && result.confidence >= MIN_CONFIDENCE) {
        if (seen !== candidate) {
            candidate = seen; count = 0;
            state.fistStartTime = seen === "fist" ? now : 0;
        }
        count++;
        const heldLongEnough = seen !== "fist" || now - state.fistStartTime >= CONFIG.fistHoldMs;
        if (count >= CONFIRM_FRAMES && heldLongEnough) { active = seen; missed = 0; }
    } else {
        candidate = null; count = 0; state.fistStartTime = 0;
    }

    if (active !== "scroll") {
        state.prevScrollMidpointY = null;
        state.smoothScrollMidpointY = null;
    }
    if (active === "left_pinch")
        return make("click", "Gesture: Left Pinch", "click_left", { button: "left", freeze: true });
    if (active === "right_pinch")
        return make("click", "Gesture: Right Pinch", "click_right", { button: "right", freeze: true });
    if (active === "fist")
        return make("drag", "Gesture: Dragging (Fist)", "drag", { isFist: true });
    if (active === "scroll") return scroll(lm);

    // Freeze while a pinch or fist is still being confirmed, and just after a pinch
    const freeze = (candidate !== null && candidate !== "scroll") || now < freezeUntil;
    return make("move", "Gesture: Moving", "move", { freeze });
}
