// Talks to the local ClamAV daemon (clamd) over its Unix socket. The socket is never reachable from the network.
// Files are streamed to clamd with INSTREAM, so nothing downloaded is ever written to disk or executed.
import net from 'node:net';

export const CLAMD_SOCKET = () => process.env.CLAMAV_SOCKET || '/var/run/clamav/clamd.ctl';
export const MAX_STREAM_BYTES = 25 * 1024 * 1024; // matches clamd StreamMaxLength
// String.raw keeps the backslash: in a normal string "\P" silently becomes "P" and the text is no longer the EICAR file.
export const EICAR = String.raw`X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`;

/** Sends one z-terminated command (with optional streamed payload) and returns clamd's reply text. */
function talk(command, payload, { socketPath = CLAMD_SOCKET(), timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const chunks = [];
    let settled = false;
    const done = (error, value) => { if (settled) return; settled = true; socket.destroy(); error ? reject(error) : resolve(value); };
    socket.setTimeout(timeoutMs, () => done(Object.assign(new Error('ClamAV did not answer in time.'), { code: 'CLAMD_TIMEOUT' })));
    socket.on('error', (error) => done(Object.assign(new Error('ClamAV is not reachable.'), { code: 'CLAMD_UNAVAILABLE', cause: error })));
    socket.on('data', (data) => chunks.push(data));
    socket.on('end', () => done(null, Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim()));
    socket.on('connect', () => {
      socket.write(`z${command}\0`);
      if (payload) {
        for (let at = 0; at < payload.length; at += 64 * 1024) {
          const part = payload.subarray(at, Math.min(payload.length, at + 64 * 1024));
          const size = Buffer.alloc(4); size.writeUInt32BE(part.length);
          socket.write(size); socket.write(part);
        }
        socket.write(Buffer.alloc(4)); // zero-length chunk ends the stream
      }
    });
  });
}

export async function ping(options) { return (await talk('PING', null, { timeoutMs: 5000, ...options })) === 'PONG'; }

/** "ClamAV 1.5.5/28207/Thu Dec 10 11:26:00 2026" → engine, signature database number and date. */
export async function version(options) {
  const text = await talk('VERSION', null, { timeoutMs: 5000, ...options });
  const [engine, db, date] = text.replace(/^ClamAV\s+/i, '').split('/');
  const updated = date ? new Date(`${date} UTC`) : null;
  return { text, engine: engine || '', dbVersion: db || '', dbUpdatedAt: updated && Number.isFinite(updated.getTime()) ? updated : null };
}

/** Classifies clamd's reply. result: clean | infected | error (limits and encrypted archives are reported separately). */
export function parseReply(reply) {
  const text = String(reply || '').replace(/^stream:\s*/, '').trim();
  if (text === 'OK') return { result: 'clean' };
  if (/ERROR$/.test(text)) return { result: 'error', message: text.replace(/\s*ERROR$/, '').slice(0, 200) };
  const found = text.match(/^(.+?)\s+FOUND$/);
  if (found) return { result: 'infected', signature: found[1].slice(0, 200) };
  return { result: 'error', message: text.slice(0, 200) || 'Unexpected ClamAV reply' };
}

export async function scanBuffer(buffer, options) {
  if (buffer.length > MAX_STREAM_BYTES) return { result: 'error', message: 'File is larger than the scanner accepts.' };
  return parseReply(await talk('INSTREAM', buffer, { timeoutMs: 120_000, ...options }));
}

/** What a detection means. Only real signatures are "confirmed"; heuristics are marked as suspicious indicators. */
export function classify(signature) {
  const name = String(signature || '');
  if (/EICAR/i.test(name)) return { category: 'malware', severity: 'informational', confirmed: true, test: true };
  if (/^Heuristics\.Encrypted/i.test(name)) return { category: 'encrypted', severity: 'informational', confirmed: false };
  if (/^Heuristics\.Limits/i.test(name)) return { category: 'unsupported', severity: 'informational', confirmed: false };
  if (/^PUA\./i.test(name)) return { category: 'pua', severity: 'medium', confirmed: true };
  if (/^(Heuristics|Heuristic)\./i.test(name) || /^Suspicious/i.test(name)) return { category: 'suspicious', severity: 'low', confirmed: false };
  if (/Trojan|Backdoor|Webshell|Ransom|Downloader|Dropper|Exploit|Miner/i.test(name)) return { category: 'trojan', severity: 'critical', confirmed: true };
  if (/Virus|Worm|Infector/i.test(name)) return { category: 'virus', severity: 'critical', confirmed: true };
  return { category: 'malware', severity: 'high', confirmed: true };
}

export async function health() {
  try {
    if (!(await ping())) return { ok: false, error: 'ClamAV did not answer.' };
    const v = await version();
    const ageHours = v.dbUpdatedAt ? (Date.now() - v.dbUpdatedAt.getTime()) / 3_600_000 : null;
    return { ok: true, engine: v.engine, dbVersion: v.dbVersion, dbUpdatedAt: v.dbUpdatedAt, dbAgeHours: ageHours === null ? null : Math.round(ageHours), dbOutdated: ageHours !== null && ageHours > 72 };
  } catch (error) {
    return { ok: false, error: error?.message || 'ClamAV is not reachable.' };
  }
}

/** Streams the standard EICAR test string through the real scanner. It must be detected. */
export async function selfTest() {
  const reply = await scanBuffer(Buffer.from(EICAR));
  return { detected: reply.result === 'infected', signature: reply.signature || null, result: reply.result };
}
