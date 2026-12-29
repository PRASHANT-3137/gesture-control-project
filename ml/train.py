"""Train the gesture classifier on every landmark CSV in the current folder.

Usage:  python train.py
"""
import glob
import json
import sys

import numpy as np
import pandas as pd
from sklearn.metrics import classification_report, confusion_matrix
from sklearn.model_selection import train_test_split
from sklearn.neural_network import MLPClassifier

files = glob.glob("*.csv")
if not files:
    sys.exit("No CSV files in this folder")
data = pd.concat([pd.read_csv(f) for f in files], ignore_index=True)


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


X, y = features(data), data["label"].to_numpy()
people = data["person"].astype(str).to_numpy()
recorded = sorted(set(people) - {"hagrid"})
print("Samples per person and label:")
print(data.groupby(["person", "label"]).size(), "\n")

if len(recorded) >= 2:
    held_out = recorded[-1]
    test = people == held_out
    print(f"Testing on {held_out}, who is left out of training")
    X_train, X_test, y_train, y_test = X[~test], X[test], y[~test], y[test]
else:
    print("Random split (results will look better than on a new person)")
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, stratify=y, random_state=42)

model = train(X_train, y_train)
predicted = model.predict(X_test)
print(classification_report(y_test, predicted, zero_division=0))
labels = [str(c) for c in model.classes_]
print("Confusion matrix (rows = true, columns = predicted):", labels)
print(confusion_matrix(y_test, predicted, labels=model.classes_))

final = train(X, y)                  # the saved model uses all the data
with open("gesture_model.json", "w") as f:
    json.dump({"labels": [str(c) for c in final.classes_],
               "weights": [w.tolist() for w in final.coefs_],
               "biases": [b.tolist() for b in final.intercepts_]}, f)
print("\nSaved gesture_model.json")
