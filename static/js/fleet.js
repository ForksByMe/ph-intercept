// Three independent readers share only the sky and the animation clock.
(() => {
  'use strict';
  const board = document.getElementById('pihole-canvas');
  const g = board.getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fmt = new Intl.NumberFormat();
  const hulls = [
    [
      '......w......','.....wcw.....','.....wcw.....','....wwcww....',
      '..c.whhhw.c..','..c.wshsw.c..','.wcwwssswwcw.','wwcswwwwwscww',
      'wcsswwcwwsscw','sswhwwcwwhwss','s..cwhhhwc..s','...ssh.hss...',
    ],
    [
      '...w.....w...','..wcw...wcw..','..wcw.h.wcw..','.wwwwwhwwwww.',
      '.wcwwwcwwwcw.','wwcsshhhsccww','wccshhhhscccw','sswwwcccwwwss',
      '..swwscswws..','...sswwwss...','....cshsc....','....s...s....',
    ],
    [
      '......c......','.....wcw.....','..w..whw..w..','..c.wshsw.c..',
      '.wc.wwhww.cw.','.wcwwshswwcw.','wwccsswssccww','wcsswwcwwsscw',
      'wc..sscss..cw','s...wcscw...s','...wc...cw...','...s.....s...',
    ],
  ];
  const lanes = Array.from(document.querySelectorAll('#fleet section'), (el, i) => ({
    el, name: el.dataset.node, color: getComputedStyle(el).getPropertyValue('--beam').trim(),
    hull: hulls[i], queue: [], tracks: [], socket: null, request: null, timer: null,
    connected: false, lastStats: null, nextSpawn: 0, target: .5, x: .5,
  }));
  let width, height, top, baseline, scale;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = innerWidth / lanes.length;
    height = innerHeight;
    board.width = Math.round(innerWidth * dpr);
    board.height = Math.round(height * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    scale = Math.max(2, Math.min(7, Math.floor(Math.min(width / 46, height / 105))));
    top = lanes[0].el.querySelector('dl').getBoundingClientRect().bottom + 25;
    baseline = lanes[0].el.querySelector('footer').getBoundingClientRect().top - 9 * scale - 18;
  }

  function paintStatus(lane) {
    const row = lane.lastStats;
    const state = !row ? 'offline' : !lane.connected ? 'reconnecting'
      : row.blocking === false ? 'paused' : row.blocking === true ? 'live' : 'unknown';
    if (lane.el.dataset.state !== state) {
      lane.el.dataset.state = state;
      lane.el.querySelector('.status').textContent = state;
    }
  }

  async function stats(lane) {
    const controller = new AbortController();
    lane.request = controller;
    const timeout = setTimeout(() => controller.abort(), 4500);
    let row = null;
    try {
      const result = await fetch('/api/pihole/' + lane.name + '/stats', {
        cache: 'no-store', signal: controller.signal,
      });
      if (result.ok) {
        const data = await result.json();
        if (data.node === lane.name && Number.isFinite(data.queries) &&
            Number.isFinite(data.blocked)) row = data;
      }
    } catch { /* Only this lane changes state. */ }
    clearTimeout(timeout);
    if (lane.request !== controller) return;
    lane.request = null;
    lane.lastStats = row;
    for (const cell of lane.el.querySelectorAll('[data-stat]')) {
      const key = cell.dataset.stat;
      const value = row?.[key];
      cell.textContent = !Number.isFinite(value) ? '—' :
        key === 'percent' ? value.toFixed(1) + '%' : fmt.format(value);
    }
    paintStatus(lane);
    lane.timer = setTimeout(() => stats(lane), row ? 1500 : 5000);
  }

  function start(lane) {
    if (lane.socket) return;
    const stream = new EventSource('/api/pihole/' + lane.name + '/events');
    lane.socket = stream;
    stream.onopen = () => { lane.connected = true; paintStatus(lane); };
    stream.onerror = () => {
      lane.connected = false;
      paintStatus(lane);
      // EventSource handles network interruptions. A terminal HTTP error needs a new object.
      if (stream.readyState === EventSource.CLOSED && lane.socket === stream) {
        stop(lane);
        lane.timer = setTimeout(() => start(lane), 5000);
      }
    };
    stream.onmessage = event => {
      if (lane.socket !== stream) return;
      let events;
      try { events = JSON.parse(event.data); } catch { return; }
      if (!Array.isArray(events)) return;
      for (const item of events) {
        if (item?.node !== lane.name || !['blocked', 'allowed'].includes(item.status)) continue;
        lane.queue.push(item);
      }
      // The HUD is authoritative. Never replay a long queue of stale animations.
      if (lane.queue.length > 32) lane.queue.splice(0, lane.queue.length - 32);
    };
    stats(lane);
  }

  function stop(lane) {
    clearTimeout(lane.timer);
    lane.request?.abort();
    lane.request = null;
    lane.socket?.close();
    lane.socket = null;
    lane.connected = false;
    lane.tracks.length = lane.queue.length = 0;
  }

  function launch(lane, now) {
    const item = lane.queue.shift();
    const blocked = item.status === 'blocked';
    const footer = lane.el.querySelector('footer');
    footer.dataset.kind = item.status;
    footer.querySelector('.domain').textContent = item.domain || item.source;
    footer.querySelector('.client').textContent = item.client || '';
    const x = .15 + Math.random() * .70;
    const sprites = blocked ? [E0, E1, E2] : [F0, F1, F2];
    lane.tracks.push({ x, start: now, blocked, cache: item.source === 'cache',
      label: item.domain || '', sprite: sprites[Math.floor(Math.random() * sprites.length)] });
    lane.nextSpawn = now + (lane.queue.length > 6 ? 130 : 330);
  }

  function drawShip(lane, now, i) {
    const palette = { s: '#506382', w: '#ecf5ff', h: '#203251', c: lane.color };
    g.save();
    g.translate(Math.round(lane.x * width), Math.round(baseline));
    if (!lane.lastStats) g.globalAlpha = .38;
    const pulse = reduced.matches ? 0 : Math.sin(now / 83 + i) * .8;
    for (const sign of [-1, 1]) {
      const x = sign * 2.5 * scale;
      const y = 4 * scale;
      g.fillStyle = lane.color;
      g.shadowColor = lane.color;
      g.shadowBlur = 10;
      g.fillRect(x - scale, y, 2 * scale, (3 + pulse) * scale);
      g.fillStyle = '#fff';
      g.fillRect(x - scale / 2, y, scale, (2 + pulse * .5) * scale);
      g.shadowBlur = 0;
    }
    lane.hull.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const fill = palette[row[x]];
        if (!fill) continue;
        g.fillStyle = fill;
        g.fillRect((x - 6.5) * scale, (y - 6) * scale, scale, scale);
      }
    });
    g.restore();
  }

  function drawTrack(lane, track, now) {
    const age = now - track.start;
    const hit = 2230;
    const x = track.x * width;
    const end = baseline - 12 * scale;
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
      const from = lane.x * width;
      g.beginPath();
      g.moveTo(from, baseline - 5 * scale);
      g.lineTo(from + (x - from) * progress, baseline - 5 * scale + (y - baseline + 5 * scale) * progress);
      g.strokeStyle = lane.color;
      g.lineWidth = 2;
      g.shadowColor = lane.color;
      g.shadowBlur = 6;
      g.stroke();
      g.shadowBlur = 0;
    }
    const pass = Math.max(0, age - hit) / 1150;
    if (pass >= 1) return false;
    const py = y + pass * (height - end);
    g.globalAlpha = 1 - pass;
    drawBmp(g, track.sprite, x, py, color, null, Math.max(2, Math.round(scale * .6)));
    if (width > 215 && pass === 0) {
      const line = Math.min(width - 18, 188);
      g.font = '12px "IBM Plex Mono", monospace';
      g.textAlign = 'center';
      g.fillStyle = color;
      const tx = Math.max(line / 2 + 8, Math.min(width - line / 2 - 8, x));
      g.fillText(track.label.slice(0, 40), tx, py - 4 * scale - 4, line);
    }
    g.globalAlpha = 1;
    return true;
  }

  let previous = 0;
  function frame(now) {
    const dt = Math.min(60, now - previous);
    previous = now;
    g.clearRect(0, 0, innerWidth, height);
    lanes.forEach((lane, i) => {
      g.save();
      g.translate(i * width, 0);
      g.beginPath();
      g.rect(0, top - 24, width, Math.max(0, baseline + 9 * scale - top + 24));
      g.clip();
      if (lane.queue.length && now >= lane.nextSpawn) launch(lane, now);
      const nearest = lane.tracks.find(track => track.blocked && now - track.start < 2230);
      lane.target = nearest ? .5 + (nearest.x - .5) * .68 : .5;
      if (!reduced.matches) {
        lane.x += (lane.target - lane.x) * (1 - Math.exp(-dt / 320));
        lane.tracks = lane.tracks.filter(track => drawTrack(lane, track, now));
      } else {
        lane.x = .5;
        lane.tracks.length = 0;
      }
      drawShip(lane, now, i);
      g.restore();
    });
    requestAnimationFrame(frame);
  }

  function resume() {
    if (!document.hidden) lanes.forEach(start);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('pageshow', resume);
  window.addEventListener('pagehide', () => lanes.forEach(stop));
  document.addEventListener('visibilitychange', () => document.hidden ? lanes.forEach(stop) : resume());
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && window.BG_CONFIG.return_url) location.assign(window.BG_CONFIG.return_url);
  });
  document.fonts.ready.then(resize);
  resize();
  resume();
  requestAnimationFrame(frame);
})();
