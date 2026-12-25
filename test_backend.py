"""Unit and integration tests for LifeShield AI India Python backend."""

from __future__ import annotations

import io
import json
import tempfile
import unittest
from pathlib import Path

from db import LifeShieldDB
from server import ROOT_DIR, create_handler


class _MockSocket:
    """Minimal socket-like wrapper around BytesIO for testing BaseHTTPRequestHandler."""

    def __init__(self, raw_request: bytes) -> None:
        self._rfile = io.BytesIO(raw_request)
        self._wfile = io.BytesIO()

    def makefile(self, mode: str, *args, **kwargs):  # noqa: ANN002, ANN003
        return self._rfile if "r" in mode else self._wfile

    def sendall(self, data: bytes) -> None:
        self._wfile.write(data)

    def raw_response(self) -> bytes:
        return self._wfile.getvalue()


class LifeShieldBackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp_dir.name) / "test_lifeshield.db"
        self.db = LifeShieldDB(db_path=self.db_path)
        self.handler_cls = create_handler(db=self.db, static_dir=ROOT_DIR)

    def tearDown(self) -> None:
        self.tmp_dir.cleanup()

    def _dispatch_http(
        self,
        method: str,
        path: str,
        payload: dict | None = None,
        token: str | None = None,
    ) -> tuple[int, dict, bytes]:
        body = json.dumps(payload).encode("utf-8") if payload is not None else b""
        headers = [
            f"{method} {path} HTTP/1.1",
            "Host: localhost:8091",
            "Connection: close",
        ]
        if token:
            headers.append(f"Authorization: Bearer {token}")
        if payload is not None:
            headers.append("Content-Type: application/json")
            headers.append(f"Content-Length: {len(body)}")
        raw_req = ("\r\n".join(headers) + "\r\n\r\n").encode("utf-8") + body

        sock = _MockSocket(raw_req)
        self.handler_cls(sock, ("127.0.0.1", 50000), None)
        raw_resp = sock.raw_response()
        head_bytes, _, resp_body = raw_resp.partition(b"\r\n\r\n")
        header_lines = head_bytes.decode("utf-8", errors="replace").splitlines()
        status_code = int(header_lines[0].split()[1])
        resp_headers = {
            k.strip().lower(): v.strip()
            for line in header_lines[1:]
            if ":" in line
            for k, v in [line.split(":", 1)]
        }
        return status_code, resp_headers, resp_body

    def _request_json(
        self,
        method: str,
        path: str,
        payload: dict | None = None,
        token: str | None = None,
    ) -> tuple[int, dict]:
        status, _, body = self._dispatch_http(method, path, payload, token=token)
        return status, json.loads(body.decode("utf-8"))

    def test_health_and_bootstrap_defaults(self) -> None:
        status, health = self._request_json("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["region"], "IN")
        self.assertEqual(health["timezone"], "Asia/Kolkata")

        status, boot = self._request_json("GET", "/api/bootstrap")
        self.assertEqual(status, 200)
        self.assertEqual(len(boot["contacts"]), 0)
        self.assertAlmostEqual(boot["location"]["lat"], 16.5062, places=4)
        self.assertEqual(boot["profile"]["full_name"], "Arjun Kumar")
        self.assertEqual(len(boot["helplines"]), 6)

    def test_contacts_crud_and_ping(self) -> None:
        status, err = self._request_json("POST", "/api/contacts", {"name": "Bad", "phone": "abc"})
        self.assertEqual(status, 422)
        self.assertIn("error", err)

        # More than 10 digits must return a clear warning
        status, over_err = self._request_json(
            "POST", "/api/contacts", {"name": "TooLong", "phone": "987654321012"}
        )
        self.assertEqual(status, 422)
        self.assertIn("12 digits", over_err["error"])
        self.assertIn("10 digits", over_err["error"])

        # Fewer than 10 digits rejected
        status, short_err = self._request_json(
            "POST", "/api/contacts", {"name": "TooShort", "phone": "98765"}
        )
        self.assertEqual(status, 422)
        self.assertIn("10 digits", short_err["error"])

        # Plain 10-digit input auto-prefixes +91
        status, created = self._request_json(
            "POST",
            "/api/contacts",
            {"name": "Meera Nair", "phone": "9845011223", "relation": "Family", "level": "Level 1"},
        )
        self.assertEqual(status, 201)
        self.assertEqual(created["contact"]["phone"], "+91 98450 11223")
        cid = created["contact"]["id"]

        status, ping = self._request_json("POST", f"/api/contacts/{cid}/ping", {})
        self.assertEqual(status, 200)
        self.assertEqual(ping["status"], "delivered")
        self.assertIn("Arjun Kumar", ping["message_text"])
        self.assertIn("+91 98480 12345", ping["message_text"])
        self.assertIn("maps.google.com/?q=", ping["message_text"])
        self.assertTrue(ping["sms_uri"].startswith("sms:"))
        self.assertTrue(ping["whatsapp_url"].startswith("https://wa.me/91"))

        status, deleted = self._request_json("DELETE", f"/api/contacts/{cid}")
        self.assertEqual(status, 200)
        self.assertTrue(deleted["deleted"])

    def test_accident_report_persistence_and_alert_link(self) -> None:
        status, result = self._request_json(
            "POST",
            "/api/accidents/report",
            {
                "severity": "severe",
                "injuries": "minor",
                "vehicle_count": 2,
                "description": "Collision near the bypass",
                "lat": 16.5062,
                "lng": 80.6480,
                "city_label": "Vijayawada, AP",
                "accuracy_m": 8.5,
            },
        )
        self.assertEqual(status, 201)
        accident = result["accident"]
        alert = result["alert"]
        self.assertEqual(accident["severity"], "severe")
        self.assertEqual(accident["injuries"], "minor")
        self.assertEqual(accident["vehicle_count"], 2)
        self.assertEqual(accident["description"], "Collision near the bypass")
        self.assertEqual(accident["alert_id"], alert["id"])
        self.assertEqual(alert["alert_type"], "accident")

        status, listed = self._request_json("GET", "/api/accidents")
        self.assertEqual(status, 200)
        self.assertEqual(len(listed["accidents"]), 1)
        self.assertEqual(listed["accidents"][0]["id"], accident["id"])

    def test_location_and_profile_persistence(self) -> None:
        status, loc_res = self._request_json(
            "POST",
            "/api/location",
            {
                "lat": 17.3920,
                "lng": 78.4900,
                "city_label": "",
                "accuracy_m": 12.4,
                "source": "gps",
                "live_tracking": True,
                "log_activity": True,
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(loc_res["location"]["city_label"], "Hyderabad, TS")
        self.assertAlmostEqual(loc_res["location"]["accuracy_m"], 12.4, places=1)
        self.assertEqual(loc_res["location"]["source"], "gps")

        status, prof_res = self._request_json(
            "PATCH",
            "/api/profile",
            {
                "full_name": "Sneha Verma",
                "phone": "+91 99887 76655",
                "language": "te",
                "erss_auto": False,
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(prof_res["profile"]["full_name"], "Sneha Verma")
        self.assertEqual(prof_res["profile"]["phone"], "+91 99887 76655")
        self.assertEqual(prof_res["profile"]["language"], "te")
        self.assertFalse(prof_res["profile"]["erss_auto"])

    def test_alert_trigger_dispatch_and_safe_flow(self) -> None:
        status, add_res = self._request_json(
            "POST",
            "/api/contacts",
            {"name": "Priya Sharma", "phone": "9848022109", "relation": "Family", "level": "Level 1"},
        )
        self.assertEqual(status, 201)

        status, trig = self._request_json(
            "POST",
            "/api/alerts/trigger",
            {
                "alert_type": "accident",
                "headline": "Possible Accident Detected",
                "message": "Alert sent to your emergency contacts.",
                "lat": 16.5062,
                "lng": 80.6480,
                "city_label": "Vijayawada, AP",
            },
        )
        self.assertEqual(status, 201)
        alert_id = trig["alert"]["id"]

        status, disp = self._request_json(
            "POST", f"/api/alerts/{alert_id}/dispatch", {"has_internet": True}
        )
        self.assertEqual(status, 200)
        self.assertTrue(disp["erss_ticket"].startswith("ERSS-IN-"))
        self.assertEqual(disp["delivery_mode"], "WhatsApp + SMS")
        self.assertEqual(len(disp["receipts"]), 1)
        self.assertIn("🚨⚠️🆘", disp["message_text"])
        self.assertIn("ACCIDENT EMERGENCY", disp["message_text"])
        self.assertIn("Life Shield India", disp["message_text"])
        self.assertIn("Arjun Kumar", disp["message_text"])
        self.assertIn("+91 98480 12345", disp["message_text"])
        self.assertIn("AP 16 EV 4421", disp["message_text"])
        self.assertIn("maps.google.com/?q=16.506200,80.648000", disp["message_text"])
        self.assertIn("Dear Priya Sharma", disp["receipts"][0]["message_text"])
        self.assertTrue(disp["receipts"][0]["whatsapp_url"].startswith("https://wa.me/91"))

        # Offline fallback (no internet -> SMS Only)
        status, offline_disp = self._request_json(
            "POST", f"/api/alerts/{alert_id}/dispatch", {"has_internet": False}
        )
        self.assertEqual(status, 200)
        self.assertEqual(offline_disp["delivery_mode"], "SMS Only (No Internet)")
        self.assertIn("NO INTERNET - OFFLINE SMS ALERT", offline_disp["message_text"])
        self.assertIn("🚨⚠️🆘", offline_disp["message_text"])
        self.assertIsNone(offline_disp["receipts"][0]["whatsapp_url"])
        self.assertTrue(offline_disp["receipts"][0]["sms_uri"].startswith("sms:"))

        status, safe = self._request_json("POST", "/api/safe", {"message": "Marked I'm Safe"})
        self.assertEqual(status, 200)
        self.assertEqual(safe["status"], "safe")
        self.assertFalse(safe["live_tracking"])
        self.assertIn("Arjun Kumar", safe["safe_message"])
        self.assertIn("+91 98480 12345", safe["safe_message"])

        status, boot = self._request_json("GET", "/api/bootstrap")
        self.assertEqual(status, 200)
        self.assertIsNone(boot["active_alert"])
        self.assertFalse(boot["location"]["live_tracking"])

    def test_auth_register_unique_gmail_and_login(self) -> None:
        # Reject non-gmail address
        status, bad = self._request_json(
            "POST",
            "/api/auth/register",
            {
                "first_name": "Kiran",
                "last_name": "Patel",
                "phone": "+91 98111 22334",
                "gmail": "kiran@yahoo.com",
            },
        )
        self.assertEqual(status, 422)
        self.assertIn("gmail.com", bad["error"])

        # Register valid unique Gmail account
        status, reg = self._request_json(
            "POST",
            "/api/auth/register",
            {
                "first_name": "Kiran",
                "last_name": "Patel",
                "phone": "+91 98111 22334",
                "gmail": "kiran.patel@gmail.com",
            },
        )
        self.assertEqual(status, 201)
        self.assertEqual(reg["profile"]["full_name"], "Kiran Patel")
        self.assertEqual(reg["profile"]["gmail"], "kiran.patel@gmail.com")
        token = reg["token"]

        # Verify session lookup
        status, me = self._request_json("GET", f"/api/auth/me?token={token}")
        self.assertEqual(status, 200)
        self.assertTrue(me["authenticated"])
        self.assertEqual(me["user"]["gmail"], "kiran.patel@gmail.com")

        # Duplicate Gmail (case-insensitive) must return 409 Conflict
        status, dup = self._request_json(
            "POST",
            "/api/auth/register",
            {
                "first_name": "Another",
                "last_name": "User",
                "phone": "+91 99999 00000",
                "gmail": "Kiran.Patel@GMAIL.com",
            },
        )
        self.assertEqual(status, 409)
        self.assertEqual(dup["code"], "DUPLICATE_GMAIL")
        self.assertIn("already registered", dup["error"])

        # Login with wrong phone fails
        status, bad_login = self._request_json(
            "POST",
            "/api/auth/login",
            {"gmail": "kiran.patel@gmail.com", "phone": "+91 00000 00000"},
        )
        self.assertEqual(status, 401)
        self.assertIn("does not match", bad_login["error"])

        # Login with matching Gmail + phone succeeds
        status, ok_login = self._request_json(
            "POST",
            "/api/auth/login",
            {"gmail": "kiran.patel@gmail.com", "phone": "9811122334"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(ok_login["user"]["first_name"], "Kiran")

        # Logout clears session
        status, out = self._request_json("POST", "/api/auth/logout", {"token": ok_login["token"]})
        self.assertEqual(status, 200)
        self.assertTrue(out["logged_out"])

    def test_static_files_and_source_protection(self) -> None:
        status, _, body = self._dispatch_http("GET", "/index.html")
        self.assertEqual(status, 200)
        self.assertIn(b"Life <span>Shield</span>", body)
        self.assertIn(b'rel="manifest" href="manifest.json"', body)

        status, _, login_body = self._dispatch_http("GET", "/login.html")
        self.assertEqual(status, 200)
        self.assertIn(b"Create Account", login_body)

        status, man_headers, man_body = self._dispatch_http("GET", "/manifest.json")
        self.assertEqual(status, 200)
        self.assertIn("application/manifest+json", man_headers.get("content-type", ""))
        self.assertIn(b'"display": "standalone"', man_body)
        self.assertIn(b'"version": "2.0.0"', man_body)

        status, sw_headers, sw_body = self._dispatch_http("GET", "/sw.js")
        self.assertEqual(status, 200)
        self.assertEqual(sw_headers.get("service-worker-allowed"), "/")
        self.assertIn(b"lifeshield-pwa-v5", sw_body)

        status, icon_headers, icon_body = self._dispatch_http("GET", "/assets/icon-192.png")
        self.assertEqual(status, 200)
        self.assertIn("image/png", icon_headers.get("content-type", ""))
        self.assertTrue(icon_body.startswith(b"\x89PNG\r\n\x1a\n"))

        status, err = self._request_json("GET", "/server.py")
        self.assertEqual(status, 404)
        self.assertIn("error", err)

    def test_per_user_database_data_isolation(self) -> None:
        # User 1 registers -> gets brand-new isolated dataset
        st1, reg1 = self._request_json(
            "POST",
            "/api/auth/register",
            {
                "first_name": "Asha",
                "last_name": "Rao",
                "phone": "+91 90123 45678",
                "gmail": "asha.rao@gmail.com",
            },
        )
        self.assertEqual(st1, 201)
        tok1 = reg1["token"]
        self.assertEqual(reg1["profile"]["full_name"], "Asha Rao")
        self.assertEqual(reg1["user_data"]["counts"]["contacts"], 0)

        # User 1 updates medical ID and saves a contact
        st, prof1 = self._request_json(
            "PATCH",
            "/api/profile",
            {"blood_group": "AB+ Positive", "vehicle_reg": "TS 09 AB 1234"},
            token=tok1,
        )
        self.assertEqual(st, 200)
        self.assertEqual(prof1["profile"]["blood_group"], "AB+ Positive")

        st, c1 = self._request_json(
            "POST",
            "/api/contacts",
            {"name": "Rao Home", "phone": "9012300001", "relation": "Family", "level": "Level 1"},
            token=tok1,
        )
        self.assertEqual(st, 201)
        c1_id = c1["contact"]["id"]

        # User 2 registers -> gets completely separate new data (0 contacts, own profile)
        st2, reg2 = self._request_json(
            "POST",
            "/api/auth/register",
            {
                "first_name": "Vikram",
                "last_name": "Menon",
                "phone": "9888877777",
                "gmail": "vikram.menon@gmail.com",
            },
        )
        self.assertEqual(st2, 201)
        tok2 = reg2["token"]
        self.assertEqual(reg2["profile"]["full_name"], "Vikram Menon")
        self.assertEqual(reg2["profile"]["vehicle_reg"], "Not Set")
        self.assertEqual(reg2["user_data"]["counts"]["contacts"], 0)

        # User 2 cannot view or delete User 1's contact
        st, boot2 = self._request_json("GET", "/api/bootstrap", token=tok2)
        self.assertEqual(st, 200)
        self.assertTrue(boot2["authenticated"])
        self.assertEqual(len(boot2["contacts"]), 0)
        self.assertEqual(boot2["profile"]["full_name"], "Vikram Menon")

        st_del, _ = self._request_json("DELETE", f"/api/contacts/{c1_id}", token=tok2)
        self.assertEqual(st_del, 404)

        # User 2 adds their own contact and inspects /api/user/data
        st, _ = self._request_json(
            "POST",
            "/api/contacts",
            {"name": "Menon Office", "phone": "9888811111", "relation": "Friend", "level": "Level 1"},
            token=tok2,
        )
        self.assertEqual(st, 201)

        st, udata2 = self._request_json("GET", "/api/user/data", token=tok2)
        self.assertEqual(st, 200)
        self.assertEqual(udata2["counts"]["contacts"], 1)
        self.assertEqual(udata2["contacts"][0]["name"], "Menon Office")

        # User 1 still has ONLY their own saved data when fetching with token 1
        st, udata1 = self._request_json("GET", "/api/user/data", token=tok1)
        self.assertEqual(st, 200)
        self.assertEqual(udata1["profile"]["full_name"], "Asha Rao")
        self.assertEqual(udata1["profile"]["blood_group"], "AB+ Positive")
        self.assertEqual(udata1["counts"]["contacts"], 1)
        self.assertEqual(udata1["contacts"][0]["name"], "Rao Home")


if __name__ == "__main__":
    unittest.main()
