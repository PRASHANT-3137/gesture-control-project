import {
    HandLandmarker,
    FilesetResolver
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.0/vision_bundle.js";

import { CONFIG } from "./config.js";
import { state } from "./state.js";

let onReady;
export function startPipeline(callback) {
    onReady = callback;
    initMediaPipe();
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
            window.requestAnimationFrame(onReady);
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

