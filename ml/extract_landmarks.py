"""Turn HaGRID photos into a landmark CSV with the same columns as record.html.

Usage:  python extract_landmarks.py <dataset folder>
"""
import csv
import json
import random
import sys
import urllib.request
from pathlib import Path

import cv2
import mediapipe as mp
from mediapipe.tasks import python as mp_tasks
from mediapipe.tasks.python import vision

# HaGRID class -> our label. ok, four and stop_inverted are left out (too close to other labels).
CLASSES = {
    "open": ["palm", "stop"],
    "fist": ["fist"],
    "other": ["call", "dislike", "like", "mute", "one", "peace", "peace_inverted",
              "rock", "three", "three2", "two_up", "two_up_inverted"],
}
PER_LABEL = 1500
PADDING = 0.3   # extra space around the hand box, as a fraction of its size
MODEL = Path("hand_landmarker.task")
MODEL_URL = ("https://storage.googleapis.com/mediapipe-models/hand_landmarker/"
             "hand_landmarker/float16/1/hand_landmarker.task")


def find_images(root, name):
    """Return (image path, hand box) pairs for one HaGRID class."""
    ann_files = list(root.rglob(f"{name}.json"))
    folders = [p for p in root.rglob(f"train_val_{name}") if p.is_dir()]
    if not ann_files or not folders:
        print(f"  skipped {name}: folder or annotation file not found")
        return []
    annotations = json.loads(ann_files[0].read_text(encoding="utf-8"))
    pairs = []
    for image_id, info in annotations.items():
        path = folders[0] / f"{image_id}.jpg"
        if not path.exists():
            continue
        for box, label in zip(info["bboxes"], info["labels"]):
            if label == name:
                pairs.append((path, box))
                break
    return pairs


def crop(image, box):
    h, w = image.shape[:2]
    x, y, bw, bh = box[0] * w, box[1] * h, box[2] * w, box[3] * h
    left, top = max(0, int(x - PADDING * bw)), max(0, int(y - PADDING * bh))
    right, bottom = min(w, int(x + (1 + PADDING) * bw)), min(h, int(y + (1 + PADDING) * bh))
    return image[top:bottom, left:right]


def main():
    if len(sys.argv) != 2 or not Path(sys.argv[1]).is_dir():
        sys.exit("Usage: python extract_landmarks.py <dataset folder>")
    root = Path(sys.argv[1])

    if not MODEL.exists():
        print("Downloading hand model...")
        urllib.request.urlretrieve(MODEL_URL, MODEL)

    detector = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
        base_options=mp_tasks.BaseOptions(model_asset_buffer=MODEL.read_bytes()),
        num_hands=1))

    header = ["person", "label", "run", "width", "height"]
    header += [f"{axis}{i}" for i in range(21) for axis in "xyz"]
    random.seed(42)

    with open("hagrid_landmarks.csv", "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(header)
        for label, names in CLASSES.items():
            print(f"Processing {label}...")
            pairs = [p for name in names for p in find_images(root, name)]
            random.shuffle(pairs)
            count = 0
            for path, box in pairs:
                if count >= PER_LABEL:
                    break
                image = cv2.imread(str(path))
                if image is None:
                    continue
                hand_image = cv2.cvtColor(crop(image, box), cv2.COLOR_BGR2RGB)
                result = detector.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=hand_image))
                if not result.hand_landmarks:
                    continue
                h, w = hand_image.shape[:2]
                values = [round(v, 5) for p in result.hand_landmarks[0] for v in (p.x, p.y, p.z)]
                writer.writerow(["hagrid", label, path.stem, w, h, *values])
                count += 1
            print(f"  {label}: {count} samples")

    print("Saved hagrid_landmarks.csv")


if __name__ == "__main__":
    main()
