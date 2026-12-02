"""
database.py
-----------
Tiny SQLite data layer for the Medicine Storage Guardian.

Two tables:
  medicines -> the safe temperature/humidity band for each medicine,
               editable from the frontend.
  readings  -> a rolling history of every sensor reading (simulated for
               now, real once the hardware is wired up) so the dashboard
               can draw a trend line and the system has an audit trail.
"""

import sqlite3
import threading
import time
from pathlib import Path

DB_PATH = Path(__file__).parent / "data" / "app.db"

# SQLite connections aren't thread-safe by default; the Flask dev server
# and the background sensor thread both touch the DB, so guard with a lock.
_lock = threading.Lock()


def get_connection():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    # Belt-and-suspenders: guarantee the schema exists on EVERY connection,
    # not just at startup. CREATE TABLE IF NOT EXISTS is a cheap no-op once
    # tables already exist, so this costs nothing once things are healthy --
    # but it means a missing/stale database file can never surface as a
    # crash, no matter how the app was launched.
    _ensure_tables(conn)
    return conn


def _ensure_tables(conn):
    """Idempotent: safe to call on every connection, cheap if tables exist."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS medicines (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            name          TEXT NOT NULL UNIQUE,
            temp_min      REAL NOT NULL,
            temp_max      REAL NOT NULL,
            humidity_min  REAL NOT NULL,
            humidity_max  REAL NOT NULL,
            created_at    REAL NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS readings (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            temperature  REAL NOT NULL,
            humidity     REAL NOT NULL,
            source       TEXT NOT NULL DEFAULT 'simulated',
            recorded_at  REAL NOT NULL
        )
        """
    )
    conn.commit()


def init_db():
    with _lock, get_connection() as conn:
        _ensure_tables(conn)

        # Seed a couple of realistic starter profiles so the dashboard
        # isn't empty on first run. Ranges are illustrative, not medical
        # advice -- always confirm against the manufacturer's label.
        existing = conn.execute("SELECT COUNT(*) AS c FROM medicines").fetchone()["c"]
        if existing == 0:
            seed = [
                ("General Room-Temp Medicines", 15.0, 25.0, 35.0, 60.0),
                ("Insulin (in-use / room storage)", 2.0, 25.0, 35.0, 65.0),
                ("Vaccines (cold chain)", 2.0, 8.0, 30.0, 60.0),
            ]
            now = time.time()
            conn.executemany(
                """INSERT INTO medicines
                   (name, temp_min, temp_max, humidity_min, humidity_max, created_at)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                [(n, tmin, tmax, hmin, hmax, now) for n, tmin, tmax, hmin, hmax in seed],
            )
            conn.commit()


def row_to_medicine(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "temp_min": row["temp_min"],
        "temp_max": row["temp_max"],
        "humidity_min": row["humidity_min"],
        "humidity_max": row["humidity_max"],
    }


def list_medicines():
    with _lock, get_connection() as conn:
        rows = conn.execute("SELECT * FROM medicines ORDER BY id").fetchall()
        return [row_to_medicine(r) for r in rows]


def create_medicine(name, temp_min, temp_max, humidity_min, humidity_max):
    with _lock, get_connection() as conn:
        cur = conn.execute(
            """INSERT INTO medicines
               (name, temp_min, temp_max, humidity_min, humidity_max, created_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (name, temp_min, temp_max, humidity_min, humidity_max, time.time()),
        )
        conn.commit()
        row = conn.execute("SELECT * FROM medicines WHERE id = ?", (cur.lastrowid,)).fetchone()
        return row_to_medicine(row)


def update_medicine(medicine_id, **fields):
    allowed = {"name", "temp_min", "temp_max", "humidity_min", "humidity_max"}
    updates = {k: v for k, v in fields.items() if k in allowed and v is not None}
    if not updates:
        return get_medicine(medicine_id)

    set_clause = ", ".join(f"{k} = ?" for k in updates)
    values = list(updates.values()) + [medicine_id]
    with _lock, get_connection() as conn:
        conn.execute(f"UPDATE medicines SET {set_clause} WHERE id = ?", values)
        conn.commit()
        row = conn.execute("SELECT * FROM medicines WHERE id = ?", (medicine_id,)).fetchone()
        return row_to_medicine(row) if row else None


def delete_medicine(medicine_id):
    with _lock, get_connection() as conn:
        conn.execute("DELETE FROM medicines WHERE id = ?", (medicine_id,))
        conn.commit()


def get_medicine(medicine_id):
    with _lock, get_connection() as conn:
        row = conn.execute("SELECT * FROM medicines WHERE id = ?", (medicine_id,)).fetchone()
        return row_to_medicine(row) if row else None


def insert_reading(temperature, humidity, source="simulated"):
    with _lock, get_connection() as conn:
        conn.execute(
            "INSERT INTO readings (temperature, humidity, source, recorded_at) VALUES (?, ?, ?, ?)",
            (temperature, humidity, source, time.time()),
        )
        # Keep the table from growing forever during long demo runs.
        conn.execute(
            """DELETE FROM readings WHERE id NOT IN (
                   SELECT id FROM readings ORDER BY id DESC LIMIT 2000
               )"""
        )
        conn.commit()


def recent_readings(limit=60):
    with _lock, get_connection() as conn:
        rows = conn.execute(
            "SELECT temperature, humidity, source, recorded_at FROM readings ORDER BY id DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [dict(r) for r in reversed(rows)]
