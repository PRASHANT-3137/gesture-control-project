import { CONFIG } from "./config.js";
import { state } from "./state.js";

// --------------------------------------------------------------------------
// 11. WEBSOCKET CLIENT & BACKEND BRIDGE (ws://localhost:8765)
// --------------------------------------------------------------------------
window.gestureSocket = null;

export function backendOpen() {
    return !!(window.gestureSocket && window.gestureSocket.readyState === WebSocket.OPEN);
}

export function backendActive() {
    return backendOpen() && state.controlEnabled;
}

export function sendToBackend(msg, force = false) {
    if (!state.controlEnabled && !force) {
        return;
    }
    if (backendOpen()) {
        // Drop frames if the backend is falling behind, so messages don't pile up
        const canDrop = msg.type === 'move' || msg.type === 'drag';
        if (canDrop && window.gestureSocket.bufferedAmount > 65536) return; window.gestureSocket.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    }
}

export function toNorm(x, y) {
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
            state.serverPaused = false;
            window.gestureSocket = null;
            scheduleReconnect();
        };

        socket.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                if (msg.type === 'state') state.serverPaused = msg.paused === true;
            } catch (err) {
                console.warn('Bad message from server:', err);
            }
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
