// Calls the local MinHash service (minhash-service/server.py). Unlike the optional NLP service, a similarity result
// cannot be produced without it, so failures are reported.
//   MINHASH_SERVICE_URL (default http://127.0.0.1:8766), MINHASH_TOKEN
const DEFAULT_URL = 'http://127.0.0.1:8766';

export class MinhashUnavailableError extends Error {
  constructor(message = 'The similarity service is not available. Try again in a few minutes.') {
    super(message);
    this.status = 503;
  }
}

async function call(path, body, { env = process.env, fetchImpl = fetch, timeoutMs }) {
  const base = String(env?.MINHASH_SERVICE_URL || DEFAULT_URL).replace(/\/+$/, '');
  let response;
  try {
    response = await fetchImpl(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(env?.MINHASH_TOKEN ? { 'X-MinHash-Token': String(env.MINHASH_TOKEN) } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new MinhashUnavailableError();
  }
  if (!response.ok) throw new MinhashUnavailableError(`The similarity service refused the request (HTTP ${response.status}).`);
  return response.json();
}

export const analyze = (payload, options = {}) => call('/analyze', payload, { timeoutMs: 10 * 60_000, ...options });
export const compare = (payload, options = {}) => call('/compare', payload, { timeoutMs: 60_000, ...options });
export const health = (options = {}) => call('/health', null, { timeoutMs: 3000, ...options });
