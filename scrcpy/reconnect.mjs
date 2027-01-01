import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

export function lanEndpoint(address) {
  if (typeof address !== 'string') return false;
  const [ip, port, extra] = address.split(':');
  if (!isIPv4(ip) || extra !== undefined || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function savedDevices(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('SELECT serial, address FROM devices WHERE address IS NOT NULL AND last_seen_at IS NOT NULL')
      .all().filter(({ serial, address }) => serial && lanEndpoint(address));
  } finally {
    db.close();
  }
}

function adb(...args) {
  return execFileSync('/data/dependencies/adb/adb', args, {
    encoding: 'utf8', timeout: 6000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function restore({ address, serial }, run = adb) {
  const online = run('devices').split('\n').some(line => line.trim() === address + '\tdevice');
  try {
    if (!online) run('connect', address);
    if (run('-s', address, 'get-state') !== 'device') throw Error('offline');
    const actual = run('-s', address, 'shell', 'getprop', 'ro.serialno');
    if (actual === serial) return 'connected';
    if (!online) run('disconnect', address);
    return actual ? 'mismatch' : 'retry';
  } catch {
    if (!online) {
      try { run('disconnect', address); } catch { /* already gone */ }
    }
    return 'retry';
  }
}

function advertisements() {
  const path = '/discovery/lan.json';
  try {
    if (Date.now() - statSync(path).mtimeMs > 30000) return [];
    const data = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

export function monitor(run = adb, log = console.log) {
  const known = new Map();
  return (devices, entries) => {
    const live = new Set(run('devices').split('\n')
      .filter(line => line.endsWith('\tdevice')).map(line => line.split('\t')[0]));
    for (const serial of known.keys()) {
      if (!devices.some(d => d.serial === serial)) known.delete(serial);
    }
    for (const { serial, address } of devices) {
      const previous = known.get(serial);
      if (previous && live.has(previous)) continue;
      const discovered = entries.filter(e => typeof e?.address === 'string' && lanEndpoint(e.address)
        && e.address.split(':')[0] === address.split(':')[0]
        && typeof e.instance === 'string' && e.instance.startsWith('adb-' + serial + '-')
        && /^\w+$/.test(e.instance.slice(serial.length + 5))).map(e => e.address);
      const targets = new Set([...discovered, previous, address].filter(Boolean));
      let connected;
      for (const target of targets) {
        if (restore({ serial, address: target }, run) === 'connected') {
          connected = target;
          break;
        }
      }
      if (!known.has(serial) || previous !== connected || (previous && !live.has(previous))) {
        log('[reconnect]', connected ? 'connected' : 'offline, retrying');
      }
      known.set(serial, connected);
    }
  };
}

if (import.meta.main) {
  const tick = monitor();
  let errorCode;
  while (true) {
    try {
      const response = await fetch('http://127.0.0.1:8000/api/config', { signal: AbortSignal.timeout(3000) });
      await response.body?.cancel();
      if (!response.ok) throw Error('API unavailable');
      tick(savedDevices('/data/wsscrcpy.db'), advertisements());
      errorCode = undefined;
    } catch (error) {
      const code = error.code || error.name;
      if (code !== errorCode) console.warn('[reconnect]', code);
      errorCode = code;
    }
    await sleep(10000);
  }
}
