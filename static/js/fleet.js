// Independent readers, one flight formation. Positions never determine data ownership.
(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const board = byId('pihole-canvas');
  const g = board.getContext('2d');
  const dialog = byId('fleet-options');
  const hud = byId('fleet-hud');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fmt = new Intl.NumberFormat();
  const models = new Map([
    ['protector', PROTECTOR_BMP], ['falcon', FALCON_BMP], ['swordfish', SWORDFISH_BMP],
    ['enterprise', ENTERPRISE_BMP], ['serenity', SERENITY_BMP], ['normandy', NORMANDY_BMP],
    ['pes', PES_BMP],
  ]);
  const ships = Array.from(hud.querySelectorAll('[data-node]'), (el, i) => ({
    el, name: el.dataset.node, color: getComputedStyle(el).getPropertyValue('--beam').trim(),
    model: ['protector', 'falcon', 'normandy'][i], key: ['ph_ship', 'ph_p2_ship', 'ph_p3_ship'][i],
    queue: [], tracks: [], socket: null, request: null, timer: null, last: null,
    connected: false, lastStats: null, nextSpawn: 0, x: .5, y: 0,
  }));
  const leader = byId('fleet-leader');
  const display = { client: false, domain: true, friendlies: true, crt: false, autohide: false };
  let width, height, top, baseline, scale, idleTimer;

  function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, value); } catch { /* Session-only in private browsing. */ }
  }

  function showLatest(ship) {
    const row = ship.el.querySelector('.latest');
    const event = ship.last;
    row.dataset.kind = event?.status || '';
    row.querySelector('.domain').textContent = display.domain ? (event?.domain || '') : '';
    row.querySelector('.client').textContent = display.client ? (event?.client || '') : '';
  }

  function reveal() {
    clearTimeout(idleTimer);
    hud.classList.remove('idle');
    if (display.autohide && !dialog.open) {
      idleTimer = setTimeout(() => hud.classList.add('idle'), 4500);
    }
  }

  function applyDisplay() {
    byId('fleet').classList.toggle('crt', display.crt);
    for (const ship of ships) {
      if (!display.friendlies) {
        ship.queue = ship.queue.filter(e => e.status === 'blocked');
        ship.tracks = ship.tracks.filter(t => t.blocked);
        if (ship.last?.status === 'allowed') ship.last = null;
      }
      showLatest(ship);
    }
    reveal();
  }

  function setup() {
    let prefs;
    try { prefs = JSON.parse(read('ph_display')); } catch { /* Ignore corrupt preferences. */ }
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) prefs = {};
    for (const key of Object.keys(display)) {
      const field = byId('fleet-' + key);
      // A server privacy flag always wins over a remembered browser preference.
      if (typeof prefs[key] === 'boolean') display[key] = prefs[key];
      field.checked = display[key] = !field.disabled && display[key];
      field.addEventListener('change', () => {
        if (field.disabled) return;
        display[key] = prefs[key] = field.checked;
        save('ph_display', JSON.stringify(prefs));
        applyDisplay();
      });
    }
    const saved = read('ph_fleet_leader');
    leader.value = ships.some(s => s.name === saved) ? saved : ships[0].name;
    leader.addEventListener('change', () => {
      save('ph_fleet_leader', leader.value);
      formation();
    });
    function open(focus) {
      dialog.showModal();
      reveal();
      if (focus) focus.focus();
    }
    byId('fleet-settings').addEventListener('click', () => open());
    dialog.addEventListener('close', reveal);
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    for (const ship of ships) {
      const input = dialog.querySelector('[data-ship="' + ship.name + '"]');
      const stored = read(ship.key);
      if (models.has(stored)) ship.model = stored;
      for (const key of models.keys()) {
        input.add(new Option(key === 'pes' ? 'PES' : key[0].toUpperCase() + key.slice(1), key));
      }
      input.value = ship.model;
      const title = ship.el.querySelector('.model');
      title.textContent = input.selectedOptions[0].text;
      input.addEventListener('change', () => {
        if (!models.has(input.value)) return;
        ship.model = input.value;
        title.textContent = input.selectedOptions[0].text;
        save(ship.key, input.value);
      });
      ship.el.querySelector('.ship').addEventListener('click', () => open(input));
    }
    window.initFleetBackground?.(dialog);
    applyDisplay();
  }

  function formation() {
    const wings = ships.filter(s => s.name !== leader.value);
    const spread = Math.max(.155, Math.min(.26, 165 / width));
    for (const ship of ships) {
      ship.lead = ship.name === leader.value;
      ship.home = ship.lead ? .5 : .5 + (ship === wings[0] ? -spread : spread);
      ship.y = baseline - (ship.lead ? Math.min((baseline - top) * .28, 27 * scale) : 0);
      ship.el.dataset.lead = String(ship.lead);
    }
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = innerWidth;
    height = innerHeight;
    board.width = Math.round(width * dpr);
    board.height = Math.round(height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bottom = hud.getBoundingClientRect().top;
    top = byId('fleet-settings').getBoundingClientRect().bottom + 24;
    scale = Math.max(1.25, Math.min(5, width / 185, (bottom - top) / 138));
    baseline = bottom - scale * 15 - 33;
    formation();
  }

  function paintStatus(ship) {
    const row = ship.lastStats;
    const state = !row ? 'offline' : !ship.connected ? 'reconnecting'
      : row.blocking === false ? 'paused' : row.blocking === true ? 'live' : 'unknown';
    if (ship.el.dataset.state !== state) {
      ship.el.dataset.state = state;
      ship.el.querySelector('.status').textContent = state;
    }
  }

  async function stats(ship) {
    const controller = new AbortController();
    ship.request = controller;
    const timeout = setTimeout(() => controller.abort(), 4500);
    let row = null;
    try {
      const result = await fetch('/api/pihole/' + ship.name + '/stats', {
        cache: 'no-store', signal: controller.signal,
      });
      if (result.ok) {
        const data = await result.json();
        if (data.node === ship.name && Number.isFinite(data.queries) &&
            Number.isFinite(data.blocked)) row = data;
      }
    } catch { /* Only this ship changes state. */ }
    clearTimeout(timeout);
    if (ship.request !== controller) return;
    ship.request = null;
    ship.lastStats = row;
    for (const cell of ship.el.querySelectorAll('[data-stat]')) {
      const key = cell.dataset.stat;
      const value = row?.[key];
      cell.textContent = !Number.isFinite(value) ? '—' :
        key === 'percent' ? value.toFixed(1) + '%' : fmt.format(value);
    }
    paintStatus(ship);
    ship.timer = setTimeout(() => stats(ship), row ? 1500 : 5000);
  }

  function start(ship) {
    if (ship.socket) return;
    const stream = new EventSource('/api/pihole/' + ship.name + '/events');
    ship.socket = stream;
    stream.onopen = () => { ship.connected = true; paintStatus(ship); };
    stream.onerror = () => {
      ship.connected = false;
      paintStatus(ship);
      // EventSource handles network interruptions. A terminal HTTP error needs a new object.
      if (stream.readyState === EventSource.CLOSED && ship.socket === stream) {
        stop(ship);
        ship.timer = setTimeout(() => start(ship), 5000);
      }
    };
    stream.onmessage = event => {
      if (ship.socket !== stream) return;
      let events;
      try { events = JSON.parse(event.data); } catch { return; }
      if (!Array.isArray(events)) return;
      for (const item of events) {
        if (item?.node !== ship.name || !['blocked', 'allowed'].includes(item.status)) continue;
        if (item.status === 'blocked' || display.friendlies) ship.queue.push(item);
      }
      // The HUD is authoritative. Never replay a long queue of stale animations.
      if (ship.queue.length > 32) ship.queue.splice(0, ship.queue.length - 32);
    };
    stats(ship);
  }

  function stop(ship) {
    clearTimeout(ship.timer);
    ship.request?.abort();
    ship.request = null;
    ship.socket?.close();
    ship.socket = null;
    ship.connected = false;
    ship.tracks.length = ship.queue.length = 0;
  }

  function launch(ship, now) {
    const item = ship.queue.shift();
    ship.last = item;
    showLatest(ship);
    const blocked = item.status === 'blocked';
    const sprites = blocked ? [E0, E1, E2] : [F0, F1, F2];
    // Choose a clear entry point across the whole sky, regardless of the owner.
    const recent = ships.flatMap(s => s.tracks.filter(t => now - t.start < 550));
    const gap = x => Math.min(1, ...recent.map(t => Math.abs(t.x - x)));
    let x = .08 + Math.random() * .84;
    for (let i = 0; i < 10 && gap(x) * width < 184; i++) {
      const candidate = .08 + Math.random() * .84;
      if (gap(candidate) > gap(x)) x = candidate;
    }
    ship.tracks.push({ x, start: now, blocked, cache: item.source === 'cache',
      item, sprite: sprites[Math.floor(Math.random() * sprites.length)] });
    ship.nextSpawn = now + (ship.queue.length > 6 ? 280 : 470);
  }

  function drawShip(ship, now, i) {
    const size = ship.lead ? scale : scale * .76;
    const bmp = models.get(ship.model);
    const x = Math.round(ship.x * width);
    const y = Math.round(ship.y);
    g.save();
    if (!ship.lastStats) g.globalAlpha = .4;
    const pulse = reduced.matches ? 0 : Math.sin(now / 83 + i) * .8;
    g.translate(x, y);
    g.scale(size / 5, size / 5);
    const stern = bmpH(bmp) * 2.5;
    g.fillStyle = ship.color;
    g.shadowColor = ship.color;
    g.shadowBlur = 12;
    g.fillRect(-6, stern - 5, 12, 14 + pulse * 4);
    g.shadowBlur = 0;
    drawBmp(g, bmp, 0, 0, ship.color, null, 5);
    g.restore();
    g.fillStyle = ship.color;
    g.textAlign = 'center';
    g.font = 'bold ' + (width < 560 ? 10 : 12) + 'px "IBM Plex Mono", monospace';
    g.fillText((ship.lead ? '★ ' : '') + ship.name.toUpperCase(), x, y + bmpH(bmp) * size / 2 + 25);
  }

  function drawTrack(ship, track, now, labels) {
    const age = now - track.start;
    const hit = 2230;
    const x = track.x * width;
    const end = Math.max(top + 10, baseline - 49 * scale);
    const y = top + (end - top) * Math.min(age, hit) / hit;
    const color = track.blocked ? '#ff687e' : track.cache ? '#75bfff' : '#74efbb';
    if (track.blocked && age >= hit) {
      const phase = (age - hit) / 380;
      if (phase > 1) return false;
      g.fillStyle = color;
      g.globalAlpha = 1 - phase;
      for (let i = 0; i < 10; i++) {
        const angle = i * Math.PI / 5;
        const r = (2 + phase * (5 + i % 3)) * scale;
        g.fillRect(x + Math.sin(angle) * r, y + Math.cos(angle) * r, scale, scale);
      }
      g.globalAlpha = 1;
      return true;
    }
    const progress = (age - hit + 320) / 320;
    if (track.blocked && progress > 0) {
      const from = ship.x * width;
      const tip = ship.y - scale * 6;
      g.beginPath();
      g.moveTo(from, tip);
      g.lineTo(from + (x - from) * progress, tip + (y - tip) * progress);
      g.strokeStyle = ship.color;
      g.lineWidth = 2;
      g.shadowColor = ship.color;
      g.shadowBlur = 6;
      g.stroke();
      g.shadowBlur = 0;
    }
    const pass = Math.max(0, age - hit) / 1150;
    if (pass >= 1) return false;
    const py = y + pass * (height - end);
    g.globalAlpha = 1 - pass;
    const px = Math.max(2, Math.round(scale * .85));
    drawBmp(g, track.sprite, x, py, color, null, px);
    g.fillStyle = ship.color;
    g.fillRect(x - 5, py + 4 * px + 2, 10, 2);
    g.globalAlpha = 1;
    if (pass > 0) return true;
    const lines = [display.client && track.item.client, display.domain && track.item.domain].filter(Boolean);
    if (!lines.length) return true;
    g.font = (width < 640 ? '10' : '12') + 'px "IBM Plex Mono", monospace';
    const span = Math.min(width < 640 ? 118 : 195, Math.max(...lines.map(s => g.measureText(s).width)) + 8);
    const tx = Math.max(span / 2 + 5, Math.min(width - span / 2 - 5, x));
    const ty = py - 4 * px - 7;
    // Keep the latest labels in the HUD even when a crowded patch has no room.
    if (ty - 14 * lines.length > top - 23 &&
        !labels.some(box => Math.abs(box.x - tx) < (box.w + span) / 2 && Math.abs(box.y - ty) < 32)) {
      labels.push({ x: tx, y: ty, w: span });
      g.textAlign = 'center';
      for (let i = 0; i < lines.length; i++) {
        g.fillStyle = lines[i] === track.item.domain ? color : '#d4deed';
        g.fillText(lines[i], tx, ty - (lines.length - 1 - i) * 14, span - 6);
      }
    }
    return true;
  }

  let previous = 0;
  function frame(now) {
    const dt = Math.min(60, now - previous);
    previous = now;
    g.clearRect(0, 0, width, height);
    const labels = [];
    // The entire formation follows the leader. Each wing tracks only its own events.
    const lead = ships.find(s => s.lead);
    const target = ship => ship.tracks.find(t => t.blocked && now - t.start < 2230)?.x ?? .5;
    const drift = (target(lead) - .5) * .22;
    for (const ship of ships) {
      if (ship.queue.length && now >= ship.nextSpawn) launch(ship, now);
      const aim = ship.home + drift + (ship.lead ? 0 : (target(ship) - .5) * .09);
      if (!reduced.matches) {
        ship.x += (aim - ship.x) * (1 - Math.exp(-dt / 320));
        ship.tracks = ship.tracks.filter(t => drawTrack(ship, t, now, labels));
      } else {
        ship.x = ship.home;
        ship.tracks.length = 0;
      }
    }
    ships.forEach((s, i) => drawShip(s, now, i));
    requestAnimationFrame(frame);
  }

  function resume() {
    if (!document.hidden) ships.forEach(start);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('pageshow', resume);
  window.addEventListener('pagehide', () => ships.forEach(stop));
  document.addEventListener('visibilitychange', () => document.hidden ? ships.forEach(stop) : resume());
  window.addEventListener('keydown', e => {
    if (dialog.open) return;
    if (e.key === 'Escape' && window.BG_CONFIG.return_url) location.assign(window.BG_CONFIG.return_url);
    reveal();
  });
  document.addEventListener('pointermove', reveal, {passive: true});
  document.addEventListener('pointerdown', reveal, {passive: true});
  setup();
  document.fonts.ready.then(resize);
  resize();
  for (const ship of ships) ship.x = ship.home;
  resume();
  requestAnimationFrame(frame);
})();
