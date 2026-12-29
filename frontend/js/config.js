export const CONFIG = {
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
