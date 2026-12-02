# Medicine Storage Guardian

A real-time temperature & humidity monitor for medicine storage areas.
Dark-mode dashboard, a small Flask backend, and per-medicine safe-range
profiles you can edit from the browser. Sensor data is **simulated** right
now, with a clean seam to plug in real hardware later.

```
medicine-storage-guardian/
├── backend/
│   ├── app.py          # Flask app: REST API + live SSE stream
│   ├── sensor.py        # <-- swap simulation for real hardware here
│   ├── database.py       # SQLite storage for medicine profiles + history
│   └── data/app.db        # created automatically on first run
├── frontend/
│   ├── index.html
│   └── static/{css,js}/
└── requirements.txt
```

## Running it

```bash
cd medicine-storage-guardian
pip install -r requirements.txt
python backend/app.py
```

Then open **http://localhost:5050** in your browser. You'll see two
gauges (temperature, humidity), a live trend chart, and a panel to add or
edit medicine profiles with their own safe temperature/humidity ranges.
Three starter profiles (general room-temp medicines, insulin, cold-chain
vaccines) are seeded automatically the first time you run it.

> **On a Mac?** Port 5000 is used by AirPlay Receiver (Control Center) on
> modern macOS, and it respawns instantly if you kill it — that's why this
> project defaults to port **5050** instead. If you ever change the port
> in `backend/app.py`, avoid 5000 on macOS for the same reason (or turn
> off AirPlay Receiver in System Settings → General → AirDrop & Handoff).

Everything updates live over Server-Sent Events — no refresh needed, and
the alert banner lights up the moment a reading drifts outside the
currently-selected medicine's safe range. The simulator also throws in
occasional excursions on its own, so you don't have to wait to see the
alert state.

## How the pieces fit together

- **`sensor.py`** generates a realistic random-walk reading every 2
  seconds (`SIMULATION_ENABLED = True`). This is the *only* file that
  knows about "the sensor" — everything else just consumes
  `{temperature, humidity}` dictionaries.
- **`database.py`** is a thin SQLite layer: one table for medicine
  profiles (name + 4 range values), one table for a rolling history of
  readings (capped at 2000 rows so it doesn't grow forever during a long
  demo).
- **`app.py`** wires it together: REST endpoints for CRUD on medicine
  profiles, a one-shot `/api/current`, a `/api/history` for bootstrapping
  the chart, and `/api/stream` which pushes every new reading to the
  browser instantly via Server-Sent Events (no polling, no extra
  libraries like Socket.IO needed).
- **`frontend/`** is plain HTML/CSS/JS — no build step. The two gauges
  are hand-drawn SVG so the "safe zone" band is rendered directly on the
  dial, not just as a number underneath it.

## Connecting real hardware later

You don't need to touch the frontend or database code at all — just pick
one of these two paths in `backend/sensor.py`:

**Option A — microcontroller pushes readings to the server** (recommended
if you're using an ESP8266/ESP32 with a DHT11/DHT22, since it can already
talk Wi-Fi/HTTP on its own):

1. Set `SIMULATION_ENABLED = False` in `sensor.py`.
2. On the microcontroller, after reading the sensor, send:
   ```
   POST http://<server-ip>:5050/api/ingest
   Content-Type: application/json

   {"temperature": 23.4, "humidity": 47.1}
   ```
3. That's it — the dashboard picks up real readings the instant they
   arrive, through the same SSE stream.

**Option B — this server runs on the same board as the sensor** (e.g. a
Raspberry Pi with a DHT22 on a GPIO pin): replace the body of
`read_sensor()` in `sensor.py` with your GPIO/library read (an example
using `adafruit_dht` is already sketched out in the comments there), and
set `SIMULATION_ENABLED = False`.

Either way, every reading — simulated or real — is written to
`readings` in the database with a `source` column (`simulated` or
`hardware`), so your final report/demo can show exactly when you cut over
to live hardware.

## Notes for the project write-up

- The safe-range values seeded for Insulin/Vaccines/general medicines are
  illustrative starting points for the demo, not a clinical reference —
  swap in the ranges from your chosen medicine's actual storage label or
  a cited guideline (see the References slide in your presentation) before
  treating them as real thresholds.
- The alert logic is intentionally simple (min/max threshold check) to
  match the "simple, continuous monitoring rather than complicated
  control functions" framing in your problem statement — it's easy to
  extend later (e.g. require N consecutive out-of-range readings before
  alerting, to avoid false alarms from a single noisy sample).
