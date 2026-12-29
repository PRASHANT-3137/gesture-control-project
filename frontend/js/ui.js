import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { clamp } from "./geometry.js";
import { sfx } from "./sound.js";
import { backendOpen } from "./bridge.js";

let response = Number(localStorage.getItem("response")) || 1.2;

function changeResponse(step) {
    response = Math.min(2.2, Math.max(0.2, response + step));
    localStorage.setItem("response", response);
    [state.filterX, state.filterY, state.dragFilterX, state.dragFilterY]
        .forEach(filter => filter.minCutoff = response);
    document.getElementById("response-value").textContent =
        `Response: ${response.toFixed(1)}`;
}

document.getElementById("btn-less").addEventListener("click", () => changeResponse(-0.2));
document.getElementById("btn-more").addEventListener("click", () => changeResponse(0.2));
changeResponse(0); // apply the saved value on load

// Visual-only telemetry updater
export function updateTelemetryUI(label, gesture = null, isWarn = false) {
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

    const isActive = state.controlEnabled && !state.serverPaused;
    state.badgeControl.textContent = isActive ? 'Control: Active' : 'Control: Paused';
    state.badgeControl.classList.toggle('is-ok', isActive);
    state.badgeControl.classList.toggle('is-paused', !isActive);
}

// --------------------------------------------------------------------------
// 7. CURSOR POSITION & CLASS UPDATE
// --------------------------------------------------------------------------
export function updateCursorVisual(coords, gesture, now) {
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

export let calibrationSamples = null;   // an array only while measuring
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

