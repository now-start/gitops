import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { restore, savedDevices } from './reconnect.mjs';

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
