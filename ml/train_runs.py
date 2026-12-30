"""Train the gesture classifier on HaGRID plus our own recordings.

Usage (from anywhere):  python ml/train_runs.py
"""
import glob
import json
import os
import sys

import numpy as np
import pandas as pd
from sklearn.metrics import classification_report, confusion_matrix
from sklearn.model_selection import train_test_split
from sklearn.neural_network import MLPClassifier

TEST_RUNS = 2  # whole runs held out per person and gesture

ML_DIR = os.path.dirname(os.path.abspath(__file__))
PERSONAL_DIR = os.path.join(ML_DIR, "..", "gesture-data", "personal")
OUTPUT = os.path.join(ML_DIR, "gesture_model_new.json")

files = [os.path.join(ML_DIR, "hagrid_landmarks.csv")]
files += sorted(glob.glob(os.path.join(PERSONAL_DIR, "*.csv")))
if len(files) < 2:
    sys.exit(f"No personal recordings found in {PERSONAL_DIR}")
data = pd.concat([pd.read_csv(f) for f in files], ignore_index=True)
data["person"] = data["person"].astype(str)


def features(df):
    """Wrist at zero, scaled by hand size, so position and distance don't matter."""
    pts = df[[f"{a}{i}" for i in range(21) for a in "xyz"]].to_numpy(float).reshape(-1, 21, 3)
    width = df["width"].to_numpy(float)[:, None]
    height = df["height"].to_numpy(float)[:, None]
    pts = pts * np.stack([width, height, width], axis=2)
    pts -= pts[:, :1, :].copy()
    size = np.linalg.norm(pts[:, :, :2], axis=2).max(axis=1)
    return (pts / size[:, None, None]).reshape(len(df), -1)


def train(X, y):
    mirrored = X.copy()
    mirrored[:, 0::3] *= -1          # learn both left and right hands
    model = MLPClassifier(hidden_layer_sizes=(64, 32), max_iter=500,
                          early_stopping=True, random_state=42)
    return model.fit(np.vstack([X, mirrored]), np.concatenate([y, y]))


def report(title, model, X_part, y_part):
    predicted = model.predict(X_part)
    print(f"\n===== {title} ({len(y_part)} samples) =====")
    print(classification_report(y_part, predicted, zero_division=0))
    print("Confusion matrix (rows = true, columns = predicted):",
          [str(c) for c in model.classes_])
    print(confusion_matrix(y_part, predicted, labels=model.classes_))


X, y = features(data), data["label"].to_numpy()
own = (data["person"] != "hagrid").to_numpy()
print("Samples per person and label:")
print(data.groupby(["person", "label"]).size())

# Our recordings: hold out the last TEST_RUNS runs of each gesture
own_test = np.zeros(len(data), dtype=bool)
for (person, label), group in data[own].groupby(["person", "label"]):
    runs = sorted(group["run"].unique())
    if len(runs) <= TEST_RUNS:
        sys.exit(f"{person}/{label} needs more than {TEST_RUNS} runs")
    own_test[group.index[group["run"].isin(runs[-TEST_RUNS:])]] = True

# HaGRID: ordinary 80/20 split
hagrid_index = np.where(~own)[0]
_, hagrid_test_index = train_test_split(
    hagrid_index, test_size=0.2, stratify=y[hagrid_index], random_state=42)
hagrid_test = np.zeros(len(data), dtype=bool)
hagrid_test[hagrid_test_index] = True

test = own_test | hagrid_test
model = train(X[~test], y[~test])
report("Held-out runs from our recordings", model, X[own_test], y[own_test])
report("Held-out HaGRID samples", model, X[hagrid_test], y[hagrid_test])

final = train(X, y)                  # the saved model uses all the data
with open(OUTPUT, "w") as f:
    json.dump({"labels": [str(c) for c in final.classes_],
               "weights": [w.tolist() for w in final.coefs_],
               "biases": [b.tolist() for b in final.intercepts_]}, f)
print(f"\nSaved {OUTPUT}")
