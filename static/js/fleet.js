// Independent readers, one flight formation. Positions never determine data ownership.
(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const board = byId('pihole-canvas');
  const g = board.getContext('2d');
  const dialog = byId('fleet-options');
  const hud = byId('fleet-hud');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const motion = byId('fleet-motion');
  const speeds = new Map([['off', 0], ['slow', .55], ['cruise', 1], ['fast', 1.65]]);
  const flight = window.createFleetFlight(byId('fleet-flight'));
  const wide = window.matchMedia('(min-width: 1000px) and (min-height: 580px)');
  const log = byId('fleet-log');
  const recent = byId('fleet-recent');
  const toggle = byId('fleet-recent-toggle');
  const blocks = [];
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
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
    connected: false, lastStats: null, nextSpawn: 0, x: .5, y: 0, bank: 0,
  }));
  const leader = byId('fleet-leader');
  const display = { client: false, domain: true, friendlies: true, crt: false, autohide: false };
  let width, height, top, baseline, scale, idleTimer, logEdge;

  function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, value); } catch { /* Session-only in private browsing. */ }
  }

  function renderBlocks() {
    const list = byId('fleet-blocks');
    if (recent.hidden) {
      list.replaceChildren();
      return;
    }
    list.replaceChildren(...blocks.map(item => {
      const row = document.createElement('li');
      row.className = row.dataset.source = item.node;
      const add = (tag, text) => {
        const el = document.createElement(tag);
        el.textContent = text;
        el.dir = 'auto';
        row.append(el);
      };
      add('b', item.node.toUpperCase());
      add('time', clock.format(item.time));
      if (display.domain && item.domain) add('span', item.domain);
      if (display.client && item.client) add('small', item.client);
      return row;
    }));
  }

  function setPanel(open) {
    recent.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    renderBlocks();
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
    renderBlocks();
    reveal();
  }

  function setup() {
    const panelKey = () => wide.matches ? 'ph_recent_desktop' : 'ph_recent_mobile';
    const restorePanel = () => {
      const saved = read(panelKey());
      setPanel(saved === null ? wide.matches : saved === 'true');
    };
    restorePanel();
    toggle.addEventListener('click', () => {
      setPanel(recent.hidden);
      save(panelKey(), String(!recent.hidden));
      resize();
    });
    wide.addEventListener('change', () => { restorePanel(); resize(); });
    const restoreSpeed = () => {
      const value = read('ph_fleet_motion');
      motion.disabled = reduced.matches;
      motion.value = reduced.matches ? 'off' : speeds.has(value) ? value : 'cruise';
    };
    restoreSpeed();
    reduced.addEventListener('change', restoreSpeed);
    motion.addEventListener('change', () => save('ph_fleet_motion', motion.value));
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
    const spread = Math.max(.155, Math.min(.26, 165 / (width - logEdge)));
    for (const ship of ships) {
      ship.lead = ship.name === leader.value;
      ship.home = ship.lead ? .5 : .5 + (ship === wings[0] ? -spread : spread);
      ship.restY = baseline - (ship.lead ? Math.min((baseline - top) * .28, 27 * scale) : 0);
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
    const panel = log.getBoundingClientRect();
    log.style.maxHeight = Math.max(150, bottom - panel.top - 14) + 'px';
    logEdge = wide.matches && !recent.hidden ? panel.right + 12 : 0;
    scale = Math.max(1.25, Math.min(5, (width - logEdge) / 185, (bottom - top) / 138));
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
    byId('blocked-' + ship.name).textContent = row ? fmt.format(row.blocked) : '—';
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
      let changed = false;
      for (const item of events) {
        if (item?.node !== ship.name || !['blocked', 'allowed'].includes(item.status)) continue;
        if (item.status === 'blocked') {
          const time = Number.isFinite(item.timestamp) && item.timestamp > 0 && item.timestamp < 1e10
            ? item.timestamp * 1000 : Date.now();
          // A reconnect snapshot can overlap the live stream. Never collapse
          // repeated lookups of the same domain with distinct Pi-hole IDs.
          const duplicate = blocks.some(b => b.node === ship.name && b.time === time &&
            b.id === item.queryId && (b.id != null ||
              (b.domain === item.domain && b.client === item.client)));
          if (!duplicate) {
            blocks.unshift({ node: ship.name, time, id: item.queryId, domain: item.domain, client: item.client });
            changed = true;
          }
        }
        if (item.history) continue;
        if (item.status === 'blocked' || display.friendlies) ship.queue.push(item);
      }
      if (changed) {
        // The three SSE connections can deliver batches in a different order.
        blocks.sort((a, b) => b.time - a.time || (b.id ?? 0) - (a.id ?? 0));
        blocks.splice(20);
        if (!recent.hidden) renderBlocks();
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
    const nearby = ships.flatMap(s => s.tracks.filter(t => now - t.start < 550));
    const gap = x => Math.min(1, ...nearby.map(t => Math.abs(t.x - x)));
    let x = .08 + Math.random() * .84;
    for (let i = 0; i < 10 && gap(x) * (width - logEdge) < 184; i++) {
      const candidate = .08 + Math.random() * .84;
      if (gap(candidate) > gap(x)) x = candidate;
    }
    ship.tracks.push({ x, start: now, blocked, cache: item.source === 'cache',
      item, sprite: sprites[Math.floor(Math.random() * sprites.length)] });
    ship.nextSpawn = now + (ship.queue.length > 6 ? 280 : 470);
  }

  const screenX = x => logEdge + x * (width - logEdge);
  const sizeOf = ship => ship.lead ? scale : scale * .76;
  const engines = {
    protector: [-32.5, 32.5], enterprise: [-22.5, 22.5],
    serenity: [-5, 5], normandy: [-12.5, 12.5], falcon: [-5], swordfish: [0], pes: [0],
  };
  function drawShip(ship, time, i) {
    const size = sizeOf(ship);
    const bmp = models.get(ship.model);
    const x = screenX(ship.x);
    const y = ship.y;
    g.save();
    if (!ship.lastStats) g.globalAlpha = .4;
    g.translate(x, y);
    g.rotate(ship.bank);
    g.scale(size / 5, size / 5);
    const stern = bmpH(bmp) * 2.5;
    g.shadowColor = ship.color;
    for (const jet of engines[ship.model]) {
      const length = 11 + 3 * Math.sin(time * 13 + i + jet) + 24 * Math.abs(ship.bank);
      g.fillStyle = ship.color;
      g.shadowBlur = 10;
      g.fillRect(jet - 4, stern - 3, 8, length);
      g.shadowBlur = 0;
      g.fillRect(jet - 2, stern + length - 3, 4, 4);
      g.fillStyle = '#ecfbff';
      g.fillRect(jet - 2, stern - 2, 4, length * .56);
    }
    drawBmp(g, bmp, 0, 0, ship.color, null, 5);
    g.restore();
    g.fillStyle = ship.color;
    g.textAlign = 'center';
    g.font = 'bold ' + (width < 560 ? 10 : 12) + 'px "IBM Plex Mono", monospace';
    g.fillText((ship.lead ? '★ ' : '') + ship.name.toUpperCase(), x, y + bmpH(bmp) * size / 2 + 25);
  }

  const hit = 2230;
  function drawTrack(ship, track, now, labels) {
    const age = now - track.start;
    const x = screenX(track.x);
    const end = Math.max(top + 10, baseline - 49 * scale);
    const y = top + (end - top) * Math.min(age, hit) / hit;
    const color = track.blocked ? '#ff687e' : track.cache ? '#75bfff' : '#74efbb';
    if (track.blocked && age >= hit) {
      const phase = (age - hit) / 380;
      if (phase > 1) return false;
      g.globalAlpha = 1 - phase;
      g.fillStyle = '#fff6db';
      const flash = (1 - phase) ** 3 * 5 * scale;
      g.fillRect(x - flash, y - flash, flash * 2, flash * 2);
      for (let i = 0; i < 10; i++) {
        g.fillStyle = i % 2 ? color : '#ffc072';
        const angle = i * Math.PI / 5;
        const r = (2 + phase * (5 + i % 3)) * scale;
        g.fillRect(x + Math.sin(angle) * r, y + Math.cos(angle) * r, scale, scale);
      }
      g.globalAlpha = 1;
      return true;
    }
    const progress = (age - hit + 320) / 320;
    if (track.blocked && progress > 0) {
      const nose = bmpH(models.get(ship.model)) * sizeOf(ship) * .4;
      const from = screenX(ship.x) + Math.sin(ship.bank) * nose;
      const tip = ship.y - Math.cos(ship.bank) * nose;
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
    const tx = Math.max(logEdge + span / 2 + 5, Math.min(width - span / 2 - 5, x));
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

  // Flight runs on its own clock. Changing speed never retimes DNS events.
  const course = t => .74 * Math.sin(t * .78) + .26 * Math.sin(t * 1.52 + .58);
  let previous = 0, flightTime = 0;
  function frame(now) {
    const dt = Math.max(0, Math.min(60, now - previous));
    previous = now;
    const speed = reduced.matches ? 0 : speeds.get(motion.value) || 0;
    flightTime += dt * .001 * speed;
    flight(width, height, flightTime, course(flightTime), speed);
    g.clearRect(0, 0, width, height);
    const labels = [];
    for (const [i, ship] of ships.entries()) {
      if (ship.queue.length && now >= ship.nextSpawn) launch(ship, now);
      const t = flightTime - (ship.lead ? 0 : .19 + .065 * i);
      const drift = speed ? .084 * course(t) + .012 * Math.sin(t * 1.47 + i * 2.1) : 0;
      const target = ship.tracks.find(track => track.blocked && now - track.start < hit);
      const offset = target ? Math.max(-.052, Math.min(.052, (target.x - ship.home - drift) * .32)) : 0;
      const aim = ship.home + drift + offset;
      const bob = speed ? 1.25 * scale * Math.sin(t * 1.76 + i * 2) : 0;
      const ease = 1 - Math.exp(-dt / 225);
      if (reduced.matches || (!speed && !target)) {
        ship.x = ship.home;
        ship.y = ship.restY;
        ship.bank = 0;
      } else {
        const bank = Math.max(-.21, Math.min(.21, (aim - ship.x) * 6));
        ship.bank += (bank - ship.bank) * ease;
        ship.x += (aim - ship.x) * ease;
        ship.y += (ship.restY + bob - ship.y) * ease;
      }
      if (!reduced.matches) {
        ship.tracks = ship.tracks.filter(t => drawTrack(ship, t, now, labels));
      } else {
        ship.tracks.length = 0;
      }
    }
    ships.forEach((s, i) => drawShip(s, flightTime, i));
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
  for (const ship of ships) {
    ship.x = ship.home;
    ship.y = ship.restY;
  }
  resume();
  requestAnimationFrame(frame);
})();
