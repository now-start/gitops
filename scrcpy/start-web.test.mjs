import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const script = readFileSync(new URL('./start-web.sh', import.meta.url), 'utf8');
// Exercise the actual shell with a disposable volume and no real daemon.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'scrcpy-start-'));
  const logs = join(root, 'data/logs');
  const config = join(root, 'data/config.json');
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'app'));
  writeFileSync(join(root, 'app/start.sh'), '#!/bin/sh\ntest -w "$HOME/.android" && echo web\n', { mode: 0o700 });
  t.after(() => {
    if (lstatSync(logs, { throwIfNoEntry: false })?.isDirectory()) chmodSync(logs, 0o700);
    rmSync(root, { recursive: true, force: true });
  });
  function start() {
    const local = script.replaceAll(/\/(data|shared|app)\b/g, '$ROOT/$1');
    const result = spawnSync('/bin/sh', ['-c', 'node() { echo "$*"; }\n' + local],
      { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ROOT: root } });
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trim().split('\n');
    for (const expected of ['/reconnect.mjs', '/usb.mjs monitor', '/towerbot.mjs', 'web']) {
      assert.equal(lines.filter(line => line === expected).length, 1);
    }
    return result;
  }
  return { root, logs, config, start };
}

const rootSkip = { skip: process.getuid() === 0 && 'the image drops privileges before running this script' };
test('rebuilds only an empty unwritable log directory, then leaves a working volume alone', rootSkip, t => {
  const { logs, config, start } = fixture(t);
  mkdirSync(logs, 0o555);
  assert.match(start().stdout, /Restored/);
  assert.equal(lstatSync(logs).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(config)), { allowedHosts: ['scrcpy.nowstart.org'] });
  writeFileSync(config, '{"custom":true}');
  const log = join(logs, 'ws-scrcpy-web.log');
  writeFileSync(log, 'existing');
  assert.doesNotMatch(start().stdout, /Restored/);
  assert.equal(readFileSync(config, 'utf8'), '{"custom":true}');
  assert.equal(readFileSync(log, 'utf8'), 'existing');
});

test('preserves files on an unwritable volume and still starts the web app', rootSkip, t => {
  const { logs, start } = fixture(t);
  mkdirSync(logs);
  const log = join(logs, 'ws-scrcpy-web.log');
  writeFileSync(log, 'existing');
  chmodSync(logs, 0o555);
  assert.match(start().stderr, /Continuing without server diagnostics/);
  assert.equal(readFileSync(log, 'utf8'), 'existing');
});

test('never replaces links or alters their targets', t => {
  const { root, logs, start } = fixture(t);
  const target = join(root, 'elsewhere');
  mkdirSync(target, 0o555);
  symlinkSync(target, logs);
  assert.equal(start().stderr, '');
  assert.ok(lstatSync(logs).isSymbolicLink());
  assert.equal(lstatSync(target).mode & 0o777, 0o555);
});
