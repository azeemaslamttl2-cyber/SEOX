// The only code that talks to Uptime Kuma. Kuma has no REST API for monitors: its own screen uses Socket.IO events,
// which are internal to Kuma, so this is written and tested against the pinned version below. Server side only.
import { io } from 'socket.io-client';

export const KUMA_VERSION = '2.5.13';
export const MONITOR_TYPES = ['http', 'port', 'dns', 'ping'];
export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'SOA', 'CAA'];
const TIMEOUT_MS = 15_000;

const fail = (message, status = 502) => Object.assign(new Error(message), { status });

/** The monitor Kuma's own form would send for these settings. */
export function toKumaMonitor(monitor) {
  const base = {
    type: monitor.type, name: monitor.name, parent: null, active: monitor.enabled !== false,
    interval: monitor.interval, retryInterval: monitor.interval, resendInterval: 0, maxretries: monitor.retries,
    timeout: Math.max(5, Math.min(48, Math.floor(monitor.interval * 0.8))),
    notificationIDList: {}, accepted_statuscodes: ['200-299'], conditions: [], rabbitmqNodes: [],
    kafkaProducerBrokers: [], kafkaProducerSaslOptions: { mechanism: 'None' },
    upsideDown: false, ignoreTls: false, expiryNotification: false, domainExpiryNotification: false,
  };
  if (monitor.type === 'http') return { ...base, url: monitor.target, method: 'GET', maxredirects: 5, saveResponse: false, saveErrorResponse: false };
  if (monitor.type === 'port') return { ...base, hostname: monitor.target, port: monitor.port };
  if (monitor.type === 'dns') return { ...base, hostname: monitor.target, port: 53, dns_resolve_server: monitor.dnsServer || '1.1.1.1', dns_resolve_type: monitor.dnsType || 'A' };
  return { ...base, hostname: monitor.target, packetSize: 56, ping_count: 1, ping_numeric: true, ping_per_request_timeout: 2 };
}

/**
 * Opens a signed-in connection, runs `work`, and always closes it.
 * `work` gets the monitors Kuma holds, the certificates it has read, and the actions.
 */
export async function withKuma({ url, username, password }, work, { connect = io } = {}) {
  const socket = connect(url, { transports: ['websocket'], reconnection: false, timeout: TIMEOUT_MS });
  const monitors = {};
  const certificates = new Map();
  let version = '';
  socket.on('monitorList', (list) => Object.assign(monitors, list));
  socket.on('updateMonitorIntoList', (list) => Object.assign(monitors, list));
  socket.on('certInfo', (id, json) => {
    try { certificates.set(Number(id), JSON.parse(json)); } catch { /* an unreadable certificate record is the same as none */ }
  });
  socket.on('info', (info) => { if (info?.version) version = info.version; });

  const send = (event, ...args) => new Promise((resolve, reject) => {
    socket.timeout(TIMEOUT_MS).emit(event, ...args, (error, reply) => {
      if (error) return reject(fail('Uptime Kuma did not answer in time.'));
      if (reply?.tokenRequired) return reject(fail('This Uptime Kuma account uses two-factor login. Use an account without it.', 400));
      if (!reply?.ok) return reject(fail(reply?.msg === 'authIncorrectCreds' ? 'Uptime Kuma rejected the username or password.' : `Uptime Kuma: ${reply?.msg || 'request failed'}`, reply?.msg === 'authIncorrectCreds' ? 400 : 502));
      return resolve(reply);
    });
  });

  try {
    // Kuma attaches its handlers only after it has greeted the connection: anything sent before that is lost.
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(fail('That address did not answer like Uptime Kuma.', 503)), TIMEOUT_MS);
      socket.once('info', () => { clearTimeout(timer); resolve(); });
      socket.once('connect_error', () => { clearTimeout(timer); reject(fail('Uptime Kuma could not be reached at that address.', 503)); });
    });
    await send('login', { username, password, token: '' });
    return await work({
      monitors,
      certificates,
      version: () => version,
      add: async (monitor) => Number((await send('add', toKumaMonitor(monitor))).monitorID),
      async edit(id, monitor) {
        const current = monitors[id] || (await send('getMonitor', id)).monitor;
        // Kuma's edit replaces every field, so start from what it holds and change only ours.
        const next = toKumaMonitor(monitor);
        delete next.active;
        await send('editMonitor', { ...current, ...next, id, notificationIDList: current.notificationIDList || {} });
      },
      pause: (id) => send('pauseMonitor', id),
      resume: (id) => send('resumeMonitor', id),
      remove: (id) => send('deleteMonitor', id, false),
      beats: async (id, hours) => (await send('getMonitorBeats', id, hours)).data,
    });
  } finally {
    socket.close();
  }
}
