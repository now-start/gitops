import { randomBytes } from 'node:crypto';
import { compareVersions, sameApp, sameRelease, supportsUpdate } from './towerbot-version.mjs';
import { lanEndpoint, savedDevices } from './reconnect.mjs';
import { inspectDevice, installUpdate } from './towerbot-device.mjs';
import { latestRelease, prepareRelease } from './towerbot-release.mjs';

const id = () => randomBytes(24).toString('hex');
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

export function deny(status = 400, message = 'INVALID') {
  throw Object.assign(new Error(message), { status });
}

async function registered(address) {
  const device = await inspectDevice(address);
  const records = savedDevices('/data/wsscrcpy.db');
  if (!records.some(entry => entry.serial === device.serial && entry.address.split(':')[0] === address.split(':')[0])) {
    deny(409, 'UNSUPPORTED_DEVICE');
  }
  return device;
}

export function publicError(error) {
  return Object.hasOwn(messages, error?.message) ? messages[error.message] : '요청을 처리하지 못했습니다. 상태를 다시 확인해 주세요.';
}

function validate(action, data) {
  if (!['check', 'apply', 'status', 'cancel'].includes(action)) deny(404);
  const key = action === 'check' ? null : action === 'apply' ? 'token' : 'jobId';
  if (!data || !lanEndpoint(data.device) || Object.keys(data).length !== (key ? 2 : 1) ||
      (key && (typeof data[key] !== 'string' || !tokenPattern.test(data[key])))) deny();
}

function prune(entries, now) {
  for (const [key, value] of entries) if (now >= value.until) entries.delete(key);
}

function availability(old, release) {
  const delta = compareVersions(old.version, release.version);
  if (delta === 0 && !sameApp(old, release)) deny(409, 'VERIFY_FAILED');
  if (delta >= 0) return 'current';
  if (!supportsUpdate(old)) return 'legacy';
  if (old.code >= release.code) deny(409, 'INVALID_RELEASE');
  return 'available';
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
      if (!sameApp(current, offer.old) || current.serial !== offer.old.serial ||
          current.transport !== offer.old.transport || current.udid !== job.device) deny(409, 'DEVICE_CHANGED');
      const release = await latest();
      if (!sameRelease(release, offer.release)) deny(409, 'INVALID_RELEASE');
      if (signal.aborted) return;
      const ready = await prepare(release);
      if (signal.aborted) return;
      const result = await install(current, ready, state => { view.state = state; }, signal);
      Object.assign(view, { state: 'done', rows: result.rows, resumed: result.resumed });
    } catch (error) {
      if (error?.cancelUnconfirmed) {
        const reason = error.message === 'CANCELLED' ? '' : publicError(error) + ' ';
        view.state = 'error';
        view.message = reason + '앱의 취소 응답을 확인하지 못했습니다. 전투 종료 후 정지 예약이 남아 있을 수 있으니 태블릿에서 타워봇 상태를 확인해 주세요.';
      } else if (!signal.aborted) {
        Object.assign(view, { state: 'error', message: publicError(error) });
      }
    } finally {
      if (signal.aborted && view.state !== 'error') view.state = 'cancelled';
      job.until = now() + 600_000;
    }
  }

  async function check({ account, session }, device) {
    const pending = active(device, account);
    if (pending) return pending;
    if (checking.has(device) || checking.size >= 2) deny(409, 'BUSY');
    checking.add(device);
    try {
      const old = await inspect(device);
      const release = await latest();
      const state = availability(old, release);
      const info = { version: old.version, latest: release.version, state };
      if (state !== 'available') return info;
      if (offers.size >= 32) offers.delete(offers.keys().next().value);
      const token = id();
      offers.set(token, { owner: account, session, old, release, until: now() + 120_000 });
      return { ...info, token };
    } finally { checking.delete(device); }
  }

  // Consume every offer for this device before any asynchronous work starts.
  function apply({ account: owner, session }, { device, token }) {
    const offer = offers.get(token);
    if (!offer || offer.owner !== owner || offer.session !== session || offer.old.udid !== device) deny(410, 'EXPIRED');
    if (checking.has(device) || active(device, owner) || jobs.size >= 32) deny(409, 'BUSY');
    for (const [key, entry] of offers) if (entry.old.udid === device) offers.delete(key);
    const view = { state: 'downloading', jobId: id(), version: offer.old.version, latest: offer.release.version };
    const job = { owner, device, view, controller: new AbortController(), until: Infinity };
    jobs.set(view.jobId, job);
    void run(job, offer);
    return view;
  }

  return async (action, principal, data) => {
    if (!principal?.account || !principal.session) deny(403, 'DENIED');
    validate(action, data);
    const time = now();
    prune(offers, time);
    prune(jobs, time);
    if (action === 'check') return check(principal, data.device);
    if (action === 'apply') return apply(principal, data);
    const job = jobs.get(data.jobId);
    if (!job || job.device !== data.device || job.owner !== principal.account) deny(404, 'EXPIRED');
    if (action === 'cancel' && waiting.has(job.view.state)) job.controller.abort();
    return job.view;
  };
}
