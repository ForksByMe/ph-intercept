// Exercise the real event handlers and frame loop without DNS traffic or a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const nodes = ['rpi1', 'rpi2', 'rpi3'];

function element() {
  return {
    dataset: {}, classList: {remove() {}, toggle() {}}, options: [],
    add(option) { this.options.push(option); },
    get selectedOptions() { return this.options.filter(o => o.value === this.value); },
    addEventListener(key, fn) { this['on' + key] = fn; },
    change(value) { this[typeof value === 'boolean' ? 'checked' : 'value'] = value; this.onchange(); },
  };
}

async function start(storage = new Map(), privacy = []) {
  const sources = new Map(), requests = [], fields = {}, texts = [], clears = [], clips = [];
  let frame;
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
    clearRect: (...r) => clears.push(r), clip: () => clips.push(true),
  }, {get: (obj, key) => obj[key] ?? (() => {})});
  for (const id of ['leader', 'client', 'domain', 'friendlies', 'crt', 'autohide']) {
    fields[id] = element();
    fields[id].disabled = privacy.includes(id);
  }
  fields.options = {...element(), querySelector: key => fields[key]};
  fields.hud = {...element(), querySelectorAll: () => ships, getBoundingClientRect: () => ({top: 710})};
  fields.settings = {...element(), getBoundingClientRect: () => ({bottom: 42})};
  fields.fleet = element();
  fields['pihole-canvas'] = {getContext: () => canvas};
  const env = {
    document: {...element(), getElementById: id => fields[id.replace(/^fleet-/, '')],
      fonts: {ready: Promise.resolve()}},
    localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, val) => storage.set(key, val)},
    Option: class { constructor(text, value) { Object.assign(this, {text, value}); } },
    innerHeight: 840, innerWidth: 1500, EventSource, AbortController,
    matchMedia: () => ({matches: false}), getComputedStyle: () => ({getPropertyValue: () => '#fff'}),
    setTimeout() {}, clearTimeout() {}, addEventListener() {},
    requestAnimationFrame: fn => { frame = fn; },
    fetch: async url => {
      requests.push(url);
      const node = url.split('/')[3], id = Number(node.at(-1));
      return {ok: id !== 2, json: async () => ({node, queries: 10*id, blocked: id, percent: 10, blocking: true})};
    },
  };
  env.window = env;
  vm.createContext(env);
  for (const file of ['game-bitmaps.js', 'fleet-background.js', 'fleet.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js', file), 'utf8'), env, {filename: file});
  }
  await new Promise(resolve => setImmediate(resolve));
  return {ships, fields, sources, requests, frame, texts, clears, clips, document: env.document,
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
