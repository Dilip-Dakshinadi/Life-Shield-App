"""Python REST API & static frontend server for Life Shield (India Edition)."""

from __future__ import annotations

import json
import mimetypes
import os
import re
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from db import DuplicateGmailError, LifeShieldDB, now_ist_display, now_ist_iso

ROOT_DIR = Path(__file__).resolve().parent
MAX_BODY_BYTES = 256 * 1024
PHONE_PATTERN = re.compile(r"^[+\d\s\-()]{3,24}$")
GMAIL_PATTERN = re.compile(r"^[a-zA-Z0-9._%+-]+@gmail\.com$", re.IGNORECASE)


def normalize_india_10_digit_phone(raw_phone: str) -> tuple[str | None, str | None]:
    """Validate an Indian 10-digit mobile number and return formatted '+91 XXXXX XXXXX'."""
    cleaned = raw_phone.strip()
    if not cleaned or not PHONE_PATTERN.match(cleaned):
        return None, "Please enter a valid 10-digit Indian phone number (+91 XXXXXXXXXX)."
    if cleaned.startswith("+91"):
        cleaned = cleaned[3:].strip()
    digits = re.sub(r"\D", "", cleaned)
    if len(digits) > 10:
        return (
            None,
            f"Warning: Phone number has {len(digits)} digits. Only 10 digits are allowed after +91.",
        )
    if len(digits) < 10:
        return None, f"Phone number must have 10 digits after +91 ({len(digits)}/10 entered)."
    return f"+91 {digits[:5]} {digits[5:]}", None


def create_handler(db: LifeShieldDB, static_dir: Path = ROOT_DIR):
    """Build a request handler class bound to a specific LifeShieldDB instance."""

    class LifeShieldHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            print(f"[LifeShield-IN] {self.address_string()} - {format % args}")

        # ---------- Helpers ----------
        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.end_headers()
            self.wfile.write(body)

        def _send_error(self, status: int, message: str, code: str | None = None) -> None:
            payload: dict[str, Any] = {"error": message}
            if code:
                payload["code"] = code
            self._send_json(status, payload)

        def _extract_token(self) -> str:
            auth_header = self.headers.get("Authorization", "")
            if auth_header.lower().startswith("bearer "):
                return auth_header[7:].strip()
            qs = parse_qs(urlparse(self.path).query)
            return (qs.get("token") or [""])[0].strip()

        def _resolve_user_context(self) -> tuple[int, dict[str, Any] | None]:
            token = self._extract_token()
            if token:
                session_user = db.get_session_user(token)
                if session_user:
                    return int(session_user["id"]), session_user
            return 1, None

        def _read_json(self) -> dict[str, Any] | None:
            raw_len = self.headers.get("Content-Length")
            if not raw_len:
                return {}
            try:
                length = int(raw_len)
            except ValueError:
                self._send_error(HTTPStatus.BAD_REQUEST, "Invalid Content-Length header.")
                return None
            if length < 0 or length > MAX_BODY_BYTES:
                self._send_error(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Payload too large.")
                return None
            raw = self.rfile.read(length) if length > 0 else b"{}"
            if not raw.strip():
                return {}
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_error(HTTPStatus.BAD_REQUEST, "Malformed JSON payload.")
                return None
            if not isinstance(data, dict):
                self._send_error(HTTPStatus.BAD_REQUEST, "JSON body must be an object.")
                return None
            return data

        def _serve_static(self, rel_path: str) -> None:
            if rel_path in ("", "/"):
                clean_rel = "index.html"
            elif rel_path == "/login":
                clean_rel = "login.html"
            else:
                clean_rel = rel_path.lstrip("/")
            # Never expose SQLite DB or Python source via static server
            if clean_rel.endswith((".py", ".db", ".db-wal", ".db-shm")):
                self._send_error(HTTPStatus.NOT_FOUND, "Not found.")
                return

            base_resolved = static_dir.resolve()
            target = (base_resolved / clean_rel).resolve()
            if not str(target).startswith(str(base_resolved)) or not target.is_file():
                self._send_error(HTTPStatus.NOT_FOUND, "File not found.")
                return

            if clean_rel.endswith(".webmanifest") or clean_rel == "manifest.json":
                content_type = "application/manifest+json; charset=utf-8"
            elif clean_rel.endswith(".svg"):
                content_type = "image/svg+xml"
            else:
                mime, _ = mimetypes.guess_type(str(target))
                content_type = mime or "application/octet-stream"
                if content_type.startswith("text/") or content_type in ("application/javascript", "text/javascript"):
                    content_type = f"{content_type}; charset=utf-8"

            data = target.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            if clean_rel == "sw.js":
                self.send_header("Service-Worker-Allowed", "/")
            self.end_headers()
            self.wfile.write(data)

        # ---------- HTTP Verbs ----------
        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(HTTPStatus.NO_CONTENT)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            path = urlparse(self.path).path

            if not path.startswith("/api/"):
                self._serve_static(path)
                return

            if path == "/api/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "status": "ok",
                        "service": "Life Shield India Backend",
                        "region": "IN",
                        "timezone": "Asia/Kolkata",
                        "ist_time": now_ist_display(),
                        "timestamp": now_ist_iso(),
                    },
                )
            elif path == "/api/bootstrap":
                uid, session_user = self._resolve_user_context()
                self._send_json(
                    HTTPStatus.OK,
                    db.get_bootstrap(user_id=uid, authenticated=bool(session_user)),
                )
            elif path == "/api/user/data":
                uid, session_user = self._resolve_user_context()
                data = db.get_user_database_record(user_id=uid)
                data["authenticated"] = bool(session_user)
                self._send_json(HTTPStatus.OK, data)
            elif path == "/api/contacts":
                uid, _ = self._resolve_user_context()
                self._send_json(HTTPStatus.OK, {"contacts": db.list_contacts(user_id=uid)})
            elif path == "/api/activities":
                uid, _ = self._resolve_user_context()
                self._send_json(HTTPStatus.OK, {"activities": db.list_activities(user_id=uid)})
            elif path == "/api/profile":
                uid, _ = self._resolve_user_context()
                self._send_json(HTTPStatus.OK, {"profile": db.get_profile(user_id=uid)})
            elif path == "/api/location":
                uid, _ = self._resolve_user_context()
                self._send_json(HTTPStatus.OK, {"location": db.get_latest_location(user_id=uid)})
            elif path == "/api/accidents":
                uid, _ = self._resolve_user_context()
                self._send_json(HTTPStatus.OK, {"accidents": db.list_accidents(user_id=uid)})
            elif path == "/api/auth/me":
                user = db.get_session_user(self._extract_token())
                payload: dict[str, Any] = {"authenticated": bool(user), "user": user}
                if user:
                    payload["user_data"] = db.get_user_database_record(user_id=int(user["id"]))
                self._send_json(HTTPStatus.OK, payload)
            else:
                self._send_error(HTTPStatus.NOT_FOUND, "API endpoint not found.")

        def do_POST(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            body = self._read_json()
            if body is None:
                return

            if path == "/api/auth/register":
                first_name = str(body.get("first_name", "")).strip()
                last_name = str(body.get("last_name", "")).strip()
                phone = str(body.get("phone", "")).strip()
                gmail = str(body.get("gmail", "")).strip().lower()

                if not first_name or not last_name:
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "First name and last name are required.")
                    return
                if not PHONE_PATTERN.match(phone):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Please enter a valid Indian phone number.")
                    return
                if not GMAIL_PATTERN.match(gmail):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Please enter a valid @gmail.com address.")
                    return

                try:
                    result = db.register_user(
                        first_name=first_name,
                        last_name=last_name,
                        phone=phone,
                        gmail=gmail,
                    )
                except DuplicateGmailError as exc:
                    self._send_error(HTTPStatus.CONFLICT, str(exc), code="DUPLICATE_GMAIL")
                    return

                self._send_json(HTTPStatus.CREATED, result)
                return

            if path == "/api/auth/login":
                gmail = str(body.get("gmail", "")).strip().lower()
                phone = str(body.get("phone", "")).strip()
                if not GMAIL_PATTERN.match(gmail) or not PHONE_PATTERN.match(phone):
                    self._send_error(
                        HTTPStatus.UNPROCESSABLE_ENTITY,
                        "Enter both your registered @gmail.com address and phone number.",
                    )
                    return
                result, err = db.login_user(gmail=gmail, phone=phone)
                if err:
                    self._send_error(HTTPStatus.UNAUTHORIZED, err)
                    return
                self._send_json(HTTPStatus.OK, result)
                return

            if path == "/api/auth/logout":
                token = str(body.get("token") or self._extract_token()).strip()
                db.logout_session(token)
                self._send_json(HTTPStatus.OK, {"logged_out": True})
                return

            uid, _ = self._resolve_user_context()

            if path == "/api/contacts":
                name = str(body.get("name", "")).strip()
                raw_phone = str(body.get("phone", "")).strip()
                relation = str(body.get("relation", "Family")).strip() or "Family"
                level = str(body.get("level", "Level 1")).strip() or "Level 1"
                if not name or not raw_phone:
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Contact name and phone are required.")
                    return
                formatted_phone, phone_err = normalize_india_10_digit_phone(raw_phone)
                if phone_err:
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, phone_err)
                    return
                contact = db.add_contact(
                    name=name,
                    phone=formatted_phone,
                    relation=relation,
                    level=level,
                    user_id=uid,
                )
                self._send_json(HTTPStatus.CREATED, {"contact": contact})
                return

            ping_match = re.fullmatch(r"/api/contacts/(\d+)/ping", path)
            if ping_match:
                result = db.ping_contact(int(ping_match.group(1)), user_id=uid)
                if not result:
                    self._send_error(HTTPStatus.NOT_FOUND, "Contact not found.")
                    return
                self._send_json(HTTPStatus.OK, result)
                return

            if path == "/api/location":
                try:
                    lat = float(body["lat"])
                    lng = float(body["lng"])
                except (KeyError, TypeError, ValueError):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Valid numeric lat and lng are required.")
                    return
                if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Coordinates out of range.")
                    return
                city_label = str(body.get("city_label", "")).strip()
                city_key = body.get("city_key")
                live_tracking = bool(body.get("live_tracking", True))
                log_activity = bool(body.get("log_activity", False))
                source = str(body.get("source", "preset")).strip() or "preset"
                raw_acc = body.get("accuracy_m")
                accuracy_m = None
                if raw_acc is not None:
                    try:
                        accuracy_m = max(0.0, float(raw_acc))
                    except (TypeError, ValueError):
                        accuracy_m = None
                loc = db.record_location(
                    lat=lat,
                    lng=lng,
                    city_label=city_label or None,
                    live_tracking=live_tracking,
                    city_key=str(city_key).strip() if city_key else None,
                    accuracy_m=accuracy_m,
                    source=source,
                    log_activity=log_activity,
                    user_id=uid,
                )
                self._send_json(HTTPStatus.OK, {"location": loc})
                return

            if path == "/api/accidents/report":
                try:
                    lat = float(body.get("lat", 16.5062))
                    lng = float(body.get("lng", 80.6480))
                except (TypeError, ValueError):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Invalid accident coordinates.")
                    return
                if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Accident coordinates out of range.")
                    return

                severity = str(body.get("severity", "unknown")).strip().lower()
                if severity not in ("minor", "moderate", "severe", "unknown"):
                    severity = "unknown"
                injuries = str(body.get("injuries", "unknown")).strip().lower()
                if injuries not in ("none", "minor", "severe", "unknown"):
                    injuries = "unknown"
                try:
                    vehicle_count = max(1, int(body.get("vehicle_count", 1)))
                except (TypeError, ValueError):
                    vehicle_count = 1
                raw_acc = body.get("accuracy_m")
                accuracy_m = None
                if raw_acc is not None:
                    try:
                        accuracy_m = max(0.0, float(raw_acc))
                    except (TypeError, ValueError):
                        accuracy_m = None

                result = db.report_accident(
                    lat=lat,
                    lng=lng,
                    city_label=str(body.get("city_label", "")).strip(),
                    severity=severity,
                    injuries=injuries,
                    vehicle_count=vehicle_count,
                    description=str(body.get("description", "")).strip(),
                    accuracy_m=accuracy_m,
                    user_id=uid,
                )
                self._send_json(HTTPStatus.CREATED, result)
                return

            if path == "/api/alerts/trigger":
                alert_type = str(body.get("alert_type", "sos")).strip() or "sos"
                headline = str(body.get("headline", "Emergency Alert")).strip()
                message = str(body.get("message", "Alert sent to emergency contacts.")).strip()
                city_label = str(body.get("city_label", "Vijayawada, AP")).strip()
                status = str(body.get("status", "active")).strip()
                raw_acc = body.get("accuracy_m")
                accuracy_m = None
                if raw_acc is not None:
                    try:
                        accuracy_m = max(0.0, float(raw_acc))
                    except (TypeError, ValueError):
                        accuracy_m = None
                try:
                    lat = float(body.get("lat", 16.5062))
                    lng = float(body.get("lng", 80.6480))
                except (TypeError, ValueError):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Invalid alert coordinates.")
                    return
                alert = db.trigger_alert(
                    alert_type=alert_type,
                    headline=headline,
                    message=message,
                    lat=lat,
                    lng=lng,
                    city_label=city_label,
                    status=status,
                    accuracy_m=accuracy_m,
                    user_id=uid,
                )
                self._send_json(HTTPStatus.CREATED, {"alert": alert})
                return

            dispatch_match = re.fullmatch(r"/api/alerts/(\d+)/dispatch", path)
            if dispatch_match:
                has_internet = bool(body.get("has_internet", True))
                res = db.dispatch_alert(
                    int(dispatch_match.group(1)),
                    has_internet=has_internet,
                    user_id=uid,
                )
                if not res:
                    self._send_error(HTTPStatus.NOT_FOUND, "Alert not found.")
                    return
                self._send_json(HTTPStatus.OK, res)
                return

            cancel_match = re.fullmatch(r"/api/alerts/(\d+)/cancel", path)
            if cancel_match:
                reason = str(body.get("reason", "Emergency Alert cancelled by user")).strip()
                alert = db.cancel_alert(int(cancel_match.group(1)), reason=reason, user_id=uid)
                if not alert:
                    self._send_error(HTTPStatus.NOT_FOUND, "Alert not found.")
                    return
                self._send_json(HTTPStatus.OK, {"alert": alert})
                return

            if path == "/api/safe":
                msg = str(body.get("message", "Marked I'm Safe — Live tracking stopped")).strip()
                res = db.mark_safe(message=msg, user_id=uid)
                self._send_json(HTTPStatus.OK, res)
                return

            if path == "/api/activities":
                title = str(body.get("title", "")).strip()
                if not title:
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Activity title is required.")
                    return
                danger = bool(body.get("danger", False))
                act = db.add_activity(title=title, danger=danger, user_id=uid)
                self._send_json(HTTPStatus.CREATED, {"activity": act})
                return

            self._send_error(HTTPStatus.NOT_FOUND, "API endpoint not found.")

        def do_PATCH(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            if path != "/api/profile":
                self._send_error(HTTPStatus.NOT_FOUND, "API endpoint not found.")
                return
            body = self._read_json()
            if body is None:
                return
            if "phone" in body:
                phone_val = str(body.get("phone", "")).strip()
                if not PHONE_PATTERN.match(phone_val):
                    self._send_error(HTTPStatus.UNPROCESSABLE_ENTITY, "Invalid registered phone number.")
                    return
            uid, _ = self._resolve_user_context()
            profile = db.update_profile(body, user_id=uid)
            self._send_json(HTTPStatus.OK, {"profile": profile})

        def do_DELETE(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            uid, _ = self._resolve_user_context()

            contact_match = re.fullmatch(r"/api/contacts/(\d+)", path)
            if contact_match:
                deleted = db.delete_contact(int(contact_match.group(1)), user_id=uid)
                if not deleted:
                    self._send_error(HTTPStatus.NOT_FOUND, "Contact not found.")
                    return
                self._send_json(HTTPStatus.OK, {"deleted": True})
                return

            if path == "/api/activities":
                db.clear_activities(user_id=uid)
                self._send_json(HTTPStatus.OK, {"cleared": True})
                return

            self._send_error(HTTPStatus.NOT_FOUND, "API endpoint not found.")

    return LifeShieldHandler


def run_server(host: str = "0.0.0.0", port: int = 8091) -> None:
    db = LifeShieldDB()
    handler = create_handler(db=db, static_dir=ROOT_DIR)
    server = ThreadingHTTPServer((host, port), handler)
    print(f"Life Shield India backend running at http://localhost:{port} (SQLite: {db.db_path})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Life Shield backend...")
    finally:
        server.server_close()


if __name__ == "__main__":
    port_val = int(os.environ.get("PORT", "8091"))
    run_server(port=port_val)
