import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('./towerbot-client.js', import.meta.url), 'utf8');
const device = '192.168.1.12:43210';
const versions = { version: '1.6.31', latest: '1.6.32' };
const available = { ...versions, state: 'available', token: 'confirm-only' };
const job = state => ({ ...versions, state, jobId: 'job-1' });

// Small DOM surface for the upstream DeviceTracker's active card. Keep the
// editable name deliberately misleading so it cannot substitute for Model.
class Element {
  style = {};
  children = [];
  textContent = '';
  attrs = new Map();
  set innerHTML(_) { throw new Error('HTML injection'); }
  setAttribute(key, value) { this.attrs.set(key, value); }
  hasAttribute(key) { return this.attrs.has(key); }
  focus() {}
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this);
    this.parentElement = null;
  }
  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }
  get isConnected() { return this.attached ?? this.parentElement?.isConnected ?? false; }
  closest() { return this.parentElement?.attached ? this.parentElement : null; }
}

function card(model = 'samsung SM-X236N', udid = device) {
  const row = new Element();
  row.dataset = { udid };
  row.link = { hash: '#!action=stream&udid=' + encodeURIComponent(udid) + '&player=webcodecs' };
  row.querySelector = selector => selector === '.services a.link-stream[href]' ? row.link : null;
  row.querySelectorAll = () => [
    { textContent: 'Device Name:', nextElementSibling: { textContent: 'SM-X236N' } },
    { textContent: 'Model:', nextElementSibling: { textContent: model } },
  ];
  return row;
}

async function setup(cards, replies = [], access = { admin: true }) {
  const calls = [], timers = new Set();
  let mutate, visibility;
  const document = {
    documentElement: new Element(), body: { classList: { contains: () => false } },
    createElement: () => new Element(),
    querySelector: () => null,
    querySelectorAll: () => cards,
    addEventListener: (name, fn) => { if (name === 'visibilitychange') visibility = fn; },
  };
  const env = {
    document, URLSearchParams, AbortSignal,
    MutationObserver: class { constructor(fn) { mutate = fn; } observe() {} },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    async fetch(url, options) {
      calls.push({ url, options });
      const response = url === '/_towerbot/access' ?
        (Array.isArray(access) ? access.shift() : access) : replies.shift();
      if (response instanceof Error) throw response;
      return response instanceof Response || response instanceof Promise ? response : Response.json(response);
    },
  };
  function render(...next) {
    for (const row of cards) row.attached = false;
    cards = next;
    for (const row of cards) row.attached = true;
    mutate([{ target: document.body }]);
  }
  runInNewContext(script, env);
  render(...cards);
  await setImmediate();
  return {
    calls, timers, render,
    hide(value) { document.hidden = value; visibility(); },
    tick() {
      assert.equal(timers.size, 1);
      const [fn] = timers;
      timers.delete(fn);
      return fn();
    },
    controls(index = 0) {
      const [status, buttons] = cards[index].children[0].children;
      const [primary, cancel] = buttons.children;
      return { primary, cancel, status };
    },
  };
}

test('only the model and a matching IPv4 stream transport can request admin access', async () => {
  const wrong = card();
  wrong.link.hash = '#!action=stream&udid=127.0.0.1%3A5555';
  const other = [card('samsung SM-G920S'), card('SM-X236N2'), card(undefined, 'USB-ID'),
    card(undefined, '192.0.2.300:1234'), card(undefined, '192.0.2.1:65536'), wrong];
  const app = await setup(other);
  assert.equal(app.calls.length, 0);
  const tablet = card();
  app.render(tablet, ...other);
  await setImmediate();
  app.render(tablet, ...other);
  assert.equal(app.calls.length, 1);
  assert.equal(tablet.children.length, 1);
  assert.equal(app.controls().primary.textContent, '타워봇 업데이트');
  for (const row of other) assert.equal(row.children.length, 0);
});

test('admin access fails closed on wrong status, HTML and non-boolean grants', async () => {
  for (const response of [{ admin: 'true' }, { admin: false },
    Response.json({ admin: true }, { status: 201 }), new Response('<html>login</html>')]) {
    const row = card();
    const app = await setup([row], [], response);
    assert.equal(row.children.length, 0);
    assert.equal(app.timers.size, 0);
  }
});

test('explicit confirmation, no duplicate requests and one job across replacement cards', async () => {
  const app = await setup([card()], [available, job('downloading'), job('waiting'),
    job('installing'), job('verifying'), job('resuming'), { ...job('done'), rows: 12, resumed: true }]);
  const { primary, cancel, status } = app.controls();
  await Promise.all([primary.onclick(), primary.onclick()]);
  assert.equal(app.calls.length, 2);
  assert.match(status.textContent, /1\.6\.31.*1\.6\.32.*판.*저장.*재개/);
  assert.equal(app.timers.size, 0);
  await primary.onclick({ detail: 2 });
  assert.equal(app.calls.length, 2);
  await primary.onclick();
  assert.equal(cancel.hidden, false);
  app.render(card('SM-X236N'));
  assert.equal(app.controls().primary, primary);
  await app.tick();
  app.hide(true);
  assert.equal(app.timers.size, 0);
  app.hide(false);
  app.render();
  assert.equal(app.timers.size, 0);
  app.render(card());
  for (let i = 0; i < 4; i++) {
    await app.tick();
    assert.equal(cancel.hidden, true);
  }
  assert.equal(app.timers.size, 0);
  assert.match(status.textContent, /12건.*재개/);
  assert.deepEqual(app.calls.map(c => c.url.split('/').pop()),
    ['access', 'check', 'apply', ...Array(5).fill('status')]);
  for (const { url, options } of app.calls.slice(1)) {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal(options.headers['X-TowerBot-Action'], '1');
    const extra = url.endsWith('apply') ? { token: available.token } :
      url.endsWith('status') ? { jobId: 'job-1' } : {};
    assert.deepEqual(JSON.parse(options.body), { device, ...extra });
  }
});

test('dismiss is local, cancellation of an existing job sends its exact id once', async () => {
  const app = await setup([card()], [available, job('waiting'), job('cancelled')]);
  const { primary, cancel, status } = app.controls();
  await primary.onclick();
  await cancel.onclick();
  assert.equal(app.calls.length, 2);
  await primary.onclick();
  await cancel.onclick();
  assert.equal(app.calls.at(-1).url, '/_towerbot/cancel');
  assert.deepEqual(JSON.parse(app.calls.at(-1).options.body), { device, jobId: 'job-1' });
  assert.match(status.textContent, /취소/);
  assert.equal(app.timers.size, 0);
});

test('expiry, HTML, legacy, current and server failure never auto-apply or keep polling', async () => {
  const app = await setup([card()], [available, Response.json({}, { status: 410 }),
    new Response('<html>login</html>'), { ...versions, state: 'legacy' }, { ...versions, state: 'current' },
    { ...job('error'), message: '<b>failure</b>' }]);
  const { primary, status } = app.controls();
  await primary.onclick();
  for (const expected of [/만료/, /로그인/, /지원하지/, /최신/, /<b>failure<\/b>/]) {
    await primary.onclick();
    assert.match(status.textContent, expected);
    assert.equal(app.timers.size, 0);
  }
  assert.equal(app.calls.filter(c => c.url.endsWith('apply')).length, 1);
});

test('a cancellation during a pending poll cannot cancel an installing job', async () => {
  const poll = Promise.withResolvers();
  const app = await setup([card()], [job('waiting'), poll.promise, Response.json({}, { status: 403 })]);
  const { primary, cancel, status } = app.controls();
  await primary.onclick();
  const pending = app.tick();
  await cancel.onclick();
  poll.resolve(Response.json(job('installing')));
  await pending;
  assert.equal(app.calls.at(-1).url, '/_towerbot/status');
  assert.equal(cancel.hidden, true);
  await app.tick();
  assert.match(status.textContent, /관리자 로그인/);
  assert.equal(primary.isConnected, false);
  assert.equal(app.timers.size, 0);
});

test('a single network failure during a version check can recover without applying', async () => {
  const app = await setup([card()], [new TypeError('network'), available]);
  const { primary, status } = app.controls();
  await primary.onclick();
  assert.deepEqual(app.calls.map(c => c.url.split('/').pop()), ['access', 'check', 'check']);
  assert.equal(primary.textContent, '업데이트 적용');
  assert.match(status.textContent, /1\.6\.31.*1\.6\.32/);
  assert.deepEqual(app.calls[1].options.body, app.calls[2].options.body);
  assert.notEqual(app.calls[1].options.signal, app.calls[2].options.signal);
  assert.equal(app.timers.size, 0);
});

test('a gateway error does not lose the job during a long wait', async () => {
  const app = await setup([card()], [job('waiting'), new Response(null, { status: 502 }),
    { ...job('done'), rows: 409, resumed: true }]);
  const { primary, status } = app.controls();
  await primary.onclick();
  await app.tick();
  assert.match(status.textContent, /409건.*재개/);
  assert.deepEqual(app.calls.map(c => c.url.split('/').pop()), ['access', 'check', 'status', 'status']);
  for (const c of app.calls.slice(-2)) {
    assert.deepEqual(JSON.parse(c.options.body), { device, jobId: 'job-1' });
  }
  assert.equal(app.timers.size, 0);
});

test('retry one access read and require a fresh explicit grant', async () => {
  for (const admin of [true, false]) {
    const row = card();
    const app = await setup([row], [], [new Response(null, { status: 503 }), { admin }]);
    assert.equal(app.calls.length, 2);
    assert.ok(app.calls.every(c => c.url === '/_towerbot/access' && c.options.redirect === 'manual'));
    assert.equal(row.children.length, Number(admin));
  }
  const row = card();
  const app = await setup([row], [], [new TypeError('network'), new TypeError('network'), { admin: true }]);
  app.render(row);
  assert.equal(app.calls.length, 2);
  assert.equal(row.children.length, 0);
  assert.equal(app.timers.size, 0);
});

test('lost apply and cancel responses never replay a write or reuse its confirmation', async () => {
  for (const action of ['apply', 'cancel']) {
    for (const failure of [new TypeError('network'), new Response(null, { status: 504 })]) {
      const app = await setup([card()], [action === 'apply' ? available : job('waiting'), failure, job('installing')]);
      const { primary, cancel } = app.controls();
      await primary.onclick();
      await (action === 'apply' ? primary : cancel).onclick();
      assert.equal(primary.textContent, '타워봇 업데이트');
      assert.equal(app.timers.size, 0);
      await primary.onclick();
      assert.deepEqual(app.calls.map(c => c.url.split('/').pop()), ['access', 'check', action, 'check']);
    }
  }
});

test('do not retry an expired session, redirect, denial, server message or backoff', async () => {
  for (const failure of [
    ...[401, 403, 404, 409, 410, 429, 500].map(status => Response.json({}, { status })),
    Response.redirect('https://login.example.org/'), new Response('{', { headers: { 'Content-Type': 'application/json' } }),
    Response.json({ message: 'try later' }, { status: 503 }),
    new Response(null, { status: 503, headers: { 'Retry-After': '60' } }),
  ]) {
    const app = await setup([card()], [failure, available]);
    await app.controls().primary.onclick();
    assert.equal(app.calls.length, 2);
    assert.equal(app.timers.size, 0);
  }
});

test('a retry cannot follow a replaced device or run after the page is hidden', async () => {
  for (const cause of ['changed', 'hidden', 'removed']) {
    const poll = Promise.withResolvers();
    const row = card();
    const app = await setup([row], [job('waiting'), poll.promise, job('downloading')]);
    await app.controls().primary.onclick();
    const pending = app.tick();
    if (cause === 'hidden') app.hide(true);
    if (cause === 'changed') row.dataset.udid = '192.168.1.12:43211';
    if (cause === 'removed') app.render();
    poll.reject(new TypeError('network'));
    await pending;
    assert.equal(app.calls.length, 3);
    assert.equal(app.timers.size, 0);
  }
});

test('one in-flight timeout retry keeps the controls locked and stops on a second failure', async () => {
  const poll = Promise.withResolvers();
  const app = await setup([card()], [new DOMException('timeout', 'TimeoutError'), poll.promise, available]);
  const { primary, status } = app.controls();
  const pending = primary.onclick();
  await setImmediate();
  assert.equal(app.calls.length, 3);
  assert.equal(primary.disabled, true);
  await primary.onclick();
  poll.reject(new TypeError('still offline'));
  await pending;
  assert.equal(app.calls.length, 3);
  assert.equal(app.timers.size, 0);
  assert.equal(primary.disabled, false);
  assert.match(status.textContent, /연결/);
});

test('an expired login on another card prevents retry or display of a late reply', async () => {
  for (const failed of [true, false]) {
    const poll = Promise.withResolvers();
    const app = await setup([card(), card('SM-X236N', '192.168.1.13:43211')],
      [poll.promise, Response.json({}, { status: 403 }), available]);
    const { primary, status } = app.controls();
    const other = app.controls(1);
    const pending = primary.onclick();
    await other.primary.onclick();
    if (failed) poll.reject(new TypeError('network'));
    else poll.resolve(Response.json(available));
    await pending;
    assert.equal(app.calls.length, 3);
    assert.match(status.textContent, /관리자 로그인/);
    assert.equal(primary.isConnected, false);
    assert.equal(app.timers.size, 0);
  }
});
