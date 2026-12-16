// Exercise the real event handlers and frame loop without DNS traffic or a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

test('each ship owns a stream, counters and a bounded part of one canvas', async () => {
  const sources = new Map(), listeners = {}, texts = [], sprites = [];
  let frame;
  class EventSource {
    constructor(url) { sources.set(url, this); }
    close() { this.closed = true; }
  }
  const elements = ['rpi1', 'rpi2', 'rpi3'].map(node => {
    const parts = {dl: {getBoundingClientRect: () => ({bottom: 104})},
      footer: {dataset: {}, getBoundingClientRect: () => ({top: 754})},
      '.status': {}, '.domain': {}, '.client': {}};
    parts.footer.querySelector = key => parts[key];
    const counters = ['queries', 'blocked', 'percent'].map(stat => ({dataset: {stat}}));
    return {dataset: {node}, querySelector: key => parts[key], querySelectorAll: () => counters};
  });
  const canvas = new Proxy({
    fillText: value => texts.push(value), rect: (...r) => sprites.push(r),
  }, {get: (obj, key) => obj[key] || (() => {})});
  const env = {
    document: {
      getElementById: () => ({getContext: () => canvas}),
      querySelectorAll: () => elements, fonts: {ready: Promise.resolve()},
      addEventListener: (key, fn) => { listeners[key] = fn; },
    },
    innerHeight: 840, innerWidth: 1500, EventSource, AbortController,
    matchMedia: () => ({matches: false}), getComputedStyle: () => ({getPropertyValue: () => '#fff'}),
    setTimeout() {}, clearTimeout() {}, addEventListener() {},
    requestAnimationFrame: fn => { frame = fn; },
    fetch: async url => {
      const node = url.split('/')[3];
      const id = Number(node.at(-1));
      return {ok: id !== 2, json: async () => ({node, queries: 10*id, blocked: id, percent: 10, blocking: true})};
    },
  };
  env.window = env;
  vm.createContext(env);
  for (const file of ['game-bitmaps.js', 'fleet.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../static/js', file), 'utf8'), env);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sources.size, 3);
  assert.deepEqual(elements.map(el => el.querySelectorAll()[0].textContent), ['10', '—', '30']);
  elements.forEach((el, i) => {
    const node = el.dataset.node;
    const source = sources.get('/api/pihole/' + node + '/events');
    source.onopen();
    source.onmessage({data: JSON.stringify([
      {node: 'wrong', status: 'blocked', domain: 'other.example'},
      {node, status: i ? 'allowed' : 'blocked', domain: node + '.example'},
    ])});
  });
  frame(100);
  assert.deepEqual(texts, ['rpi1.example', 'rpi2.example', 'rpi3.example']);
  assert.deepEqual(sprites.map(r => r[2]), [500, 500, 500]);
  assert.deepEqual(elements.map(el => el.dataset.state), ['live', 'offline', 'live']);
  frame(2220);
  frame(2400);
  frame(4000);
  env.document.hidden = true;
  listeners.visibilitychange();
  assert.ok([...sources.values()].every(s => s.closed));
});
