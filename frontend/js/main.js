import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { startPipeline } from "./camera.js";
import { updateTelemetryUI, updateCursorVisual, calibrationSamples } from "./ui.js";
import { sfx } from "./sound.js";
import { getBufferedPointerPosition, processGestureEvents } from "./actions.js";
import { backendOpen, backendActive, sendToBackend, toNorm } from "./bridge.js";
import { calculateDistance, clamp, mapLandmarkToScreen, getPinchThreshold } from "./geometry.js";
import { drawLandmarks } from "./drawing.js";
import { validateHandAndDistance, classifyGestureRaw } from "./gestures.js";
import { showPrediction, hidePrediction } from "./mlLabel.js";
import { classifyWithModel, resetMlGesture } from "./mlGesture.js";

// --------------------------------------------------------------------------
// CONFIGURATION & TUNED CONSTANTS
// --------------------------------------------------------------------------

// --------------------------------------------------------------------------
// AUDIO SYNTHESIZER (click feedback)
// --------------------------------------------------------------------------

// --------------------------------------------------------------------------
// ONE EURO FILTER (Casiez et al. 2012)
// --------------------------------------------------------------------------

// --------------------------------------------------------------------------
// GLOBAL PIPELINE STATE
// --------------------------------------------------------------------------
// --------------------------------------------------------------------------
// 3. MATHEMATICAL HELPERS & SCREEN MAPPING
// --------------------------------------------------------------------------


/**
 * Maps camera landmarks to viewport pixels with separate X & Y margins
 * to handle 16:9 screen vs 4:3 camera aspect ratios.
 */

// --------------------------------------------------------------------------
// 9. MAIN REAL-TIME DETECTION LOOP
// --------------------------------------------------------------------------
let lastVideoTime = -1;

function processFrame(now) {
    const video = state.video;
    const canvas = state.canvas;
    const ctx = state.ctx;

    if (video.currentTime === lastVideoTime || video.readyState < 2) return;
    lastVideoTime = video.currentTime;

    // Detect hand landmarks
    const results = state.handLandmarker.detectForVideo(video, now);
    const validation = validateHandAndDistance(results);

    if (validation.isValid) {
        state.gracePeriodFrames = CONFIG.gracePeriodFrames;
        const landmarks = validation.landmarks;
        state.lastValidLandmarks = landmarks;

        showPrediction(landmarks, video.videoWidth, video.videoHeight);

        // 1. Classify gesture
        const gesture = classifyWithModel(landmarks, video, canvas, now);
        state.activeGesture = gesture;
        state.lastValidGesture = gesture;
        if (calibrationSamples) {
            const touch = calculateDistance(landmarks[4], landmarks[8], canvas.width, canvas.height);
            const size = calculateDistance(landmarks[0], landmarks[9], canvas.width, canvas.height);
            calibrationSamples.push(touch / size);
        }
        // 2. Pointer position (midpoint for right pinch, grab point + delta for drag)
        let smoothedCoords;
        if (gesture.type === 'drag') {
            const currentLm9Screen = mapLandmarkToScreen(landmarks[9].x, landmarks[9].y);
            if (!state.isCursorDragging) {
                state.isCursorDragging = true;
                state.dragGrabPoint = getBufferedPointerPosition(CONFIG.dragLookbackMs, state.fistStartTime);
                state.dragStartLm9 = { x: currentLm9Screen.x, y: currentLm9Screen.y };
                state.dragFilterX.reset();
                state.dragFilterY.reset();
            }
            const rawDragX = state.dragGrabPoint.x + (currentLm9Screen.x - state.dragStartLm9.x);
            const rawDragY = state.dragGrabPoint.y + (currentLm9Screen.y - state.dragStartLm9.y);
            const dragSmoothX = state.dragFilterX.filter(rawDragX, now);
            const dragSmoothY = state.dragFilterY.filter(rawDragY, now);
            smoothedCoords = { x: dragSmoothX, y: dragSmoothY };
            state.lastDragCoords = { x: smoothedCoords.x, y: smoothedCoords.y };
        } else {
            if (state.isCursorDragging) {
                if (backendActive() && state.lastDragCoords) {
                    const norm = toNorm(state.lastDragCoords.x, state.lastDragCoords.y);
                    sendToBackend({ type: 'move', x: norm.x, y: norm.y });
                    state.lastDragCoords = null;
                }
                state.isCursorDragging = false;
                state.dragGrabPoint = null;
                state.dragStartLm9 = null;
                state.dragFilterX.reset();
                state.dragFilterY.reset();
                state.filterX.reset();
                state.filterY.reset();
            }
            let pointerX = landmarks[8].x;
            let pointerY = landmarks[8].y;
            if (gesture.type === 'click' && gesture.button === 'right') {
                pointerX = (landmarks[4].x + landmarks[12].x) / 2;
                pointerY = (landmarks[4].y + landmarks[12].y) / 2;
            }
            const rawCoords = mapLandmarkToScreen(pointerX, pointerY);
            const smoothX = state.filterX.filter(rawCoords.x, now);
            const smoothY = state.filterY.filter(rawCoords.y, now);
            smoothedCoords = { x: smoothX, y: smoothY };
        }
        if (gesture.freeze && state.lastValidSmoothedCoords) smoothedCoords = state.lastValidSmoothedCoords;
        state.smoothedCoords = smoothedCoords;
        state.lastValidSmoothedCoords = smoothedCoords;

        // Keep the last ~500 ms of smoothed pointer positions
        state.pointerHistory.push({ x: smoothedCoords.x, y: smoothedCoords.y, t: now });
        state.pointerHistory = state.pointerHistory.filter(p => now - p.t <= CONFIG.pointerHistoryMs);

        // 3. Status label
        updateTelemetryUI(gesture.label, gesture, false);

        // 4. Cursor & DOM events
        updateCursorVisual(smoothedCoords, gesture, now);
        processGestureEvents(gesture, smoothedCoords, now);

        // 5. Landmarks & proximity halo
        drawLandmarks(landmarks, ctx, canvas.width, canvas.height);

    } else if (state.gracePeriodFrames > 0 && state.lastValidLandmarks) {
        // Grace period: tolerate a few dropped frames (visual state only)
        state.gracePeriodFrames--;
        const smoothedCoords = state.lastValidSmoothedCoords;
        const gesture = state.lastValidGesture || state.activeGesture;

        updateCursorVisual(smoothedCoords, gesture, now);
        drawLandmarks(state.lastValidLandmarks, ctx, canvas.width, canvas.height);

    } else {
        // Hand lost
        hidePrediction();
        resetMlGesture();
        if (backendActive() && state.isCursorDragging && state.lastDragCoords) {
            const norm = toNorm(state.lastDragCoords.x, state.lastDragCoords.y);
            sendToBackend({ type: 'move', x: norm.x, y: norm.y });
            state.lastDragCoords = null;
        }

        if (validation.isWarn && validation.landmarks) {
            drawLandmarks(validation.landmarks, ctx, canvas.width, canvas.height);
        } else {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }

        state.cursorEl.style.display = "none";
        updateTelemetryUI(validation.label, null, !!validation.isWarn);

        state.filterX.reset();
        state.filterY.reset();
        state.isPinchingLeft = false;
        state.isPinchingRight = false;
        state.prevScrollMidpointY = null;
        state.smoothScrollMidpointY = null;
        state.lastValidLandmarks = null;
        state.fistStartTime = 0;
        state.pinchConsecutiveCount = 0;
        state.isCursorDragging = false;
        state.dragGrabPoint = null;
        state.dragStartLm9 = null;
        state.dragFilterX.reset();
        state.dragFilterY.reset();
        state.pointerHistory = [];   // stale positions must not be used for a click after the hand returns

        // Release drag and hover if the hand disappears mid-gesture
        if (state.isMouseHeld) {
            const target = state.dragTarget || document;
            const coords = state.lastDragCoords || state.lastValidSmoothedCoords || { x: 0, y: 0 };
            target.dispatchEvent(new MouseEvent('mouseup', {
                bubbles: true,
                cancelable: true,
                view: window,
                clientX: coords.x,
                clientY: coords.y,
                button: 0,
                buttons: 0
            }));
            state.isMouseHeld = false;
            state.dragTarget = null;
            state.lastDragCoords = null;
        }
        if (state.hoveredElement) {
            state.hoveredElement.dispatchEvent(new MouseEvent('mouseout', {
                bubbles: true,
                cancelable: true,
                view: window,
                clientX: 0,
                clientY: 0
            }));
            state.hoveredElement = null;
        }
    }
}
// A worker timer keeps ticking when the tab is hidden or minimized
const ticker = new Worker(URL.createObjectURL(new Blob(
    ["setInterval(() => postMessage(0), 33);"],
    { type: "text/javascript" }
)));

function runFrame() {
    try {
        processFrame(performance.now());
    } catch (err) {
        console.error("Frame error:", err);
    }
}

function predictLoop() {
    ticker.onmessage = runFrame;
}

// Initialize pipeline


startPipeline(predictLoop);

