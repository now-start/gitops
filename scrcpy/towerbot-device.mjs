import childProcess from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import timers from 'node:timers/promises';

const ADB = '/data/dependencies/adb/adb';
const PACKAGE = 'com.nowstart.towerbot';
const RECEIVER = PACKAGE + '/com.arisa.towerbot.android.UpdateReceiver';
const TTL = 6 * 60 * 60;
const VERSION = /^(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9})){2}$/;
const SHA = /^[a-f0-9]{64}$/;

function requireThat(ok, code) {
  if (!ok) throw new Error(code);
}

export function privateDevice(udid) {
  if (typeof udid !== 'string') return false;
  const [ip, port, extra] = udid.split(':');
  if (!isIPv4(ip) || extra !== undefined || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function remaining(deadline) {
  const left = Math.floor(deadline - performance.now());
  requireThat(left > 0, 'TIMEOUT');
  return left;
}

function adb(args, deadline, limit = 15000, failure = 'ADB_FAILED') {
  const timeout = Math.min(remaining(deadline), limit);
  return new Promise((resolve, reject) => {
    try {
      childProcess.execFile(ADB, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
        (err, out) => {
          if (err) reject(new Error(err.killed ? 'TIMEOUT' : failure));
          else resolve(out.trim());
        });
    } catch { reject(new Error(failure)); }
  });
}

async function check(udid, expected, deadline) {
  requireThat(privateDevice(udid), 'INVALID_DEVICE');
  const list = await adb(['devices', '-l'], deadline);
  const rows = list.split('\n').map(line => line.trim().split(/\s+/)).filter(fields => fields[0] === udid);
  requireThat(rows.length === 1 && rows[0][1] === 'device', 'DEVICE_CHANGED');
  const ids = rows[0].filter(field => /^transport_id:[1-9]\d{0,18}$/.test(field));
  requireThat(ids.length === 1, 'DEVICE_CHANGED');
  const transport = ids[0].split(':')[1];
  requireThat(!expected || expected.transport === transport, 'DEVICE_CHANGED');
  const shell = (...args) => adb(['-t', transport, 'shell', ...args], deadline);
  const serial = await shell('getprop', 'ro.serialno');
  requireThat(/^[A-Za-z0-9._-]{1,128}$/.test(serial) && serial.toLowerCase() !== 'unknown'
    && (!expected || serial === expected.serial), 'DEVICE_CHANGED');
  requireThat(await shell('getprop', 'ro.product.model') === 'SM-X236N'
    && await shell('am', 'get-current-user') === '0', 'UNSUPPORTED_DEVICE');
  return { udid, serial, transport };
}

async function inspect(udid, expected, deadline) {
  const identity = await check(udid, expected, deadline);
  const shell = ['-t', identity.transport, 'shell'];
  const raw = await adb([...shell, 'pm', 'path', '--user', '0', PACKAGE], deadline);
  // Only a single APK, and only shell-safe characters in the device-supplied path.
  const path = /^package:(\/data\/app\/[A-Za-z0-9./_+=~-]+\/base\.apk)$/.exec(raw)?.[1];
  requireThat(path && !path.split('/').includes('..'), 'APP_NOT_FOUND');
  const dump = await adb([...shell, 'dumpsys', 'package', PACKAGE], deadline);
  const versions = [...dump.matchAll(/^\s*versionName=(\S+)/gm)];
  const codes = [...dump.matchAll(/^\s*versionCode=([1-9]\d{0,9})(?=\s|$)/gm)];
  requireThat(versions.length === 1 && VERSION.test(versions[0][1]) && codes.length === 1, 'UNSUPPORTED_VERSION');
  const sum = await adb([...shell, 'sha256sum', path], deadline, 60000);
  const [sha256, file, extra] = sum.split(/\s+/);
  requireThat(SHA.test(sha256) && file === path && extra === undefined, 'VERIFY_FAILED');
  return { ...identity, version: versions[0][1], code: Number(codes[0][1]), sha256 };
}

export function inspectDevice(udid) {
  return inspect(udid, null, performance.now() + 90000);
}

function newer(version, old) {
  const before = old.split('.').map(Number);
  const after = version.split('.').map(Number);
  const i = before.findIndex((value, index) => value !== after[index]);
  return i !== -1 && after[i] > before[i];
}

function sameApp(actual, expected) {
  return actual.version === expected.version && actual.code === expected.code && actual.sha256 === expected.sha256;
}

function parse(text) {
  const lines = text.split(/\r?\n/).filter(line => line.startsWith('Broadcast completed:'));
  const match = /^Broadcast completed: result=-1\s*,\s*data="TB1 state=([A-Z_]+) code=([1-9]\d{0,9}) rows=(\d{1,4}) last=(\d{1,19})"$/.exec(lines[0]);
  requireThat(lines.length === 1 && match && Number(match[3]) <= 3000, 'INVALID_RESPONSE');
  // Keep the history marker lossless, even for a 64-bit Kotlin Long.
  return { state: match[1], code: Number(match[2]), rows: Number(match[3]), last: match[4] };
}

function expect(reply, code, ...states) {
  requireThat(reply.code === code, 'APP_CHANGED');
  requireThat(states.includes(reply.state), 'APP_BLOCKED');
}

function sameHistory(a, b) {
  requireThat(a.rows === b.rows && a.last === b.last, 'HISTORY_CHANGED');
}

// Never hand adb a shared cache path that can be replaced during a battle.
async function snapshot(release) {
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), 'towerbot-'));
    const path = join(dir, 'update.apk');
    const source = await open(release.apk, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await source.stat();
      requireThat(stat.isFile() && stat.size > 0 && stat.size <= 256 * 1024 * 1024, 'INVALID_RELEASE');
      const copy = await open(path, 'wx', 0o600);
      const hash = createHash('sha256');
      try {
        const buffer = Buffer.allocUnsafe(256 * 1024);
        let size = 0;
        while (size < stat.size) {
          const { bytesRead } = await source.read(buffer);
          size += bytesRead;
          requireThat(bytesRead && size <= stat.size, 'INVALID_RELEASE');
          const chunk = buffer.subarray(0, bytesRead);
          hash.update(chunk);
          await copy.writeFile(chunk);
        }
      } finally { await copy.close(); }
      requireThat(hash.digest('hex') === release.sha256, 'INVALID_RELEASE');
    } finally { await source.close(); }
    return { dir, path };
  } catch {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw new Error('INVALID_RELEASE');
  }
}

export async function installUpdate(device, release, progress = () => {}, signal) {
  const old = { ...device };
  const next = { ...release };
  requireThat(privateDevice(old.udid) && Number.isInteger(old.code) && old.code >= 71 &&
    typeof old.version === 'string' && VERSION.test(old.version) && !newer('1.6.32', old.version), 'UNSUPPORTED_VERSION');
  requireThat(typeof next.version === 'string' && VERSION.test(next.version) && newer(next.version, old.version)
    && Number.isInteger(next.code) && next.code > old.code && next.code <= 2100000000
    && typeof next.sha256 === 'string' && SHA.test(next.sha256)
    && typeof next.apk === 'string' && isAbsolute(next.apk), 'INVALID_RELEASE');

  const ticket = randomBytes(16).toString('hex');
  let deadline = performance.now() + 90000;
  let pending = false;
  let committed = false;
  let staged;
  const abort = () => requireThat(committed || !signal?.aborted, 'CANCELLED');
  const report = phase => {
    try { progress(phase); } catch { /* UI failure cannot strand an installation. */ }
  };
  async function send(op) {
    await check(old.udid, old, deadline);
    if (op !== 'cancel') abort();
    // Close the UI cancel window synchronously with dispatching commit.
    if (op === 'commit') report('installing');
    return parse(await adb(['-t', old.transport, 'shell', 'am', 'broadcast', '--user', '0',
      '-n', RECEIVER, '-a', PACKAGE + '.UPDATE', '--es', 'op', op, '--es', 'ticket', ticket,
      '--ei', 'target', String(next.code), '--ei', 'ttl', String(TTL)], deadline));
  }
  async function status(code) {
    const until = Math.min(deadline, performance.now() + 30000);
    while (true) {
      const reply = await send('status');
      if (reply.state !== 'LOADING') return reply;
      expect(reply, code, 'LOADING');
      await timers.setTimeout(Math.min(1000, remaining(until)));
      remaining(until);
    }
  }
  try {
    abort();
    requireThat(sameApp(await inspect(old.udid, old, deadline), old), 'APP_CHANGED');
    const initial = await status(old.code);
    expect(initial, old.code, 'IDLE', 'RUNNING');
    const live = initial.state === 'RUNNING';
    deadline = performance.now() + TTL * 1000;
    pending = true;
    let ready = await send('prepare');
    if (live && ready.state === 'WAITING') report('waiting');
    while (live && ready.state === 'WAITING') {
      expect(ready, old.code, 'WAITING');
      abort();
      // The app holds the result until commit. Avoid continuous Wi-Fi traffic
      // during long runs, but send an explicit cancellation without delay.
      try {
        await timers.setTimeout(Math.min(15_000, remaining(deadline)), undefined, { signal });
      } catch (error) {
        abort();
        throw error;
      }
      abort();
      ready = await send('status');
    }
    expect(ready, old.code, live ? 'READY' : 'STOPPED');
    abort();
    requireThat(sameApp(await inspect(old.udid, old, deadline), old), 'APP_CHANGED');
    staged = await snapshot(next);
    abort();
    const confirmed = await send('commit');
    expect(confirmed, old.code, ready.state);
    sameHistory(ready, confirmed);
    committed = true;
    deadline = performance.now() + 270000;
    await check(old.udid, old, performance.now() + 15000);
    const result = await adb(['-t', old.transport, 'install', '-r', '--no-incremental',
      '--user', '0', '--pkg', PACKAGE, staged.path], deadline, 180000, 'INSTALL_FAILED');
    requireThat(result.split(/\r?\n/).at(-1) === 'Success', 'INSTALL_FAILED');
    report('verifying');
    requireThat(sameApp(await inspect(old.udid, old, deadline), next), 'VERIFY_FAILED');
    const after = await status(next.code);
    expect(after, next.code, live ? 'RESTORABLE' : 'IDLE');
    sameHistory(ready, after);
    if (live) {
      report('resuming');
      const resumed = await send('resume');
      requireThat(resumed.code === next.code && resumed.state === 'RUNNING', 'RESUME_FAILED');
    }
    pending = false;
    return { version: next.version, rows: after.rows, resumed: live };
  } finally {
    if (pending) {
      deadline = performance.now() + 15000;
      await send('cancel').catch(() => {});
    }
    if (staged) await rm(staged.dir, { recursive: true, force: true }).catch(() => {});
  }
}
