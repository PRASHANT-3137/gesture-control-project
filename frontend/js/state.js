import { CONFIG } from "./config.js";
import { OneEuroFilter } from "./filter.js";

export const state = {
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
