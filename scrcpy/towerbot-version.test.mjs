import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, isSha256, isVersion, sameApp, supportsUpdate } from './towerbot-version.mjs';

test('only canonical numeric release triples are valid, including older installed versions', () => {
  for (const value of ['0.0.0', '1.6.31', '9999999999.0.1234567890']) assert.ok(isVersion(value));
  for (const value of [null, 1, ['1.6.32'], 'v1.6.32', '1.6', '1.6.32.0', '1.6.32-beta',
    '01.6.32', '1.06.32', '1.6.032', '1.6.12345678901', '1.6.32\n']) {
    assert.equal(isVersion(value), false);
  }
});

test('compare major, minor and patch numerically, in that order', () => {
  for (const [a, b] of [['2.0.0', '1.99.99'], ['1.10.0', '1.9.99'], ['1.6.100', '1.6.99']]) {
    assert.ok(compareVersions(a, b) > 0);
    assert.ok(compareVersions(b, a) < 0);
    assert.equal(compareVersions(a, a), 0);
  }
});

test('the update handshake needs both the minimum version and minimum build', () => {
  assert.ok(supportsUpdate({ version: '1.6.32', code: 71 }));
  assert.ok(supportsUpdate({ version: '2.0.0', code: 72 }));
  assert.equal(supportsUpdate({ version: '1.6.31', code: 72 }), false);
  for (const code of [70, '71', 71.5]) assert.equal(supportsUpdate({ version: '1.7.0', code }), false);
});

test('digest validation is strict and app equality checks all three identity fields', () => {
  const sha256 = 'ab09'.repeat(16);
  assert.ok(isSha256(sha256));
  for (const value of [[sha256], sha256.toUpperCase(), sha256.slice(1), sha256 + '0', 'sha256:' + sha256]) {
    assert.equal(isSha256(value), false);
  }
  const app = { version: '1.6.32', code: 71, sha256 };
  assert.ok(sameApp(app, { ...app, size: 123 }));
  for (const change of [{ version: '1.6.33' }, { code: 72 }, { sha256: 'f'.repeat(64) }]) {
    assert.equal(sameApp(app, { ...app, ...change }), false);
  }
});
