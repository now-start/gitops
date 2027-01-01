import { createHash, randomBytes } from 'node:crypto';
import { createServer, get } from 'node:http';
import { savedDevices } from './reconnect.mjs';
import { privateDevice, inspectDevice, installUpdate } from './towerbot-device.mjs';
import { latestRelease, prepareRelease } from './towerbot-release.mjs';

const host = 'scrcpy.nowstart.org';
const origin = 'https://' + host;
const id = () => randomBytes(24).toString('hex');
const salt = id();
const fingerprint = fields => createHash('sha256').update(salt).update(JSON.stringify(fields)).digest('hex');
const tokenPattern = /^[0-9a-f]{48}$/;
const waiting = new Set(['downloading', 'waiting']);
const finished = new Set(['done', 'cancelled', 'error']);
const messages = {
  INVALID_DEVICE: '등록된 태블릿을 선택해 주세요.',
  DEVICE_CHANGED: '태블릿 연결이 변경되었습니다. 목록을 새로 고쳐 주세요.',
  UNSUPPORTED_DEVICE: '등록된 SM-X236N 기본 사용자만 지원합니다.',
  ADB_FAILED: '태블릿 연결 상태를 확인해 주세요.',
  APP_NOT_FOUND: '설치된 타워봇을 찾을 수 없습니다.',
  UNSUPPORTED_VERSION: '설치한 타워봇 버전을 확인할 수 없습니다.',
  RELEASE: '정식 배포 파일을 확인할 수 없습니다. 잠시 후 다시 확인해 주세요.',
  INVALID_RELEASE: '배포 파일 검증에 실패했습니다.',
  APP_CHANGED: '설치 버전이 바뀌었습니다. 다시 확인해 주세요.',
  APP_BLOCKED: '진행을 중단했습니다. 타워봇 실행 상태와 저장 기록을 확인해 주세요.',
  INVALID_RESPONSE: '타워봇 응답을 확인하지 못했습니다.',
  TIMEOUT: '대기 시간이 지났습니다. 설치 상태를 다시 확인해 주세요.',
  INSTALL_FAILED: '설치가 확인되지 않았습니다. 태블릿에서 앱을 확인해 주세요.',
  VERIFY_FAILED: '설치된 APK 확인에 실패했습니다.',
  HISTORY_CHANGED: '교체 전후의 전투 기록이 달라 자동 전투를 시작하지 않았습니다.',
  RESUME_FAILED: '자동 전투 재개를 확인하지 못했습니다. 게임 화면과 봇 상태를 확인해 주세요.',
  EXPIRED: '요청이 만료되었습니다. 버전을 다시 확인해 주세요.',
  BUSY: '진행 중인 요청이 있습니다. 잠시 후 다시 확인해 주세요.',
  DENIED: '관리자 권한이 필요합니다.',
};
function deny(status = 400, message = 'INVALID') {
  throw Object.assign(new Error(message), { status });
}

// Fixed endpoints only. The SSO proxy is on edge_public. Its /oauth2/ route is
// reached via Traefik on the shared private network, never via a public DNS lookup.
function lookup(hostname, port, path, cookie) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('DENIED'));
    get({ hostname, port, path, signal: AbortSignal.timeout(4000), headers: {
      Host: host, Origin: origin, Cookie: cookie,
      'X-Forwarded-Host': host, 'X-Forwarded-Proto': 'https',
    } }, response => {
      const chunks = [];
      let size = 0;
      response.on('error', fail);
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 16384) { response.destroy(); fail(); }
        else chunks.push(chunk);
      });
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
    }).on('error', fail);
  });
}

export async function authorize(cookie = '', read = lookup) {
  // Validate both layers even if another container contacts the listener directly.
  // Each service receives only its own cookies. Never persist any cookie or user name.
  const fields = cookie.split(';').map(part => part.trim());
  const sso = fields.filter(part => /^__Host-traefik_sso(?:_\d+)?=.+/.test(part)).sort();
  const app = fields.filter(part => /^(?:ws_scrcpy_token|wsscrcpy_sid)=.+/.test(part)).sort();
  if (!sso.length || !app.some(part => part.startsWith('ws_scrcpy_token='))) deny(403, 'DENIED');
  try {
    const external = await read('edge_traefik', 80, '/oauth2/userinfo', sso.join('; '));
    if (external.status !== 200) deny();
    const identity = JSON.parse(external.body);
    if (typeof identity?.user !== 'string' || !identity.user.trim() ||
        !Array.isArray(identity.groups) || !identity.groups.includes('administrators')) deny();
    const local = await read('127.0.0.1', 8000, '/api/auth/me', app.join('; '));
    if (local.status !== 200) deny();
    const { authEnabled, user } = JSON.parse(local.body);
    if (typeof authEnabled !== 'boolean' || user?.role !== 'admin' ||
        typeof user.username !== 'string' || !user.username.trim() ||
        (authEnabled && !app.some(part => part.startsWith('wsscrcpy_sid=')))) deny();
    // Confirmation belongs to this login only. A job can outlive the one-hour
    // cookie, so re-authenticated owners can still see or cancel their own job.
    return {
      account: fingerprint([identity.user, authEnabled, user.username]),
      session: fingerprint([sso, app]),
    };
  } catch { deny(403, 'DENIED'); }
}

function compare(a, b) {
  const right = b.split('.').map(Number);
  for (const [index, n] of a.split('.').entries()) {
    if (Number(n) !== right[index]) return Number(n) - right[index];
  }
  return 0;
}

function same(a, b) {
  return a.version === b.version && a.code === b.code && a.sha256 === b.sha256;
}

async function registered(address) {
  const device = await inspectDevice(address);
  const records = savedDevices('/data/wsscrcpy.db');
  if (!records.some(entry => entry.serial === device.serial && entry.address.split(':')[0] === address.split(':')[0])) {
    deny(409, 'UNSUPPORTED_DEVICE');
  }
  return device;
}

function publicError(error) {
  return Object.hasOwn(messages, error?.message) ? messages[error.message] : '요청을 처리하지 못했습니다. 상태를 다시 확인해 주세요.';
}

function validate(action, data) {
  const key = action === 'check' ? null : action === 'apply' ? 'token' : 'jobId';
  if (!data || !privateDevice(data.device) || Object.keys(data).length !== (key ? 2 : 1) ||
      (key && (typeof data[key] !== 'string' || !tokenPattern.test(data[key])))) deny();
}

export function updates({ inspect = registered, latest = latestRelease, prepare = prepareRelease,
  install = installUpdate, now = () => performance.now() } = {}) {
  const offers = new Map();
  const jobs = new Map();
  const checking = new Set();

  function active(address, owner) {
    for (const job of jobs.values()) {
      if (job.device !== address || finished.has(job.view.state)) continue;
      if (job.owner !== owner) deny(409, 'BUSY');
      return job.view;
    }
  }
  async function run(job, offer) {
    const view = job.view;
    const { signal } = job.controller;
    try {
      const current = await inspect(job.device);
      if (!same(current, offer.old) || current.serial !== offer.old.serial ||
          current.transport !== offer.old.transport || current.udid !== job.device) deny(409, 'DEVICE_CHANGED');
      const release = await latest();
      if (!same(release, offer.release) || release.size !== offer.release.size) deny(409, 'INVALID_RELEASE');
      if (signal.aborted) return;
      const ready = await prepare(release);
      if (signal.aborted) return;
      const result = await install(current, ready, state => { view.state = state; }, signal);
      Object.assign(view, { state: 'done', rows: result.rows, resumed: result.resumed });
    } catch (error) {
      Object.assign(view, { state: 'error', message: publicError(error) });
    } finally {
      if (signal.aborted) { view.state = 'cancelled'; delete view.message; }
      job.until = now() + 600_000;
    }
  }

  return async (action, principal, data) => {
    if (!principal?.account || !principal.session) deny(403, 'DENIED');
    const { account: owner, session } = principal;
    if (!['check', 'apply', 'status', 'cancel'].includes(action)) deny(404);
    validate(action, data);
    const { device } = data;
    for (const [key, offer] of offers) if (now() >= offer.until) offers.delete(key);
    for (const [key, job] of jobs) if (now() >= job.until) jobs.delete(key);
    if (action === 'check') {
      const pending = active(device, owner);
      if (pending) return pending;
      if (checking.has(device) || checking.size >= 2) deny(409, 'BUSY');
      checking.add(device);
      try {
        const old = await inspect(device);
        const release = await latest();
        const version = old.version;
        const info = { version, latest: release.version };
        const delta = compare(version, release.version);
        if (delta === 0 && !same(old, release)) deny(409, 'VERIFY_FAILED');
        if (delta >= 0) return { ...info, state: 'current' };
        if (old.code < 71 || compare(version, '1.6.32') < 0) return { ...info, state: 'legacy' };
        if (old.code >= release.code) deny(409, 'INVALID_RELEASE');
        if (offers.size >= 32) offers.delete(offers.keys().next().value);
        const token = id();
        offers.set(token, { owner, session, old, release, until: now() + 120_000 });
        return { ...info, state: 'available', token };
      } finally { checking.delete(device); }
    }
    if (action === 'apply') {
      const offer = offers.get(data.token);
      if (!offer || offer.owner !== owner || offer.session !== session || offer.old.udid !== device) deny(410, 'EXPIRED');
      if (checking.has(device) || active(device, owner) || jobs.size >= 32) deny(409, 'BUSY');
      for (const [key, entry] of offers) if (entry.old.udid === device) offers.delete(key);
      const view = { state: 'downloading', jobId: id(), version: offer.old.version, latest: offer.release.version };
      const job = { owner, device, view, controller: new AbortController(), until: Infinity };
      jobs.set(view.jobId, job); // claim before the first await, including the second inspection
      void run(job, offer);
      return view;
    }
    const job = jobs.get(data.jobId);
    if (!job || job.device !== device || job.owner !== owner) deny(404, 'EXPIRED');
    if (action === 'cancel' && waiting.has(job.view.state)) job.controller.abort();
    return job.view;
  };
}

async function payload(req) {
  if (req.headers.origin !== origin || req.headers['x-towerbot-action'] !== '1' ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
      req.headers['content-encoding']) deny(403, 'DENIED');
  let body = '';
  for await (const chunk of req) {
    if (Buffer.byteLength(body) + chunk.length > 512) deny(413);
    body += chunk.toString();
  }
  try { return JSON.parse(body); } catch { deny(); }
}

export function handler(auth = authorize, dispatch = updates()) {
  return async (req, res) => {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin) ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) deny(403, 'DENIED');
      const action = /^\/_towerbot\/(access|check|apply|cancel|status)$/.exec(req.url)?.[1];
      if (!action) deny(404);
      if (req.method !== (action === 'access' ? 'GET' : 'POST')) deny(405);
      const data = action === 'access' ? undefined : await payload(req);
      const principal = await auth(req.headers.cookie);
      if (!principal?.account || !principal.session) deny(403, 'DENIED');
      send(200, action === 'access' ? { admin: true } : await dispatch(action, principal, data));
    } catch (error) {
      send(error.status || 409, { state: 'error', message: publicError(error) });
    }
  };
}

if (import.meta.main) {
  if (process.argv[2] === '--healthcheck') {
    try {
      const upstream = await fetch('http://127.0.0.1:8000/api/config', { signal: AbortSignal.timeout(2000) });
      await upstream.body?.cancel();
      const api = await fetch('http://127.0.0.1:8011/_towerbot/access', { signal: AbortSignal.timeout(1500) });
      await api.body?.cancel();
      process.exitCode = upstream.ok && api.status === 403 ? 0 : 1;
    } catch { process.exitCode = 1; }
  } else {
    createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 32768 }, handler()).listen(8011);
  }
}
