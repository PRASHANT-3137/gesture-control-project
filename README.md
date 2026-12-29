# VisionCursor

Control your computer's mouse with hand gestures, using an ordinary webcam.

A web page tracks your hand with MediaPipe and recognises gestures. A small Python server receives them over a WebSocket and moves the real mouse with PyAutoGUI.

```
Webcam → 21 hand landmarks → gesture → smoothing → WebSocket → mouse action
```

## Gestures

| Gesture | Action |
|---|---|
| Point and move your index finger | Move the cursor |
| Pinch thumb and index, then release | Left click |
| Pinch thumb and middle finger, then release | Right click |
| Raise index and middle fingers, move up or down | Scroll |
| Make a fist and move | Drag and drop |
| Press **G** on the keyboard | Pause or resume (page focused) |
| Press **Ctrl + Alt + P** | Pause or resume from any app |

## Features

- Live camera view with hand skeleton and click feedback
- One Euro filter to reduce cursor jitter, with adjustable response
- Pinch calibration, saved in the browser
- Scroll speed that follows finger speed
- Click sound with a mute button
- Test area for clicks, toggle, drag and scroll
- Automatic retry if the hand-tracking model fails to load
- Keeps tracking while the browser is minimised
- Global pause hotkey

## Requirements

- Python 3
- A webcam
- A recent browser such as Chrome or Edge
- VS Code with the Live Server extension, or Python's built-in web server
- An internet connection (the hand-tracking library and model are downloaded)

## Setup

1. Clone the repository:

   ```bash
   git clone https://github.com/PRASHANT-3137/gesture-control-project.git
   cd gesture-control-project
   ```

2. Install the Python packages:

   ```bash
   pip install -r backend/requirements.txt
   ```

3. Start the backend:

   ```bash
   python backend/gesture_server.py
   ```

4. In a second terminal, serve the frontend on port 5500:

   ```bash
   python -m http.server 5500 --directory frontend
   ```

5. Open <http://localhost:5500> and allow camera access. The page should show **Bridge: Connected**.

You can use Live Server instead of step 4, as long as it runs on port 5500. Opening `index.html` directly from disk will not work.

## Using it

- Click once on the page to enable sound.
- Press **Calibrate**, then hold your thumb and index finger together until it says **Done**.
- Use **−** and **+** to make the cursor steadier or quicker.
- You can minimise the browser while you use other apps.

## Safety

- Move the mouse to the **top-left corner** of the screen to pause mouse control.
- **G** pauses gestures, but only while the browser page has keyboard focus.
- **Ctrl + Alt + P** pauses from any app. The page badge does not show this; check the server terminal.
- Only one page can control the mouse at a time.
- The server accepts web pages only from `localhost:5500` and `127.0.0.1:5500`.
- Press **Ctrl+C** in the server terminal to stop it.

## Project structure

```
backend/
  gesture_server.py   WebSocket server that controls the mouse
  requirements.txt    Python packages
frontend/
  index.html          Page structure
  style.css           Appearance
  js/
    main.js           Entry point and frame loop
    camera.js         MediaPipe and webcam setup
    gestures.js       Gesture classification
    actions.js        Click, scroll, hover and drag
    drawing.js        Hand skeleton and badges
    ui.js             Status, calibration and test controls
    bridge.js         Backend connection
    (config, state, filter, geometry, sound)
```

## Limitations

- Tracks one hand at a time.
- Accuracy depends on lighting and camera quality.
- Holding your hand up for long periods is tiring.
- Calibration is stored per browser and address.

## Team

- Prashant Kumar
- Jeevan Jossy
- Advay Alkari
