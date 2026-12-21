import { execFileSync } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

function lanEndpoint(address) {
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
  // adb connect can exit successfully even when the connection failed.
  const online = run('devices').split('\n').some(line => line.trim() === address + '\tdevice');
  if (!online) run('connect', address);
  if (run('-s', address, 'get-state') !== 'device') return 'retry';
  const actual = run('-s', address, 'shell', 'getprop', 'ro.serialno');
  if (!actual) return 'retry';
  if (actual === serial) return 'connected';
  if (!online) run('disconnect', address);
  return 'mismatch';
}

async function reconnect() {
  const deadline = Date.now() + 120_000;
  let pending;
  let reason = 'waiting for application';
  while (Date.now() < deadline) {
    try {
      if (!pending) {
        const response = await fetch('http://127.0.0.1:8000/api/config', { signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        if (!response.ok) throw new Error('API unavailable');
        pending = new Set(savedDevices('/data/wsscrcpy.db'));
        console.log('[reconnect] saved LAN devices:', pending.size);
      }
      for (const device of pending) {
        if (Date.now() >= deadline) break;
        try {
          const status = restore(device);
          if (status === 'retry') { reason = 'device offline'; continue; }
          pending.delete(device);
          console.log('[reconnect]', status);
        } catch (error) {
          reason = error.code || 'ADB unavailable';
        }
      }
      if (!pending.size) return;
    } catch (error) {
      reason = error.code || error.name;
    }
    await sleep(5000);
  }
  console.warn('[reconnect] startup timeout', pending?.size ?? 'unknown', reason);
}

if (import.meta.main) await reconnect();
