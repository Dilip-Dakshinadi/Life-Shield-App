"""SQLite persistence layer for Life Shield (India Edition)."""

from __future__ import annotations

import math
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import quote

try:
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    try:
        IST = ZoneInfo("Asia/Kolkata")
    except ZoneInfoNotFoundError:
        IST = timezone(timedelta(hours=5, minutes=30), name="IST")
except ImportError:
    IST = timezone(timedelta(hours=5, minutes=30), name="IST")

DEFAULT_DB_PATH = Path(__file__).resolve().parent / "lifeshield_india.db"


class DuplicateGmailError(Exception):
    """Raised when attempting to register with a Gmail already in the database."""


INDIA_HELPLINES = [
    {"number": "112", "label": "ERSS All-in-One", "category": "National Emergency"},
    {"number": "108", "label": "Ambulance", "category": "Medical"},
    {"number": "100", "label": "Police", "category": "Law Enforcement"},
    {"number": "1091", "label": "Women Helpline", "category": "Safety"},
    {"number": "101", "label": "Fire Service", "category": "Fire & Rescue"},
    {"number": "1033", "label": "NHAI Highway", "category": "Road Accident"},
]

DEFAULT_CONTACTS: list[tuple[str, str, str, str]] = []

# Offline India City Reference Table for reliable reverse-locality naming
INDIA_CITY_CENTERS: list[tuple[str, float, float]] = [
    ("Vijayawada, AP", 16.5062, 80.6480),
    ("Guntur, AP", 16.3067, 80.4365),
    ("Visakhapatnam, AP", 17.6868, 83.2185),
    ("Tirupati, AP", 13.6288, 79.4192),
    ("Hyderabad, TS", 17.3850, 78.4867),
    ("Warangal, TS", 17.9689, 79.5941),
    ("Bengaluru, KA", 12.9716, 77.5946),
    ("Mysuru, KA", 12.2958, 76.6394),
    ("Mangaluru, KA", 12.9141, 74.8560),
    ("Chennai, TN", 13.0827, 80.2707),
    ("Coimbatore, TN", 11.0168, 76.9558),
    ("Madurai, TN", 9.9252, 78.1198),
    ("Kochi, KL", 9.9312, 76.2673),
    ("Thiruvananthapuram, KL", 8.5241, 76.9366),
    ("Mumbai, MH", 19.0760, 72.8777),
    ("Pune, MH", 18.5204, 73.8567),
    ("Nagpur, MH", 21.1458, 79.0882),
    ("Ahmedabad, GJ", 23.0225, 72.5714),
    ("Jaipur, RJ", 26.9124, 75.7873),
    ("New Delhi, DL", 28.6139, 77.2090),
    ("Lucknow, UP", 26.8467, 80.9462),
    ("Kolkata, WB", 22.5726, 88.3639),
    ("Bhubaneswar, OD", 20.2961, 85.8245),
    ("Chandigarh, CH", 30.7333, 76.7794),
]


def now_ist_iso() -> str:
    return datetime.now(IST).isoformat(timespec="seconds")


def now_ist_display() -> str:
    dt = datetime.now(IST)
    return dt.strftime("%d %b %Y, %I:%M %p IST")


def _haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def resolve_india_locality(lat: float, lng: float) -> str:
    """Return nearest Indian city/locality label using Haversine distance."""
    nearest_name = "India GPS"
    nearest_km = float("inf")
    for name, c_lat, c_lng in INDIA_CITY_CENTERS:
        dist = _haversine_km(lat, lng, c_lat, c_lng)
        if dist < nearest_km:
            nearest_km = dist
            nearest_name = name
    if nearest_km <= 8.0:
        return nearest_name
    if nearest_km <= 120.0:
        return f"Near {nearest_name} ({nearest_km:.1f} km)"
    return "India Region GPS"


def format_coord_text(lat: float, lng: float) -> str:
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lng >= 0 else "W"
    return f"{abs(lat):.5f}° {ns}, {abs(lng):.5f}° {ew}"


def build_maps_url(lat: float, lng: float) -> str:
    return f"https://maps.google.com/?q={lat:.6f},{lng:.6f}"


def _normalize_wa_digits(phone: str) -> str | None:
    digits = re.sub(r"\D", "", phone)
    if len(digits) == 10:
        return f"91{digits}"
    if len(digits) >= 11:
        return digits
    return None


def build_sms_uri(phone: str, body: str) -> str:
    return f"sms:{phone}?body={quote(body)}"


def build_whatsapp_url(phone: str, body: str) -> str | None:
    wa_digits = _normalize_wa_digits(phone)
    if not wa_digits:
        return None
    return f"https://wa.me/{wa_digits}?text={quote(body)}"


def get_emergency_type_banner(alert_type: str) -> tuple[str, str]:
    """Return (emergency_type_label, danger_symbol_banner) for an alert type."""
    normalized = (alert_type or "sos").strip().lower()
    if normalized == "accident":
        return "ACCIDENT EMERGENCY", "🚨⚠️🆘 DANGER - ACCIDENT EMERGENCY"
    if normalized == "voice":
        return "VOICE DISTRESS SOS", "🚨🆘⚠️ DANGER - VOICE DISTRESS SOS"
    return "SOS EMERGENCY", "🚨🆘⚠️ DANGER - SOS EMERGENCY"


def build_emergency_message(
    profile: dict[str, Any],
    alert: dict[str, Any],
    erss_ticket: str,
    accuracy_m: float | None = None,
    recipient: dict[str, Any] | None = None,
    has_internet: bool = True,
) -> str:
    """Build emergency message with danger symbols, emergency type, person details, and GPS."""
    lat = float(alert["lat"])
    lng = float(alert["lng"])
    coord_text = format_coord_text(lat, lng)
    maps_url = build_maps_url(lat, lng)
    acc_note = f" (±{round(accuracy_m)}m GPS)" if accuracy_m is not None else ""
    greeting = f"Dear {recipient['name']}, " if recipient else ""
    em_type_label, danger_banner = get_emergency_type_banner(alert.get("alert_type", "sos"))
    channel_tag = (
        "Channel: WhatsApp + SMS (Online)"
        if has_internet
        else "📵 NO INTERNET - OFFLINE SMS ALERT"
    )

    return (
        f"{danger_banner} (Life Shield India) ⚠️🆘🚨 | "
        f"{greeting}Emergency Type: {em_type_label} ({alert['headline']}) for {profile['full_name']} "
        f"(Reg. Phone: {profile['phone']}). "
        f"📍 Location: {alert['city_label']} [{coord_text}]{acc_note} - Live Map: {maps_url} | "
        f"Time: {now_ist_display()} | "
        f"Medical ID: Blood {profile['blood_group']}, Vehicle {profile['vehicle_reg']}, "
        f"Allergies: {profile['allergies']} | ERSS 112 Ref: {erss_ticket} | {channel_tag}."
    )


def build_ping_message(
    profile: dict[str, Any],
    contact: dict[str, Any],
    location: dict[str, Any],
) -> str:
    lat = float(location["lat"])
    lng = float(location["lng"])
    coord_text = format_coord_text(lat, lng)
    maps_url = build_maps_url(lat, lng)
    acc = location.get("accuracy_m")
    acc_note = f" (±{round(acc)}m)" if acc is not None else ""

    return (
        f"Life Shield Safety Check-in: Hi {contact['name']} ({contact['phone']}), "
        f"this is {profile['full_name']} (Reg. Phone: {profile['phone']}). "
        f"My current location is {location['city_label']} [{coord_text}]{acc_note}: {maps_url} "
        f"at {now_ist_display()}."
    )


def build_safe_message(profile: dict[str, Any], location: dict[str, Any] | None) -> str:
    loc_part = ""
    if location:
        lat = float(location["lat"])
        lng = float(location["lng"])
        loc_part = f" at {location['city_label']} [{format_coord_text(lat, lng)}]"
    return (
        f"✅ SAFE UPDATE (Life Shield): {profile['full_name']} (Reg. Phone: {profile['phone']}) "
        f"marked 'I'm Safe'{loc_part} at {now_ist_display()}. Live tracking stopped."
    )


class LifeShieldDB:
    """Thread-safe SQLite helper for LifeShield AI backend state."""

    def __init__(self, db_path: Path | str = DEFAULT_DB_PATH) -> None:
        self.db_path = Path(db_path)
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    @staticmethod
    def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
        existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    first_name TEXT NOT NULL,
                    last_name TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    gmail TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS user_profiles (
                    user_id INTEGER PRIMARY KEY,
                    full_name TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    gmail TEXT NOT NULL DEFAULT '',
                    city_label TEXT NOT NULL,
                    city_key TEXT NOT NULL,
                    blood_group TEXT NOT NULL,
                    vehicle_reg TEXT NOT NULL,
                    abha_id TEXT NOT NULL,
                    allergies TEXT NOT NULL,
                    ai_detection INTEGER NOT NULL DEFAULT 1,
                    audio_alert INTEGER NOT NULL DEFAULT 1,
                    erss_auto INTEGER NOT NULL DEFAULT 1,
                    language TEXT NOT NULL DEFAULT 'en',
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS profile (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    full_name TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    gmail TEXT NOT NULL DEFAULT '',
                    city_label TEXT NOT NULL,
                    city_key TEXT NOT NULL,
                    blood_group TEXT NOT NULL,
                    vehicle_reg TEXT NOT NULL,
                    abha_id TEXT NOT NULL,
                    allergies TEXT NOT NULL,
                    ai_detection INTEGER NOT NULL DEFAULT 1,
                    audio_alert INTEGER NOT NULL DEFAULT 1,
                    erss_auto INTEGER NOT NULL DEFAULT 1,
                    language TEXT NOT NULL DEFAULT 'en',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS contacts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    name TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    relation TEXT NOT NULL,
                    level TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS locations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    lat REAL NOT NULL,
                    lng REAL NOT NULL,
                    city_label TEXT NOT NULL,
                    live_tracking INTEGER NOT NULL DEFAULT 1,
                    accuracy_m REAL,
                    source TEXT NOT NULL DEFAULT 'preset',
                    recorded_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS alerts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    alert_type TEXT NOT NULL,
                    headline TEXT NOT NULL,
                    message TEXT NOT NULL,
                    lat REAL NOT NULL,
                    lng REAL NOT NULL,
                    city_label TEXT NOT NULL,
                    status TEXT NOT NULL,
                    erss_ticket TEXT,
                    contacts_notified INTEGER NOT NULL DEFAULT 0,
                    dispatched_message TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS accidents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    alert_id INTEGER,
                    severity TEXT NOT NULL DEFAULT 'unknown',
                    injuries TEXT NOT NULL DEFAULT 'unknown',
                    vehicle_count INTEGER NOT NULL DEFAULT 1,
                    description TEXT NOT NULL DEFAULT '',
                    lat REAL NOT NULL,
                    lng REAL NOT NULL,
                    city_label TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'reported',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (alert_id) REFERENCES alerts(id) ON DELETE SET NULL
                );

                CREATE TABLE IF NOT EXISTS activities (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL DEFAULT 1,
                    title TEXT NOT NULL,
                    danger INTEGER NOT NULL DEFAULT 0,
                    time_display TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            # Safe migrations for pre-existing DBs
            self._ensure_column(conn, "profile", "gmail", "TEXT NOT NULL DEFAULT 'arjun.kumar@gmail.com'")
            self._ensure_column(conn, "contacts", "user_id", "INTEGER NOT NULL DEFAULT 1")
            self._ensure_column(conn, "locations", "user_id", "INTEGER NOT NULL DEFAULT 1")
            self._ensure_column(conn, "locations", "accuracy_m", "REAL")
            self._ensure_column(conn, "locations", "source", "TEXT NOT NULL DEFAULT 'preset'")
            self._ensure_column(conn, "alerts", "user_id", "INTEGER NOT NULL DEFAULT 1")
            self._ensure_column(conn, "alerts", "dispatched_message", "TEXT")
            self._ensure_column(conn, "activities", "user_id", "INTEGER NOT NULL DEFAULT 1")
            self._seed_defaults(conn)

    def _ensure_user_workspace(
        self,
        conn: sqlite3.Connection,
        user_id: int,
        is_new: bool = False,
    ) -> None:
        """Ensure each user owns their own profile, location, and initial activity data."""
        now_iso = now_ist_iso()
        now_disp = now_ist_display()
        user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        if not user_row:
            return

        full_name = f"{user_row['first_name']} {user_row['last_name']}".strip()
        existing_prof = conn.execute(
            "SELECT user_id FROM user_profiles WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        if not existing_prof:
            conn.execute(
                """
                INSERT INTO user_profiles (
                    user_id, full_name, phone, gmail, city_label, city_key,
                    blood_group, vehicle_reg, abha_id, allergies,
                    ai_detection, audio_alert, erss_auto, language, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, 'en', ?)
                """,
                (
                    user_id,
                    full_name,
                    user_row["phone"],
                    user_row["gmail"],
                    "Vijayawada, AP",
                    "vijayawada",
                    "O+ Positive",
                    "AP 16 EV 4421" if user_id == 1 else "Not Set",
                    "91-4820-XXXX-71" if user_id == 1 else "Not Linked",
                    "None Reported",
                    now_iso,
                ),
            )

        has_loc = conn.execute(
            "SELECT COUNT(*) FROM locations WHERE user_id = ?",
            (user_id,),
        ).fetchone()[0]
        if has_loc == 0:
            conn.execute(
                "INSERT INTO locations (user_id, lat, lng, city_label, live_tracking, accuracy_m, source, recorded_at) VALUES (?, ?, ?, ?, 1, NULL, 'preset', ?)",
                (user_id, 16.5062, 80.6480, "Vijayawada, AP", now_iso),
            )

        if is_new:
            conn.execute(
                "INSERT INTO activities (user_id, title, danger, time_display, created_at) VALUES (?, ?, 0, ?, ?)",
                (user_id, f"Created Life Shield account for {full_name}", now_disp, now_iso),
            )

    def _seed_defaults(self, conn: sqlite3.Connection) -> None:
        now_iso = now_ist_iso()
        now_disp = now_ist_display()

        if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            conn.execute(
                "INSERT INTO users (first_name, last_name, phone, gmail, created_at) VALUES (?, ?, ?, ?, ?)",
                ("Arjun", "Kumar", "+91 98480 12345", "arjun.kumar@gmail.com", now_iso),
            )

        # One-time migration from legacy singleton profile row -> per-user user_profiles
        if conn.execute("SELECT COUNT(*) FROM user_profiles").fetchone()[0] == 0:
            legacy = conn.execute("SELECT * FROM profile WHERE id = 1").fetchone()
            if legacy:
                legacy_dict = dict(legacy)
                matched = conn.execute(
                    "SELECT id FROM users WHERE LOWER(gmail) = LOWER(?)",
                    (legacy_dict.get("gmail", ""),),
                ).fetchone()
                owner_id = matched["id"] if matched else 1
                conn.execute(
                    """
                    INSERT OR IGNORE INTO user_profiles (
                        user_id, full_name, phone, gmail, city_label, city_key,
                        blood_group, vehicle_reg, abha_id, allergies,
                        ai_detection, audio_alert, erss_auto, language, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        owner_id,
                        legacy_dict["full_name"],
                        legacy_dict["phone"],
                        legacy_dict.get("gmail", ""),
                        legacy_dict["city_label"],
                        legacy_dict["city_key"],
                        legacy_dict["blood_group"],
                        legacy_dict["vehicle_reg"],
                        legacy_dict["abha_id"],
                        legacy_dict["allergies"],
                        legacy_dict["ai_detection"],
                        legacy_dict["audio_alert"],
                        legacy_dict["erss_auto"],
                        legacy_dict["language"],
                        legacy_dict["updated_at"],
                    ),
                )
                if owner_id != 1:
                    for tbl in ("contacts", "locations", "alerts", "activities"):
                        conn.execute(f"UPDATE {tbl} SET user_id = ? WHERE user_id = 1", (owner_id,))

            for u in conn.execute("SELECT id FROM users ORDER BY id ASC").fetchall():
                self._ensure_user_workspace(conn, u["id"], is_new=False)

        if conn.execute("SELECT COUNT(*) FROM activities WHERE user_id = 1").fetchone()[0] == 0:
            conn.execute(
                "INSERT INTO activities (user_id, title, danger, time_display, created_at) VALUES (1, ?, 0, ?, ?)",
                ("Life Shield Guardian Activated (India IST)", now_disp, now_iso),
            )

    # ---------- Auth & Registered Users ----------
    @staticmethod
    def _normalize_phone_digits(phone: str) -> str:
        digits = re.sub(r"\D", "", phone)
        return digits[-10:] if len(digits) >= 10 else digits

    def register_user(self, first_name: str, last_name: str, phone: str, gmail: str) -> dict[str, Any]:
        clean_first = first_name.strip()
        clean_last = last_name.strip()
        clean_phone = phone.strip()
        clean_gmail = gmail.strip().lower()
        full_name = f"{clean_first} {clean_last}".strip()
        now_iso = now_ist_iso()
        token = uuid.uuid4().hex

        with self._connect() as conn:
            existing = conn.execute(
                "SELECT id, first_name, last_name, gmail FROM users WHERE LOWER(gmail) = LOWER(?)",
                (clean_gmail,),
            ).fetchone()
            if existing:
                raise DuplicateGmailError(
                    f"This Gmail ({clean_gmail}) is already registered! Please use another Gmail or sign in."
                )
            try:
                cur = conn.execute(
                    "INSERT INTO users (first_name, last_name, phone, gmail, created_at) VALUES (?, ?, ?, ?, ?)",
                    (clean_first, clean_last, clean_phone, clean_gmail, now_iso),
                )
            except sqlite3.IntegrityError as exc:
                raise DuplicateGmailError(
                    f"This Gmail ({clean_gmail}) is already registered! Please use another Gmail or sign in."
                ) from exc

            user_id = cur.lastrowid
            conn.execute(
                "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                (token, user_id, now_iso),
            )
            self._ensure_user_workspace(conn, user_id, is_new=True)
            user_row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()

        return {
            "user": dict(user_row),
            "token": token,
            "profile": self.get_profile(user_id=user_id),
            "user_data": self.get_user_database_record(user_id=user_id),
        }

    def login_user(self, gmail: str, phone: str) -> tuple[dict[str, Any] | None, str | None]:
        clean_gmail = gmail.strip().lower()
        clean_phone = phone.strip()
        now_iso = now_ist_iso()

        with self._connect() as conn:
            user_row = conn.execute(
                "SELECT * FROM users WHERE LOWER(gmail) = LOWER(?)",
                (clean_gmail,),
            ).fetchone()
            if not user_row:
                return None, f"No account found for {clean_gmail}. Please create a new account."

            if self._normalize_phone_digits(user_row["phone"]) != self._normalize_phone_digits(clean_phone):
                return None, "Phone number does not match the registered Gmail account."

            token = uuid.uuid4().hex
            conn.execute(
                "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                (token, user_row["id"], now_iso),
            )
            self._ensure_user_workspace(conn, user_row["id"], is_new=False)
            user_dict = dict(user_row)

        user_id = user_dict["id"]
        self.add_activity(
            f"Signed in: {user_dict['first_name']} {user_dict['last_name']} ({clean_gmail})",
            danger=False,
            user_id=user_id,
        )
        return {
            "user": user_dict,
            "token": token,
            "profile": self.get_profile(user_id=user_id),
            "user_data": self.get_user_database_record(user_id=user_id),
        }, None

    def get_session_user(self, token: str) -> dict[str, Any] | None:
        if not token:
            return None
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT u.* FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ?
                """,
                (token,),
            ).fetchone()
            return dict(row) if row else None

    def logout_session(self, token: str) -> None:
        if not token:
            return
        with self._connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))

    def get_user_by_id(self, user_id: int) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return dict(row) if row else None

    # ---------- Profile ----------
    def get_profile(self, user_id: int = 1) -> dict[str, Any]:
        with self._connect() as conn:
            self._ensure_user_workspace(conn, user_id, is_new=False)
            row = conn.execute("SELECT * FROM user_profiles WHERE user_id = ?", (user_id,)).fetchone()
            if not row:
                row = conn.execute("SELECT * FROM user_profiles ORDER BY user_id ASC LIMIT 1").fetchone()
            return self._serialize_profile(row)

    def update_profile(self, fields: dict[str, Any], user_id: int = 1) -> dict[str, Any]:
        allowed_str = {
            "full_name",
            "phone",
            "gmail",
            "city_label",
            "city_key",
            "blood_group",
            "vehicle_reg",
            "abha_id",
            "allergies",
            "language",
        }
        allowed_bool = {"ai_detection", "audio_alert", "erss_auto"}

        updates: list[str] = []
        params: list[Any] = []
        changed_identity = False
        for k, v in fields.items():
            if k in allowed_str and isinstance(v, str) and v.strip():
                updates.append(f"{k} = ?")
                params.append(v.strip())
                if k in {"full_name", "phone"}:
                    changed_identity = True
            elif k in allowed_bool:
                updates.append(f"{k} = ?")
                params.append(1 if bool(v) else 0)

        if updates:
            updates.append("updated_at = ?")
            params.append(now_ist_iso())
            params.append(user_id)
            with self._connect() as conn:
                self._ensure_user_workspace(conn, user_id, is_new=False)
                conn.execute(f"UPDATE user_profiles SET {', '.join(updates)} WHERE user_id = ?", params)
        prof = self.get_profile(user_id=user_id)
        if changed_identity:
            self.add_activity(
                f"Updated registered person profile: {prof['full_name']} ({prof['phone']})",
                danger=False,
                user_id=user_id,
            )
        return prof

    @staticmethod
    def _serialize_profile(row: sqlite3.Row) -> dict[str, Any]:
        data = dict(row)
        data["ai_detection"] = bool(data["ai_detection"])
        data["audio_alert"] = bool(data["audio_alert"])
        data["erss_auto"] = bool(data["erss_auto"])
        return data

    # ---------- Contacts ----------
    def list_contacts(self, user_id: int = 1) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM contacts WHERE user_id = ? ORDER BY level ASC, id ASC",
                (user_id,),
            ).fetchall()
            return [dict(r) for r in rows]

    def add_contact(self, name: str, phone: str, relation: str, level: str, user_id: int = 1) -> dict[str, Any]:
        now_iso = now_ist_iso()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO contacts (user_id, name, phone, relation, level, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (user_id, name, phone, relation, level, now_iso),
            )
            contact_id = cur.lastrowid
            row = conn.execute("SELECT * FROM contacts WHERE id = ?", (contact_id,)).fetchone()
        self.add_activity(f"Added emergency contact: {name} ({phone})", danger=False, user_id=user_id)
        return dict(row)

    def delete_contact(self, contact_id: int, user_id: int = 1) -> bool:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT name FROM contacts WHERE id = ? AND user_id = ?",
                (contact_id, user_id),
            ).fetchone()
            if not row:
                return False
            conn.execute("DELETE FROM contacts WHERE id = ? AND user_id = ?", (contact_id, user_id))
            name = row["name"]
        self.add_activity(f"Removed emergency contact: {name}", danger=False, user_id=user_id)
        return True

    def ping_contact(self, contact_id: int, user_id: int = 1) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM contacts WHERE id = ? AND user_id = ?",
                (contact_id, user_id),
            ).fetchone()
            if not row:
                return None
            contact = dict(row)
        profile = self.get_profile(user_id=user_id)
        location = self.get_latest_location(user_id=user_id)
        message_text = build_ping_message(profile=profile, contact=contact, location=location)
        self.add_activity(
            f"Safety ping to {contact['name']} ({contact['phone']}) from {profile['full_name']} ({profile['phone']})",
            danger=False,
            user_id=user_id,
        )
        return {
            "contact": contact,
            "channel": "SMS+Push",
            "status": "delivered",
            "message_text": message_text,
            "sms_uri": build_sms_uri(contact["phone"], message_text),
            "whatsapp_url": build_whatsapp_url(contact["phone"], message_text),
            "sent_at": now_ist_display(),
        }

    # ---------- Location ----------
    def get_latest_location(self, user_id: int = 1) -> dict[str, Any]:
        with self._connect() as conn:
            self._ensure_user_workspace(conn, user_id, is_new=False)
            row = conn.execute(
                "SELECT * FROM locations WHERE user_id = ? ORDER BY id DESC LIMIT 1",
                (user_id,),
            ).fetchone()
            data = dict(row)
            data["live_tracking"] = bool(data["live_tracking"])
            return data

    def record_location(
        self,
        lat: float,
        lng: float,
        city_label: str | None = None,
        live_tracking: bool = True,
        city_key: str | None = None,
        accuracy_m: float | None = None,
        source: str = "preset",
        log_activity: bool = False,
        user_id: int = 1,
    ) -> dict[str, Any]:
        now_iso = now_ist_iso()
        resolved_label = (city_label or "").strip() or resolve_india_locality(lat, lng)
        if resolved_label == "Live GPS (India)":
            resolved_label = resolve_india_locality(lat, lng)

        with self._connect() as conn:
            self._ensure_user_workspace(conn, user_id, is_new=False)
            cur = conn.execute(
                """
                INSERT INTO locations (user_id, lat, lng, city_label, live_tracking, accuracy_m, source, recorded_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (user_id, lat, lng, resolved_label, 1 if live_tracking else 0, accuracy_m, source, now_iso),
            )
            if city_key:
                conn.execute(
                    "UPDATE user_profiles SET city_key = ?, city_label = ?, updated_at = ? WHERE user_id = ?",
                    (city_key, resolved_label, now_iso, user_id),
                )
            elif source == "gps":
                conn.execute(
                    "UPDATE user_profiles SET city_label = ?, updated_at = ? WHERE user_id = ?",
                    (resolved_label, now_iso, user_id),
                )
            row = conn.execute("SELECT * FROM locations WHERE id = ?", (cur.lastrowid,)).fetchone()
        if log_activity:
            acc_note = f" (±{round(accuracy_m)}m)" if accuracy_m is not None else ""
            self.add_activity(
                f"Location updated [{source.upper()}]: {resolved_label} ({format_coord_text(lat, lng)}){acc_note}",
                danger=False,
                user_id=user_id,
            )
        data = dict(row)
        data["live_tracking"] = bool(data["live_tracking"])
        return data

    # ---------- Alerts & Safety ----------
    def get_active_alert(self, user_id: int = 1) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM alerts WHERE user_id = ? AND status IN ('armed', 'active', 'dispatched') ORDER BY id DESC LIMIT 1",
                (user_id,),
            ).fetchone()
            return dict(row) if row else None

    def list_alerts(self, limit: int = 25, user_id: int = 1) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM alerts WHERE user_id = ? ORDER BY id DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
            return [dict(r) for r in rows]

    def report_accident(
        self,
        lat: float,
        lng: float,
        city_label: str,
        severity: str = "unknown",
        injuries: str = "unknown",
        vehicle_count: int = 1,
        description: str = "",
        accuracy_m: float | None = None,
        user_id: int = 1,
    ) -> dict[str, Any]:
        now_iso = now_ist_iso()
        resolved_label = city_label.strip() or resolve_india_locality(lat, lng)
        severity = severity.strip().lower() or "unknown"
        injuries = injuries.strip().lower() or "unknown"
        vehicle_count = max(1, int(vehicle_count))
        description = description.strip()

        profile = self.get_profile(user_id=user_id)
        headline = "Accident Reported"
        subtext = f"{severity.capitalize()} accident reported"
        if injuries != "unknown":
            subtext += f" with {injuries} injury status"

        alert = self.trigger_alert(
            alert_type="accident",
            headline=headline,
            message=subtext,
            lat=lat,
            lng=lng,
            city_label=resolved_label,
            status="active",
            accuracy_m=accuracy_m,
            user_id=user_id,
        )

        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO accidents (
                    user_id, alert_id, severity, injuries, vehicle_count, description,
                    lat, lng, city_label, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'reported', ?, ?)
                """,
                (
                    user_id,
                    alert["id"],
                    severity,
                    injuries,
                    vehicle_count,
                    description,
                    lat,
                    lng,
                    resolved_label,
                    now_iso,
                    now_iso,
                ),
            )
            row = conn.execute(
                "SELECT * FROM accidents WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()

        self.add_activity(
            f"Accident reported ({severity}, {injuries} injuries) near {resolved_label}",
            danger=True,
            user_id=user_id,
        )
        return {
            "accident": dict(row),
            "alert": alert,
            "profile": profile,
        }

    def list_accidents(self, limit: int = 25, user_id: int = 1) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM accidents WHERE user_id = ? ORDER BY id DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
            return [dict(r) for r in rows]

    def trigger_alert(
        self,
        alert_type: str,
        headline: str,
        message: str,
        lat: float,
        lng: float,
        city_label: str,
        status: str = "active",
        accuracy_m: float | None = None,
        user_id: int = 1,
    ) -> dict[str, Any]:
        now_iso = now_ist_iso()
        resolved_label = city_label.strip() or resolve_india_locality(lat, lng)
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO alerts (
                    user_id, alert_type, headline, message, lat, lng, city_label,
                    status, erss_ticket, contacts_notified, dispatched_message, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?, ?)
                """,
                (user_id, alert_type, headline, message, lat, lng, resolved_label, status, now_iso, now_iso),
            )
            conn.execute(
                """
                INSERT INTO locations (user_id, lat, lng, city_label, live_tracking, accuracy_m, source, recorded_at)
                VALUES (?, ?, ?, ?, 1, ?, ?, ?)
                """,
                (user_id, lat, lng, resolved_label, accuracy_m, "gps" if accuracy_m is not None else "preset", now_iso),
            )
            row = conn.execute("SELECT * FROM alerts WHERE id = ?", (cur.lastrowid,)).fetchone()
        profile = self.get_profile(user_id=user_id)
        self.add_activity(
            f"{headline} ({profile['full_name']}, {profile['phone']}) at {format_coord_text(lat, lng)}",
            danger=True,
            user_id=user_id,
        )
        return dict(row)

    def dispatch_alert(self, alert_id: int, has_internet: bool = True, user_id: int = 1) -> dict[str, Any] | None:
        now_iso = now_ist_iso()
        profile = self.get_profile(user_id=user_id)
        contacts = self.list_contacts(user_id=user_id)
        latest_loc = self.get_latest_location(user_id=user_id)
        erss_ticket = f"ERSS-IN-{uuid.uuid4().hex[:6].upper()}" if profile["erss_auto"] else "PAUSED"
        delivery_mode = "WhatsApp + SMS" if has_internet else "SMS Only (No Internet)"

        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM alerts WHERE id = ? AND user_id = ?",
                (alert_id, user_id),
            ).fetchone()
            if not row:
                return None
            alert_dict = dict(row)
            accuracy_m = latest_loc.get("accuracy_m")
            summary_message = build_emergency_message(
                profile=profile,
                alert=alert_dict,
                erss_ticket=erss_ticket,
                accuracy_m=accuracy_m,
                has_internet=has_internet,
            )
            conn.execute(
                """
                UPDATE alerts
                SET status = 'dispatched', erss_ticket = ?, contacts_notified = ?,
                    dispatched_message = ?, updated_at = ?
                WHERE id = ? AND user_id = ?
                """,
                (erss_ticket, len(contacts), summary_message, now_iso, alert_id, user_id),
            )
            updated = dict(conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone())

        receipts = []
        for c in contacts:
            personal_msg = build_emergency_message(
                profile=profile,
                alert=updated,
                erss_ticket=erss_ticket,
                accuracy_m=accuracy_m,
                recipient=c,
                has_internet=has_internet,
            )
            receipts.append(
                {
                    "contact_id": c["id"],
                    "name": c["name"],
                    "phone": c["phone"],
                    "level": c["level"],
                    "status": "Notified (WhatsApp + SMS)" if has_internet else "SMS Ready (Offline Mode)",
                    "message_text": personal_msg,
                    "sms_uri": build_sms_uri(c["phone"], personal_msg),
                    "whatsapp_url": build_whatsapp_url(c["phone"], personal_msg) if has_internet else None,
                }
            )

        self.add_activity(
            f"Dispatched {erss_ticket} via {delivery_mode} for {profile['full_name']} ({profile['phone']}) to {len(contacts)} contacts",
            danger=True,
            user_id=user_id,
        )
        return {
            "alert": updated,
            "erss_ticket": erss_ticket,
            "has_internet": has_internet,
            "delivery_mode": delivery_mode,
            "message_text": summary_message,
            "receipts": receipts,
        }

    def cancel_alert(self, alert_id: int, reason: str = "Emergency Alert cancelled by user", user_id: int = 1) -> dict[str, Any] | None:
        now_iso = now_ist_iso()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM alerts WHERE id = ? AND user_id = ?",
                (alert_id, user_id),
            ).fetchone()
            if not row:
                return None
            conn.execute(
                "UPDATE alerts SET status = 'cancelled', updated_at = ? WHERE id = ? AND user_id = ?",
                (now_iso, alert_id, user_id),
            )
            latest_loc = conn.execute(
                "SELECT lat, lng, city_label, accuracy_m, source FROM locations WHERE user_id = ? ORDER BY id DESC LIMIT 1",
                (user_id,),
            ).fetchone()
            if latest_loc:
                conn.execute(
                    """
                    INSERT INTO locations (user_id, lat, lng, city_label, live_tracking, accuracy_m, source, recorded_at)
                    VALUES (?, ?, ?, ?, 0, ?, ?, ?)
                    """,
                    (
                        user_id,
                        latest_loc["lat"],
                        latest_loc["lng"],
                        latest_loc["city_label"],
                        latest_loc["accuracy_m"],
                        latest_loc["source"],
                        now_iso,
                    ),
                )
            updated = dict(conn.execute("SELECT * FROM alerts WHERE id = ?", (alert_id,)).fetchone())
        self.add_activity(reason, danger=False, user_id=user_id)
        return updated

    def mark_safe(self, message: str = "Marked I'm Safe — Live tracking stopped", user_id: int = 1) -> dict[str, Any]:
        now_iso = now_ist_iso()
        profile = self.get_profile(user_id=user_id)
        latest_loc = self.get_latest_location(user_id=user_id)
        safe_text = build_safe_message(profile=profile, location=latest_loc)
        with self._connect() as conn:
            conn.execute(
                "UPDATE alerts SET status = 'safe', updated_at = ? WHERE user_id = ? AND status IN ('armed', 'active', 'dispatched')",
                (now_iso, user_id),
            )
            if latest_loc:
                conn.execute(
                    """
                    INSERT INTO locations (user_id, lat, lng, city_label, live_tracking, accuracy_m, source, recorded_at)
                    VALUES (?, ?, ?, ?, 0, ?, ?, ?)
                    """,
                    (
                        user_id,
                        latest_loc["lat"],
                        latest_loc["lng"],
                        latest_loc["city_label"],
                        latest_loc.get("accuracy_m"),
                        latest_loc.get("source", "preset"),
                        now_iso,
                    ),
                )
        activity = self.add_activity(
            f"{message} ({profile['full_name']}, {profile['phone']})",
            danger=False,
            user_id=user_id,
        )
        return {
            "status": "safe",
            "live_tracking": False,
            "safe_message": safe_text,
            "activity": activity,
        }

    # ---------- Activities ----------
    def list_activities(self, limit: int = 25, user_id: int = 1) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, title, danger, time_display AS time, created_at FROM activities WHERE user_id = ? ORDER BY id DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["danger"] = bool(d["danger"])
                out.append(d)
            return out

    def add_activity(self, title: str, danger: bool = False, user_id: int = 1) -> dict[str, Any]:
        now_iso = now_ist_iso()
        now_disp = now_ist_display()
        with self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO activities (user_id, title, danger, time_display, created_at) VALUES (?, ?, ?, ?, ?)",
                (user_id, title, 1 if danger else 0, now_disp, now_iso),
            )
            row = conn.execute(
                "SELECT id, title, danger, time_display AS time, created_at FROM activities WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        d = dict(row)
        d["danger"] = bool(d["danger"])
        return d

    def clear_activities(self, user_id: int = 1) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM activities WHERE user_id = ?", (user_id,))

    def get_user_database_record(self, user_id: int = 1) -> dict[str, Any]:
        """Return full maintained database lists & records for a specific user."""
        user = self.get_user_by_id(user_id)
        contacts = self.list_contacts(user_id=user_id)
        alerts = self.list_alerts(user_id=user_id)
        activities = self.list_activities(user_id=user_id)
        return {
            "user_id": user_id,
            "user": user,
            "profile": self.get_profile(user_id=user_id),
            "contacts": contacts,
            "location": self.get_latest_location(user_id=user_id),
            "alerts": alerts,
            "activities": activities,
            "counts": {
                "contacts": len(contacts),
                "alerts": len(alerts),
                "activities": len(activities),
            },
        }

    def get_bootstrap(self, user_id: int = 1, authenticated: bool = False) -> dict[str, Any]:
        return {
            "region": "IN",
            "timezone": "Asia/Kolkata",
            "ist_time": now_ist_display(),
            "authenticated": authenticated,
            "user": self.get_user_by_id(user_id),
            "profile": self.get_profile(user_id=user_id),
            "contacts": self.list_contacts(user_id=user_id),
            "location": self.get_latest_location(user_id=user_id),
            "active_alert": self.get_active_alert(user_id=user_id),
            "activities": self.list_activities(user_id=user_id),
            "helplines": INDIA_HELPLINES,
        }
