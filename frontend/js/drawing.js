import { state } from "./state.js";
import { calculateDistance, getPinchThreshold } from "./geometry.js";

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

export function drawLandmarks(landmarks, ctx, canvasW, canvasH) {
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
