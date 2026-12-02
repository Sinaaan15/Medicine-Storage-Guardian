import random
import time

# Flip this to False once real hardware is feeding /api/ingest, or once
# read_sensor() below has been rewired to talk to real GPIO/sensors.
SIMULATION_ENABLED = False

# Starting point for the random walk -- a normal, safe room reading.
_state = {"temperature": 22.0, "humidity": 45.0}

# Every so often, nudge the walk hard in one direction to simulate a
# door being left open or an AC failure, so alerts are easy to demo.
_EXCURSION_CHANCE = 0.03
_excursion_ticks_left = 0
_excursion_direction = 1


def _random_walk_step():
    global _excursion_ticks_left, _excursion_direction

    if _excursion_ticks_left <= 0 and random.random() < _EXCURSION_CHANCE:
        _excursion_ticks_left = random.randint(6, 14)
        _excursion_direction = random.choice([-1, 1])

    if _excursion_ticks_left > 0:
        _excursion_ticks_left -= 1
        drift_t = _excursion_direction * random.uniform(0.4, 0.9)
        drift_h = _excursion_direction * random.uniform(0.5, 1.1)
    else:
        drift_t = random.uniform(-0.15, 0.15)
        drift_h = random.uniform(-0.3, 0.3)

    _state["temperature"] = round(
        min(max(_state["temperature"] + drift_t, -10), 45), 2
    )
    _state["humidity"] = round(
        min(max(_state["humidity"] + drift_h, 0), 100), 2
    )


def read_sensor():
    """Return the latest {temperature, humidity} reading.

    Simulated for now -- see the module docstring for how to swap this
    out for a real DHT11/DHT22/DS18B20 reading once hardware is ready.
    """
    if SIMULATION_ENABLED:
        _random_walk_step()
    return {
        "temperature": _state["temperature"],
        "humidity": _state["humidity"],
        "timestamp": time.time(),
    }