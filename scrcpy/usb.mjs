// The web app and its adb daemon stay together, including both scrcpy tunnels.
// ADB authentication goes end-to-end. Nothing listens on the nodes' host ports.
import { execFile } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const upstream = { host: 'usb-relay', port: 8388 };
const loopback = '127.0.0.1';
const keyPattern = /^[a-f0-9]{32}$/;
const run = promisify(execFile);
const adb = async (...args) => (await run('/data/dependencies/adb/adb', args, {
  timeout: 8000, maxBuffer: 65536, killSignal: 'SIGKILL',
})).stdout;

function pair(a, b) {
  for (const stream of [a, b]) {
    stream.on('error', () => stream.destroy());
    stream.setKeepAlive(true, 10000);
    stream.setNoDelay(true);
  }
  a.once('close', () => b.destroy());
  b.once('close', () => a.destroy());
}

// Backup. The only upstream is a local socket in a dedicated volume. This
// service has no USB access itself, no host network, no Docker API and no keys.
export function relay(path = '/run/usb/bridge.sock') {
  const server = createServer(client => {
    const agent = createConnection({ path });
    pair(client, agent);
    client.pipe(agent).pipe(client);
  });
  server.maxConnections = 40;
  return server;
}

function request(endpoint, command, owner) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    if (owner) pair(owner, socket);
    const timer = setTimeout(() => socket.destroy(), 3500);
    const closed = () => {
      clearTimeout(timer);
      reject(new Error('USB relay unavailable'));
    };
    let response = '';
    const receive = chunk => {
      const i = chunk.indexOf(10);
      response += chunk.subarray(0, i < 0 ? chunk.length : i).toString('utf8');
      if (response.length > 1024) return socket.destroy();
      if (i < 0) return;
      clearTimeout(timer);
      socket.pause();
      socket.off('data', receive);
      socket.off('close', closed);
      if (i + 1 < chunk.length) socket.unshift(chunk.subarray(i + 1));
      resolve({ socket, response });
    };
    socket.on('error', () => socket.destroy());
    socket.once('close', closed);
    socket.on('data', receive);
    socket.write(command + '\n');
  });
}

export async function inventory(endpoint = upstream) {
  const { socket, response } = await request(endpoint, 'LIST');
  socket.destroy();
  const keys = JSON.parse(response);
  if (!Array.isArray(keys) || keys.length > 16 || new Set(keys).size !== keys.length ||
      keys.some(key => typeof key !== 'string' || !keyPattern.test(key))) {
    throw new Error('invalid USB inventory');
  }
  return keys;
}

// NOW_START. Allocate an exclusive loopback transport for each physical device.
// The Wi-Fi reconnect loop ignores loopback, even after the web app saves it.
async function listen(key, endpoint) {
  const clients = new Set();
  const server = createServer({ pauseOnConnect: true }, client => {
    clients.add(client);
    client.once('close', () => clients.delete(client));
    request(endpoint, 'OPEN ' + key, client).then(({ socket, response }) => {
      if (response !== 'OK' || client.destroyed) return socket.destroy();
      client.pipe(socket).pipe(client);
    }).catch(() => client.destroy());
  });
  server.maxConnections = 1;
  // Keep ports stable across normal restarts and avoid the ephemeral port range.
  for (let i = 0; ; i++) {
    const port = 18000 + (Number.parseInt(key.slice(0, 8), 16) + i) % 12000;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, loopback, () => {
          server.off('error', reject);
          resolve();
        });
      });
      break;
    } catch (error) {
      if (i >= 31 || error.code !== 'EADDRINUSE') throw error;
    }
  }
  return {
    address: loopback + ':' + server.address().port,
    close() {
      server.close();
      for (const client of clients) client.destroy();
    },
  };
}

export function monitor({ endpoint = upstream, execute = adb, log = console.log } = {}) {
  const listeners = new Map();
  let failures = 0;
  let previous;
  function status(message) {
    if (previous !== message) log('[usb]', message);
    previous = message;
  }
  return async function tick() {
    let keys;
    try {
      keys = await inventory(endpoint);
      failures = 0;
    } catch {
      // A failed poll is not an unplug. Bound stale transports during an outage.
      status('relay unavailable');
      if (++failures < 3) return;
      keys = [];
    }
    for (const [key, listener] of listeners) {
      if (keys.includes(key)) continue;
      listener.close();
      listeners.delete(key);
      await execute('disconnect', listener.address).catch(() => {});
    }
    if (!keys.length) {
      if (!failures) status('attached=0');
      return;
    }
    const states = new Map((await execute('devices')).split('\n')
      .map(line => line.trim().split(/\s+/)).filter(parts => parts.length === 2));
    let ready = 0, pending = 0;
    for (const key of keys) {
      try {
        if (!listeners.has(key)) listeners.set(key, await listen(key, endpoint));
        const { address } = listeners.get(key);
        const state = states.get(address);
        if (state === 'device') ready++;
        else if (state === 'unauthorized' || state === 'authorizing') pending++;
        else {
          if (state === 'offline') await execute('disconnect', address);
          await execute('connect', address);
        }
      } catch { /* A busy or disconnected phone must not block the others. */ }
    }
    status(`attached=${keys.length} ready=${ready} authorization=${pending}`);
  };
}

if (import.meta.main) {
  if (process.argv[2] === 'relay') {
    relay().listen(upstream.port, '0.0.0.0', () => console.log('[usb] private relay listening'));
  } else if (process.argv[2] === 'check') {
    // A missing host agent cannot be repaired by restarting the Swarm task.
    // Keep that distinct from a broken relay. "status" probes the full path.
    const check = createConnection(upstream.port, loopback);
    check.setTimeout(2500, () => process.exit(1));
    check.once('error', () => process.exit(1));
    check.once('connect', () => check.destroy());
  } else if (process.argv[2] === 'status') {
    const keys = await inventory({ host: loopback, port: upstream.port });
    console.log('USB agent reachable, attached=' + keys.length);
  } else if (process.argv[2] === 'monitor') {
    const tick = monitor();
    for (;;) {
      try {
        const response = await fetch('http://127.0.0.1:8000/api/config', { signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        if (response.ok) await tick();
      } catch { /* The web app owns adb startup. Retry after its API is ready. */ }
      await sleep(5000);
    }
  } else process.exitCode = 2;
}
