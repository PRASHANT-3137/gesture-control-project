@echo off
cd /d "%~dp0"
start "Gesture server" cmd /k python backend\gesture_server.py
start "Web server" cmd /k python -m http.server 5500 --directory frontend
timeout /t 2 >nul
start "" http://localhost:5500
