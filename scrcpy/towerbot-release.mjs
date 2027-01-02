import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { MAX_APK_BYTES, MAX_CODE, MIN_CODE, PACKAGE, isSha256, sameRelease, supportsVersion } from './towerbot-version.mjs';

// The legacy fork keeps its numeric ID even when the original name is reused.
const releases = 'https://api.github.com/repositories/1503233292/releases';
const latest = releases + '/latest';
const apkUrls = new WeakMap();
const signer = 'ce2b17cc2e1a1924195170587d8b486868c9a92f4102fbf26c707ac160d06285';
const cache = '/data/towerbot-cache';
const fail = () => { throw new Error('RELEASE'); };

function asset(release, name, limit) {
  const matches = release.assets.filter(a => a?.name === name);
  if (matches.length !== 1) fail();
  const [a] = matches;
  if (!Number.isSafeInteger(a.id) || a.id < 1) fail();
  const url = `${releases}/assets/${a.id}`;
  const validLink = ['towerbot', 'towerbot-legacy'].some(repo =>
    a.browser_download_url === `https://github.com/now-start/${repo}/releases/download/${release.tag_name}/${name}`);
  if (a.state !== 'uploaded' ||
      !Number.isSafeInteger(a.size) || a.size < 1 || a.size > limit ||
      typeof a.digest !== 'string' || !a.digest.startsWith('sha256:') ||
      (a.browser_download_url !== undefined && !validLink)) fail();
  const sha256 = a.digest.slice('sha256:'.length);
  if (!isSha256(sha256)) fail();
  return { url, size: a.size, sha256 };
}

// Never send credentials. The release API cannot redirect, assets get one signed CDN hop.
async function download(source, output) {
  const signal = AbortSignal.timeout(output ? 120_000 : 15_000);
  const options = {
    redirect: 'manual', signal,
    headers: { 'User-Agent': 'TowerBot-release', 'Accept-Encoding': 'identity' },
  };
  if (source.url !== latest) options.headers.Accept = 'application/octet-stream';
  let response = await fetch(source.url, options);
  try {
    if (source.url !== latest && [301, 302, 303, 307, 308].includes(response.status)) {
      const target = new URL(response.headers.get('location'));
      if (target.origin !== 'https://release-assets.githubusercontent.com' ||
          target.protocol !== 'https:' || target.username || target.password) fail();
      await response.body?.cancel();
      response = await fetch(target.href, options);
    }
    const length = response.headers.get('content-length');
    if (response.status !== 200 || !response.body ||
        (length !== null && (!/^[1-9][0-9]*$/.test(length) || Number(length) > source.size))) fail();
    const digest = createHash('sha256');
    const chunks = [];
    let count = 0;
    for await (const bytes of response.body) {
      count += bytes.length;
      if (count > source.size) fail();
      digest.update(bytes);
      if (output) await output.writeFile(bytes);
      else chunks.push(bytes);
    }
    if (!count || (length !== null && Number(length) !== count)) fail();
    if (source.sha256 && (count !== source.size || digest.digest('hex') !== source.sha256)) fail();
    if (!output) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally {
    if (response.body && !response.bodyUsed) await response.body.cancel();
  }
}

async function metadata() {
  const release = await download({ url: latest, size: 1024 * 1024 });
  const version = release.tag_name;
  if (release.draft !== false || release.prerelease !== false || !Array.isArray(release.assets) ||
      !supportsVersion(version)) fail();
  const base = `TowerBot-${version}`;
  const { size, sha256, url } = asset(release, base + '.apk', MAX_APK_BYTES);
  const manifest = await download(asset(release, base + '.json', 4096));
  // This checks the published identity. Android must still verify the installed
  // package's signing identity on replacement. Never authorize a fresh install here.
  if (manifest.version !== version || manifest.package !== PACKAGE ||
      manifest.signer !== signer || manifest.sha256 !== sha256 ||
      !Number.isSafeInteger(manifest.code) || manifest.code < MIN_CODE || manifest.code > MAX_CODE) fail();
  const meta = Object.freeze({ version, code: manifest.code, sha256, size });
  apkUrls.set(meta, url);
  return meta;
}

let cached;
let expires = 0;
let refreshing;

export async function latestRelease() {
  if (performance.now() < expires) return cached ?? fail();
  refreshing ??= metadata().then(meta => {
    expires = performance.now() + 120_000;
    cached = meta;
    return meta;
  }, () => {
    cached = undefined;
    expires = performance.now() + 65_000; // Bound anonymous requests even on a broken release.
    fail();
  }).finally(() => { refreshing = undefined; });
  return refreshing;
}

async function matches(apk, meta) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
  const file = await fs.open(apk, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch(error => {
    if (error.code !== 'ENOENT') fail();
  });
  if (!file) return false;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) fail();
    if (stat.size !== meta.size) return false;
    const digest = createHash('sha256');
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let count = 0;
    while (count <= meta.size) {
      const { bytesRead } = await file.read(buffer);
      if (!bytesRead) break;
      count += bytesRead;
      digest.update(buffer.subarray(0, bytesRead));
    }
    return count === meta.size && digest.digest('hex') === meta.sha256;
  } finally {
    await file.close();
  }
}

async function prepare(meta) {
  await fs.mkdir(cache, { mode: 0o700, recursive: true });
  if (!(await fs.lstat(cache)).isDirectory()) fail();
  const name = `TowerBot-${meta.version}.apk`;
  const apk = join(cache, name);
  if (!await matches(apk, meta)) {
    const temp = join(cache, `.${randomUUID()}.tmp`);
    const file = await fs.open(temp, 'wx', 0o600);
    try {
      try {
        await download({ ...meta, url: apkUrls.get(meta) }, file);
        await file.sync();
      } finally {
        await file.close();
      }
      await fs.rename(temp, apk);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  return Object.freeze({ ...meta, apk });
}

const preparing = new Map();

export async function prepareRelease(meta) {
  try {
    const current = await latestRelease();
    if (!sameRelease(meta, current)) fail();
    // Never construct a path or URL using the caller's object.
    if (!preparing.has(current.version)) {
      const task = prepare(current).finally(() => preparing.delete(current.version));
      preparing.set(current.version, task);
    }
    const result = await preparing.get(current.version);
    if (!sameRelease(result, current)) fail();
    return result;
  } catch {
    fail();
  }
}
