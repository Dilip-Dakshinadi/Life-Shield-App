@echo off
cd /d "%~dp0"
echo Starting Life Shield (India Edition) at http://localhost:8091/index.html ...
start "" http://localhost:8091/index.html
python server.py
pause
