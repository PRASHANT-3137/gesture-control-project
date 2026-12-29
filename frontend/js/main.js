import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { sfx } from "./sound.js";
import { getBufferedPointerPosition, processGestureEvents } from "./actions.js";
import { backendOpen, backendActive, sendToBackend, toNorm } from "./bridge.js";
import { calculateDistance, clamp, mapLandmarkToScreen, getPinchThreshold } from "./geometry.js";
import { drawLandmarks } from "./drawing.js";
import { validateHandAndDistance, classifyGestureRaw } from "./gestures.js";
import {
    HandLandmarker,
    FilesetResolver
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/vision_bundle.js";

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
let response = 1.2;

function changeResponse(step) {
    response = Math.min(2.2, Math.max(0.2, response + step));
    [state.filterX, state.filterY, state.dragFilterX, state.dragFilterY]
        .forEach(filter => filter.minCutoff = response);
    document.getElementById("response-value").textContent =
        `Response: ${response.toFixed(1)}`;
}

document.getElementById("btn-less").addEventListener("click", () => changeResponse(-0.2));
document.getElementById("btn-more").addEventListener("click", () => changeResponse(0.2));
// Visual-only telemetry updater
function updateTelemetryUI(label, gesture = null, isWarn = false) {
    state.statusText.textContent = label;

    let tone = 'idle';
    let containerState = 'idle';
    if (gesture) {
        if (gesture.type === 'click') {
            tone = gesture.button === 'right' ? 'right-click' : 'click';
            containerState = tone;
        } else if (gesture.type === 'drag') {
            tone = 'drag';
            containerState = 'drag';
        } else if (gesture.type === 'scroll') {
            tone = 'scroll';
            containerState = 'scroll';
        } else {
            tone = 'tracking';
            containerState = 'move';
        }
    } else if (isWarn) {
        tone = 'warn';
    }

    state.statusLabel.dataset.tone = tone;
    state.videoContainer.dataset.state = containerState;

    const isBackendUp = backendOpen();
    state.badgeBackend.textContent = isBackendUp ? 'Bridge: Connected' : 'Bridge: Offline';
    state.badgeBackend.classList.toggle('is-ok', isBackendUp);

    state.badgeControl.textContent = state.controlEnabled ? 'Control: Active' : 'Control: Paused';
    state.badgeControl.classList.toggle('is-ok', state.controlEnabled);
    state.badgeControl.classList.toggle('is-paused', !state.controlEnabled);
}

// --------------------------------------------------------------------------
// 1. INITIALIZE MEDIAPIPE HAND LANDMARKER
// --------------------------------------------------------------------------
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const LANDMARKER_OPTIONS = {
    runningMode: "VIDEO",
    numHands: 1,
    minHandDetectionConfidence: CONFIG.minHandConfidence,
    minHandPresenceConfidence: CONFIG.minHandConfidence,
    minTrackingConfidence: CONFIG.minHandConfidence
};
const btnRetry = document.getElementById("btn-retry");
btnRetry.addEventListener("click", () => initMediaPipe());
let loadAttempts = 0;
async function initMediaPipe() {
    try {
        btnRetry.style.display = "none";
        state.statusText.textContent = "Loading MediaPipe...";

        const vision = await FilesetResolver.forVisionTasks(
            "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/wasm"
        );

        try {
            state.handLandmarker = await HandLandmarker.createFromOptions(vision, {
                baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
                ...LANDMARKER_OPTIONS
            });
        } catch (gpuErr) {
            console.warn("GPU failed, fallback to CPU:", gpuErr);
            state.handLandmarker = await HandLandmarker.createFromOptions(vision, {
                baseOptions: { modelAssetPath: MODEL_URL },
                ...LANDMARKER_OPTIONS
            });
        }

        state.statusText.textContent = "Starting Camera...";
        startWebcam();
    } catch (err) {
        console.error("Initialization error:", err);
        loadAttempts++;
        console.log("Retry attempt", loadAttempts);
        if (loadAttempts <= 3) {
            state.statusText.textContent = `Load failed, retrying (${loadAttempts}/3)...`;
            setTimeout(initMediaPipe, 3000);
        } else {
            state.statusText.textContent = "MediaPipe Load Error";
            btnRetry.style.display = "flex";
        }
    }
}

// --------------------------------------------------------------------------
// 2. START WEBCAM STREAM
// --------------------------------------------------------------------------
async function startWebcam() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        state.statusText.textContent = "Camera Not Supported (use Chrome/HTTPS)";
        return;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }
        });

        state.video.srcObject = stream;

        // { once: true } prevents a second prediction loop if the event fires again
        state.video.addEventListener("loadeddata", () => {
            const vw = state.video.videoWidth || 640;
            const vh = state.video.videoHeight || 480;
            state.canvas.width = vw;
            state.canvas.height = vh;
            // Match the container to the real camera ratio so the skeleton lines up with the video
            state.videoContainer.style.aspectRatio = `${vw} / ${vh}`;

            state.statusText.textContent = "Ready - Show Hand";
            window.requestAnimationFrame(predictLoop);
        }, { once: true });

        await state.video.play();
    } catch (err) {
        console.error("Webcam access error:", err);
        const messages = {
            NotAllowedError: "Camera permission denied. Allow it and reload",
            NotFoundError: "No camera found",
            NotReadableError: "Camera is busy. Close other apps using it"
        };
        state.statusText.textContent = messages[err.name] || `Camera error: ${err.name}`;
    }
}

// --------------------------------------------------------------------------
// 3. MATHEMATICAL HELPERS & SCREEN MAPPING
// --------------------------------------------------------------------------


/**
 * Maps camera landmarks to viewport pixels with separate X & Y margins
 * to handle 16:9 screen vs 4:3 camera aspect ratios.
 */

// --------------------------------------------------------------------------
// 7. CURSOR POSITION & CLASS UPDATE
// --------------------------------------------------------------------------
function updateCursorVisual(coords, gesture, now) {
    let activeX = coords.x;
    let activeY = coords.y;

    // Hold the cursor on the anchor during the first part of a pinch to prevent jitter;
    // after the tap window it follows the hand again.
    if (state.isPinchingLeft || state.isPinchingRight) {
        const pinchDuration = now - state.pinchStartTime;
        if (pinchDuration < CONFIG.clickHoldThresholdMs) {
            activeX = state.pinchAnchorCoords.x;
            activeY = state.pinchAnchorCoords.y;
        }
    }

    state.cursorEl.style.display = 'block';
    state.cursorEl.style.translate = `${activeX}px ${activeY}px`;

    state.cursorEl.className = '';
    if (gesture.type === 'click') {
        if (gesture.button === 'left') state.cursorEl.classList.add('cursor-left-click');
        if (gesture.button === 'right') state.cursorEl.classList.add('cursor-right-click');
    } else if (gesture.type === 'drag') {
        state.cursorEl.classList.add('cursor-drag');
    } else if (gesture.type === 'scroll') {
        state.cursorEl.classList.add('cursor-scroll');
    }
}

// --------------------------------------------------------------------------
// 9. MAIN REAL-TIME DETECTION LOOP
// --------------------------------------------------------------------------
let calibrationSamples = null;   // an array only while measuring
const btnCalibrate = document.getElementById("btn-calibrate");
const savedScale = Number(localStorage.getItem("pinchScale"));
if (savedScale >= 0.25 && savedScale <= 0.5) {
    CONFIG.pinchThresholdScale = savedScale;
}

btnCalibrate.addEventListener("click", () => {
    if (state.calibrating) return;
    state.calibrating = true;
    btnCalibrate.textContent = "Pinch and hold...";

    setTimeout(() => {
        calibrationSamples = [];
        btnCalibrate.textContent = "Measuring...";
        setTimeout(finishCalibration, 2000);
    }, 2000);
});

function finishCalibration() {
    const samples = calibrationSamples.sort((a, b) => a - b);
    calibrationSamples = null;
    const median = samples[Math.floor(samples.length / 2)];

    if (samples.length >= 20 && median < 0.35) {
        CONFIG.pinchThresholdScale = clamp(median * 1.8, 0.25, 0.5);
        localStorage.setItem("pinchScale", CONFIG.pinchThresholdScale);
        btnCalibrate.textContent = `Done (${CONFIG.pinchThresholdScale.toFixed(2)}). Open hand`;
    } else {
        btnCalibrate.textContent = "Failed. Open hand, retry";
    }

    // Short wait so releasing the pinch doesn't click
    setTimeout(() => state.calibrating = false, 1500);
}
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

        // 1. Classify gesture
        const gesture = classifyGestureRaw(landmarks, canvas.width, canvas.height);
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
function scheduleNextFrame() {
    if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
        state.video.requestVideoFrameCallback(predictLoop);
    } else {
        window.requestAnimationFrame(predictLoop);   // fallback for older browsers
    }
}
function predictLoop() {
    try {
        processFrame(performance.now());
    } catch (err) {
        // One bad frame must not stop tracking for good
        console.error("Frame error:", err);
    }
    scheduleNextFrame();
}

// --------------------------------------------------------------------------
// 10. INTERACTIVE TEST BUTTONS
// --------------------------------------------------------------------------
let count = 0;
const btnCounter = document.getElementById("btn-counter");
const counterValue = btnCounter.querySelector(".btn-count");
btnCounter.addEventListener("click", () => {
    count++;
    counterValue.textContent = count;
});

let toggled = false;
const btnToggle = document.getElementById("btn-toggle");
const togglePill = btnToggle.querySelector(".toggle-pill");
btnToggle.addEventListener("click", () => {
    toggled = !toggled;
    btnToggle.classList.toggle("is-on", toggled);
    togglePill.textContent = toggled ? "ON" : "OFF";
});

let rightCount = 0;
const btnRight = document.getElementById("btn-right");
const rightValue = btnRight.querySelector(".btn-count");
let rightFlashTimer = null;
function onRightClickTriggered(e) {
    if (e) e.preventDefault();
    rightCount++;
    rightValue.textContent = rightCount;
    btnRight.classList.add("is-triggered");
    clearTimeout(rightFlashTimer);
    rightFlashTimer = setTimeout(() => {
        btnRight.classList.remove("is-triggered");
    }, 350);
}
btnRight.addEventListener("contextmenu", onRightClickTriggered);

// Draggable test box
const dragBox = document.getElementById("drag-box");
let isBoxDragging = false;
let startBoxX = 0, startBoxY = 0;
let currentBoxX = 0, currentBoxY = 0;

dragBox.addEventListener("mousedown", (e) => {
    isBoxDragging = true;
    startBoxX = e.clientX - currentBoxX;
    startBoxY = e.clientY - currentBoxY;
    dragBox.classList.add("is-dragging");
});

document.addEventListener("mousemove", (e) => {
    if (!isBoxDragging) return;
    currentBoxX = e.clientX - startBoxX;
    currentBoxY = e.clientY - startBoxY;
    dragBox.style.transform = `translate(${currentBoxX}px, ${currentBoxY}px)`;
});

document.addEventListener("mouseup", () => {
    if (isBoxDragging) {
        isBoxDragging = false;
        dragBox.classList.remove("is-dragging");
    }
});
document.getElementById("btn-reset").addEventListener("click", () => {
    // Click counters
    count = 0;
    rightCount = 0;
    counterValue.textContent = count;
    rightValue.textContent = rightCount;

    // Toggle switch
    toggled = false;
    btnToggle.classList.remove("is-on");
    togglePill.textContent = "OFF";

    // Drag box and scroll list
    currentBoxX = 0;
    currentBoxY = 0;
    dragBox.style.transform = "";
    document.getElementById("test-scroll-area").scrollTop = 0;
});
// Unlock Web Audio on first trusted user interaction
function unlockAudio(e) {
    if (e && e.isTrusted) {
        sfx.init();
        window.removeEventListener('click', unlockAudio);
        window.removeEventListener('touchstart', unlockAudio);
        window.removeEventListener('keydown', unlockAudio);
    }
}
window.addEventListener('click', unlockAudio);
window.addEventListener('touchstart', unlockAudio);
window.addEventListener('keydown', unlockAudio);

// Initialize pipeline
initMediaPipe();
