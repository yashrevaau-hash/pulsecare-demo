(function () {
  'use strict';
  const STORAGE_KEY = 'pulsecare-active-patient';
  const $ = (sel) => document.querySelector(sel);
  let profiles = [];
  let activeId = null;
  let serverCount = 0;
  let initialized = false;

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function initials(name) {
    return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?';
  }

  function relative(dateString) {
    if (!dateString) return '—';
    const diff = Math.max(0, Math.round((Date.now() - new Date(dateString).getTime()) / 1000));
    if (diff < 15) return 'Just now';
    if (diff < 60) return diff + 's ago';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    return new Date(dateString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function fromServer(patient) {
    return {
      id: patient.patientId,
      name: patient.name,
      age: patient.age,
      sex: patient.gender,
      room: 'Unassigned',
      condition: 'New registration · awaiting sensor',
      doctor: 'Dr. A. Mehta',
      blood: patient.bloodGroup,
      allergies: '',
      phone: patient.phone,
      email: patient.email,
      registeredAt: patient.registeredAt,
      isRegistered: true
    };
  }

  function current() {
    return profiles.find((patient) => patient.id === activeId) || profiles[0] || null;
  }

  function renderSwitcher() {
    const select = $('#patientSelect');
    const body = $('#activePatientBody');

    if (!profiles.length) {
      if (select) {
        select.innerHTML = '<option value="">No patients registered</option>';
        select.disabled = true;
      }
      if (body) {
        body.innerHTML =
          '<div style="grid-column:1/-1;padding:16px 4px;color:#625b71;font-size:13px;line-height:1.5">' +
            '<b style="display:block;font-size:14px;color:#1c1b1f;margin-bottom:2px">No patients registered yet</b>' +
            'Scan the QR code or use “Register via phone” to add the first patient. Vitals stay at zero until a patient is registered and a sensor is connected.' +
          '</div>';
      }
      return;
    }

    const patient = current();
    if (select) {
      select.disabled = false;
      select.innerHTML = profiles.map((p) => (
        '<option value="' + esc(p.id) + '">' + esc(p.name) + ' · ' + esc(p.id) + '</option>'
      )).join('');
      select.value = activeId;
    }
    if (!body || !patient) return;
    body.innerHTML =
      '<div class="lr-main">' +
        '<span class="lr-avatar">' + esc(initials(patient.name)) + '</span>' +
        '<div class="lr-name"><b>' + esc(patient.name) + '</b><span>' + esc(patient.id) + ' · ' + esc(patient.age) + ' yrs · ' + esc(patient.sex) + ' · ' + esc(patient.blood) + '</span></div>' +
        '<span class="lr-badge">' + (patient.isRegistered ? 'Registered' : 'Monitoring') + '</span>' +
      '</div>' +
      '<div class="lr-details">' +
        '<span>Phone <b>' + esc(patient.phone || '—') + '</b></span>' +
        '<span>Email <b>' + esc(patient.email || '—') + '</b></span>' +
        '<span>Room <b>' + esc(patient.room) + '</b></span>' +
        '<span>Feed <b>' + (VitalsSim.external ? 'Live sensor' : VitalsSim.sensor ? 'Simulated · demo' : 'Sensor not connected') + '</b></span>' +
        '<span>Registered <b>' + relative(patient.registeredAt) + '</b></span>' +
        '<span>Attending <b>' + esc(patient.doctor || '—') + '</b></span>' +
      '</div>' +
      '<a class="lr-link" href="vitals.html">Open vitals →</a>';
  }

  function activate(id) {
    if (!profiles.length) {
      activeId = null;
      try { localStorage.removeItem(STORAGE_KEY); } catch (err) { /* ignore */ }
      VitalsSim.clearPatient();
      renderSwitcher();
      return;
    }
    if (!profiles.some((patient) => patient.id === id)) id = profiles[0].id;
    activeId = id;
    const patient = current();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(patient)); } catch (err) { /* ignore */ }
    VitalsSim.setPatient(patient);
    renderSwitcher();
  }

  async function loadPatients() {
    try {
      const res = await fetch('https://s20zb4zf-3000.inc1.devtunnels.ms/api/patients', { cache: 'no-store' });
      if (!res.ok) throw new Error('offline');
      const data = await res.json();
      const list = Array.isArray(data.patients) ? data.patients : [];
      const previousCount = serverCount;
      serverCount = list.length;
      profiles = list.map(fromServer);

      if (!profiles.length) {
        initialized = true;
        activate(null);
        return;
      }

      let stored = null;
      try { stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (err) { /* ignore */ }

      if (!initialized) {
        initialized = true;
        activeId = stored && profiles.some((patient) => patient.id === stored.id) ? stored.id : profiles[0].id;
        activate(activeId);
        return;
      }

      if (list.length > previousCount) {
        activeId = profiles[0].id;
        activate(activeId);
        return;
      }

      if (!profiles.some((patient) => patient.id === activeId)) activeId = profiles[0].id;
      renderSwitcher();
      if (!VitalsSim.patient || VitalsSim.patient.id !== activeId) VitalsSim.setPatient(current());
    } catch (err) {
      if (!initialized) {
        initialized = true;
        profiles = [];
        activate(null);
      }
    }
  }

  const select = $('#patientSelect');
  if (select) {
    select.addEventListener('change', () => activate(select.value));
  }
  const prev = $('#prevPatient');
  const next = $('#nextPatient');
  function step(delta) {
    if (!profiles.length) return;
    const index = profiles.findIndex((patient) => patient.id === activeId);
    const target = (index + delta + profiles.length) % profiles.length;
    activate(profiles[target].id);
  }
  if (prev) prev.addEventListener('click', () => step(-1));
  if (next) next.addEventListener('click', () => step(1));

  let lastFeedState = null;
  VitalsSim.subscribe((state) => {
    const feedState = String(state.sensor) + ':' + String(state.external);
    if (feedState === lastFeedState) return;
    lastFeedState = feedState;
    renderSwitcher();
  });

  renderSwitcher();
  loadPatients();
  setInterval(loadPatients, 4000);
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    try {
      const stream = new EventSource('https://s20zb4zf-3000.inc1.devtunnels.ms/api/events');
      stream.addEventListener('patient', loadPatients);
    } catch (err) { /* polling remains active */ }
  }
})();
