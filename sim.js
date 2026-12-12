/* VitalsSim — shared simulated IoT feed for the dashboard concepts.
   Starts idle (zero vitals) until a sensor is introduced and a patient is active.
   Replace the update() function with real sensor data when wiring hardware. */
(function (global) {
  'use strict';

  const THRESHOLDS = {
    hr:   { min: 60, max: 100, unit: 'bpm', label: 'Heart rate', short: 'HR',   normal: '60–100' },
    spo2: { min: 95, max: 100, unit: '%',   label: 'SpO₂',      short: 'SpO₂', normal: '95–100' },
    temp: { min: 97, max: 99,  unit: '°F',  label: 'Body temp', short: 'TEMP', normal: '97–99' }
  };

  const MODE_TARGET = {
    normal:   { hr: 76,  spo2: 98.2, temp: 98.6 },
    warning:  { hr: 112, spo2: 92.4, temp: 100.6 },
    critical: { hr: 146, spo2: 87.2, temp: 103.1 }
  };

  const MODE_COPY = {
    normal:   { title: 'Normal',   note: 'All vitals within expected range' },
    warning:  { title: 'Warning',  note: 'One or more readings outside the normal band' },
    critical: { title: 'Critical', note: 'Readings far out of range — check patient now' }
  };

  const MAX_POINTS = 48;
  const listeners = new Set();
  let timer = null;
  let mode = 'normal';
  let battery = 0;
  let tick = 0;
  let idle = true;
  let sensor = false;
  let external = false;
  let lastExternalAt = 0;
  let contact = null;
  let lastContact = null;
  let lastPacketAt = 0;
  let lastIngestAt = 0;
  try { sensor = localStorage.getItem('pulsecare-sensor-connected') === '1'; } catch (err) { sensor = false; }

  const values = { hr: 0, spo2: 0, temp: 0 };
  const history = { hr: [], spo2: [], temp: [] };
  const events = [];
  let currentPatient = null;
  let patientOffset = { hr: 0, spo2: 0, temp: 0 };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const approach = (v, target, rate) => v + (target - v) * rate;
  const bounds = { hr: [38, 180], spo2: [80, 100], temp: [94, 106] };

  function fillHistory(value) {
    Object.keys(history).forEach((key) => {
      history[key] = new Array(MAX_POINTS).fill(value);
    });
  }

  function seedHistory() {
    const bases = {
      hr: [MODE_TARGET.normal.hr + patientOffset.hr, 3.2],
      spo2: [MODE_TARGET.normal.spo2 + patientOffset.spo2, 0.7],
      temp: [MODE_TARGET.normal.temp + patientOffset.temp, 0.22]
    };
    Object.keys(bases).forEach((key) => {
      const [base, amp] = bases[key];
      history[key] = [];
      for (let i = 0; i < MAX_POINTS; i++) {
        const wave = Math.sin(i / 4.2) * amp * 0.9 + rand(-amp, amp) * 0.6;
        history[key].push(clamp(base + wave, bounds[key][0], bounds[key][1]));
      }
    });
  }

  function persistSensor() {
    try { localStorage.setItem('pulsecare-sensor-connected', sensor ? '1' : '0'); } catch (err) { /* ignore */ }
  }

  function addEvent(text, kind) {
    events.unshift({ at: new Date(), kind: kind || 'info', text });
    if (events.length > 14) events.length = 14;
  }

  function statusFor(key, v) {
    if (!Number.isFinite(Number(v)) || Number(v) <= 0) {
      return { ...THRESHOLDS[key], level: 'idle', label: 'No data' };
    }
    let level = 'normal';
    if (key === 'hr') {
      if (v < 45 || v > 140) level = 'critical';
      else if (v < 60 || v > 100) level = 'warning';
    } else if (key === 'spo2') {
      if (v < 90) level = 'critical';
      else if (v < 95) level = 'warning';
    } else if (key === 'temp') {
      if (v >= 102.5 || v < 95.5) level = 'critical';
      else if (v > 99 || v < 97) level = 'warning';
    }
    return {
      ...THRESHOLDS[key],
      level,
      label: level === 'normal' ? 'Normal' : level === 'warning' ? 'Warning' : 'Critical'
    };
  }

  const rank = (level) => (level === 'critical' ? 2 : level === 'warning' ? 1 : 0);

  function computeStatus() {
    const out = {
      hr: statusFor('hr', values.hr),
      spo2: statusFor('spo2', values.spo2),
      temp: statusFor('temp', values.temp)
    };
    let overall = 'normal';
    Object.values(out).forEach((s) => {
      if (rank(s.level) > rank(overall)) overall = s.level;
    });
    out.overall = {
      level: overall,
      label: overall === 'normal' ? 'Stable' : overall === 'warning' ? 'Attention' : 'Critical',
      note: MODE_COPY[overall].note
    };
    return out;
  }

  function idleStatus() {
    const blank = (key) => ({ ...THRESHOLDS[key], level: 'idle', label: 'No data' });
    const noPatient = !currentPatient;
    return {
      hr: blank('hr'),
      spo2: blank('spo2'),
      temp: blank('temp'),
      overall: {
        level: 'idle',
        label: noPatient ? 'No patient' : 'No sensor',
        note: noPatient
          ? 'No patient is being monitored. Register a patient to start.'
          : 'Patient selected. Introduce a sensor to start live monitoring — vitals stay at zero until then.'
      }
    };
  }

  function snapshot() {
    const status = idle ? idleStatus() : computeStatus();
    if (external && contact === false) {
      status.overall = {
        level: 'idle',
        label: 'No contact',
        note: 'Sensor connected. Place your finger on the pulse sensor to start live readings.'
      };
    }
    return {
      patient: currentPatient ? { ...currentPatient } : null,
      thresholds: THRESHOLDS,
      mode,
      idle,
      idleReason: idle ? (!currentPatient ? 'no-patient' : 'no-sensor') : null,
      sensor,
      external,
      contact,
      lastPacketAt,
      now: new Date(),
      battery: Math.round(battery),
      connected: !idle,
      signal: idle ? 0 : 4,
      values: { hr: values.hr, spo2: values.spo2, temp: values.temp },
      history: { hr: [...history.hr], spo2: [...history.spo2], temp: [...history.temp] },
      events: events
        .slice()
        .sort((a, b) => b.at - a.at)
        .map((e) => ({ ...e })),
      status,
      overall: status.overall
    };
  }

  function update() {
    tick += 1;
    if (external) {
      if (Date.now() - lastExternalAt > 90000) {
        external = false;
        sensor = false;
        contact = null;
        lastContact = null;
        persistSensor();
        idle = true;
        mode = 'normal';
        values.hr = 0;
        values.spo2 = 0;
        values.temp = 0;
        fillHistory(0);
        battery = 0;
        addEvent('Sensor signal lost · monitoring paused', 'warning');
      }
      emit();
      return;
    }
    if (idle) { emit(); return; }
    const baseTarget = MODE_TARGET[mode];
    const target = {
      hr: baseTarget.hr + patientOffset.hr,
      spo2: baseTarget.spo2 + patientOffset.spo2,
      temp: baseTarget.temp + patientOffset.temp
    };
    const wobble = Math.sin(tick / 7) * 0.35 + 1;
    values.hr = clamp(approach(values.hr, target.hr, 0.18) + rand(-1.4, 1.4) * wobble, bounds.hr[0], bounds.hr[1]);
    values.spo2 = clamp(approach(values.spo2, target.spo2, 0.2) + rand(-0.35, 0.35), bounds.spo2[0], bounds.spo2[1]);
    values.temp = clamp(approach(values.temp, target.temp, 0.16) + rand(-0.08, 0.08), bounds.temp[0], bounds.temp[1]);
    Object.keys(history).forEach((key) => {
      history[key].push(values[key]);
      if (history[key].length > MAX_POINTS) history[key].shift();
    });
    battery = Math.max(15, battery - 0.004);
    emit();
  }

  function syncButtons() {
    document.querySelectorAll('[data-mode]').forEach((b) => {
      const active = !idle && !(external && contact === false) && b.dataset.mode === mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function emit() {
    syncButtons();
    const s = snapshot();
    listeners.forEach((fn) => {
      try { fn(s); } catch (err) { console.error(err); }
    });
  }

  function setMode(next) {
    if (!MODE_TARGET[next] || idle || external) return;
    mode = next;
    const base = MODE_TARGET[next];
    const t = {
      hr: base.hr + patientOffset.hr,
      spo2: base.spo2 + patientOffset.spo2,
      temp: base.temp + patientOffset.temp
    };
    values.hr = t.hr;
    values.spo2 = t.spo2;
    values.temp = t.temp;
    Object.keys(history).forEach((key) => {
      history[key].push(values[key]);
      if (history[key].length > MAX_POINTS) history[key].shift();
    });
    if (next === 'normal') {
      addEvent('All vitals returned to normal range', 'success');
    } else if (next === 'warning') {
      addEvent(`Warning simulated · HR ${Math.round(t.hr)} bpm · SpO₂ ${Math.round(t.spo2)}% · TEMP ${t.temp.toFixed(1)}°F`, 'warning');
    } else {
      addEvent('CRITICAL · vitals far out of range · check patient now', 'critical');
    }
    emit();
  }

  function setPatient(profile) {
    if (!profile) return;
    currentPatient = { ...(currentPatient || {}), ...profile };
    const seed = String(profile.id || profile.patientId || profile.name || 'PT');
    let hash = 0;
    for (let i = 0; i < seed.length; i++) hash = ((hash * 31) + seed.charCodeAt(i)) >>> 0;
    patientOffset = {
      hr: (hash % 13) - 6,
      spo2: (((hash >> 4) % 9) - 3) / 10,
      temp: (((hash >> 8) % 7) - 3) / 10
    };
    mode = 'normal';
    if (external) {
      idle = false;
      if (!events.length) {
        addEvent(contact === false ? 'Sensor connected · place your finger on the pulse sensor' : 'Receiving live sensor readings', 'info');
      }
      emit();
      return;
    }
    events.length = 0;
    if (!sensor) {
      idle = true;
      values.hr = 0;
      values.spo2 = 0;
      values.temp = 0;
      fillHistory(0);
      battery = 0;
      tick = 0;
      addEvent('Patient selected · introduce a sensor to start monitoring', 'info');
      emit();
      return;
    }
    idle = false;
    battery = 94;
    values.hr = MODE_TARGET.normal.hr + patientOffset.hr;
    values.spo2 = MODE_TARGET.normal.spo2 + patientOffset.spo2;
    values.temp = MODE_TARGET.normal.temp + patientOffset.temp;
    seedHistory();
    addEvent('Now monitoring ' + currentPatient.name + ' · simulated demo feed', 'info');
    emit();
  }

  function connectSensor() {
    if (sensor) return;
    sensor = true;
    persistSensor();
    if (!currentPatient) {
      idle = true;
      addEvent('Sensor connected · waiting for a patient', 'info');
      emit();
      return;
    }
    idle = false;
    battery = 94;
    mode = 'normal';
    tick = 0;
    values.hr = MODE_TARGET.normal.hr + patientOffset.hr;
    values.spo2 = MODE_TARGET.normal.spo2 + patientOffset.spo2;
    values.temp = MODE_TARGET.normal.temp + patientOffset.temp;
    seedHistory();
    addEvent('Sensor connected · live monitoring started', 'success');
    emit();
  }

  function disconnectSensor() {
    if (!sensor) return;
    sensor = false;
    external = false;
    contact = null;
    lastContact = null;
    lastExternalAt = 0;
    persistSensor();
    idle = true;
    mode = 'normal';
    values.hr = 0;
    values.spo2 = 0;
    values.temp = 0;
    fillHistory(0);
    battery = 0;
    tick = 0;
    addEvent('Sensor disconnected · monitoring paused', 'info');
    emit();
  }

  function ingestReading(payload) {
    if (!payload || typeof payload !== 'object') return;
    const source = payload.reading && typeof payload.reading === 'object' ? payload.reading : payload;
    let receivedAt = Date.now();
    if (payload.at) {
      const parsedAt = Date.parse(payload.at);
      if (Number.isFinite(parsedAt)) receivedAt = parsedAt;
    }
    if (receivedAt <= lastIngestAt) return;
    lastIngestAt = receivedAt;
    lastPacketAt = Date.now();
    const readNumber = (key) => {
      if (source[key] === undefined || source[key] === null || source[key] === '') return null;
      const n = Number(source[key]);
      return Number.isFinite(n) ? n : null;
    };
    let finger = null;
    if (source.finger !== undefined && source.finger !== null) {
      if (typeof source.finger === 'boolean') finger = source.finger;
      else {
        const flag = String(source.finger).toLowerCase();
        finger = !(flag === 'false' || flag === '0' || flag === 'no' || flag === 'off' || flag === '');
      }
    }
    const hrRaw = readNumber('hr');
    const spo2Raw = readNumber('spo2');
    const tempRaw = readNumber('temp');
    const hr = hrRaw !== null && hrRaw > 0 && hrRaw <= 300 ? hrRaw : null;
    const spo2 = spo2Raw !== null && spo2Raw > 0 && spo2Raw <= 100 ? spo2Raw : null;
    const temp = tempRaw !== null && tempRaw >= 90 && tempRaw <= 115 ? tempRaw : null;
    const hasVitals = hr !== null || spo2 !== null || temp !== null;
    if (finger === null && !hasVitals) return;
    if (finger === null) finger = hasVitals;

    const first = !external;
    external = true;
    sensor = true;
    persistSensor();
    lastExternalAt = Date.now();
    const readingBattery = readNumber('battery');
    if (readingBattery !== null) battery = Math.max(0, Math.min(100, readingBattery <= 1 ? readingBattery * 100 : readingBattery));
    else if (first) battery = 100;

    if (!hasVitals) {
      contact = false;
      idle = false;
      values.hr = 0;
      values.spo2 = 0;
      values.temp = 0;
      Object.keys(history).forEach((key) => {
        if (first) history[key] = new Array(MAX_POINTS).fill(0);
        history[key].push(0);
        if (history[key].length > MAX_POINTS) history[key].shift();
      });
      if (first) events.length = 0;
      if (first || lastContact !== false) {
        addEvent('Sensor connected · place your finger on the pulse sensor', 'info');
      }
      lastContact = false;
      emit();
      return;
    }

    contact = true;
    idle = false;
    if (hr !== null) values.hr = clamp(hr, 38, 180);
    if (spo2 !== null) values.spo2 = clamp(spo2, 80, 100);
    if (temp !== null) values.temp = clamp(temp, 94, 106);
    Object.keys(history).forEach((key) => {
      if (first) history[key] = new Array(MAX_POINTS).fill(values[key]);
      history[key].push(values[key]);
      if (history[key].length > MAX_POINTS) history[key].shift();
    });
    if (first) {
      events.length = 0;
      addEvent('Sensor connected · live readings started', 'success');
    } else if (lastContact !== true) {
      addEvent('Finger detected · receiving live vitals', 'success');
    }
    lastContact = true;
    emit();
  }

  function clearPatient() {
    idle = true;
    mode = 'normal';
    currentPatient = null;
    patientOffset = { hr: 0, spo2: 0, temp: 0 };
    values.hr = 0;
    values.spo2 = 0;
    values.temp = 0;
    fillHistory(0);
    events.length = 0;
    battery = 0;
    tick = 0;
    emit();
  }

  function subscribe(fn) {
    listeners.add(fn);
    if (!timer) timer = setInterval(update, 1000);
    fn(snapshot());
    syncButtons();
    return () => listeners.delete(fn);
  }

  function formatTime(date) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function formatShortTime(date) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function formatDate(date) {
    return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function relative(date) {
    const diff = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 1000));
    return diff < 60 ? `${diff}s ago` : `${Math.floor(diff / 60)}m ago`;
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    setMode(btn.dataset.mode);
  });

  fillHistory(0);
  syncButtons();

  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
    const loadLatestReading = () => {
      try {
        fetch('https://s20zb4zf-3000.inc1.devtunnels.ms/api/vitals', { cache: 'no-store' })
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (data && data.reading) ingestReading({ reading: data.reading, at: data.at });
          })
          .catch(() => { /* sensor offline */ });
      } catch (err) { /* ignore */ }
    };
    loadLatestReading();
    setInterval(loadLatestReading, 2000);
    try {
      const stream = new EventSource('https://s20zb4zf-3000.inc1.devtunnels.ms/api/events');
      stream.addEventListener('vitals', (event) => {
        try { ingestReading(JSON.parse(event.data)); } catch (err) { /* ignore */ }
      });
    } catch (err) { /* ignore */ }
  }

  global.VitalsSim = {
    get patient() { return currentPatient ? { ...currentPatient } : null; },
    get idle() { return idle; },
    get sensor() { return sensor; },
    get external() { return external; },
    thresholds: THRESHOLDS,
    subscribe,
    setMode,
    setPatient,
    connectSensor,
    disconnectSensor,
    clearPatient,
    getState: snapshot,
    statusFor,
    formatTime,
    formatShortTime,
    formatDate,
    relative,
    get mode() { return mode; }
  };
})(window);
