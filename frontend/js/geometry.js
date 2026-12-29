import { CONFIG } from "./config.js";

export function calculateDistance(lm1, lm2, width = 1, height = 1) {
    const dx = (lm1.x - lm2.x) * width;
    const dy = (lm1.y - lm2.y) * height;
    return Math.sqrt(dx * dx + dy * dy);
}

export function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
}

export function mapLandmarkToScreen(normX, normY) {
    const mirroredX = 1 - normX;
    const marginX = CONFIG.deadzoneMarginX;
    const marginY = CONFIG.deadzoneMarginY;

    const mappedNormX = clamp((mirroredX - marginX) / (1 - 2 * marginX), 0, 1);
    const mappedNormY = clamp((normY - marginY) / (1 - 2 * marginY), 0, 1);

    return {
        x: mappedNormX * window.innerWidth,
        y: mappedNormY * window.innerHeight
    };
}

export function getPinchThreshold(handSizePx) {
    return Math.max(CONFIG.minPinchThresholdPx, handSizePx * CONFIG.pinchThresholdScale);
}
