import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { monitor, restore, savedDevices } from './reconnect.mjs';
import { healthySnapshot, records } from './discovery.mjs';

test('discovery requires a fresh JSON array, even with no devices on the LAN', t => {
  const dir = mkdtempSync(join(tmpdir(), 'discovery-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'lan.json');
  assert.equal(healthySnapshot(path), false);
  for (const data of ['[', '{}', 'null']) {
    writeFileSync(path, data);
    assert.equal(healthySnapshot(path), false);
  }
  for (const data of ['[]', '[{"instance":"adb-tablet-abc","address":"192.168.1.2:42541"}]']) {
    writeFileSync(path, data);
    assert.equal(healthySnapshot(path), true);
  }
  const stale = new Date(Date.now() - 31000);
  utimesSync(path, stale, stale);
  assert.equal(healthySnapshot(path), false);
});

test('select only previously seen LAN endpoints with valid ports', t => {
  const dir = mkdtempSync(join(tmpdir(), 'scrcpy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'test.db');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE devices(serial TEXT, address TEXT, last_seen_at INTEGER)');
  const add = db.prepare('INSERT INTO devices VALUES (?, ?, ?)');
  add.run('tablet', '192.168.1.2:42541', 1);
  add.run('unseen', '10.0.0.1:5555', null);
  for (const addr of [null, 'usb', '127.0.0.1:1234', '203.0.113.1:5555', '10.0.0.1:65536', '10.0.0.2:55:6']) {
    add.run('other', addr, 1);
  }
  db.close();
  assert.deepEqual(savedDevices(path).map(x => x.serial), ['tablet']);
});

const tablet = { serial: 'tablet', address: '192.168.1.2:42541' };

test('follow compressed DNS names, accept only live ADB TLS connect SRV records', () => {
  const packet = Buffer.concat([
    Buffer.from('123484000001000100000000', 'hex'),
    Buffer.from('\x10_adb-tls-connect\x04_tcp\x05local\0\0\x0c\0\x01\x0eadb-tablet-abc', 'latin1'),
    Buffer.from('c00c002100010000000a000900000000a62d00c00c', 'hex'),
  ]);
  assert.deepEqual(records(packet, 0x1234), [{ instance: 'adb-tablet-abc', port: 42541 }]);
  assert.deepEqual(records(packet, 1), []);
  assert.deepEqual(records(packet.subarray(0, -1), 0x1234), []);
  packet[packet.length - 12] = 0;
  assert.deepEqual(records(packet, 0x1234), []);
});

test('retry through long outages, change ports, ignore unrelated advertisements and forget removed rows', () => {
  let online, available;
  const attempts = [];
  const tick = monitor((cmd, addr, action) => {
    if (cmd === 'devices') return online ? online + '\tdevice' : '';
    if (cmd === 'connect') {
      attempts.push(addr);
      if (addr === available) online = addr;
    }
    if (cmd === '-s' && action === 'get-state') return online === addr ? 'device' : 'offline';
    if (cmd === '-s' && action === 'shell') return tablet.serial;
  }, () => {});
  available = tablet.address;
  tick([tablet], []);
  tick([tablet], []);
  assert.deepEqual(attempts, [tablet.address]);
  online = available = undefined;
  for (let i = 0; i < 30; i++) tick([tablet], []);
  available = '192.168.1.2:41234';
  const instance = 'adb-tablet-abc';
  tick([tablet], [
    { instance, address: '192.168.1.3:41234' },
    { instance: 'adb-other-abc', address: '192.168.1.2:1234' },
    { instance, address: available },
  ]);
  assert.equal(online, available);
  assert.equal(attempts.length, 32);
  online = undefined;
  tick([], []);
  assert.equal(attempts.length, 32);
});

test('check state after connect and do not disturb a live connection', () => {
  let online = false;
  let attempts = 0;
  const run = (...args) => {
    switch (args.join(' ')) {
      case 'devices': return online ? tablet.address + '\tdevice' : '';
      case 'connect ' + tablet.address: attempts++; return 'failed to connect';
      case '-s ' + tablet.address + ' get-state': return online ? 'device' : 'offline';
      case '-s ' + tablet.address + ' shell getprop ro.serialno': return tablet.serial;
      default: assert.fail(args.join(' '));
    }
  };
  assert.equal(restore(tablet, run), 'retry');
  online = true;
  assert.equal(restore(tablet, run), 'connected');
  assert.equal(attempts, 1);
});

test('disconnect a newly connected device when the IP has been reassigned', () => {
  const calls = [];
  const replies = ['', 'connected', 'device', 'other', 'disconnected'];
  assert.equal(restore(tablet, (...args) => { calls.push(args); return replies.shift(); }), 'mismatch');
  assert.deepEqual(calls.at(-1), ['disconnect', tablet.address]);
});
