"""
app.py
------
Medicine Storage Guardian backend.

Endpoints
  GET    /                      -> the dashboard (frontend)
  GET    /api/medicines         -> list all medicine profiles + ranges
  POST   /api/medicines         -> create a medicine profile
  PUT    /api/medicines/<id>    -> update a medicine profile's range
  DELETE /api/medicines/<id>    -> remove a medicine profile
  GET    /api/current           -> latest sensor reading (one-shot)
  GET    /api/history?limit=60  -> recent readings, for chart bootstrap
  GET    /api/stream            -> Server-Sent Events, one reading every
                                    tick, pushed live to the dashboard
  POST   /api/ingest            -> hardware pushes a real reading here
"""

import json
import queue
import threading
import time

from flask import Flask, Response, jsonify, request, send_from_directory

import database
import sensor
import notifier

app = Flask(__name__, static_folder=None)

TICK_SECONDS = 1  # seconds between readings -- lower = faster live updates
_subscribers = []
_subscribers_lock = threading.Lock()

# ---------------------------------------------------------------- alerts

ALERT_CONFIRM_READINGS = 3   # consecutive bad readings before notifying (avoids noise)
REALERT_SECONDS = 600        # repeat reminder every 10 min while still out of range

_active = {"medicine_id": None}
_alert = {"bad_streak": 0, "active": False, "last_sent": 0.0}


def _reset_alert():
    _alert.update(bad_streak=0, active=False, last_sent=0.0)


def _check_alerts(reading):
    med = database.get_medicine(_active["medicine_id"]) if _active["medicine_id"] else None
    if med is None:
        meds = database.list_medicines()
        if not meds:
            return
        med = meds[0]
        _active["medicine_id"] = med["id"]

    t, h = reading["temperature"], reading["humidity"]
    problems = []
    if not med["temp_min"] <= t <= med["temp_max"]:
        problems.append(f"Temp {t:.1f}°C (safe {med['temp_min']}-{med['temp_max']}°C)")
    if not med["humidity_min"] <= h <= med["humidity_max"]:
        problems.append(f"Humidity {h:.0f}% (safe {med['humidity_min']}-{med['humidity_max']}%)")

    now = time.time()
    if problems:
        _alert["bad_streak"] += 1
        due = not _alert["active"] or now - _alert["last_sent"] > REALERT_SECONDS
        if _alert["bad_streak"] >= ALERT_CONFIRM_READINGS and due:
            notifier.send(
                "Storage ALERT",
                f"{med['name']}\n" + "\n".join(problems),
                priority="urgent",
                tags="rotating_light",
            )
            _alert["active"] = True
            _alert["last_sent"] = now
    else:
        _alert["bad_streak"] = 0
        if _alert["active"]:
            notifier.send(
                "Storage back to normal",
                f"{med['name']}: {t:.1f}°C, {h:.0f}% RH",
                priority="default",
                tags="white_check_mark",
            )
            _alert["active"] = False

def _broadcast(reading):
    payload = json.dumps(reading)
    with _subscribers_lock:
        dead = []
        for q in _subscribers:
            try:
                q.put_nowait(payload)
            except queue.Full:
                dead.append(q)
        for q in dead:
            _subscribers.remove(q)


def _simulation_loop():
    while True:
        if sensor.SIMULATION_ENABLED:
            reading = sensor.read_sensor()
            database.insert_reading(reading["temperature"], reading["humidity"], source="simulated")
            _broadcast(reading)
            _check_alerts(reading)
        time.sleep(TICK_SECONDS)


# ---------------------------------------------------------------- frontend

@app.route("/")
def index():
    return send_from_directory(app.config["FRONTEND_DIR"], "index.html")


@app.route("/static/<path:path>")
def static_files(path):
    return send_from_directory(app.config["FRONTEND_DIR"] / "static", path)


# ---------------------------------------------------------------- medicines

@app.route("/api/medicines", methods=["GET"])
def get_medicines():
    return jsonify(database.list_medicines())


@app.route("/api/medicines", methods=["POST"])
def add_medicine():
    data = request.get_json(force=True, silent=True) or {}
    required = ["name", "temp_min", "temp_max", "humidity_min", "humidity_max"]
    missing = [f for f in required if f not in data]
    if missing:
        return jsonify({"error": f"Missing fields: {', '.join(missing)}"}), 400

    try:
        temp_min, temp_max = float(data["temp_min"]), float(data["temp_max"])
        humidity_min, humidity_max = float(data["humidity_min"]), float(data["humidity_max"])
    except (TypeError, ValueError):
        return jsonify({"error": "Ranges must be numbers"}), 400

    if temp_min > temp_max or humidity_min > humidity_max:
        return jsonify({"error": "Minimum cannot be greater than maximum"}), 400

    try:
        medicine = database.create_medicine(
            data["name"].strip(), temp_min, temp_max, humidity_min, humidity_max
        )
    except Exception as exc:  # e.g. UNIQUE constraint on name
        return jsonify({"error": str(exc)}), 400

    return jsonify(medicine), 201


@app.route("/api/medicines/<int:medicine_id>", methods=["PUT"])
def edit_medicine(medicine_id):
    if database.get_medicine(medicine_id) is None:
        return jsonify({"error": "Medicine not found"}), 404

    data = request.get_json(force=True, silent=True) or {}
    numeric_fields = ["temp_min", "temp_max", "humidity_min", "humidity_max"]
    for f in numeric_fields:
        if f in data:
            try:
                data[f] = float(data[f])
            except (TypeError, ValueError):
                return jsonify({"error": f"{f} must be a number"}), 400

    medicine = database.update_medicine(medicine_id, **data)
    return jsonify(medicine)


@app.route("/api/medicines/<int:medicine_id>", methods=["DELETE"])
def remove_medicine(medicine_id):
    database.delete_medicine(medicine_id)
    return "", 204


# ---------------------------------------------------------------- readings

@app.route("/api/current")
def current_reading():
    return jsonify(_last_or_read())


def _last_or_read():
    history = database.recent_readings(limit=1)
    if history:
        latest = history[-1]
        return {
            "temperature": latest["temperature"],
            "humidity": latest["humidity"],
            "timestamp": latest["recorded_at"],
        }
    return sensor.read_sensor()


@app.route("/api/history")
def history():
    limit = request.args.get("limit", default=60, type=int)
    return jsonify(database.recent_readings(limit=limit))


@app.route("/api/stream")
def stream():
    def gen():
        q = queue.Queue(maxsize=10)
        with _subscribers_lock:
            _subscribers.append(q)
        try:
            # Send the latest known reading immediately so the dashboard
            # doesn't sit blank for up to TICK_SECONDS on first load.
            yield f"data: {json.dumps(_last_or_read())}\n\n"
            while True:
                payload = q.get()
                yield f"data: {payload}\n\n"
        finally:
            with _subscribers_lock:
                if q in _subscribers:
                    _subscribers.remove(q)

    return Response(gen(), mimetype="text/event-stream")


@app.route("/api/ingest", methods=["POST"])
def ingest():
    """Real hardware (ESP32/ESP8266/Arduino + DHT11/DHT22/DS18B20) POSTs
    JSON here once it's wired up: {"temperature": 23.4, "humidity": 47.1}
    """
    data = request.get_json(force=True, silent=True) or {}
    try:
        temperature = float(data["temperature"])
        humidity = float(data["humidity"])
    except (KeyError, TypeError, ValueError):
        return jsonify({"error": "Expected JSON {temperature, humidity}"}), 400

    reading = {"temperature": temperature, "humidity": humidity, "timestamp": time.time()}
    database.insert_reading(temperature, humidity, source="hardware")
    _broadcast(reading)
    _check_alerts(reading)
    return jsonify({"status": "ok"}), 201

@app.route("/api/active", methods=["POST"])
def set_active():
    data = request.get_json(force=True, silent=True) or {}
    mid = data.get("medicine_id")
    if mid is None or database.get_medicine(mid) is None:
        return jsonify({"error": "Medicine not found"}), 404
    _active["medicine_id"] = mid
    _reset_alert()
    return jsonify({"status": "ok"})

def create_app():
    from pathlib import Path

    app.config["FRONTEND_DIR"] = Path(__file__).parent.parent / "frontend"
    database.init_db()
    threading.Thread(target=_simulation_loop, daemon=True).start()
    return app


if __name__ == "__main__":
    application = create_app()
    application.run(host="0.0.0.0", port=5050, debug=True, use_reloader=False)
