// Display only: shows the model's guess. It never controls the mouse.
let model = null;
const label = document.createElement("div");
label.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:9999;padding:8px 14px;" +
    "background:#000c;color:#fff;border-radius:8px;font:16px sans-serif;pointer-events:none";
label.textContent = "ML: loading";
document.body.appendChild(label);

fetch("gesture_model.json", { cache: "no-store" })
    .then(res => res.json())
    .then(json => { model = json; label.textContent = "ML: no hand"; })
    .catch(err => { label.textContent = "ML: model not loaded"; console.warn(err); });

export function predict(net, landmarks, width, height) {
    // Same features as train.py
    const points = landmarks.map(p => [p.x * width, p.y * height, p.z * width]);
    const wrist = points[0];
    const moved = points.map(p => p.map((v, i) => v - wrist[i]));
    const size = Math.max(...moved.map(p => Math.hypot(p[0], p[1])));
    let values = moved.flat().map(v => v / size);

    net.weights.forEach((weights, layer) => {
        const last = layer === net.weights.length - 1;
        values = net.biases[layer].map((bias, j) => {
            const sum = values.reduce((total, v, i) => total + v * weights[i][j], bias);
            return last ? sum : Math.max(0, sum);
        });
    });

    const top = Math.max(...values);
    const exp = values.map(v => Math.exp(v - top));
    const best = values.indexOf(top);
    return { label: net.labels[best], confidence: exp[best] / exp.reduce((a, b) => a + b) };
}

export function showPrediction(landmarks, width, height) {
    if (!model) return;
    const result = predict(model, landmarks, width, height);
    label.textContent = `ML: ${result.label} (${Math.round(result.confidence * 100)}%) | ${model.labels.length} classes | ${width}x${height}`;
}

export function hidePrediction() {
    if (model) label.textContent = "ML: no hand";
}



export function getPrediction(landmarks, width, height) {
    return model ? predict(model, landmarks, width, height) : null;
}
