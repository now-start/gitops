import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inventory, monitor, relay } from './usb.mjs';

const first = 'a'.repeat(32);
const second = 'b'.repeat(32);
const localhost = '127.0.0.1';

async function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'scrcpy-'));
  const file = join(path, 'bridge.sock');
  const sessions = new Set();
  const devices = { keys: [], bad: false, opened: [] };
  const host = createServer(socket => {
    socket.on('error', () => socket.destroy());
    socket.once('data', data => {
      if (data.toString() === 'LIST\n') {
        socket.write(devices.bad ? 'not-json' : JSON.stringify(devices.keys));
        socket.end('\n');
        return;
      }
      if (devices.keys.some(key => data.toString() === 'OPEN ' + key + '\n')) {
        devices.opened.push(data.toString().slice(5, -1));
        socket.write('OK\nready');
        socket.pipe(socket);
      } else socket.end();
    });
  });
  const gate = relay(file);
  for (const server of [host, gate]) {
    server.on('connection', client => {
      sessions.add(client);
      client.once('close', () => sessions.delete(client));
    });
  }
  host.listen(file);
  await once(host, 'listening');
  gate.listen(0, localhost);
  await once(gate, 'listening');
  devices.endpoint = { host: localhost, port: gate.address().port };
  t.after(() => {
    for (const socket of sessions) socket.destroy();
    gate.close();
    host.close();
    rmSync(path, { recursive: true, force: true });
  });
  return devices;
}

test('inventory rejects ambiguous, excessive or non-opaque targets', async t => {
  const f = await fixture(t);
  assert.deepEqual(await inventory(f.endpoint), []);
  for (const input of [[first, first], ['../../etc'], ['127.0.0.1:5037'], [null], {}, Array(20).fill(first)]) {
    f.keys = input;
    await assert.rejects(inventory(f.endpoint));
  }
});

test('two phones relay opaque bytes, preserve authorization and leave Wi-Fi alone', async t => {
  const f = await fixture(t);
  const connected = new Map();
  const disconnected = [];
  const calls = [];
  const execute = async (cmd, target) => {
    if (cmd === 'devices') return 'List of devices attached\n192.168.2.3:40001\tdevice\n' +
      [...connected].map(([address, { state }]) => address + '\t' + state).join('\n');
    assert.match(target, /^127\.0\.0\.1:\d+$/);
    calls.push(cmd);
    if (cmd === 'disconnect') {
      connected.get(target)?.client.destroy();
      disconnected.push(target);
      connected.delete(target);
      return;
    }
    const client = createConnection(Number(target.split(':')[1]), localhost);
    client.setTimeout(2000, () => client.destroy(new Error('timeout')));
    assert.equal(String((await once(client, 'data'))[0]), 'ready');
    const frame = Buffer.from([0, 1, 15, 243, 255, 13, 10]);
    client.write(frame);
    assert.deepEqual((await once(client, 'data'))[0], frame);
    client.setTimeout(0);
    connected.set(target, { client, state: connected.size ? 'unauthorized' : 'device' });
  };
  const tick = monitor({ endpoint: f.endpoint, execute, log: () => {} });
  t.after(async () => {
    for (const { client } of connected.values()) client.destroy();
    f.keys = [];
    await tick();
  });
  await tick();
  f.keys = [first, second];
  await tick();
  await tick();
  assert.deepEqual(calls, ['connect', 'connect']);
  assert.deepEqual(f.opened, [first, second]);
  const [a, b] = connected.keys();
  connected.get(b).state = 'device';
  await tick();
  f.bad = true;
  await tick();
  assert.deepEqual(disconnected, []);
  f.bad = false;
  f.keys = [second];
  await tick();
  assert.deepEqual(disconnected, [a]);
  assert.equal(connected.get(b).client.destroyed, false);
  f.keys.push(first);
  await tick();
  assert.equal(connected.has(a), true);
  f.keys = [];
  await tick();
  assert.equal(connected.size, 0);
});

test('recover after a broken USB link without reauthorizing another live target', async t => {
  const f = await fixture(t);
  const calls = [];
  let offline = false;
  let target;
  const tick = monitor({ endpoint: f.endpoint, log: () => {}, execute: async (cmd, addr) => {
    if (cmd === 'devices') return target ? target + '\t' + (offline ? 'offline' : 'device') : '';
    calls.push(cmd);
    target = cmd === 'connect' ? addr : undefined;
  } });
  f.keys = [first];
  await tick();
  offline = true;
  await tick();
  assert.deepEqual(calls, ['connect', 'disconnect', 'connect']);
  f.bad = true;
  await tick();
  await tick();
  assert.ok(target);
  await tick();
  assert.equal(target, undefined);
  f.bad = false;
  offline = false;
  await tick();
  assert.ok(target);
  f.keys = [];
  await tick();
  assert.equal(target, undefined);
});
