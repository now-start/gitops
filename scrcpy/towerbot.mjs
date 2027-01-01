import { createHash, randomBytes } from 'node:crypto';
import { createServer, get } from 'node:http';
import { deny, publicError, updates } from './towerbot-jobs.mjs';

const host = 'scrcpy.nowstart.org';
const origin = 'https://' + host;
const salt = randomBytes(24);
const fingerprint = fields => createHash('sha256').update(salt).update(JSON.stringify(fields)).digest('hex');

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
