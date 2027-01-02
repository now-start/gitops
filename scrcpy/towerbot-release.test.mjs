import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const api = 'https://api.github.com/repositories/1503233292/releases/latest';
const jsonUrl = 'https://api.github.com/repositories/1503233292/releases/assets/10';
const apkUrl = 'https://api.github.com/repositories/1503233292/releases/assets/11';
const version = '1.6.32';
const prefix = `https://github.com/now-start/towerbot/releases/download/${version}/`;
const name = 'TowerBot-' + version;
const apk = Buffer.from('mock-apk-bytes');
const sha = data => createHash('sha256').update(data).digest('hex');
const meta = { version, code: 71, size: apk.length, sha256: sha(apk) };
const manifest = {
  version, code: 71, package: 'com.nowstart.towerbot', sha256: meta.sha256,
  signer: 'ce2b17cc2e1a1924195170587d8b486868c9a92f4102fbf26c707ac160d06285',
};
const cache = '/data/towerbot-cache';
const cdn = 'https://release-assets.githubusercontent.com/mock?opaque=private';
const failure = { name: 'Error', message: 'RELEASE' };

function fixture(fields = {}) {
  const json = JSON.stringify({ ...manifest, ...fields });
  const asset = (ext, bytes) => ({
    id: ext === '.json' ? 10 : 11, name: name + ext, browser_download_url: prefix + name + ext,
    state: 'uploaded', size: bytes.length, digest: 'sha256:' + sha(bytes),
  });
  const release = {
    tag_name: version, draft: false, prerelease: false,
    assets: [asset('.apk', apk), asset('.json', json)],
  };
  return { release, json };
}

// Every import has independent in-memory caches. No request leaves the test process.
async function setup(t) {
  const mod = await import('./towerbot-release.mjs?test=' + randomUUID());
  const calls = [];
  const data = fixture();
  const handlers = new Map([
    [api, () => Response.json(data.release)],
    [jsonUrl, () => new Response(data.json)],
    [apkUrl, () => Response.redirect(cdn, 302)],
    [cdn, () => new Response(apk)],
  ]);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    if (url === jsonUrl || url === apkUrl) assert.equal(options.headers.Accept, 'application/octet-stream');
    return handlers.get(url)();
  });
  return { ...mod, calls, handlers, data };
}

// Map only the fixed production cache path to a per-test scratch directory.
async function scratch(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'towerbot-release-'));
  const remove = fs.rm;
  t.after(() => remove(dir, { recursive: true, force: true }));
  function local(path) {
    assert.ok(path === cache || path.startsWith(cache + '/'));
    const suffix = path.slice(cache.length);
    assert.match(suffix, /^(?:\/[a-zA-Z0-9.-]+)?$/);
    assert.notEqual(suffix, '/..');
    return dir + suffix;
  }
  for (const key of ['mkdir', 'lstat', 'open', 'rm']) {
    const original = fs[key];
    t.mock.method(fs, key, (path, ...args) => original(local(path), ...args));
  }
  const rename = fs.rename;
  t.mock.method(fs, 'rename', (src, dest) => rename(local(src), local(dest)));
  return { dir, path: join(dir, name + '.apk') };
}

test('concurrent metadata and APK calls share downloads and recheck the file on later calls', async t => {
  const { latestRelease, prepareRelease, calls, handlers } = await setup(t);
  const { dir, path } = await scratch(t);
  const results = await Promise.all([latestRelease(), latestRelease()]);
  assert.deepEqual(results, [meta, meta]);
  assert.ok(Object.isFrozen(results[0]));
  assert.deepEqual(calls, [api, jsonUrl]);
  handlers.set(cdn, () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(apk.subarray(0, 3));
      controller.enqueue(apk.subarray(3));
      controller.close();
    },
  })));
  const ready = { ...meta, apk: cache + '/' + name + '.apk' };
  assert.deepEqual(await Promise.all(results.map(prepareRelease)), [ready, ready]);
  assert.deepEqual(await prepareRelease({ ...meta }), ready);
  assert.deepEqual(calls, [api, jsonUrl, apkUrl, cdn]);
  assert.deepEqual(await fs.readFile(path), apk);
  await fs.writeFile(path, Buffer.alloc(apk.length));
  await prepareRelease(meta);
  assert.equal(calls.length, 6);
  assert.deepEqual(await fs.readFile(path), apk);
  assert.deepEqual(await fs.readdir(dir), [name + '.apk']);
});

test('reject invalid metadata before requesting an APK', async t => {
  const { prepareRelease, calls } = await setup(t);
  for (const override of [{ version: '../other' }, { code: 72 }, { size: 1 }, { sha256: '0'.repeat(64) }]) {
    await assert.rejects(prepareRelease({ ...meta, ...override }), failure);
  }
  assert.equal(calls.length, 2);
});

for (const [key, mutate] of Object.entries({
  draft: r => { r.draft = true; },
  preview: r => { r.prerelease = true; },
  old: r => { r.tag_name = '1.6.31'; },
  tag: r => { r.tag_name = 'v1.6.32'; },
  duplicate: r => r.assets.push(r.assets[0]),
  wrongName: r => { r.assets[1].name = 'other.json'; },
  unfinished: r => { r.assets[0].state = 'open'; },
  size: r => { r.assets[0].size = 256 * 1024 * 1024 + 1; },
  missingDigest: r => { delete r.assets[0].digest; },
  digestPrefix: r => { r.assets[0].digest = 'sha512:' + meta.sha256; },
  uppercaseDigest: r => { r.assets[0].digest = 'sha256:' + 'A'.repeat(64); },
  invalidId: r => { r.assets[0].id = '../other'; },
  missingId: r => { delete r.assets[1].id; },
  wrongUrl: r => { r.assets[0].browser_download_url = 'https://example.invalid'; },
  jsonHash: r => { r.assets[1].digest = 'sha256:' + '0'.repeat(64); },
  jsonLength: r => { r.assets[1].size++; },
})) {
  test('reject release with invalid ' + key, async t => {
    const { latestRelease, data, calls } = await setup(t);
    mutate(data.release);
    await assert.rejects(latestRelease(), failure);
    await assert.rejects(latestRelease(), failure);
    assert.equal(calls.filter(u => u === api).length, 1);
    assert.ok(calls.every(u => u === api || u === jsonUrl));
  });
}

for (const [key, value] of [
  ['signer', '0'.repeat(64)], ['sha256', '1'.repeat(64)], ['package', 'example'], ['version', '1.6.33'],
  ['code', '71'], ['code', 70], ['code', 2_100_000_001],
]) {
  test(`reject manifest with mismatched ${key}=${value} even with a valid JSON asset digest`, async t => {
    const { latestRelease, data } = await setup(t);
    Object.assign(data, fixture({ [key]: value }));
    await assert.rejects(latestRelease(), failure);
  });
}

for (const [key, source, target] of [
  ['API', api, cdn],
  ['host', jsonUrl, 'https://release-assets.githubusercontent.com.example.invalid/'],
  ['credentials', jsonUrl, 'https://private@release-assets.githubusercontent.com/'],
  ['HTTP', jsonUrl, 'http://release-assets.githubusercontent.com/'],
]) {
  test('do not follow a forbidden redirect: ' + key, async t => {
    const { latestRelease, handlers, calls } = await setup(t);
    handlers.set(source, () => Response.redirect(target));
    await assert.rejects(latestRelease(), failure);
    assert.equal(calls.at(-1), source);
  });
}

test('corrupt downloads leave the existing cache intact and release the in-flight slot', async t => {
  const { prepareRelease, handlers, calls } = await setup(t);
  const { dir, path } = await scratch(t);
  await fs.writeFile(path, 'prior');
  for (const reply of [
    () => new Response(apk.subarray(1)),
    () => new Response(Buffer.alloc(apk.length + 1)),
    () => new Response(Buffer.alloc(apk.length)),
    () => new Response(apk, { headers: { 'Content-Length': '1' } }),
    () => Response.redirect(cdn),
    () => { throw new Error(cdn); },
  ]) {
    handlers.set(cdn, reply);
    await assert.rejects(prepareRelease(meta), failure);
    assert.equal(calls.at(-1), cdn);
    assert.equal(await fs.readFile(path, 'utf8'), 'prior');
    assert.deepEqual(await fs.readdir(dir), [name + '.apk']);
  }
});

test('do not follow symlinks even when the linked APK has the expected hash', async t => {
  const { prepareRelease, calls } = await setup(t);
  const { dir, path } = await scratch(t);
  const other = join(dir, 'other');
  await fs.writeFile(other, apk);
  await fs.symlink(other, path);
  await assert.rejects(prepareRelease(meta), failure);
  assert.equal(calls.length, 2);
});

test('legacy rename keeps both downloads pinned to the original repository ID', async t => {
  const { latestRelease, prepareRelease, data, calls } = await setup(t);
  await scratch(t);
  for (const asset of data.release.assets) {
    asset.browser_download_url = asset.browser_download_url.replace('/towerbot/', '/towerbot-legacy/');
  }
  await prepareRelease({ ...await latestRelease(), url: 'https://example.invalid' });
  assert.deepEqual(calls, [api, jsonUrl, apkUrl, cdn]);
});
