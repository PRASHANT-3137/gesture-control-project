import {
    HandLandmarker,
    FilesetResolver
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/vision_bundle.js";

// --------------------------------------------------------------------------
// CONFIGURATION & TUNED CONSTANTS
// --------------------------------------------------------------------------
const CONFIG = {
    minHandConfidence: 0.50,
    minPalmNorm: 0.03,           // Minimum distance (hand too far)
    maxPalmNorm: 0.55,           // Maximum distance (hand too close)
    minHandShapeRatio: 0.3,      // Minimum hand length-to-width ratio
    maxHandShapeRatio: 5.0,      // Maximum hand length-to-width ratio
    fingerExtensionRatio: 1.15,  // Tip-to-wrist must exceed PIP-to-wrist * ratio
    minPinchThresholdPx: 28,     // Minimum pinch threshold in canvas pixels
    pinchThresholdScale: 0.38,   // Dynamic pinch threshold = palmSize * 0.38
    pinchReleaseMultiplier: 1.3, // Release threshold = engage * 1.3
    pinchConsecutiveFrames: 2,   // Consecutive frames to start pinch
    pinchButtonMargin: 0.75,     // Closer finger must be < 75% of the other's distance to win instantly
    pinchDisambiguationFrames: 5,// Extra frames to wait when left/right is ambiguous
    firmPinchRatio: 0.6,         // Firm pinch (tight touch) is never turned into a fist/drag
    gracePeriodFrames: 3,        // Dropped frames absorbed before hiding cursor

    // Screen deadzone margins (compensated for 16:9 vs 4:3 aspect ratio)
    deadzoneMarginX: 0.12,
    deadzoneMarginY: 0.08,

    // One Euro Filter parameters
    oneEuroMinCutoff: 1.2,
    oneEuroBeta: 0.045,
    oneEuroDCutoff: 1.0,

    // Click timing & interaction
    clickHoldThresholdMs: 800,   // Max tap duration; longer holds produce no click on release
    pinchDebounceMs: 200,        // Cooldown after pinch release before starting next pinch
    clickLookbackMs: 120,        // Pointer history lookback for pinch anchor
    dragLookbackMs: 200,         // Pointer history lookback for fist drag grab point
    fistHoldMs: 150,             // Continuous hold time before fist becomes drag
    scrollSpeedMultiplier: 40,
    scrollDeltaThreshold: 0.015,
    scrollSendIntervalMs: 120,   // Minimum interval between backend scroll messages
    scrollInverted: false,

    // Pointer history
    pointerHistoryMs: 500,       // How long to keep smoothed positions
    pointerHistoryMaxGapMs: 150  // Max allowed gap when looking up a past position
};

// --------------------------------------------------------------------------
// AUDIO SYNTHESIZER (click feedback)
// --------------------------------------------------------------------------
class SoundFX {
    constructor() {
        this.ctx = null;
        this.muted = false;
    }
    init() {
        if (!this.ctx) {
            this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (this.ctx.state === 'suspended') {
            this.ctx.resume();
        }
    }
    playClick(freq = 800) {
        try {
            if (this.muted || !this.ctx || this.ctx.state === 'suspended') return;
            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(300, this.ctx.currentTime + 0.03);

            gain.gain.setValueAtTime(0.12, this.ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.03);

            osc.connect(gain);
            gain.connect(this.ctx.destination);
            osc.start();
            osc.stop(this.ctx.currentTime + 0.03);
        } catch (e) {
            // Audio autoplay policy fallback
        }
    }
}
const sfx = new SoundFX();
const btnMute = document.getElementById("btn-mute");
btnMute.addEventListener("click", () => {
    sfx.muted = !sfx.muted;
    btnMute.textContent = sfx.muted ? "Sound: Off" : "Sound: On";
});

// --------------------------------------------------------------------------
// ONE EURO FILTER (Casiez et al. 2012)
// --------------------------------------------------------------------------
class OneEuroFilter {
    constructor(minCutoff = 1.0, beta = 0.0, dCutoff = 1.0) {
        this.minCutoff = minCutoff;
        this.beta = beta;
        this.dCutoff = dCutoff;
        this.xPrev = null;
        this.dxPrev = 0;
        this.tPrev = null;
    }

    alpha(cutoff, dt) {
        const tau = 1.0 / (2 * Math.PI * cutoff);
        return 1.0 / (1.0 + tau / dt);
    }

    filter(x, timestamp) {
        if (this.tPrev === null) {
            this.xPrev = x;
            this.dxPrev = 0;
            this.tPrev = timestamp;
            return x;
        }

        const dt = Math.max((timestamp - this.tPrev) / 1000.0, 0.001);
        this.tPrev = timestamp;

        const dx = (x - this.xPrev) / dt;
        const alphaD = this.alpha(this.dCutoff, dt);
        const dxHat = alphaD * dx + (1 - alphaD) * this.dxPrev;
        this.dxPrev = dxHat;

        const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
        const alphaHat = this.alpha(cutoff, dt);
        const xHat = alphaHat * x + (1 - alphaHat) * this.xPrev;
        this.xPrev = xHat;

        return xHat;
    }

    reset() {
        this.xPrev = null;
        this.dxPrev = 0;
        this.tPrev = null;
    }
}

// --------------------------------------------------------------------------
// GLOBAL PIPELINE STATE
// --------------------------------------------------------------------------
const state = {
    handLandmarker: null,
    video: document.getElementById("webcam-video"),
    videoContainer: document.getElementById("video-container"),
    canvas: document.getElementById("output-canvas"),
    ctx: document.getElementById("output-canvas").getContext("2d"),
    cursorEl: document.getElementById("cursor"),
    statusLabel: document.getElementById("status-label"),
    statusText: document.getElementById("status-text"),
    badgeBackend: document.getElementById("badge-backend"),
    badgeControl: document.getElementById("badge-control"),

    // 1€ filter instances
    filterX: new OneEuroFilter(CONFIG.oneEuroMinCutoff, CONFIG.oneEuroBeta, CONFIG.oneEuroDCutoff),
    filterY: new OneEuroFilter(CONFIG.oneEuroMinCutoff, CONFIG.oneEuroBeta, CONFIG.oneEuroDCutoff),
    dragFilterX: new OneEuroFilter(CONFIG.oneEuroMinCutoff, CONFIG.oneEuroBeta, CONFIG.oneEuroDCutoff),
    dragFilterY: new OneEuroFilter(CONFIG.oneEuroMinCutoff, CONFIG.oneEuroBeta, CONFIG.oneEuroDCutoff),

    // Pinch stability & coordinate anchor
    isPinchingLeft: false,
    isPinchingRight: false,
    pinchStartTime: 0,
    pinchAnchorCoords: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    pinchConsecutiveCount: 0,
    fistStartTime: 0,

    // Drag and hover tracking
    isMouseHeld: false,
    dragTarget: null,
    hoveredElement: null,
    isCursorDragging: false,
    dragGrabPoint: null,
    dragStartLm9: null,
    controlEnabled: true,
    lastDragCoords: null,

    // Pointer history buffer
    pointerHistory: [],

    // Smoothed coordinates
    smoothedCoords: { x: window.innerWidth / 2, y: window.innerHeight / 2 },

    // Grace period buffer (absorbs 3 dropped frames)
    gracePeriodFrames: 0,
    lastValidLandmarks: null,
    lastValidSmoothedCoords: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    lastValidGesture: null,

    // Scroll velocity baseline
    prevScrollMidpointY: null,
    smoothScrollMidpointY: null,

    // Active gesture
    activeGesture: { type: 'move', button: null, direction: null, label: 'Gesture: Moving' }
};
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
function calculateDistance(lm1, lm2, width = 1, height = 1) {
    const dx = (lm1.x - lm2.x) * width;
    const dy = (lm1.y - lm2.y) * height;
    return Math.sqrt(dx * dx + dy * dy);
}

function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
}

/**
 * Maps camera landmarks to viewport pixels with separate X & Y margins
 * to handle 16:9 screen vs 4:3 camera aspect ratios.
 */
function mapLandmarkToScreen(normX, normY) {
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

// --------------------------------------------------------------------------
// 4. HAND & DISTANCE VALIDATION
// --------------------------------------------------------------------------
function validateHandAndDistance(results) {
    if (!results.landmarks || results.landmarks.length === 0 || results.landmarks[0].length !== 21) {
        return { isValid: false, reason: "NO_HAND", label: "No Hand Detected" };
    }

    const lm = results.landmarks[0];
    const wrist = lm[0];
    const indexMcp = lm[5];
    const middleTip = lm[12];
    const pinkyMcp = lm[17];
    const middleMcp = lm[9];


    // Camera shape correction (4:3 camera = 1.33)
    const aspect = state.canvas.width / state.canvas.height;
    // 2. Hand distance / size validation
    const palmLengthNorm = calculateDistance(wrist, middleMcp, aspect);
    if (palmLengthNorm < CONFIG.minPalmNorm) {
        return { isValid: false, isWarn: true, reason: "TOO_FAR", landmarks: lm, label: "Move Hand Closer" };
    }
    if (palmLengthNorm > CONFIG.maxPalmNorm) {
        return { isValid: false, isWarn: true, reason: "TOO_CLOSE", landmarks: lm, label: "Move Hand Back" };
    }

    // 3. Shape ratio check
    const handWidth = calculateDistance(indexMcp, pinkyMcp, aspect);
    const handLength = calculateDistance(wrist, middleTip, aspect);
    const shapeRatio = handLength / (handWidth || 0.0001);

    if (shapeRatio < CONFIG.minHandShapeRatio || shapeRatio > CONFIG.maxHandShapeRatio) {
        return { isValid: false, reason: "NON_HAND_RATIO", label: "No Hand Detected" };
    }

    return {
        isValid: true,
        landmarks: lm,
        palmLengthNorm: palmLengthNorm
    };
}

// --------------------------------------------------------------------------
// 5. GESTURE CLASSIFIER & PINCH / FIST DISAMBIGUATION
// --------------------------------------------------------------------------
function getPinchThreshold(handSizePx) {
    return Math.max(CONFIG.minPinchThresholdPx, handSizePx * CONFIG.pinchThresholdScale);
}
function classifyGestureRaw(lm, canvasW, canvasH) {
    const wrist = lm[0];
    const thumbTip = lm[4];
    const indexTip = lm[8];
    const indexPip = lm[6];
    const middleTip = lm[12];
    const middlePip = lm[10];
    const middleMcp = lm[9];
    const ringTip = lm[16];
    const ringPip = lm[14];
    const pinkyTip = lm[20];
    const pinkyPip = lm[18];

    // Finger extension calculations
    const isIndexExtended = calculateDistance(indexTip, wrist, canvasW, canvasH) > calculateDistance(indexPip, wrist, canvasW, canvasH) * CONFIG.fingerExtensionRatio;
    const isMiddleExtended = calculateDistance(middleTip, wrist, canvasW, canvasH) > calculateDistance(middlePip, wrist, canvasW, canvasH) * CONFIG.fingerExtensionRatio;
    const isRingExtended = calculateDistance(ringTip, wrist, canvasW, canvasH) > calculateDistance(ringPip, wrist, canvasW, canvasH) * CONFIG.fingerExtensionRatio;
    const isPinkyExtended = calculateDistance(pinkyTip, wrist, canvasW, canvasH) > calculateDistance(pinkyPip, wrist, canvasW, canvasH) * CONFIG.fingerExtensionRatio;

    // Tight fist check: all 4 fingers curled toward wrist
    const isAllFingersCurled = (!isIndexExtended && !isMiddleExtended && !isRingExtended && !isPinkyExtended);

    // Stricter fist entry: tip-to-wrist distance less than own PIP-to-wrist distance
    const isIndexStrictlyCurled = calculateDistance(indexTip, wrist, canvasW, canvasH) < calculateDistance(indexPip, wrist, canvasW, canvasH);
    const isMiddleStrictlyCurled = calculateDistance(middleTip, wrist, canvasW, canvasH) < calculateDistance(middlePip, wrist, canvasW, canvasH);
    const isRingStrictlyCurled = calculateDistance(ringTip, wrist, canvasW, canvasH) < calculateDistance(ringPip, wrist, canvasW, canvasH);
    const isPinkyStrictlyCurled = calculateDistance(pinkyTip, wrist, canvasW, canvasH) < calculateDistance(pinkyPip, wrist, canvasW, canvasH);
    const isAllFingersStrictlyCurled = (isIndexStrictlyCurled && isMiddleStrictlyCurled && isRingStrictlyCurled && isPinkyStrictlyCurled);

    const now = performance.now();

    // Pinch geometry (computed first so a firm pinch can outrank the fist check)
    const handSizePx = calculateDistance(wrist, middleMcp, canvasW, canvasH);
    const dynamicPinchThreshold = getPinchThreshold(handSizePx);
    const releaseThreshold = dynamicPinchThreshold * CONFIG.pinchReleaseMultiplier;

    const distThumbIndex = calculateDistance(thumbTip, indexTip, canvasW, canvasH);
    const distThumbMiddle = calculateDistance(thumbTip, middleTip, canvasW, canvasH);

    const isPinchActive = state.isPinchingLeft || state.isPinchingRight;
    const activePinchDist = state.isPinchingLeft ? distThumbIndex : distThumbMiddle;
    const isFirmPinch = isPinchActive && activePinchDist < dynamicPinchThreshold * CONFIG.firmPinchRatio;

    if (state.isCursorDragging) {
        // While dragging: stay in 'drag' as long as the fingers stay curled
        if (isAllFingersCurled) {
            return {
                type: 'drag',
                button: null,
                direction: null,
                label: 'Gesture: Dragging (Fist)',
                key: 'drag',
                isFist: true
            };
        } else {
            state.fistStartTime = 0;
        }
    } else {
        // Not dragging: start the timer only while ALL FOUR fingers are strictly curled,
        // and never while a firm pinch is in progress (so a click is not turned into a drag)
        if (isAllFingersStrictlyCurled && !isFirmPinch) {
            if (!state.fistStartTime) {
                state.fistStartTime = now;
            }
            if (now - state.fistStartTime >= CONFIG.fistHoldMs) {
                return {
                    type: 'drag',
                    button: null,
                    direction: null,
                    label: 'Gesture: Dragging (Fist)',
                    key: 'drag',
                    isFist: true
                };
            }
        } else {
            state.fistStartTime = 0;
        }
    }

    // 1. Pinch detection
    // Once a pinch button is locked, keep it while its own thumb distance stays below the release threshold.
    if (state.isPinchingLeft) {
        if (distThumbIndex < releaseThreshold) {
            return {
                type: 'click',
                button: 'left',
                direction: null,
                label: 'Gesture: Left Pinch',
                key: 'click_left',
                distThumbIndex,
                dynamicPinchThreshold: releaseThreshold
            };
        }
        state.pinchConsecutiveCount = 0;
    } else if (state.isPinchingRight) {
        if (distThumbMiddle < releaseThreshold) {
            return {
                type: 'click',
                button: 'right',
                direction: null,
                label: 'Gesture: Right Pinch',
                key: 'click_right',
                distThumbMiddle,
                dynamicPinchThreshold: releaseThreshold
            };
        }
        state.pinchConsecutiveCount = 0;
    } else {
        const isThumbIndexPinchCandidate = distThumbIndex < dynamicPinchThreshold;
        const isThumbMiddlePinchCandidate = distThumbMiddle < dynamicPinchThreshold;

        if (isThumbIndexPinchCandidate || isThumbMiddlePinchCandidate) {
            state.pinchConsecutiveCount = (state.pinchConsecutiveCount || 0) + 1;

            if (state.pinchConsecutiveCount >= CONFIG.pinchConsecutiveFrames) {
                // Index and middle tips sit next to each other, so the thumb is often close to both.
                // Commit to a button only when one is clearly closer (or after waiting a few frames).
                const closer = Math.min(distThumbIndex, distThumbMiddle);
                const farther = Math.max(distThumbIndex, distThumbMiddle);
                const isClearWinner = (isThumbIndexPinchCandidate !== isThumbMiddlePinchCandidate)
                    || closer < farther * CONFIG.pinchButtonMargin;
                const waitedLongEnough = state.pinchConsecutiveCount >=
                    CONFIG.pinchConsecutiveFrames + CONFIG.pinchDisambiguationFrames;

                if (isClearWinner || waitedLongEnough) {
                    if (distThumbMiddle < distThumbIndex) {
                        return {
                            type: 'click',
                            button: 'right',
                            direction: null,
                            label: 'Gesture: Right Pinch',
                            key: 'click_right',
                            distThumbMiddle,
                            dynamicPinchThreshold
                        };
                    } else {
                        return {
                            type: 'click',
                            button: 'left',
                            direction: null,
                            label: 'Gesture: Left Pinch',
                            key: 'click_left',
                            distThumbIndex,
                            dynamicPinchThreshold
                        };
                    }
                }
            }
        } else {
            state.pinchConsecutiveCount = 0;
        }
    }

    // 2. Two-finger scroll (index + middle extended, ring + pinky folded)
    if (isIndexExtended && isMiddleExtended && !isRingExtended && !isPinkyExtended) {
        const midpointY = (indexTip.y + middleTip.y) / 2;

        if (state.smoothScrollMidpointY === null) {
            state.smoothScrollMidpointY = midpointY;
        } else {
            state.smoothScrollMidpointY = 0.4 * midpointY + 0.6 * state.smoothScrollMidpointY;
        }

        if (state.prevScrollMidpointY === null) {
            state.prevScrollMidpointY = state.smoothScrollMidpointY;
        }

        const deltaY = state.smoothScrollMidpointY - state.prevScrollMidpointY;

        if (deltaY < -CONFIG.scrollDeltaThreshold) {
            state.prevScrollMidpointY -= CONFIG.scrollDeltaThreshold;
            return {
                type: 'scroll',
                button: null,
                direction: 'up',
                deltaY: deltaY,
                label: 'Gesture: Scroll Up',
                key: 'scroll_up'
            };
        } else if (deltaY > CONFIG.scrollDeltaThreshold) {
            state.prevScrollMidpointY += CONFIG.scrollDeltaThreshold;
            return {
                type: 'scroll',
                button: null,
                direction: 'down',
                deltaY: deltaY,
                label: 'Gesture: Scroll Down',
                key: 'scroll_down'
            };
        }

        return {
            type: 'scroll',
            button: null,
            direction: null,
            deltaY: 0,
            label: 'Gesture: Scrolling (Ready)',
            key: 'scroll_idle'
        };
    } else {
        state.prevScrollMidpointY = null;
        state.smoothScrollMidpointY = null;
    }

    // 3. Default cursor move
    return {
        type: 'move',
        button: null,
        direction: null,
        label: 'Gesture: Moving',
        key: 'move'
    };
}

// --------------------------------------------------------------------------
// 6. SYNTHETIC DOM INTERACTION & DISCRETE CLICK STATE MACHINE
// --------------------------------------------------------------------------
let lastPinchReleaseTime = 0;

function getBufferedPointerPosition(msAgo, referenceTime = performance.now()) {
    const targetT = referenceTime - msAgo;
    if (!state.pointerHistory || state.pointerHistory.length === 0) {
        return { x: state.smoothedCoords.x, y: state.smoothedCoords.y };
    }
    let closest = state.pointerHistory[0];
    let minDiff = Math.abs(closest.t - targetT);
    for (let i = 1; i < state.pointerHistory.length; i++) {
        const diff = Math.abs(state.pointerHistory[i].t - targetT);
        if (diff < minDiff) {
            minDiff = diff;
            closest = state.pointerHistory[i];
        }
    }
    // If the nearest sample is too far from the requested time, use the current position instead
    if (minDiff > CONFIG.pointerHistoryMaxGapMs) {
        return { x: state.smoothedCoords.x, y: state.smoothedCoords.y };
    }
    return { x: closest.x, y: closest.y };
}

function triggerNativeClickAt(x, y, button = 'left') {
    state.clickFlash = { button, until: performance.now() + 400 };
    window.dispatchEvent(new CustomEvent('gesture-click', {
        detail: { x, y, button }
    }));

    let elem = document.elementFromPoint(x, y);
    if (!elem) return;

    // Target the clickable container if text/icon was hit
    const targetBtn = elem.closest('button, a, input, select, textarea') || elem;

    // Spawn visual ripple at click coordinates
    const ripple = document.createElement('div');
    ripple.className = 'click-ripple' + (button === 'right' ? ' right' : '');
    ripple.style.left = `${x}px`;
    ripple.style.top = `${y}px`;
    document.body.appendChild(ripple);
    setTimeout(() => ripple.remove(), 400);

    if (button === 'left') {
        sfx.playClick(800);
    } else if (button === 'right') {
        sfx.playClick(1100);
    }

    if (backendActive()) {
        return;
    }

    if (button === 'left') {
        const mouseParams = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window, button: 0 };
        targetBtn.dispatchEvent(new MouseEvent('mousedown', mouseParams));
        targetBtn.dispatchEvent(new MouseEvent('mouseup', mouseParams));
        targetBtn.dispatchEvent(new MouseEvent('click', mouseParams));
        if (typeof targetBtn.focus === 'function') targetBtn.focus();
    } else if (button === 'right') {
        const mouseParams = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window, button: 2, buttons: 2 };
        targetBtn.dispatchEvent(new MouseEvent('mousedown', mouseParams));
        targetBtn.dispatchEvent(new MouseEvent('mouseup', mouseParams));
        targetBtn.dispatchEvent(new MouseEvent('contextmenu', mouseParams));
    }
}

function getScrollableAncestor(elem) {
    let curr = elem;
    while (curr && curr !== document.body && curr !== document.documentElement) {
        const style = window.getComputedStyle(curr);
        const overflowY = style.overflowY;
        if ((overflowY === 'auto' || overflowY === 'scroll') && curr.scrollHeight > curr.clientHeight) {
            return curr;
        }
        curr = curr.parentElement;
    }
    return null;
}

function handleScrollAction(direction, coords, deltaY = CONFIG.scrollDeltaThreshold) {
    if (!direction) return;
    if (backendActive()) return;
    let effectiveDirection = direction;
    if (CONFIG.scrollInverted) {
        effectiveDirection = direction === 'up' ? 'down' : 'up';
    }
    const speed = Math.min(3, Math.abs(deltaY) / CONFIG.scrollDeltaThreshold);
    const step = CONFIG.scrollSpeedMultiplier * speed;
    const amount = effectiveDirection === 'up' ? -step : step;
    let target = null;
    if (coords) {
        const elem = document.elementFromPoint(coords.x, coords.y);
        target = getScrollableAncestor(elem);
    }

    if (target) {
        target.scrollBy({ top: amount, behavior: 'auto' });
    } else {
        window.scrollBy({ top: amount, behavior: 'auto' });
    }
}

function updateHoverState(coords) {
    const elem = document.elementFromPoint(coords.x, coords.y);
    if (elem !== state.hoveredElement) {
        if (state.hoveredElement) {
            state.hoveredElement.dispatchEvent(new MouseEvent('mouseout', {
                bubbles: true,
                cancelable: true,
                view: window,
                clientX: coords.x,
                clientY: coords.y,
                relatedTarget: elem
            }));
        }
        if (elem) {
            elem.dispatchEvent(new MouseEvent('mouseover', {
                bubbles: true,
                cancelable: true,
                view: window,
                clientX: coords.x,
                clientY: coords.y,
                relatedTarget: state.hoveredElement
            }));
            elem.dispatchEvent(new MouseEvent('mouseenter', {
                bubbles: false,
                cancelable: false,
                view: window,
                clientX: coords.x,
                clientY: coords.y,
                relatedTarget: state.hoveredElement
            }));
        }
        state.hoveredElement = elem;
    }

    if (!state.isMouseHeld && elem) {
        elem.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: coords.x,
            clientY: coords.y,
            button: 0,
            buttons: 0
        }));
    }
}

/**
 * State machine for discrete clicks, hold-to-drag, and pointer events
 */
function processGestureEvents(gesture, coords, now) {
    if (!state.controlEnabled || state.calibrating) {
        // Drop the box if a drag was in progress
        if (state.isMouseHeld) {
            const target = state.dragTarget || document;
            const point = state.lastDragCoords || coords;
            target.dispatchEvent(new MouseEvent('mouseup', {
                bubbles: true,
                view: window,
                clientX: point.x,
                clientY: point.y
            }));
            state.isMouseHeld = false;
            state.dragTarget = null;
        }
        // Forget any pinch so it can't click later
        state.isPinchingLeft = false;
        state.isPinchingRight = false;
        return;   // ignore all gestures while paused
    }
    if (backendActive() && state.isMouseHeld) {
        const target = state.dragTarget || document;
        const releaseCoords = state.lastDragCoords || coords;
        target.dispatchEvent(new MouseEvent('mouseup', {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: releaseCoords.x,
            clientY: releaseCoords.y,
            button: 0,
            buttons: 0
        }));
        state.isMouseHeld = false;
        state.dragTarget = null;
    }

    // Hover + mousemove on every cursor update (only when the backend is not active)
    if (!backendActive()) {
        updateHoverState(coords);
    }

    const isFist = gesture.type === 'drag' || gesture.isFist;

    // A. Left pinch
    if (gesture.type === 'click' && gesture.button === 'left' && !isFist) {
        // Ignore accidental left pinch if a pinch was just released
        if (now - lastPinchReleaseTime > CONFIG.pinchDebounceMs && !state.isPinchingLeft && !state.isPinchingRight) {
            state.isPinchingLeft = true;
            state.pinchStartTime = now;
            state.pinchAnchorCoords = getBufferedPointerPosition(CONFIG.clickLookbackMs, now);
        }
    } else {
        if (state.isPinchingLeft) {
            const duration = now - state.pinchStartTime;
            if (duration < CONFIG.clickHoldThresholdMs && !isFist) {
                triggerNativeClickAt(state.pinchAnchorCoords.x, state.pinchAnchorCoords.y, 'left');
                lastPinchReleaseTime = now;
            }
            state.isPinchingLeft = false;
        }
    }

    // B. Right pinch
    if (gesture.type === 'click' && gesture.button === 'right' && !isFist) {
        if (now - lastPinchReleaseTime > CONFIG.pinchDebounceMs && !state.isPinchingRight && !state.isPinchingLeft) {
            state.isPinchingRight = true;
            state.pinchStartTime = now;
            state.pinchAnchorCoords = getBufferedPointerPosition(CONFIG.clickLookbackMs, now);
        }
    } else {
        if (state.isPinchingRight) {
            const duration = now - state.pinchStartTime;
            if (duration < CONFIG.clickHoldThresholdMs && !isFist) {
                triggerNativeClickAt(state.pinchAnchorCoords.x, state.pinchAnchorCoords.y, 'right');
                lastPinchReleaseTime = now;
            }
            state.isPinchingRight = false;
        }
    }

    // C. Scroll
    if (gesture.type === 'scroll' && gesture.direction) {
        handleScrollAction(gesture.direction, coords, gesture.deltaY);
    }

    // D. Drag (only when the backend is not active)
    if (!backendActive()) {
        if (gesture.type === 'drag') {
            if (!state.isMouseHeld) {
                state.isMouseHeld = true;
                state.dragTarget = document.elementFromPoint(coords.x, coords.y) || document.body;
                state.dragTarget.dispatchEvent(new MouseEvent('mousedown', {
                    bubbles: true,
                    cancelable: true,
                    view: window,
                    clientX: coords.x,
                    clientY: coords.y,
                    button: 0,
                    buttons: 1
                }));
            }
            document.dispatchEvent(new MouseEvent('mousemove', {
                bubbles: true,
                cancelable: true,
                view: window,
                clientX: coords.x,
                clientY: coords.y,
                button: 0,
                buttons: 1
            }));
        } else {
            if (state.isMouseHeld) {
                const target = state.dragTarget || document;
                const releaseCoords = state.lastDragCoords || coords;
                target.dispatchEvent(new MouseEvent('mouseup', {
                    bubbles: true,
                    cancelable: true,
                    view: window,
                    clientX: releaseCoords.x,
                    clientY: releaseCoords.y,
                    button: 0,
                    buttons: 0
                }));
                state.isMouseHeld = false;
                state.dragTarget = null;
                state.lastDragCoords = null;
            }
        }
    }

    // Global CustomEvent for external consumers
    window.dispatchEvent(new CustomEvent('gesture', {
        detail: {
            type: gesture.type,
            button: gesture.button,
            direction: gesture.direction,
            deltaY: gesture.deltaY,
            x: coords.x,
            y: coords.y,
            isPinching: state.isPinchingLeft || state.isPinchingRight,
            isDragging: gesture.type === 'drag',
            timestamp: now
        }
    }));
}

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
// 8. CANVAS DRAWING (SKELETON, COLOR CODING & PROXIMITY HALOS)
// --------------------------------------------------------------------------
const HAND_CONNECTIONS = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17]
];

function drawCanvasBadge(ctx, text, cx, cy, fillColor) {
    ctx.save();
    ctx.scale(-1, 1);
    ctx.font = "600 12px 'IBM Plex Mono', monospace";
    const padX = 8;
    const textW = ctx.measureText(text).width;
    const boxW = textW + padX * 2;
    const boxH = 22;
    const x = -cx - boxW / 2;
    const y = cy - boxH / 2;

    ctx.fillStyle = "rgba(11, 13, 17, 0.88)";
    ctx.strokeStyle = fillColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = fillColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, -cx, cy + 0.5);
    ctx.restore();
}

function drawLandmarks(landmarks, ctx, canvasW, canvasH) {
    ctx.save();
    ctx.clearRect(0, 0, canvasW, canvasH);

    // Mirror canvas horizontally to align with the mirrored webcam
    ctx.translate(canvasW, 0);
    ctx.scale(-1, 1);

    // 1. Skeleton connections
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(46, 230, 166, 0.55)";
    ctx.lineCap = "round";

    for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
        const p1 = landmarks[startIdx];
        const p2 = landmarks[endIdx];
        ctx.beginPath();
        ctx.moveTo(p1.x * canvasW, p1.y * canvasH);
        ctx.lineTo(p2.x * canvasW, p2.y * canvasH);
        ctx.stroke();
    }

    // 2. 21 landmark nodes
    for (let i = 0; i < landmarks.length; i++) {
        const lm = landmarks[i];
        const px = lm.x * canvasW;
        const py = lm.y * canvasH;

        let radius = 3.5;
        let color = "#cbd5e1";

        if (i === 8) {
            radius = 6.5;
            color = "#2ee6a6"; // Index tip (mint)
        } else if (i === 4) {
            radius = 6;
            color = "#ff5c5c"; // Thumb tip (coral)
        } else if (i === 12) {
            radius = 6;
            color = "#a78bfa"; // Middle tip (violet)
        }

        // Precision outer ring for key fingertips
        if (i === 8 || i === 4 || i === 12) {
            ctx.beginPath();
            ctx.arc(px, py, radius + 3.5, 0, 2 * Math.PI);
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(px, py, radius, 0, 2 * Math.PI);
        ctx.fillStyle = color;
        ctx.fill();
    }

    // Drag palm-center ring indicator
    if (state.activeGesture && state.activeGesture.type === 'drag') {
        const palmX = landmarks[9].x * canvasW;
        const palmY = landmarks[9].y * canvasH;
        ctx.beginPath();
        ctx.arc(palmX, palmY, 16, 0, 2 * Math.PI);
        ctx.strokeStyle = "#ffb020";
        ctx.lineWidth = 2;
        ctx.stroke();
        drawCanvasBadge(ctx, "DRAG", palmX, palmY - 26, "#ffb020");
    }

    // 3. Left pinch (thumb + index) proximity halo
    const thumbTip = landmarks[4];
    const indexTip = landmarks[8];
    const middleTip = landmarks[12];
    const wrist = landmarks[0];
    const middleMcp = landmarks[9];
    const handSizePx = calculateDistance(wrist, middleMcp, canvasW, canvasH);
    const dynamicPinchThreshold = getPinchThreshold(handSizePx);
    const haloThreshold = dynamicPinchThreshold * (85 / 32);

    const distLeftPx = calculateDistance(thumbTip, indexTip, canvasW, canvasH);
    const distRightPx = calculateDistance(thumbTip, middleTip, canvasW, canvasH);

    if (distLeftPx < haloThreshold) {
        const midX = ((thumbTip.x + indexTip.x) / 2) * canvasW;
        const midY = ((thumbTip.y + indexTip.y) / 2) * canvasH;

        ctx.beginPath();
        ctx.arc(midX, midY, Math.max(12, distLeftPx * 0.4), 0, 2 * Math.PI);
        ctx.strokeStyle = distLeftPx < dynamicPinchThreshold ? "#ff5c5c" : "rgba(46, 230, 166, 0.75)";
        ctx.lineWidth = 2;
        ctx.stroke();

        if (state.activeGesture && state.activeGesture.type === 'click' && state.activeGesture.button === 'left') {
            ctx.fillStyle = "rgba(255, 92, 92, 0.45)";
            ctx.fill();
        }
    }
    // 4. Right pinch (thumb + middle) proximity halo
    else if (distRightPx < haloThreshold) {
        const midX = ((thumbTip.x + middleTip.x) / 2) * canvasW;
        const midY = ((thumbTip.y + middleTip.y) / 2) * canvasH;

        ctx.beginPath();
        ctx.arc(midX, midY, Math.max(12, distRightPx * 0.4), 0, 2 * Math.PI);
        ctx.strokeStyle = distRightPx < dynamicPinchThreshold ? "#a78bfa" : "rgba(167, 139, 250, 0.75)";
        ctx.lineWidth = 2;
        ctx.stroke();

        if (state.activeGesture && state.activeGesture.type === 'click' && state.activeGesture.button === 'right') {
            ctx.fillStyle = "rgba(167, 139, 250, 0.45)";
            ctx.fill();
        }
    }
    if (state.clickFlash && performance.now() < state.clickFlash.until) {
        const isRight = state.clickFlash.button === 'right';
        const tip = isRight ? middleTip : indexTip;
        const x = ((thumbTip.x + tip.x) / 2) * canvasW;
        const y = ((thumbTip.y + tip.y) / 2) * canvasH;
        drawCanvasBadge(ctx, isRight ? "RIGHT CLICK" : "LEFT CLICK",
            x, y - 26, isRight ? "#a78bfa" : "#ff5c5c");
    }
    ctx.restore();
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

// --------------------------------------------------------------------------
// 11. WEBSOCKET CLIENT & BACKEND BRIDGE (ws://localhost:8765)
// --------------------------------------------------------------------------
window.gestureSocket = null;

function backendOpen() {
    return !!(window.gestureSocket && window.gestureSocket.readyState === WebSocket.OPEN);
}

function backendActive() {
    return backendOpen() && state.controlEnabled;
}

function sendToBackend(msg, force = false) {
    if (!state.controlEnabled && !force) {
        return;
    }
    if (backendOpen()) {
        // Drop frames if the backend is falling behind, so messages don't pile up
        const canDrop = msg.type === 'move' || msg.type === 'drag';
        if (canDrop && window.gestureSocket.bufferedAmount > 65536) return; window.gestureSocket.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    }
}

function toNorm(x, y) {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    return {
        x: Math.max(0, Math.min(1, x / w)),
        y: Math.max(0, Math.min(1, y / h))
    };
}

window.backendOpen = backendOpen;
window.backendActive = backendActive;
window.sendToBackend = sendToBackend;
window.toNorm = toNorm;

// Pause switch: "g" key toggles state.controlEnabled (ignored while typing in a field)
window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
    if (e.key && e.key.toLowerCase() === 'g') {
        state.controlEnabled = !state.controlEnabled;
        if (!state.controlEnabled && backendOpen()) {
            if (state.lastValidSmoothedCoords) {
                const norm = toNorm(state.lastValidSmoothedCoords.x, state.lastValidSmoothedCoords.y);
                sendToBackend({ type: 'move', x: norm.x, y: norm.y }, true);
            }
            state.isMouseHeld = false;
            state.dragTarget = null;
        }
    }
});

let wsReconnectTimer = null;
function scheduleReconnect() {
    if (!wsReconnectTimer) {
        wsReconnectTimer = setTimeout(() => {
            wsReconnectTimer = null;
            connectWebSocket();
        }, 2000);
    }
}

function connectWebSocket() {
    if (wsReconnectTimer) {
        clearTimeout(wsReconnectTimer);
        wsReconnectTimer = null;
    }
    try {
        const socket = new WebSocket("ws://localhost:8765");
        window.gestureSocket = socket;

        socket.onopen = () => {
            console.log("[WebSocket] Connected to backend on ws://localhost:8765");
        };

        socket.onclose = () => {
            window.gestureSocket = null;
            scheduleReconnect();
        };

        socket.onerror = () => {
            // onclose handles reconnect
        };
    } catch (err) {
        scheduleReconnect();
    }
}

connectWebSocket();

// Close the socket when the page goes away so the backend releases any held button
window.addEventListener('beforeunload', () => {
    if (window.gestureSocket) window.gestureSocket.close();
});

// 'gesture' CustomEvent: move / drag / scroll
let lastScrollSentTime = 0;
window.addEventListener('gesture', (e) => {
    const detail = e.detail;
    if (!detail) return;

    if (detail.type === 'move') {
        if (state.fistStartTime !== 0) {
            return;
        }
        const norm = toNorm(detail.x, detail.y);
        sendToBackend({ type: 'move', x: norm.x, y: norm.y });
    } else if (detail.type === 'drag') {
        const norm = toNorm(detail.x, detail.y);
        sendToBackend({ type: 'drag', x: norm.x, y: norm.y });
    } else if (detail.type === 'scroll' && detail.direction) {
        const now = performance.now();
        if (now - lastScrollSentTime >= CONFIG.scrollSendIntervalMs) {
            lastScrollSentTime = now;
            let dir = detail.direction;
            if (CONFIG.scrollInverted) {
                dir = dir === 'up' ? 'down' : 'up';
            }
            const speed = Math.min(3, Math.abs(detail.deltaY) / CONFIG.scrollDeltaThreshold);
            sendToBackend({ type: 'scroll', direction: dir, speed });
        }
    }
    // 'click' is handled by 'gesture-click'
});

// 'gesture-click' CustomEvent: discrete clicks
window.addEventListener('gesture-click', (e) => {
    const { x, y, button } = e.detail;
    const norm = toNorm(x, y);
    sendToBackend({ type: 'move', x: norm.x, y: norm.y });
    sendToBackend({ type: 'click', button });
});

// Initialize pipeline
initMediaPipe();
