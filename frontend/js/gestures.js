import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { calculateDistance, getPinchThreshold } from "./geometry.js";

// --------------------------------------------------------------------------
// 4. HAND & DISTANCE VALIDATION
// --------------------------------------------------------------------------
export function validateHandAndDistance(results) {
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
export function classifyGestureRaw(lm, canvasW, canvasH) {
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

