import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const service = '_adb-tls-connect._tcp.local';
const question = Buffer.from('\x10_adb-tls-connect\x04_tcp\x05local\0\0\x0c\0\x01', 'latin1');
const snapshot = '/discovery/lan.json';

// Match the freshness window used by reconnect.mjs. An empty LAN is valid.
export function healthySnapshot(path = snapshot) {
  try {
    const { mtimeMs } = statSync(path);
    return Date.now() - mtimeMs <= 30000 && Array.isArray(JSON.parse(readFileSync(path, 'utf8')));
  } catch { return false; }
}

// Follow compressed DNS labels with bounded work, retaining the original end offset.
function name(packet, offset) {
  const labels = [];
  let end;
  for (let i = 0; i < 64; i++) {
    const size = packet.readUInt8(offset++);
    if (!size) return [labels, end ?? offset];
    if ((size & 192) === 192) {
      end ??= offset + 1;
      offset = ((size & 63) << 8) | packet.readUInt8(offset);
    } else {
      if (size > 63) throw Error('invalid label');
      labels.push(packet.toString('latin1', offset, offset + size));
      offset += size;
    }
  }
  throw Error('invalid DNS name');
}

export function records(packet, id) {
  if (packet.length < 12 || packet.length > 9000 || packet.readUInt16BE() !== id ||
      (packet.readUInt16BE(2) & 0xfa0f) !== 0x8000) return [];
  const count = i => packet.readUInt16BE(i);
  const total = count(6) + count(8) + count(10);
  if (count(4) > 4 || total > 128) return [];
  const found = [];
  let pos = 12;
  for (let i = 0; i < count(4); i++) pos = name(packet, pos)[1] + 4;
  for (let i = 0; i < total; i++) {
    const [[instance, ...suffix], p] = name(packet, pos);
    const length = count(p + 8);
    pos = p + 10 + length;
    if (pos > packet.length) return [];
    if (count(p) !== 33 || (count(p + 2) & 32767) !== 1 || !packet.readUInt32BE(p + 4) ||
        length < 7 || suffix.join('.').toLowerCase() !== service) continue;
    const port = count(p + 14);
    if (port >= 1024 && /^adb-[\w.-]+-[\w]+$/.test(instance)) found.push({ instance, port });
  }
  return found;
}

async function discover() {
  // Legacy unicast responses to a multicast PTR query, no bind to the host's 5353.
  const socket = createSocket('udp4');
  const header = randomBytes(12);
  header.fill(0, 2);
  header.writeUInt16BE(1, 4);
  const entries = new Map();
  socket.on('error', e => console.warn('[discovery]', e.code));
  socket.on('message', (packet, remote) => {
    if (remote.port !== 5353 || entries.size >= 128) return;
    try {
      for (const { instance, port } of records(packet, header.readUInt16BE())) {
        entries.set(instance, { instance, address: remote.address + ':' + port });
      }
    } catch { /* Discard malformed LAN traffic. */ }
  });
  try {
    socket.send(Buffer.concat([header, question]), 5353, '224.0.0.251');
    await sleep(2000);
  } finally {
    socket.close();
  }
  writeFileSync('/discovery/next', JSON.stringify([...entries.values()]), { mode: 0o644 });
  renameSync('/discovery/next', snapshot);
}

if (import.meta.main) {
  if (process.argv[2] === '--healthcheck') process.exit(healthySnapshot() ? 0 : 1);
  while (true) {
    await discover();
    await sleep(8000);
  }
}
