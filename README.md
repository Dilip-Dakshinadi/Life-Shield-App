# Life Shield — India Emergency Response & Family Safety

A full-stack **HTML / CSS / JavaScript + Python (SQLite)** emergency response web application tailored for the **India region (`IST`, `ERSS 112`, `+91`)**.

## Live Deployment

**[Open the Life Shield app](https://dilip-dakshinadi.github.io/Life-Shield-App/)**

## Included Files
- `index.html`, `styles.css`, `translations.js`, `app.js` — Mobile-first white-theme frontend with SOS countdown, AI Accident Simulation and reporting, Live Location Tracking, 3D Panda setup guide, India National Helplines dialpad, +91 10-digit contacts, Phone Permissions manager (GPS, Mic, Camera), and Online (`WhatsApp + SMS`) / Offline (`SMS Only`) dispatch.
- `login.html`, `login.js` — Account registration & sign-in with unique `@gmail.com` validation.
- `server.py`, `db.py` — Zero-dependency Python 3.10+ HTTP + REST API server and SQLite persistence (`lifeshield_india.db`).
- `assets/panda-buddy.jpg` — Mascot image for the 3D panda setup guide.
- `test_backend.py` — Automated `unittest` suite for API and SQLite flows.

Accident reports are stored per user and linked to their emergency alert. The backend accepts `POST /api/accidents/report` and lists reports with `GET /api/accidents`.

## How to Run (on this PC or another system)
1. Install **Python 3.10+** (no `pip install` packages required).
2. Double-click `run_lifeshield.bat` or run in a terminal:
   ```powershell
   python server.py
   ```
3. Open in your browser:
   - Login / Registration: `http://localhost:8091/login.html`

## Run Tests
```powershell
python -m unittest -v test_backend.py
```
