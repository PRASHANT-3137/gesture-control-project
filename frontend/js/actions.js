import { CONFIG } from "./config.js";
import { state } from "./state.js";
import { sfx } from "./sound.js";
import { backendActive } from "./bridge.js";

// --------------------------------------------------------------------------
// 6. SYNTHETIC DOM INTERACTION & DISCRETE CLICK STATE MACHINE
// --------------------------------------------------------------------------
let lastPinchReleaseTime = 0;

export function getBufferedPointerPosition(msAgo, referenceTime = performance.now()) {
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
export function processGestureEvents(gesture, coords, now) {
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
