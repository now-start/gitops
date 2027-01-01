import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { authorize, handler } from './towerbot.mjs';
import { updates } from './towerbot-jobs.mjs';

const device = '192.168.4.12:40000';
const other = '192.168.4.13:40000';
const origin = 'https://scrcpy.nowstart.org';
const installed = { udid: device, serial: 'fixture', transport: '7', version: '1.6.32', code: 71, sha256: 'a'.repeat(64) };
const published = { version: '1.6.33', code: 72, sha256: 'b'.repeat(64), size: 900 };
const admin = { account: 'owner1', session: 'login-1' };
const renewed = { ...admin, session: 'login-2' };
const guest = { account: 'owner2', session: 'login-3' };
const external = { status: 200, body: JSON.stringify({ user: 'member', groups: ['administrators'] }) };
const cookie = '__Host-traefik_sso=test; ws_scrcpy_token=fixture; unrelated=other';
const local = { authEnabled: false, user: { username: 'user', role: 'admin' } };

test('checks SSO and scrcpy instance, partitioning cookies for each service', async () => {
  const calls = [];
  const read = async (...args) => {
    calls.push(args);
    return args[1] === 80 ? external : { status: 200, body: JSON.stringify(local) };
  };
  const owner = await authorize(cookie, read);
  assert.match(owner.account, /^[a-f0-9]{64}$/);
  assert.deepEqual(calls, [
    ['edge_traefik', 80, '/oauth2/userinfo', '__Host-traefik_sso=test'],
    ['127.0.0.1', 8000, '/api/auth/me', 'ws_scrcpy_token=fixture'],
  ]);
  const login = await authorize(cookie.replace('test', 'next'), read);
  assert.equal(login.account, owner.account);
  assert.notEqual(login.session, owner.session);
  assert.doesNotMatch(JSON.stringify(login), /member|fixture|next/);
});

test('never assumes admin on missing credentials, redirects, failed services or local user role', async () => {
  for (const value of ['', 'ws_scrcpy_token=x', '__Host-traefik_sso=y']) {
    await assert.rejects(authorize(value, () => assert.fail()), { status: 403 });
  }
  for (const response of [{ status: 302 }, { status: 401 }, { status: 200 }]) {
    await assert.rejects(authorize(cookie, async () => response), { status: 403 });
  }
  for (const body of ['{}', 'html', '{"authEnabled":false,"user":{"role":"user","username":"a"}}',
    JSON.stringify({ ...local, authEnabled: true })]) {
    await assert.rejects(authorize(cookie, async (_, port) => port === 80 ?
      external : { status: 200, body }), { status: 403 });
  }
  const read = async (_, port) => port === 80 ? external :
    { status: 200, body: JSON.stringify({ ...local, authEnabled: true }) };
  assert.ok(await authorize(cookie + '; wsscrcpy_sid=session', read));
  await assert.rejects(authorize(cookie, () => { throw Error('network'); }), { status: 403 });
});

test('recovery requires both verified identities and the configured admin group', async () => {
  function read(sso, app = local) {
    return async (_, port) => ({ status: 200, body: JSON.stringify(port === 80 ? sso : app) });
  }
  for (const identity of [null, {}, { user: 'member' }, { groups: ['administrators'] },
    { user: 'member', groups: 'administrators' }, { user: 'member', groups: ['users'] }]) {
    await assert.rejects(authorize(cookie, read(identity)), { status: 403 });
  }
  const alice = { user: 'alice', groups: ['administrators'] };
  const original = await authorize(cookie, read(alice));
  const alternate = await authorize(cookie, read({ ...alice, user: 'bob' }));
  const otherLocal = await authorize(cookie, read(alice, { ...local, user: { username: 'alt', role: 'admin' } }));
  assert.notEqual(original.account, alternate.account);
  assert.notEqual(original.account, otherLocal.account);
});

function fixture(options = {}) {
  const events = [];
  let old = installed, release = published, time = 0;
  const execute = updates({
    now: () => time,
    inspect: async () => { events.push('inspect'); return old; },
    latest: async () => { events.push('latest'); return release; },
    prepare: async meta => { events.push('prepare'); return { ...meta, apk: '/tmp/test.apk' }; },
    install: async () => { events.push('install'); return { rows: 56, resumed: true }; },
    ...options,
  });
  return {
    events,
    old(value) { old = { ...old, ...value }; },
    latest(value) { release = { ...release, ...value }; },
    advance(ms) { time += ms; },
    execute,
    check: () => execute('check', admin, { device }),
    apply: token => execute('apply', admin, { device, token }),
    status: jobId => execute('status', admin, { device, jobId }),
  };
}

test('current and legacy checks never stage APKs and do not leak hardware identifiers', async () => {
  const f = fixture();
  f.old(published);
  assert.deepEqual(await f.check(), { state: 'current', version: '1.6.33', latest: '1.6.33' });
  f.old({ sha256: installed.sha256 });
  await assert.rejects(f.check(), /VERIFY_FAILED/);
  f.old({ version: '1.6.6', code: 45 });
  assert.equal((await f.check()).state, 'legacy');
  f.old({ version: '1.6.32', code: 73 });
  await assert.rejects(f.check(), /INVALID_RELEASE/);
  assert.deepEqual(new Set(f.events), new Set(['inspect', 'latest']));
});

test('offer is session-bound, device-bound, single-use and short-lived', async () => {
  const f = fixture();
  const { token } = await f.check();
  assert.match(token, /^[0-9a-f]{48}$/);
  await assert.rejects(f.execute('apply', guest, { device, token }), /EXPIRED/);
  await assert.rejects(f.execute('apply', renewed, { device, token }), /EXPIRED/);
  await assert.rejects(f.execute('apply', admin, { device: other, token }), /EXPIRED/);
  f.advance(120_000);
  await assert.rejects(f.apply(token), /EXPIRED/);
  const offer = await f.check();
  const { jobId } = await f.apply(offer.token);
  await assert.rejects(f.apply(offer.token), /EXPIRED/);
  await tick();
  assert.deepEqual(await f.status(jobId), {
    jobId, state: 'done', version: '1.6.32', latest: '1.6.33', rows: 56, resumed: true,
  });
  assert.equal(f.events.filter(e => e === 'install').length, 1);
  f.advance(600_000);
  await assert.rejects(f.status(jobId), /EXPIRED/);
});

test('device and release are checked again after confirmation and before downloading', async () => {
  for (const value of [{ serial: 'other' }, { transport: '8' }, { code: 72 }, { sha256: 'different' }, null]) {
    const f = fixture();
    const { token } = await f.check();
    if (value) f.old(value);
    else f.latest({ version: '1.6.34' });
    const { jobId } = await f.apply(token);
    await tick();
    assert.equal((await f.status(jobId)).state, 'error');
    assert.ok(!f.events.includes('prepare'));
  }
});

test('same-device contention is serialized, cancellable while waiting and only visible to its owner', async () => {
  let calls = 0;
  const f = fixture({
    install: async (old, release, progress, signal) => {
      calls++;
      progress('waiting');
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      throw Error('CANCELLED');
    },
  });
  const offers = [(await f.check()).token, (await f.check()).token];
  const { jobId } = await f.apply(offers[1]);
  await assert.rejects(f.apply(offers[0]), /EXPIRED/);
  await tick();
  assert.equal((await f.check()).jobId, jobId);
  assert.equal((await f.status(jobId)).state, 'waiting');
  await assert.rejects(f.execute('check', guest, { device }), /BUSY/);
  await assert.rejects(f.execute('cancel', guest, { device, jobId }), /EXPIRED/);
  await assert.rejects(f.execute('status', admin, { device: other, jobId }), /EXPIRED/);
  f.advance(138 * 60_000);
  assert.equal((await f.execute('check', renewed, { device })).jobId, jobId);
  assert.equal((await f.execute('status', renewed, { device, jobId })).state, 'waiting');
  await f.execute('cancel', renewed, { device, jobId });
  await tick();
  assert.equal((await f.status(jobId)).state, 'cancelled');
  assert.equal(calls, 1);
});

test('an unconfirmed app cancellation stays an error and retains any original failure', async () => {
  for (const reason of ['CANCELLED', 'DEVICE_CHANGED']) {
    const f = fixture({
      install: async (old, release, progress, signal) => {
        progress('waiting');
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        throw Object.assign(new Error(reason), { cancelUnconfirmed: true });
      },
    });
    const { jobId } = await f.apply((await f.check()).token);
    await tick();
    await f.execute('cancel', admin, { device, jobId });
    await tick();
    const result = await f.status(jobId);
    assert.equal(result.state, 'error');
    assert.match(result.message, /정지 예약이 남아 있을 수/);
    assert.equal(result.message.includes('태블릿 연결이 변경'), reason === 'DEVICE_CHANGED');
    assert.doesNotMatch(result.message, /CANCELLED|DEVICE_CHANGED/);
  }
});

test('an early cancel prevents installation, a late cancel cannot interrupt it', async () => {
  const early = fixture();
  const initial = await early.apply((await early.check()).token);
  await early.execute('cancel', admin, { device, jobId: initial.jobId });
  await tick();
  assert.equal(initial.state, 'cancelled');
  assert.ok(!early.events.includes('install'));
  let finish;
  const f = fixture({ install: async (old, release, progress, signal) => {
    progress('installing');
    await new Promise(resolve => { finish = resolve; });
    if (signal.aborted) throw Error('CANCELLED');
    return { rows: 12, resumed: false };
  } });
  const { jobId } = await f.apply((await f.check()).token);
  await tick();
  await f.execute('cancel', admin, { device, jobId });
  finish();
  await tick();
  assert.equal((await f.status(jobId)).state, 'done');
});

test('only accepts fixed fields, private Wi-Fi endpoints and listed actions', async () => {
  const f = fixture();
  for (const value of [null, { device, apk: 'xyz' }, { device, command: 'shell' }, { device: '10.0.0.1:0' },
    { device: '127.0.0.1:1234' }, { device: 'example.org:1' }, { device: '8.8.8.8:1' }]) {
    await assert.rejects(f.execute('check', admin, value), { status: 400 });
  }
  await assert.rejects(f.execute('shell', admin, { device }), { status: 404 });
  assert.deepEqual(f.events, []);
});

async function http({ path = '/_towerbot/check', method = 'POST', headers = {}, body = JSON.stringify({ device }),
  auth = () => admin, dispatch = () => ({ state: 'current' }) } = {}) {
  const req = Object.assign(Readable.from([Buffer.from(body)]), {
    method, url: path,
    headers: { host: 'scrcpy.nowstart.org', origin, 'content-type': 'application/json',
      'x-towerbot-action': '1', ...headers },
  });
  const result = {};
  await handler(auth, dispatch)(req, {
    writeHead(status, response) { result.status = status; result.headers = response; },
    end(data) { result.body = JSON.parse(data); },
  });
  return result;
}

test('HTTP gate denies cross-site writes and unknown paths, allows no arbitrary arguments or commands', async () => {
  const allowed = await http({ path: '/_towerbot/access', method: 'GET' });
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body, { admin: true });
  assert.equal(allowed.headers['Cache-Control'], 'no-store');
  assert.equal((await http()).status, 200);
  assert.equal((await http({ method: 'GET' })).status, 405);
  assert.equal((await http({ path: '/_towerbot/check?source=yes' })).status, 404);
  assert.equal((await http({ body: 'x'.repeat(513) })).status, 413);
  assert.equal((await http({ body: '1x' })).status, 400);
  assert.equal((await http({ auth: () => null })).status, 403);
  for (const headers of [{ origin: '' }, { origin: 'https://example.org' }, { host: 'example.org' },
    { 'sec-fetch-site': 'cross-site' }, { 'content-type': 'text/plain' }, { 'x-towerbot-action': undefined }]) {
    assert.equal((await http({ headers })).status, 403);
  }
  const denied = await http({ dispatch: () => { throw Error('internal device or path'); } });
  assert.equal(denied.status, 409);
  assert.ok(!JSON.stringify(denied).includes('internal'));
});

test('dashboard preserves upstream assets and adds a same-origin client after the tracker', async () => {
  const index = await readFile(new URL('towerbot-index.html', import.meta.url), 'utf8');
  assert.match(index, /href="bundle.css"/);
  assert.deepEqual([...index.matchAll(/<script defer src="([^"]+)"/g)].map(m => m[1]), ['bundle.js', '/towerbot-client.js']);
});
