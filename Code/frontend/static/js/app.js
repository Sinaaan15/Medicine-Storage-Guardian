const state = {
  medicines: [],
  selectedId: null,
  history: { t: [], temp: [], humidity: [] },
  editingId: null,
  soundEnabled: false,
  silenced: false,
  wasAlert: false,
};

const HISTORY_LIMIT = 120; // keeps ~2 minutes visible now that readings arrive every 1s

// ------------------------------------------------------------------ audio alarm

let audioCtx = null;
let alarmTimerId = null;

function ensureAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

/** Two short beeps -- distinct from a generic UI ping, easy to hear
 *  across a room without being alarming enough to startle someone. */
function playAlarmTone() {
  const ctx = ensureAudioContext();
  const now = ctx.currentTime;

  [0, 0.22].forEach((offset) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(880, now + offset);
    gain.gain.setValueAtTime(0.0001, now + offset);
    gain.gain.exponentialRampToValueAtTime(0.18, now + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.18);
  });
}

function startAlarm() {
  if (alarmTimerId) return;
  playAlarmTone();
  alarmTimerId = setInterval(playAlarmTone, 2000);
}

function stopAlarm() {
  if (alarmTimerId) {
    clearInterval(alarmTimerId);
    alarmTimerId = null;
  }
}

function updateAlarmSound(anyAlert) {
  // A fresh alert episode (transition from ok -> alert) clears any
  // earlier "Silence" so a new problem is never missed.
  if (anyAlert && !state.wasAlert) state.silenced = false;
  state.wasAlert = anyAlert;

  if (anyAlert && state.soundEnabled && !state.silenced) {
    startAlarm();
  } else {
    stopAlarm();
  }
}

const soundToggleBtn = document.getElementById('sound-toggle');
soundToggleBtn.addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  if (state.soundEnabled) ensureAudioContext();
  else stopAlarm();
  soundToggleBtn.dataset.enabled = String(state.soundEnabled);
  soundToggleBtn.setAttribute('aria-pressed', String(state.soundEnabled));
  soundToggleBtn.querySelector('.sound-label').textContent = state.soundEnabled ? 'Sound on' : 'Enable sound';
  soundToggleBtn.querySelector('.sound-icon').textContent = state.soundEnabled ? '\u{1F50A}' : '\u{1F508}';
});

document.getElementById('silence-btn').addEventListener('click', () => {
  state.silenced = !state.silenced;
  if (state.silenced) {
    stopAlarm();
  } else if (state.wasAlert && state.soundEnabled) {
    startAlarm();
  }
});

// ------------------------------------------------------------------ gauge

/** Builds a self-contained radial gauge as inline SVG.
 *  Sweeps -130deg (min) to +130deg (max) over [domainMin, domainMax]. */
function createGauge(mount, { domainMin, domainMax, unit, decimals = 1 }) {
  const SWEEP = 260; // degrees
  const START = -130; // degrees, measured from 12 o'clock... see angleToPoint
  const R = 78;
  const CX = 100, CY = 100;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 200 190');
  svg.setAttribute('width', '220');
  svg.setAttribute('height', '208');
  svg.classList.add('gauge-svg');

  function valueToAngle(v) {
    const clamped = Math.min(Math.max(v, domainMin), domainMax);
    const frac = (clamped - domainMin) / (domainMax - domainMin);
    return START + frac * SWEEP;
  }

  function angleToPoint(deg, radius) {
    const rad = ((deg - 90) * Math.PI) / 180;
    return { x: CX + radius * Math.cos(rad), y: CY + radius * Math.sin(rad) };
  }

  function arcPath(a0, a1, radius) {
    const p0 = angleToPoint(a0, radius);
    const p1 = angleToPoint(a1, radius);
    const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
    return `M ${p0.x} ${p0.y} A ${radius} ${radius} 0 ${large} 1 ${p1.x} ${p1.y}`;
  }

  const track = document.createElementNS(svgNS, 'path');
  track.setAttribute('class', 'gauge-track');
  track.setAttribute('d', arcPath(START, START + SWEEP, R));
  svg.appendChild(track);

  const safeArc = document.createElementNS(svgNS, 'path');
  safeArc.setAttribute('class', 'gauge-safe');
  svg.appendChild(safeArc);

  const needle = document.createElementNS(svgNS, 'line');
  needle.setAttribute('class', 'gauge-needle');
  needle.setAttribute('x1', CX);
  needle.setAttribute('y1', CY);
  svg.appendChild(needle);

  const hub = document.createElementNS(svgNS, 'circle');
  hub.setAttribute('class', 'gauge-hub');
  hub.setAttribute('cx', CX);
  hub.setAttribute('cy', CY);
  hub.setAttribute('r', 5);
  svg.appendChild(hub);

  const valueText = document.createElementNS(svgNS, 'text');
  valueText.setAttribute('class', 'gauge-value');
  valueText.setAttribute('x', CX);
  valueText.setAttribute('y', CY + 42);
  svg.appendChild(valueText);

  const unitText = document.createElementNS(svgNS, 'text');
  unitText.setAttribute('class', 'gauge-unit');
  unitText.setAttribute('x', CX);
  unitText.setAttribute('y', CY + 60);
  unitText.textContent = unit;
  svg.appendChild(unitText);

  mount.innerHTML = '';
  mount.appendChild(svg);

  return {
    setSafeRange(min, max) {
      const a0 = valueToAngle(min);
      const a1 = valueToAngle(max);
      safeArc.setAttribute('d', arcPath(a0, a1, R));
    },
    setValue(value, severity) {
      const angle = valueToAngle(value);
      const tip = angleToPoint(angle, R - 16);
      needle.setAttribute('x2', tip.x);
      needle.setAttribute('y2', tip.y);
      needle.classList.remove('state-warn', 'state-alert');
      if (severity === 'alert') needle.classList.add('state-alert');
      valueText.textContent = value.toFixed(decimals);
    },
  };
}

const tempGauge = createGauge(document.getElementById('gauge-temp'), {
  domainMin: -10, domainMax: 45, unit: '\u00b0C', decimals: 1,
});
const humidityGauge = createGauge(document.getElementById('gauge-humidity'), {
  domainMin: 0, domainMax: 100, unit: '%RH', decimals: 0,
});

// ------------------------------------------------------------------ helpers

function selectedMedicine() {
  return state.medicines.find((m) => m.id === state.selectedId) || null;
}

function evaluate(reading) {
  const m = selectedMedicine();
  if (!m) return { tempState: 'ok', humState: 'ok', anyAlert: false };
  const tempState = reading.temperature < m.temp_min || reading.temperature > m.temp_max ? 'alert' : 'ok';
  const humState = reading.humidity < m.humidity_min || reading.humidity > m.humidity_max ? 'alert' : 'ok';
  return { tempState, humState, anyAlert: tempState === 'alert' || humState === 'alert' };
}

function applyReading(reading) {
  const { tempState, humState, anyAlert } = evaluate(reading);

  tempGauge.setValue(reading.temperature, tempState);
  humidityGauge.setValue(reading.humidity, humState);

  setBadge('temp-badge', tempState);
  setBadge('humidity-badge', humState);

  const banner = document.getElementById('alert-banner');
  const bannerText = document.getElementById('alert-text');
  const silenceBtn = document.getElementById('silence-btn');

  updateAlarmSound(anyAlert);

  if (anyAlert) {
    const parts = [];
    if (tempState === 'alert') parts.push('Temperature');
    if (humState === 'alert') parts.push('Humidity');
    bannerText.textContent = `${parts.join(' and ')} out of safe range for ${selectedMedicine()?.name ?? 'this profile'}`;
    banner.hidden = false;
    silenceBtn.dataset.silenced = String(state.silenced);
    silenceBtn.textContent = state.silenced ? 'Silenced' : 'Silence';
  } else {
    banner.hidden = true;
  }

  pushHistory(reading);
  drawTrend();
}

function setBadge(id, s) {
  const el = document.getElementById(id);
  el.textContent = s === 'alert' ? 'Alert' : 'Normal';
  el.dataset.state = s === 'alert' ? 'alert' : 'ok';
}

function pushHistory(reading) {
  const t = reading.timestamp ? reading.timestamp * 1000 : Date.now();
  state.history.t.push(t);
  state.history.temp.push(reading.temperature);
  state.history.humidity.push(reading.humidity);
  if (state.history.t.length > HISTORY_LIMIT) {
    state.history.t.shift();
    state.history.temp.shift();
    state.history.humidity.shift();
  }
}

function updateRangeLabels() {
  const m = selectedMedicine();
  const tempLabel = document.getElementById('temp-range-label');
  const humLabel = document.getElementById('humidity-range-label');
  if (!m) {
    tempLabel.textContent = 'Safe range: \u2014';
    humLabel.textContent = 'Safe range: \u2014';
    tempGauge.setSafeRange(0, 0);
    humidityGauge.setSafeRange(0, 0);
    return;
  }
  tempLabel.textContent = `Safe range: ${m.temp_min}\u2013${m.temp_max}\u00b0C`;
  humLabel.textContent = `Safe range: ${m.humidity_min}\u2013${m.humidity_max}%RH`;
  tempGauge.setSafeRange(m.temp_min, m.temp_max);
  humidityGauge.setSafeRange(m.humidity_min, m.humidity_max);
}

// ------------------------------------------------------------------ trend chart

function drawTrend() {
  const canvas = document.getElementById('trend-canvas');
  const dpr = window.devicePixelRatio || 1;
  const cssWidth = canvas.clientWidth || canvas.parentElement.clientWidth;
  const cssHeight = 180;
  canvas.width = cssWidth * dpr;
  canvas.height = cssHeight * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const { temp, humidity } = state.history;
  if (temp.length < 2) return;

  const pad = { l: 34, r: 34, t: 12, b: 18 };
  const plotW = cssWidth - pad.l - pad.r;
  const plotH = cssHeight - pad.t - pad.b;

  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = pad.t + (plotH / 3) * i;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(cssWidth - pad.r, y);
    ctx.stroke();
  }

  function plotLine(values, color, min, max) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    values.forEach((v, i) => {
      const x = pad.l + (plotW * i) / (HISTORY_LIMIT - 1);
      const frac = (v - min) / (max - min || 1);
      const y = pad.t + plotH - frac * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  const tMin = Math.min(...temp) - 1, tMax = Math.max(...temp) + 1;
  const hMin = Math.min(...humidity) - 2, hMax = Math.max(...humidity) + 2;

  plotLine(temp, '#45d0c0', tMin, tMax);
  plotLine(humidity, '#7fa8ff', hMin, hMax);
}

window.addEventListener('resize', () => drawTrend());

// ------------------------------------------------------------------ medicines

function syncActiveMedicine() {
  if (state.selectedId == null) return;
  fetch('/api/active', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ medicine_id: state.selectedId }),
  });
}

async function fetchMedicines() {
  const res = await fetch('/api/medicines');
  state.medicines = await res.json();
  if (state.selectedId == null && state.medicines.length) {
    state.selectedId = state.medicines[0].id;
  }
  renderMedicineSelect();
  renderMedicineList();
  updateRangeLabels();
  syncActiveMedicine();
}

function renderMedicineSelect() {
  const sel = document.getElementById('medicine-select');
  sel.innerHTML = '';
  state.medicines.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name;
    if (m.id === state.selectedId) opt.selected = true;
    sel.appendChild(opt);
  });
}

function renderMedicineList() {
  const ul = document.getElementById('medicine-list');
  ul.innerHTML = '';
  state.medicines.forEach((m) => {
    const li = document.createElement('li');
    li.innerHTML = `
      <div>
        <div class="m-name">${escapeHtml(m.name)}</div>
        <div class="m-ranges">${m.temp_min}\u2013${m.temp_max}\u00b0C &middot; ${m.humidity_min}\u2013${m.humidity_max}%RH</div>
      </div>
      <div class="m-actions">
        <button class="icon-btn" data-action="edit" data-id="${m.id}">Edit</button>
        <button class="icon-btn danger" data-action="delete" data-id="${m.id}">Delete</button>
      </div>
    `;
    ul.appendChild(li);
  });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function readForm() {
  return {
    name: document.getElementById('f-name').value.trim(),
    temp_min: document.getElementById('f-temp-min').value,
    temp_max: document.getElementById('f-temp-max').value,
    humidity_min: document.getElementById('f-humidity-min').value,
    humidity_max: document.getElementById('f-humidity-max').value,
  };
}

function fillForm(m) {
  document.getElementById('f-name').value = m.name;
  document.getElementById('f-temp-min').value = m.temp_min;
  document.getElementById('f-temp-max').value = m.temp_max;
  document.getElementById('f-humidity-min').value = m.humidity_min;
  document.getElementById('f-humidity-max').value = m.humidity_max;
}

function resetForm() {
  document.getElementById('medicine-form').reset();
  document.getElementById('form-error').hidden = true;
  state.editingId = null;
}

function showForm(show) {
  document.getElementById('medicine-form').hidden = !show;
  document.getElementById('toggle-form-btn').textContent = show ? 'Close' : '+ Add profile';
}

document.getElementById('toggle-form-btn').addEventListener('click', () => {
  const form = document.getElementById('medicine-form');
  const willShow = form.hidden;
  if (willShow) resetForm();
  showForm(willShow);
});

document.getElementById('cancel-form-btn').addEventListener('click', () => {
  resetForm();
  showForm(false);
});

document.getElementById('medicine-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = readForm();
  const errorEl = document.getElementById('form-error');
  errorEl.hidden = true;

  const url = state.editingId ? `/api/medicines/${state.editingId}` : '/api/medicines';
  const method = state.editingId ? 'PUT' : 'POST';

  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    errorEl.textContent = body.error || 'Something went wrong saving that profile.';
    errorEl.hidden = false;
    return;
  }

  const saved = await res.json();
  if (!state.editingId) state.selectedId = saved.id;
  resetForm();
  showForm(false);
  await fetchMedicines();
});

document.getElementById('medicine-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const medicine = state.medicines.find((m) => m.id === id);

  if (btn.dataset.action === 'edit') {
    state.editingId = id;
    fillForm(medicine);
    showForm(true);
  } else if (btn.dataset.action === 'delete') {
    if (!confirm(`Delete "${medicine.name}"?`)) return;
    await fetch(`/api/medicines/${id}`, { method: 'DELETE' });
    if (state.selectedId === id) state.selectedId = null;
    await fetchMedicines();
  }
});

document.getElementById('medicine-select').addEventListener('change', (e) => {
  state.selectedId = Number(e.target.value);
  updateRangeLabels();
  syncActiveMedicine();
});

// ------------------------------------------------------------------ live stream

function setConnState(s) {
  const el = document.getElementById('conn-status');
  el.dataset.state = s;
  el.querySelector('.conn-label').textContent =
    s === 'live' ? 'Live' : s === 'lost' ? 'Reconnecting\u2026' : 'Connecting\u2026';
}

function connectStream() {
  const es = new EventSource('/api/stream');
  es.onopen = () => setConnState('live');
  es.onmessage = (evt) => {
    setConnState('live');
    const reading = JSON.parse(evt.data);
    applyReading(reading);
  };
  es.onerror = () => {
    setConnState('lost');
    es.close();
    setTimeout(connectStream, 2000);
  };
}

// ------------------------------------------------------------------ boot

async function boot() {
  await fetchMedicines();

  const res = await fetch(`/api/history?limit=${HISTORY_LIMIT}`);
  const hist = await res.json();
  hist.forEach((r) => pushHistory({ temperature: r.temperature, humidity: r.humidity, timestamp: r.recorded_at }));
  drawTrend();

  if (hist.length) {
    const last = hist[hist.length - 1];
    applyReading({ temperature: last.temperature, humidity: last.humidity, timestamp: last.recorded_at });
  }

  connectStream();
}

boot();
