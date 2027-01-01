import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import timers from 'node:timers/promises';
import { inspectDevice, installUpdate } from './towerbot-device.mjs';

const udid = '192.168.12.42:35671';
const pkg = 'com.nowstart.towerbot';
const bytes = Buffer.alloc(300001, 7);
const digest = createHash('sha256').update(bytes).digest('hex');
const previous = { udid, serial: 'TABLET1', transport: '21', version: '1.6.32', code: 71, sha256: 'a'.repeat(64) };

function fixture(t, states = []) {
  const dir = mkdtempSync(join(tmpdir(), 'test-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const apk = join(dir, 'TowerBot-1.6.33.apk');
  writeFileSync(apk, bytes);
  const release = { version: '1.6.33', code: 72, sha256: digest, apk };
  const sim = {
    ...previous, model: 'SM-X236N', user: '0', path: '/data/app/~~One==/com.nowstart.towerbot-a+b==/base.apk',
    release, states, ops: [], phases: [], commands: [], controller: new AbortController(),
    update: () => installUpdate(previous, release, phase => {
      sim.phases.push(phase);
      sim.onPhase?.(phase);
    }, sim.controller.signal),
  };
  t.mock.method(timers, 'setTimeout', async (...args) => sim.onDelay?.(...args));
  // Record failures independently of the sanitization applied to adb errors.
  const faults = [];
  t.after(() => assert.deepEqual(faults, []));
  t.mock.method(childProcess, 'execFile', (file, argv, options, done) => {
    try {
      assert.equal(file, '/data/dependencies/adb/adb');
      assert.ok(!options.shell && options.timeout > 0 && options.timeout <= 180000);
      sim.commands.push(argv);
      if (argv[0] === 'devices') {
        assert.deepEqual(argv, ['devices', '-l']);
        return done(null, 'List of devices attached\n127.0.0.1:5500 device transport_id:4\n' +
          sim.udid + ' device model:SM_X236N transport_id:' + sim.transport + '\n');
      }
      assert.deepEqual(argv.slice(0, 2), ['-t', previous.transport]);
      if (argv[2] === 'install') {
        assert.deepEqual(argv.slice(2, -1), ['install', '-r', '--no-incremental', '--user', '0', '--pkg', pkg]);
        sim.ops.push('install');
        sim.staged = argv.at(-1);
        assert.notEqual(sim.staged, apk);
        assert.deepEqual(readFileSync(sim.staged), bytes);
        if (sim.installFail) return done(new Error('private adb details'));
        Object.assign(sim, { version: release.version, code: release.code, sha256: sim.installedHash ?? digest });
        return done(null, 'Performing Streamed Install\nSuccess\n');
      }
      assert.equal(argv[2], 'shell');
      const args = argv.slice(3);
      switch (args.join(' ')) {
        case 'getprop ro.serialno': return done(null, sim.serial);
        case 'getprop ro.product.model': return done(null, sim.model);
        case 'am get-current-user': return done(null, sim.user);
        case 'pm path --user 0 ' + pkg: return done(null, 'package:' + sim.path);
        case 'dumpsys package ' + pkg: return done(null,
          '    versionCode=' + sim.code + ' minSdk=30\n    versionName=' + sim.version);
        case 'sha256sum ' + sim.path: return done(null, sim.sha256 + '  ' + sim.path);
      }
      const op = args[args.indexOf('op') + 1];
      sim.ticket ??= args[args.indexOf('ticket') + 1];
      assert.match(sim.ticket, /^[a-f0-9]{32}$/);
      assert.deepEqual(args, ['am', 'broadcast', '--user', '0', '-n', pkg + '/com.arisa.towerbot.android.UpdateReceiver',
        '-a', pkg + '.UPDATE', '--es', 'op', op, '--es', 'ticket', sim.ticket,
        '--ei', 'target', '72', '--ei', 'ttl', '21600']);
      sim.ops.push(op);
      const reply = op === 'cancel' ? (sim.cancelReply ?? 'IDLE') : sim.states.shift();
      assert.ok(reply);
      sim.onOp?.(op);
      if (reply instanceof Error) return done(reply);
      if (reply.raw) return done(null, reply.raw);
      const { state = reply, code = sim.code, rows = 42, last = '9007199254740992' } = reply;
      return done(null, 'Broadcast completed: result=-1, data="TB1 state=' + state + ' code=' + code +
        ' rows=' + rows + ' last=' + last + '"');
    } catch (err) {
      faults.push(err);
      done(err);
    }
  });
  return sim;
}

test('reject relay, public, malformed and shell-shaped endpoints before running adb', async t => {
  const sim = fixture(t);
  for (const id of ['127.0.0.1:5555', '172.32.0.1:123', '10.0.0.1:0', '192.168.1.1:65536', udid + ';id', 'usb']) {
    await assert.rejects(inspectDevice(id), { message: 'INVALID_DEVICE' });
  }
  assert.equal(sim.commands.length, 0);
  assert.deepEqual(await inspectDevice(udid), previous);
  sim.model = 'SM-G920S';
  await assert.rejects(inspectDevice(udid), { message: 'UNSUPPORTED_DEVICE' });
  sim.model = 'SM-X236N';
  sim.user = '10';
  await assert.rejects(inspectDevice(udid), { message: 'UNSUPPORTED_DEVICE' });
  sim.user = '0';
  sim.path += ';id';
  await assert.rejects(inspectDevice(udid), { message: 'APP_NOT_FOUND' });
  assert.equal(sim.commands.at(-1).at(-1), pkg);
});

test('legacy builds can be inspected but invalid installed versions and checksums are rejected', async t => {
  const sim = fixture(t);
  sim.version = '1.6.31';
  assert.equal((await inspectDevice(udid)).version, sim.version);
  sim.version = '1.06.32';
  await assert.rejects(inspectDevice(udid), { message: 'UNSUPPORTED_VERSION' });
  sim.version = previous.version;
  sim.sha256 = previous.sha256.toUpperCase();
  await assert.rejects(inspectDevice(udid), { message: 'VERIFY_FAILED' });
});

test('no fallback on legacy clients or downgrade', async t => {
  const sim = fixture(t);
  await assert.rejects(installUpdate({ ...previous, code: 70 }, sim.release), { message: 'UNSUPPORTED_VERSION' });
  for (const change of [{ code: 71 }, { code: 2_100_000_001 }, { version: '1.6.31' },
    { version: '1.6.32' }, { version: '1.6.34-beta' }, { sha256: 'A'.repeat(64) }, { apk: '-x' }]) {
    await assert.rejects(installUpdate(previous, { ...sim.release, ...change }), { message: 'INVALID_RELEASE' });
  }
  assert.equal(sim.commands.length, 0);
});

test('idle status and cold start preserve stopped state', async t => {
  const sim = fixture(t, ['LOADING', 'IDLE', 'STOPPED', 'STOPPED', 'LOADING', 'IDLE']);
  assert.deepEqual(await sim.update(), { version: '1.6.33', rows: 42, resumed: false });
  assert.deepEqual(sim.phases, ['installing', 'verifying']);
  assert.deepEqual(sim.ops, ['status', 'status', 'prepare', 'commit', 'install', 'status', 'status']);
  assert.equal(existsSync(sim.staged), false);
});

test('wait for battle, preserve latest ledger, install pinned copy and ignore late cancellation', async t => {
  const sim = fixture(t, ['RUNNING', 'WAITING', 'READY', 'READY', 'RESTORABLE', 'RUNNING']);
  sim.onOp = op => {
    if (op === 'commit') {
      sim.controller.abort();
      writeFileSync(sim.release.apk, 'changed cache');
    }
  };
  assert.deepEqual(await sim.update(), { version: '1.6.33', rows: 42, resumed: true });
  assert.deepEqual(sim.phases, ['waiting', 'installing', 'verifying', 'resuming']);
  assert.deepEqual(sim.ops, ['status', 'prepare', 'status', 'commit', 'install', 'status', 'resume']);
  assert.equal(existsSync(sim.staged), false);
});

for (const [name, reply, confirmed] of [
  ['stopped', 'IDLE', true],
  ['still running', 'RUNNING', true],
  ['offline', new Error('private adb details'), false],
  ['missing response', { raw: 'Broadcast completed: result=0' }, false],
  ['blocked', 'BLOCKED', false],
  ['loading', 'LOADING', false],
  ['unexpected version before commit', { state: 'IDLE', code: 72 }, false],
]) {
  test('cancel before commit: ' + name, async t => {
    const sim = fixture(t, ['RUNNING', 'WAITING']);
    sim.cancelReply = reply;
    sim.onPhase = phase => { if (phase === 'waiting') sim.controller.abort(); };
    await assert.rejects(sim.update(), error => {
      assert.equal(error.message, 'CANCELLED');
      assert.equal(!!error.cancelUnconfirmed, !confirmed);
      return true;
    });
    assert.deepEqual(sim.ops, ['status', 'prepare', 'cancel']);
  });
}

test('a long battle polls less often and a cancellation wakes the wait', async t => {
  const sim = fixture(t, ['RUNNING', 'WAITING']);
  sim.onDelay = (ms, _, options) => {
    assert.equal(ms, 15_000);
    assert.equal(options.signal, sim.controller.signal);
    sim.controller.abort();
    options.signal.throwIfAborted();
  };
  await assert.rejects(sim.update(), { message: 'CANCELLED' });
  assert.deepEqual(sim.ops, ['status', 'prepare', 'cancel']);
});

for (const field of ['serial', 'transport']) {
  test('changed ' + field + ' cannot receive even a cancellation', async t => {
    const sim = fixture(t, ['RUNNING', 'WAITING']);
    sim.onOp = op => { if (op === 'prepare') sim[field] = '88'; };
    await assert.rejects(sim.update(), { message: 'DEVICE_CHANGED', cancelUnconfirmed: true });
    assert.deepEqual(sim.ops, ['status', 'prepare']);
  });
}

for (const [name, states, code] of [
  ['manual stop', ['RUNNING', 'WAITING', 'BLOCKED'], 'APP_BLOCKED'],
  ['changed commit', ['IDLE', 'STOPPED', { state: 'STOPPED', rows: 41 }], 'HISTORY_CHANGED'],
  ['changed ledger', ['RUNNING', 'READY', 'READY', { state: 'RESTORABLE', last: '9007199254740993' }], 'HISTORY_CHANGED'],
  ['rejected resume', ['RUNNING', 'READY', 'READY', 'RESTORABLE', 'BLOCKED'], 'RESUME_FAILED'],
  ['unconfirmed response', ['IDLE', { raw: 'Broadcast completed: result=0' }], 'INVALID_RESPONSE'],
]) {
  test(name + ' fails closed', async t => {
    const sim = fixture(t, states);
    await assert.rejects(sim.update(), { message: code });
    assert.equal(sim.ops.at(-1), 'cancel');
    assert.equal(sim.ops.filter(op => op === 'install').length, ['changed ledger', 'rejected resume'].includes(name) ? 1 : 0);
    assert.equal(sim.ops.includes('resume'), name === 'rejected resume');
  });
}

test('unconfirmed cleanup preserves the original result and never reinstalls or resumes', async t => {
  const sim = fixture(t, ['RUNNING', 'READY', 'READY', { state: 'RESTORABLE', rows: 41 }]);
  sim.cancelReply = 'BLOCKED';
  await assert.rejects(sim.update(), { message: 'HISTORY_CHANGED', cancelUnconfirmed: true });
  assert.deepEqual(sim.ops, ['status', 'prepare', 'commit', 'install', 'status', 'cancel']);
  assert.equal(existsSync(sim.staged), false);
});

test('changed cache and symlinks cannot reach commit', async t => {
  const sim = fixture(t, ['IDLE', 'STOPPED']);
  writeFileSync(sim.release.apk, 'changed');
  await assert.rejects(sim.update(), { message: 'INVALID_RELEASE' });
  assert.deepEqual(sim.ops, ['status', 'prepare', 'cancel']);
  sim.ticket = null;
  sim.states.push('IDLE', 'STOPPED');
  const link = sim.release.apk + '.link';
  symlinkSync(sim.release.apk, link);
  sim.release.apk = link;
  await assert.rejects(sim.update(), { message: 'INVALID_RELEASE' });
  assert.equal(sim.ops.includes('commit'), false);
});

for (const [field, reason] of [['installFail', 'INSTALL_FAILED'], ['installedHash', 'VERIFY_FAILED']]) {
  test('no retry or resume on ' + field, async t => {
    const sim = fixture(t, ['RUNNING', 'READY', 'READY']);
    sim[field] = true;
    if (field === 'installedHash') sim[field] = 'b'.repeat(64);
    await assert.rejects(sim.update(), { message: reason });
    assert.deepEqual(sim.ops, ['status', 'prepare', 'commit', 'install', 'cancel']);
    assert.equal(existsSync(sim.staged), false);
  });
}
