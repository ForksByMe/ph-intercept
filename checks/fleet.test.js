// Exercise the real event handlers and frame loop without DNS traffic or a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const nodes = ['rpi1', 'rpi2', 'rpi3'];

function element(tag = 'div') {
  return {
    tagName: tag.toUpperCase(), dataset: {}, classList: {remove() {}, toggle() {}}, options: [],
    children: [], append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    get textContent() { return this.children.map(c => c.textContent ?? c).join(''); },
    set textContent(value) { this.children = [String(value)]; },
    setAttribute(name, value) { this[name] = String(value); },
    add(option) { this.options.push(option); },
    get selectedOptions() { return this.options.filter(o => o.value === this.value); },
    addEventListener(key, fn) { this['on' + key] = fn; },
    change(value) { this[typeof value === 'boolean' ? 'checked' : 'value'] = value; this.onchange(); },
  };
}

async function start(storage = new Map(), privacy = [], reduced = false) {
  const sources = new Map(), requests = [], fields = {}, texts = [], clears = [], clips = [];
  const positions = [], stars = [], frames = [];
  let time = 0;
  class EventSource {
    constructor(url) { sources.set(url, this); }
    close() { this.closed = true; }
  }
  const ships = nodes.map(node => {
    const parts = Object.fromEntries(['.status', '.domain', '.client', '.model', '.latest', '.ship']
      .map(key => [key, element()]));
    parts['.latest'].querySelector = key => parts[key];
    const counters = ['queries', 'blocked', 'percent'].map(stat => ({dataset: {stat}}));
    fields['[data-ship="' + node + '"]'] = element();
    return {dataset: {node}, querySelector: key => parts[key], querySelectorAll: () => counters};
  });
  const canvas = new Proxy({
    fillText: value => texts.push(value), measureText: text => ({width: text.length * 7}),
    translate: (x, y) => positions.push([x, y]),
    clearRect: (...r) => clears.push(r), clip: () => clips.push(true),
  }, {get: (obj, key) => obj[key] ?? (() => {})});
  for (const id of ['leader', 'client', 'domain', 'friendlies', 'crt', 'autohide', 'motion',
    'recent-toggle', 'recent', 'log', 'blocks', ...nodes.map(node => 'blocked-' + node)]) {
    fields[id] = element();
    fields[id].disabled = privacy.includes(id);
  }
  fields.options = {...element(), querySelector: key => fields[key]};
  fields.hud = {...element(), querySelectorAll: () => ships, getBoundingClientRect: () => ({top: 710})};
  fields.settings = {...element(), getBoundingClientRect: () => ({bottom: 42})};
  fields.fleet = element();
  fields.log.style = {};
  fields.log.getBoundingClientRect = () => ({top: 84, right: 310});
  fields.recent.hidden = true;
  fields.motion.value = 'cruise';
  fields.flight = {hidden: true, getContext: () => ({setTransform() {}, clearRect() { stars.length = 0; },
    fillRect: (x, y) => stars.push([x, y]), beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}})};
  fields['pihole-canvas'] = {getContext: () => canvas};
  const env = {
    document: {...element(), createElement: element, getElementById: id => fields[id.replace(/^fleet-/, '')],
      fonts: {ready: Promise.resolve()}},
    localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, val) => storage.set(key, val)},
    Option: class { constructor(text, value) { Object.assign(this, {text, value}); } },
    innerHeight: 840, innerWidth: 1500, EventSource, AbortController,
    performance: {now: () => time}, _bgMode: 'starfield',
    matchMedia: q => ({matches: q.includes('reduced-motion') ? reduced : q.includes('min-width'), addEventListener() {}}),
    getComputedStyle: () => ({getPropertyValue: () => '#fff'}),
    setTimeout() {}, clearTimeout() {}, addEventListener() {},
    requestAnimationFrame: fn => frames.push(fn),
    fetch: async url => {
      requests.push(url);
      const node = url.split('/')[3], id = Number(node.at(-1));
      return {ok: id !== 2, json: async () => ({node, queries: 10*id, blocked: id, percent: 10, blocking: true})};
    },
  };
  env.window = env;
  vm.createContext(env);
  for (const file of ['game-bitmaps.js', 'fleet-background.js', 'fleet-flight.js', 'fleet.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js', file), 'utf8'), env, {filename: file});
  }
  await new Promise(resolve => setImmediate(resolve));
  return {ships, fields, sources, requests, texts, clears, clips, stars, positions, document: env.document,
    frame(now) { time = now; positions.length = 0; frames.splice(0).forEach(fn => fn(now)); },
    hud: selector => ships.map(ship => ship.querySelector(selector).textContent)};
}

test('one shared canvas, three independent streams and an isolated offline counter', async () => {
  const {sources, requests, ships, fields, document, frame, texts, clears, clips, hud} = await start();
  assert.deepEqual(requests, nodes.map(n => '/api/pihole/' + n + '/stats'));
  assert.deepEqual(ships.map(el => el.querySelectorAll()[0].textContent), ['10', '—', '30']);
  assert.deepEqual([...sources.keys()], nodes.map(n => '/api/pihole/' + n + '/events'));
  nodes.forEach((node, i) => {
    const source = sources.get('/api/pihole/' + node + '/events');
    source.onopen();
    source.onmessage({data: JSON.stringify([
      {node: nodes[(i+1)%3], status: 'blocked', domain: 'other.example'},
      {node, status: i ? 'allowed' : 'blocked', domain: node + '.example', client: 'client-' + node},
    ])});
  });
  frame(100);
  assert.deepEqual(clears, [[0, 0, 1500, 840]]);
  assert.equal(clips.length, 0);
  assert.deepEqual(ships.map(el => el.dataset.state), ['live', 'offline', 'live']);
  assert.deepEqual(hud('.domain'), nodes.map(n => n + '.example'));
  assert.deepEqual(hud('.client'), ['', '', '']);
  fields.client.change(true);
  fields.domain.change(false);
  texts.length = 0;
  frame(1200);
  assert.deepEqual(hud('.client'), nodes.map(n => 'client-' + n));
  assert.deepEqual(hud('.domain'), ['', '', '']);
  assert(!texts.some(t => t.endsWith('.example')));
  assert(texts.some(t => t.startsWith('client-')));
  document.hidden = true;
  document.onvisibilitychange();
  assert.ok([...sources.values()].every(s => s.closed));
});

test('formation, ship and display choices persist, subject to server privacy flags', async () => {
  const storage = new Map();
  const ui = await start(storage);
  ui.fields.leader.change('rpi2');
  ui.fields['[data-ship="rpi3"]'].change('falcon');
  ui.fields.client.change(true);
  ui.fields.domain.change(false);
  for (const view of [ui, await start(storage)]) {
    view.frame(100);
    assert.deepEqual(view.ships.map(s => s.dataset.lead), ['false', 'true', 'false']);
    assert(view.texts.includes('★ RPI2'));
    assert.equal(view.hud('.model')[2], 'Falcon');
    assert.equal(view.fields.client.checked, true);
    assert.equal(view.fields.domain.checked, false);
  }
  assert.equal((await start(storage, ['client'])).fields.client.checked, false);
});

test('flight moves the formation and stars without events, Off stops it and survives reload', async () => {
  const storage = new Map();
  const ui = await start(storage);
  ui.frame(0);
  const ships = ui.positions.slice(), stars = ui.stars.slice(0, 3);
  for (let t = 50; t <= 1250; t += 50) ui.frame(t);
  assert.equal(ships.length, 3);
  assert.notDeepEqual(ui.positions, ships);
  assert.equal(stars.length, 3);
  assert.notDeepEqual(ui.stars.slice(0, 3), stars);
  ui.fields.motion.change('off');
  for (const view of [ui, await start(storage), await start(new Map(), [], true)]) {
    view.frame(1500);
    const still = view.positions.slice();
    view.frame(1600);
    assert.equal(view.fields.motion.value, 'off');
    assert.deepEqual(view.positions, still);
    assert.equal(view.fields.flight.hidden, true);
  }
});

test('the recent log keeps only the last 20 blocks and their actual sources', async () => {
  const {fields, sources, frame} = await start();
  const toggle = fields['recent-toggle'];
  assert.equal(fields.recent.hidden, false);
  for (let i = 0; i < 23; i++) {
    const node = nodes[i % 3];
    sources.get('/api/pihole/' + node + '/events').onmessage({data: JSON.stringify([
      {node, status: 'blocked', domain: 'ad-' + i + '.example', client: 'device-' + i},
      {node, status: 'allowed', domain: 'clean.example'},
      {node: nodes[(i+1)%3], status: 'blocked', domain: 'wrong.example'},
    ])});
  }
  frame(100);
  assert.deepEqual(nodes.map(node => fields['blocked-' + node].textContent), ['1', '—', '3']);
  assert.equal(fields.blocks.children.length, 20);
  fields.blocks.children.forEach((row, i) => {
    assert.equal(row.tagName, 'LI');
    assert.equal(row.dataset.source, nodes[(22-i)%3]);
    assert(row.textContent.includes('ad-' + (22-i) + '.example'));
  });
  fields.client.change(true);
  fields.domain.change(false);
  frame(150);
  assert(fields.blocks.textContent.includes('device-22'));
  assert(!fields.blocks.textContent.includes('.example'));
  toggle.onclick();
  assert.equal(fields.recent.hidden, true);
  assert.equal(fields.blocks.children.length, 0);
  toggle.onclick();
  assert.equal(fields.blocks.children.length, 20);
});

test('history merges by source and query, ordered by query time, without replaying flights', async () => {
  const {fields, sources, frame, hud} = await start();
  const now = Math.floor(Date.now() / 1000);
  const live = {node: 'rpi1', status: 'blocked', domain: 'live.example', timestamp: now, queryId: 42};
  sources.get('/api/pihole/rpi1/events').onmessage({data: JSON.stringify([
    live, {...live, history: true},
    {...live, history: true, domain: 'old.example', timestamp: now - 7, queryId: 41},
  ])});
  sources.get('/api/pihole/rpi2/events').onmessage({data: JSON.stringify([
    {...live, history: true, node: 'rpi2', domain: 'second.example', timestamp: now - 3},
  ])});
  frame(100);
  assert.deepEqual(fields.blocks.children.map(row => row.dataset.source), ['rpi1', 'rpi2', 'rpi1']);
  assert.deepEqual(hud('.domain'), ['live.example', '', '']);
  for (const t of [800, 1500]) frame(t);
  assert.deepEqual(hud('.domain'), ['live.example', '', '']);
});

test('only the ship that receives a live block fires, even at fast flight speed', async () => {
  const {fields, sources, frame, positions} = await start();
  fields.motion.change('fast');
  const canvas = fields['pihole-canvas'].getContext('2d');
  const shots = [];
  canvas.moveTo = (x, y) => shots.push({x, y});
  for (const [i, node] of nodes.entries()) {
    sources.get('/api/pihole/' + node + '/events').onmessage({data: JSON.stringify([
      {node, status: i === 0 ? 'allowed' : 'blocked', history: i === 1, domain: node + '.example'},
    ])});
  }
  for (let t = 0; t <= 1900; t += 50) frame(t);
  assert.equal(shots.length, 0);
  frame(2100);
  assert.equal(shots.length, 1);
  const [x, y] = positions[2];
  assert(Math.abs(shots[0].x - x) < 12 && shots[0].y < y);
  frame(2300);
  frame(3100);
  assert.equal(shots.length, 1);
});
