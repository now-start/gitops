// Loaded as a same-origin script alongside ws-scrcpy-web 0.5.13.
(() => {
  'use strict';
  if (document.documentElement.hasAttribute('data-towerbot-client')) return;
  document.documentElement.setAttribute('data-towerbot-client', '');
  const selector = '#devices #goog_device_list .device.active';
  const phases = {
    downloading: '설치 파일을 내려받고 있습니다.',
    waiting: '이번 판 종료와 기록 저장을 기다립니다. 최대 6시간까지 기다립니다.',
    installing: '태블릿에 설치하고 있습니다.',
    verifying: '설치 버전과 전투 기록을 확인하고 있습니다.',
    resuming: '자동 전투 재개를 확인하고 있습니다.',
    done: '업데이트를 완료했습니다.',
    cancelled: '업데이트를 취소했습니다.',
    error: '업데이트를 완료하지 못했습니다.',
  };
  const active = job => ['downloading', 'waiting', 'installing', 'verifying', 'resuming'].includes(job?.state);
  const cancellable = job => ['downloading', 'waiting'].includes(job?.state);
  const validText = value => typeof value === 'string' && value.trim().length > 0;

  // The editable device name and the tracker hostname are not device identifiers.
  function deviceId(card) {
    const model = [...card.querySelectorAll('.device-info .device-label')]
      .find(cell => cell.textContent.trim() === 'Model:')?.nextElementSibling?.textContent.trim();
    if (!/^(?:samsung\s+)?SM-X236N$/i.test(model)) return;
    const link = card.querySelector('.services a.link-stream[href]');
    if (!link?.hash?.startsWith('#!')) return;
    const params = new URLSearchParams(link.hash.slice(2));
    const id = params.get('udid');
    if (params.get('action') !== 'stream' || params.getAll('udid').length !== 1 ||
        !id || id !== card.dataset.udid) return;
    const match = /^((?:\d{1,3}\.){3}\d{1,3}):([1-9]\d{0,4})$/.exec(id);
    if (match && Number(match[2]) <= 65535 &&
        match[1].split('.').every(n => Number(n) <= 255 && String(Number(n)) === n)) return id;
  }

  class UpdateError extends Error {}
  const expired = '요청이 만료되었습니다. 버전을 다시 확인해 주세요.';
  const invalid = '업데이트 응답을 확인할 수 없습니다. 로그인 상태를 확인하고 다시 시도해 주세요.';
  const login = '관리자 로그인이 필요합니다. 다시 로그인해 주세요.';
  const isJson = response => response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() === 'application/json';

  // A check may issue a fresh confirmation token but cannot start an install.
  // Never replay apply or cancel, even when the server's reply is lost.
  async function transmit(action, data, canRetry) {
    const read = ['access', 'check', 'status'].includes(action);
    const options = {
      credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
      redirect: read ? 'manual' : 'error',
    };
    if (data) Object.assign(options, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-TowerBot-Action': '1' },
      body: JSON.stringify(data),
    });
    const send = () => fetch('/_towerbot/' + action, { ...options, signal: AbortSignal.timeout(30000) });
    if (!read) return send();
    let result;
    try {
      result = await send();
    } catch (error) {
      if (!['TypeError', 'TimeoutError'].includes(error?.name) || !canRetry()) throw error;
      return send();
    }
    if ([502, 503, 504].includes(result.status) && !isJson(result) &&
        !result.headers.has('retry-after') && canRetry()) return send();
    return result;
  }

  async function request(action, data, canRetry) {
    const result = await transmit(action, data, canRetry);
    if ([401, 403].includes(result.status)) {
      access = false;
      for (const ui of panels.values()) ui.revoke();
      throw new UpdateError(login);
    }
    if ([404, 410].includes(result.status)) throw new UpdateError(expired);
    if (!isJson(result)) throw new UpdateError(invalid);
    const body = await result.json().catch(() => null);
    if (!body || typeof body !== 'object') throw new UpdateError(invalid);
    if (!result.ok || body.state === 'expired') {
      throw new UpdateError(validText(body.message) ? body.message :
        body.state === 'expired' ? expired : '요청에 실패했습니다. (HTTP ' + result.status + ')');
    }
    if (action === 'access') return result.status === 200 && body.admin === true;
    if (action === 'check' && ['current', 'available', 'legacy'].includes(body.state)) {
      if (body.state === 'available' && !validText(body.token)) throw new UpdateError(expired);
    } else if (!Object.hasOwn(phases, body.state) || !validText(body.jobId) ||
        (data.jobId && data.jobId !== body.jobId)) throw new UpdateError(invalid);
    if (body.state !== 'error' && (!validText(body.version) || !validText(body.latest))) throw new UpdateError(invalid);
    return body;
  }

  function describe(job) {
    const info = job.version + ' → ' + job.latest;
    if (job.state === 'current') return '최신 버전입니다. (' + job.version + ')';
    if (job.state === 'legacy') return info + ' · 현재 버전은 자동 업데이트를 지원하지 않습니다.';
    if (job.state === 'available') return info +
      ' · 이번 판이 끝나면 기록을 저장하고 설치합니다. 자동 전투를 재개할 수 있도록 게임을 화면에 유지해 주세요.';
    const parts = [phases[job.state]];
    if (job.state === 'done') {
      parts.push(job.latest);
      if (Number.isSafeInteger(job.rows)) parts.push('전투 기록 ' + job.rows + '건');
      if (job.resumed === true) parts.push('자동 전투를 재개했습니다.');
      if (job.resumed === false) parts.push('자동 전투가 정지되어 있습니다.');
    }
    if (validText(job.message)) parts.push(job.message);
    return parts.join(' ');
  }

  const visible = () => !document.hidden && !document.querySelector('dialog.connect-modal[open]') &&
    !document.body.classList.contains('stream');

  // The upstream tracker replaces entire rows. Keep the controls, job and single
  // in-flight request together, keyed by transport rather than a DOM node.
  function panel(device) {
    const root = document.createElement('div');
    root.lang = 'ko';
    root.className = 'towerbot-update';
    root.style.cssText = 'margin-top:8px;line-height:1.5;overflow-wrap:anywhere;white-space:normal';
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-atomic', 'true');
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
    function button(color) {
      const element = document.createElement('button');
      element.type = 'button';
      element.style.cssText = 'min-height:44px;max-width:100%;border:1px solid currentColor;' +
        'color:var(--' + color + '-color);background:transparent;border-radius:6px;padding:4px 12px;cursor:pointer';
      actions.append(element);
      return element;
    }
    const primary = button('accent');
    const cancel = button('danger');
    root.append(status, actions);
    let job, pending, timer, cancelRequested;
    function draw(text) {
      const confirm = job?.state === 'available';
      if (status.textContent !== text) status.textContent = text;
      status.style.marginBottom = text ? '6px' : '';
      primary.hidden = active(job);
      primary.disabled = !!pending;
      const label = confirm ? '업데이트 적용' : '타워봇 업데이트';
      if (primary.textContent !== label) primary.textContent = label;
      cancel.hidden = !confirm && !cancellable(job);
      cancel.disabled = !!pending;
      const secondary = confirm ? '닫기' : '업데이트 취소';
      if (cancel.textContent !== secondary) cancel.textContent = secondary;
    }
    function schedule() {
      if (!access || !active(job) || pending || !root.isConnected || !visible()) {
        clearTimeout(timer);
        timer = undefined;
      } else if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          return send('status');
        }, job.state === 'waiting' ? 10000 : 3000);
      }
    }
    function ready() {
      const card = root.closest(selector);
      return access && root.isConnected && card && visible() && deviceId(card) === device;
    }
    async function send(action) {
      if (pending || !ready()) return;
      const data = { device };
      if (action === 'apply') data.token = job.token;
      if (action === 'status' || action === 'cancel') data.jobId = job.jobId;
      pending = action;
      schedule();
      if (action !== 'status') draw(action === 'check' ? '버전을 확인하고 있습니다.' :
        action === 'cancel' ? '취소를 요청하고 있습니다.' : '업데이트를 요청하고 있습니다.');
      let message;
      try {
        const reply = await request(action, data, ready);
        if (!access) return;
        job = reply;
        message = describe(job);
      } catch (error) {
        job = undefined; // Recover through check, never retry an install on a lost response.
        message = error instanceof UpdateError ? error.message :
          '연결을 확인해 주세요. 새로고침 후 같은 계정으로 로그인하고 타워봇 업데이트를 누르면 진행 상태를 확인할 수 있습니다.';
      } finally {
        pending = undefined;
        if (access) draw(message);
        schedule();
      }
      if (cancelRequested) {
        cancelRequested = false;
        if (cancellable(job)) return send('cancel');
      }
    }
    primary.onclick = event => {
      if (active(job) || event?.detail > 1) return;
      return send(job?.state === 'available' ? 'apply' : 'check');
    };
    cancel.onclick = () => {
      if (pending === 'status') cancelRequested = true;
      if (pending) return;
      if (job?.state === 'available') {
        job = undefined;
        draw('');
        primary.focus();
      } else if (cancellable(job)) return send('cancel');
    };
    draw('');
    function revoke() {
      job = undefined;
      cancelRequested = false;
      actions.remove();
      draw(login);
      schedule();
    }
    return { root, schedule, revoke };
  }

  const panels = new Map();
  let access;
  function sync() {
    const cards = new Map();
    for (const card of document.querySelectorAll(selector)) {
      const id = deviceId(card);
      if (id && !cards.has(id)) cards.set(id, card);
    }
    if (cards.size && access === undefined) {
      access = false;
      const present = () => visible() && [...document.querySelectorAll(selector)]
        .some(row => cards.has(deviceId(row)));
      request('access', undefined, present).then(admin => {
        if (admin) { access = true; sync(); }
      }).catch(() => {});
    }
    if (!access) return;
    for (const [id, card] of cards) {
      if (!panels.has(id)) panels.set(id, panel(id));
      const { root } = panels.get(id);
      if (root.parentElement !== card) card.append(root);
    }
    for (const [id, ui] of panels) {
      if (!cards.has(id)) ui.root.remove();
      ui.schedule();
    }
  }
  const observer = new MutationObserver(changes => {
    // Stream controls and log panes also mutate frequently. Only rescan the
    // inventory when its contents, a modal or the page mode have changed.
    if (changes.some(({target}) => target === document.body ||
      target.closest?.('#devices, dialog.connect-modal'))) sync();
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'data-udid', 'open'],
  });
  document.addEventListener('visibilitychange', sync);
  sync();
})();
