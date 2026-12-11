// The only place that talks to Moz. JSON-RPC 2.0 over POST https://api.moz.com/jsonrpc with the x-moz-token header.
// The token goes into that header and nowhere else: never into a log line, an error message or a response.
import { randomUUID } from 'node:crypto';
import { googleFetch } from './google-fetch.js';

export const MOZ_ENDPOINT = 'https://api.moz.com/jsonrpc';
const TIMEOUT_MS = 20_000;
// Waited before a retry. Only "Moz did not process this" answers are retried, so a retry cannot spend rows twice.
const RETRY_DELAYS_MS = [3_000, 11_000];

export class MozError extends Error {
  /** kind: auth | permission | quota | rate_limited | invalid_request | unavailable | bad_response */
  constructor(kind, message, status = 502) {
    super(message);
    this.name = 'MozError';
    this.kind = kind;
    this.status = status;
    this.code = `MOZ_${kind.toUpperCase()}`;
  }
}

const MESSAGES = {
  auth: 'Moz did not accept the API token.',
  permission: 'This Moz API token is not allowed to make that request.',
  quota: 'The Moz API quota for this token is used up.',
  rate_limited: 'Moz is limiting how fast requests can be sent. Please try again in a moment.',
  invalid_request: 'Moz rejected the request.',
  unavailable: 'The Moz API service could not be reached.',
  bad_response: 'Moz sent a reply that could not be read.',
};
const HTTP_FOR = { auth: 422, permission: 403, quota: 429, rate_limited: 429, invalid_request: 400, unavailable: 502, bad_response: 502 };
export const mozError = (kind, detail = '') =>
  new MozError(kind, detail ? `${MESSAGES[kind]} ${detail}` : MESSAGES[kind], HTTP_FOR[kind]);

const QUOTA_WORDS = /quota|insufficient (rows|credits)|row limit|rows? (limit )?exceeded|out of rows/i;

export function classify(httpStatus, rpcError) {
  const status = Number(rpcError?.httpStatus || httpStatus || 0);
  const text = String(rpcError?.message || '');
  if (status === 401 || rpcError?.code === -32651) return 'auth';
  if (status === 402 || QUOTA_WORDS.test(text)) return 'quota';
  if (status === 403) return 'permission';
  if (status === 429) return 'rate_limited';
  if (status >= 500 || (rpcError && rpcError.code === -32603)) return 'unavailable';
  return 'invalid_request';
}

/** Moz's own wording, shortened and with anything resembling the token removed, for invalid-request errors only. */
function safeDetail(kind, rpcError, token) {
  if (kind !== 'invalid_request') return '';
  let text = String(rpcError?.message || '');
  if (token) text = text.split(token).join('***');
  return text.replace(/[A-Za-z0-9+/=_-]{24,}/g, '***').slice(0, 160);
}

// One queue per credential, so one token never has two requests closer than minIntervalMs.
const queues = new Map();
async function pace(paceKey, minIntervalMs, sleep, clock) {
  if (!paceKey || !(minIntervalMs > 0)) return;
  const previous = queues.get(paceKey) || Promise.resolve(0);
  const turn = previous.then(async (lastAt) => {
    const wait = lastAt + minIntervalMs - clock();
    if (wait > 0) await sleep(wait);
    return clock();
  });
  queues.set(paceKey, turn);
  await turn;
}

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function mozRpc({
  token, method, data, fetchImpl, sleep = realSleep, clock = Date.now,
  timeoutMs = TIMEOUT_MS, paceKey = '', minIntervalMs = 0,
}) {
  if (!token) throw mozError('auth');
  const send = fetchImpl || ((url, init) => googleFetch(url, init, { timeoutMs, retries: 0, label: 'Moz API' }));
  // Moz rejects a request id shorter than 24 characters.
  const id = randomUUID();
  const body = JSON.stringify({ jsonrpc: '2.0', id, method, params: { data } });

  for (let attempt = 0; ; attempt += 1) {
    await pace(paceKey, minIntervalMs, sleep, clock);
    let response;
    try {
      response = await send(MOZ_ENDPOINT, {
        method: 'POST',
        headers: { 'x-moz-token': token, 'Content-Type': 'application/json' },
        body,
      });
    } catch {
      // Not retried: after a timeout Moz may already have counted the rows.
      throw mozError('unavailable');
    }
    let payload = null;
    try { payload = await response.json(); } catch { /* handled below */ }

    if (response.ok && payload && !payload.error) {
      if (payload.result === undefined) {
        // Brand Authority has been documented without the `result` wrapper.
        if (payload.site_metrics) return payload;
        throw mozError('bad_response');
      }
      return payload.result;
    }
    if (response.ok && !payload) throw mozError('bad_response');

    const kind = classify(response.status, payload?.error);
    const retryable = kind === 'rate_limited' || [502, 503, 504].includes(response.status);
    if (retryable && attempt < RETRY_DELAYS_MS.length) {
      await sleep(RETRY_DELAYS_MS[attempt]);
      continue;
    }
    throw mozError(kind, safeDetail(kind, payload?.error, token));
  }
}
