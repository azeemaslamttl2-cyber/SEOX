// Ubersuggest MCP (official, https://ubersuggest.com/en/mcp) as an optional External KD provider.
//
// Only documented things are used:
//   - OAuth 2.0 authorization code + PKCE (S256) with dynamic client registration, discovered from
//     <server>/.well-known/oauth-authorization-server (public client, no secret, refresh tokens).
//   - The streamable-HTTP MCP endpoint <server>/mcp, tools/call with the documented tools:
//       keyword_overview { keyword, language, locId }   search volume, CPC, SEO difficulty, paid difficulty
//       keyword_metrics  { keyword, language, locId, metric: "search_difficulty" }  updated difficulty (monthly quota)
//       location_suggest { query }                      the real Google location ID
//       auth_status / user_limits                       account tier and usage (free)
// No scraping, no cookies, no undocumented endpoints. The app never sees a password; tokens are sealed with the
// application's secret-encryption key (same as the AI provider keys) and are never sent to the browser.
// Whatever the account's plan or quota refuses is reported as such; nothing is invented and a failure keeps the
// last successful result.
import { createHash, randomBytes } from 'node:crypto';
import { openSecret, sealSecret, sealingKeyAvailable } from './ai-secrets.js';
import { normalizeKeyword } from '../../src/lib/ubersuggestAnalysis.js';

export const UB_SERVER = 'https://ubersuggest-mcp.neilpatelapi.com';
export const UB_MCP_URL = `${UB_SERVER}/mcp`;
export const UB_SCOPES = 'profile keywords utility';
export const UB_PROVIDER = 'Ubersuggest';
const PROTOCOL_VERSION = '2025-06-18';
const TIMEOUT_MS = 60_000; // keyword_metrics runs an async report and may take ~30s
const FRESH_MS = 6 * 60 * 60 * 1000; // a successful lookup this recent is reused instead of spending another search
const PENDING_MS = 15 * 60 * 1000;
const RAW_MAX = 6000;

export class UbersuggestError extends Error {
  constructor(message, { kind = 'unavailable', status } = {}) {
    super(message);
    this.name = 'UbersuggestError';
    this.kind = kind; // not_connected | reauth_required | plan | quota | unavailable | unrecognized | location
    if (status !== undefined) this.status = status;
  }
}

const b64url = (buffer) => buffer.toString('base64url');
const clip = (v, n) => String(v ?? '').slice(0, n);
const nowIso = () => new Date().toISOString();
const toSql = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');
// MySQL datetimes are stored in UTC without a zone; mysql2 may hand back a Date or a string.
const iso = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const text = String(v);
  return new Date(/Z|[+-]\d\d:?\d\d$/.test(text) ? text : `${text.replace(' ', 'T')}Z`).toISOString();
};

// ------------------------------------------------------------------------------------------------ storage

const schemaDone = new WeakMap();
export function ensureTables(db) {
  if (!schemaDone.has(db)) {
    const done = (async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS ubersuggest_mcp_connection (
        id tinyint UNSIGNED NOT NULL,
        client_id varchar(255) DEFAULT NULL,
        redirect_uri varchar(500) DEFAULT NULL,
        tokens mediumtext DEFAULT NULL,
        pending mediumtext DEFAULT NULL,
        status varchar(24) NOT NULL DEFAULT 'disconnected',
        account_info mediumtext DEFAULT NULL,
        connected_by varchar(64) DEFAULT NULL,
        connected_at datetime DEFAULT NULL,
        last_success_at datetime DEFAULT NULL,
        last_error varchar(500) DEFAULT NULL,
        last_error_at datetime DEFAULT NULL,
        updated_at datetime NOT NULL,
        PRIMARY KEY (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
      await db.query(`CREATE TABLE IF NOT EXISTS ubersuggest_keyword_metrics (
        id bigint UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id varchar(64) NOT NULL DEFAULT '',
        project_id varchar(255) NOT NULL DEFAULT '',
        keyword varchar(255) NOT NULL,
        country varchar(60) NOT NULL,
        language varchar(10) NOT NULL DEFAULT 'en',
        loc_id int DEFAULT NULL,
        external_kd decimal(6,2) DEFAULT NULL,
        search_volume bigint DEFAULT NULL,
        cpc decimal(10,4) DEFAULT NULL,
        paid_difficulty decimal(6,2) DEFAULT NULL,
        difficulty_updated tinyint(1) NOT NULL DEFAULT 0,
        provider varchar(40) NOT NULL DEFAULT 'Ubersuggest',
        status varchar(24) NOT NULL,
        error varchar(500) DEFAULT NULL,
        raw_response mediumtext DEFAULT NULL,
        retrieved_at datetime NOT NULL,
        PRIMARY KEY (id),
        KEY idx_ub_metrics_lookup (keyword(100), country, id),
        KEY idx_ub_metrics_project (user_id, project_id(100), id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    })();
    done.catch(() => schemaDone.delete(db));
    schemaDone.set(db, done);
  }
  return schemaDone.get(db);
}

async function readRow(db) {
  await ensureTables(db);
  return (await db.queryOne('SELECT * FROM ubersuggest_mcp_connection WHERE id = 1')) || null;
}

async function saveRow(db, patch) {
  await ensureTables(db);
  const existing = await db.queryOne('SELECT id FROM ubersuggest_mcp_connection WHERE id = 1');
  const entries = Object.entries({ ...patch, updated_at: toSql(Date.now()) });
  if (!existing) {
    await db.query(`INSERT INTO ubersuggest_mcp_connection (id, ${entries.map(([k]) => k).join(', ')}) VALUES (1, ${entries.map(() => '?').join(', ')})`, entries.map(([, v]) => v));
  } else {
    await db.query(`UPDATE ubersuggest_mcp_connection SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = 1`, entries.map(([, v]) => v));
  }
}

const sealJson = (value, env) => sealSecret(JSON.stringify(value), env);
const openJson = async (stored, env) => { try { return stored ? JSON.parse(await openSecret(stored, env)) : null; } catch { return null; } };

// ------------------------------------------------------------------------------------------------ OAuth

async function discover(fetchImpl) {
  const response = await fetchImpl(`${UB_SERVER}/.well-known/oauth-authorization-server`, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new UbersuggestError('Ubersuggest sign-in details could not be read.', { kind: 'unavailable', status: response.status });
  const meta = await response.json();
  if (!meta.authorization_endpoint || !meta.token_endpoint || !meta.registration_endpoint) throw new UbersuggestError('Ubersuggest sign-in details are incomplete.');
  return meta;
}

export const isValidRedirect = (uri) => {
  try {
    const url = new URL(uri);
    return url.pathname === '/api/ubersuggest-mcp/callback' && !url.search && !url.hash
      && (url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch { return false; }
};

/** Starts the connection: registers a public client (once per redirect URI) and returns the Ubersuggest sign-in URL. */
export async function beginConnect({ db, env, userId, redirectUri, fetchImpl = fetch }) {
  if (!isValidRedirect(redirectUri)) throw new UbersuggestError('Invalid redirect address.', { kind: 'unavailable' });
  if (!sealingKeyAvailable(env)) throw new UbersuggestError('No encryption key is configured, so the Ubersuggest sign-in cannot be stored safely. Set AI_KEY_ENCRYPTION_KEY and restart.', { kind: 'unavailable' });
  const meta = await discover(fetchImpl);
  const row = await readRow(db);
  let clientId = row?.client_id && row.redirect_uri === redirectUri ? row.client_id : null;
  if (!clientId) {
    const response = await fetchImpl(meta.registration_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'AI Smart SEO', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none', scope: UB_SCOPES,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.client_id) throw new UbersuggestError('Ubersuggest did not accept the connection request.', { kind: 'unavailable', status: response.status });
    clientId = body.client_id;
  }
  const verifier = b64url(randomBytes(48));
  const state = b64url(randomBytes(24));
  const url = new URL(meta.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: UB_SCOPES, state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: UB_MCP_URL,
  }).toString();
  await saveRow(db, {
    client_id: clientId, redirect_uri: redirectUri,
    pending: await sealJson({ state, verifier, userId: String(userId), startedAt: Date.now() }, env),
  });
  return { authorizeUrl: url.toString() };
}

async function tokenRequest(params, { fetchImpl }) {
  const meta = await discover(fetchImpl);
  const response = await fetchImpl(meta.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    const invalid = body?.error === 'invalid_grant' || response.status === 400 || response.status === 401;
    throw new UbersuggestError(invalid ? 'The Ubersuggest sign-in expired or was refused. Connect the account again.' : 'Ubersuggest could not be reached to sign in.', { kind: invalid ? 'reauth_required' : 'unavailable', status: response.status });
  }
  return {
    access_token: body.access_token,
    refresh_token: body.refresh_token || null,
    expires_at: Date.now() + (Number(body.expires_in) > 0 ? Number(body.expires_in) * 1000 : 3600_000),
    scope: body.scope || UB_SCOPES,
  };
}

/** Finishes the connection from the redirect. The state binds it to the admin who started it. */
export async function completeConnect({ db, env, code, state, fetchImpl = fetch }) {
  const row = await readRow(db);
  const pending = await openJson(row?.pending, env);
  if (!pending || pending.state !== state || Date.now() - pending.startedAt > PENDING_MS) {
    throw new UbersuggestError('The sign-in link expired or was not started here. Start the connection again.', { kind: 'reauth_required' });
  }
  const tokens = await tokenRequest({
    grant_type: 'authorization_code', code, redirect_uri: row.redirect_uri, client_id: row.client_id, code_verifier: pending.verifier, resource: UB_MCP_URL,
  }, { fetchImpl });
  await saveRow(db, {
    tokens: await sealJson(tokens, env), pending: null, status: 'connected', connected_by: pending.userId,
    connected_at: toSql(Date.now()), last_error: null, last_error_at: null,
  });
  return { userId: pending.userId };
}

/** The site address the admin started the connection from (stored with the redirect address): where the callback returns to. */
export async function redirectOrigin({ db }) {
  try { return new URL((await readRow(db))?.redirect_uri || '').origin; } catch { return ''; }
}

export async function disconnect({ db, env, fetchImpl = fetch }) {
  const row = await readRow(db);
  const tokens = await openJson(row?.tokens, env);
  if (tokens?.refresh_token && row?.client_id) { // best effort: tell Ubersuggest to drop the grant
    try {
      const meta = await discover(fetchImpl);
      if (meta.revocation_endpoint) await fetchImpl(meta.revocation_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token, client_id: row.client_id }).toString(), signal: AbortSignal.timeout(10_000) });
    } catch { /* the local disconnect still happens */ }
  }
  await saveRow(db, { tokens: null, pending: null, status: 'disconnected', account_info: null, connected_by: null, connected_at: null, last_error: null, last_error_at: null });
}

let refreshing = null;
async function accessToken({ db, env, fetchImpl }) {
  const row = await readRow(db);
  const tokens = await openJson(row?.tokens, env);
  if (!tokens) throw new UbersuggestError('Ubersuggest is not connected. Connect the account in Settings.', { kind: 'not_connected' });
  if (tokens.expires_at - Date.now() > 60_000) return tokens.access_token;
  if (!tokens.refresh_token) {
    await saveRow(db, { status: 'reauth_required', last_error: 'The Ubersuggest sign-in expired.', last_error_at: toSql(Date.now()) });
    throw new UbersuggestError('The Ubersuggest sign-in expired. Connect the account again in Settings.', { kind: 'reauth_required' });
  }
  refreshing ||= (async () => {
    try {
      const next = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: row.client_id, resource: UB_MCP_URL }, { fetchImpl });
      next.refresh_token ||= tokens.refresh_token;
      await saveRow(db, { tokens: await sealJson(next, env), status: 'connected' });
      return next.access_token;
    } catch (error) {
      if (error.kind === 'reauth_required') await saveRow(db, { status: 'reauth_required', last_error: clip(error.message, 500), last_error_at: toSql(Date.now()) });
      throw error;
    } finally { refreshing = null; }
  })();
  return refreshing;
}

// ------------------------------------------------------------------------------------------------ MCP client

function parseRpc(text, contentType, id) {
  const messages = [];
  if (/text\/event-stream/i.test(contentType || '')) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
      if (data) { try { messages.push(JSON.parse(data)); } catch { /* ignore a non-JSON event */ } }
    }
  } else if (text.trim()) {
    try { const parsed = JSON.parse(text); messages.push(...(Array.isArray(parsed) ? parsed : [parsed])); } catch { /* handled below */ }
  }
  return messages.find((m) => m?.id === id) || null;
}

/** Runs `work(call)` in one MCP session. `call(name, args)` -> { text, data } or throws UbersuggestError. */
export async function withSession({ db, env, fetchImpl = fetch }, work) {
  const token = await accessToken({ db, env, fetchImpl });
  let sessionId = null;
  let nextId = 1;
  const post = async (payload) => {
    const response = await fetchImpl(UB_MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION, ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const sid = response.headers?.get?.('mcp-session-id');
    if (sid) sessionId = sid;
    if (response.status === 401 || response.status === 403) {
      await saveRow(db, { status: 'reauth_required', last_error: 'Ubersuggest refused the saved sign-in.', last_error_at: toSql(Date.now()) });
      throw new UbersuggestError('Ubersuggest refused the saved sign-in. Connect the account again in Settings.', { kind: 'reauth_required', status: response.status });
    }
    if (response.status === 429) throw new UbersuggestError('Ubersuggest is rate limiting requests. Try again later.', { kind: 'quota', status: 429 });
    if (!response.ok && response.status !== 202) throw new UbersuggestError(`Ubersuggest returned HTTP ${response.status}.`, { kind: 'unavailable', status: response.status });
    return { text: await response.text(), contentType: response.headers?.get?.('content-type') || '' };
  };
  const rpc = async (method, params) => {
    const id = nextId++;
    const { text, contentType } = await post({ jsonrpc: '2.0', id, method, params });
    const message = parseRpc(text, contentType, id);
    if (!message) throw new UbersuggestError('Ubersuggest sent an unreadable reply.', { kind: 'unavailable' });
    if (message.error) throw classifyToolError(message.error.message || JSON.stringify(message.error));
    return message.result;
  };
  try {
    await rpc('initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'ai-smart-seo', version: '1.0' } });
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  } catch (error) {
    if (error instanceof UbersuggestError) throw error;
    throw new UbersuggestError('Ubersuggest could not be reached.', { kind: 'unavailable' });
  }
  const call = async (name, args) => {
    let result;
    try { result = await rpc('tools/call', { name, arguments: args }); } catch (error) {
      if (error instanceof UbersuggestError) throw error;
      throw new UbersuggestError(error?.name === 'TimeoutError' ? 'Ubersuggest took too long to answer.' : 'Ubersuggest could not be reached.', { kind: 'unavailable' });
    }
    const text = (result?.content || []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
    if (result?.isError) throw classifyToolError(text || 'The tool reported an error.');
    let data = result?.structuredContent ?? null;
    if (data === null) { try { data = JSON.parse(text); } catch { data = null; } }
    return { text, data };
  };
  return work(call);
}

export function classifyToolError(message) {
  const text = clip(message, 400);
  if (/quota|limit|exceed|too many|daily|monthly|credits/i.test(text)) return new UbersuggestError(`Ubersuggest: ${text}`, { kind: 'quota' });
  if (/plan|upgrade|subscription|not available on|permission|forbidden|not allowed/i.test(text)) return new UbersuggestError(`Ubersuggest: ${text}`, { kind: 'plan' });
  if (/unauthor|expired|login|sign in|token/i.test(text)) return new UbersuggestError('The Ubersuggest sign-in expired. Connect the account again in Settings.', { kind: 'reauth_required' });
  return new UbersuggestError(`Ubersuggest: ${text}`, { kind: 'unavailable' });
}

// ------------------------------------------------------------------------------------------------ results

const norm = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
const KEYS = {
  externalKd: ['seodifficulty', 'searchdifficulty', 'seodiff', 'organicdifficulty', 'sd', 'difficulty'],
  paidDifficulty: ['paiddifficulty', 'ppcdifficulty', 'paiddiff', 'adsdifficulty', 'pd'],
  searchVolume: ['searchvolume', 'monthlysearchvolume', 'volume', 'sv'],
  cpc: ['cpc', 'costperclick'],
};
const asNumber = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** Reads the documented metrics out of whatever JSON the tool returned. A field it cannot find stays null, never a guess. */
export function extractMetrics(data) {
  const out = { externalKd: null, paidDifficulty: null, searchVolume: null, cpc: null };
  const queue = [data];
  const seen = new Set();
  while (queue.length && seen.size < 500) {
    const node = queue.shift();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (!Array.isArray(node)) {
      const byName = new Map(Object.entries(node).map(([k, v]) => [norm(k), v]));
      for (const field of Object.keys(out)) {
        if (out[field] !== null) continue;
        for (const name of KEYS[field]) {
          const value = asNumber(byName.get(name));
          if (value !== null) { out[field] = value; break; }
        }
      }
    }
    queue.push(...(Array.isArray(node) ? node : Object.values(node)));
  }
  return out;
}

const hasAny = (metrics) => Object.values(metrics).some((v) => v !== null);

// ------------------------------------------------------------------------------------------------ keyword lookup

const locationCache = new Map();
async function resolveLocation(call, country) {
  if (locationCache.has(country)) return locationCache.get(country);
  const { data, text } = await call('location_suggest', { query: country, limit: 8 });
  const list = Array.isArray(data) ? data : Array.isArray(data?.locations) ? data.locations : Array.isArray(data?.results) ? data.results : Array.isArray(data?.items) ? data.items : [];
  const wanted = country.toLowerCase();
  const pick = (item) => {
    const id = asNumber(item?.locId ?? item?.loc_id ?? item?.id ?? item?.locationId ?? item?.location_id);
    const label = String(item?.name ?? item?.label ?? item?.canonicalName ?? item?.title ?? item?.text ?? '').toLowerCase();
    return id !== null ? { id, label } : null;
  };
  const candidates = list.map(pick).filter(Boolean);
  const found = candidates.find((c) => c.label === wanted) || candidates.find((c) => c.label.startsWith(wanted)) || null;
  if (!found) throw new UbersuggestError(`Ubersuggest could not match the location "${country}" (${clip(text, 120) || 'no matches'}). No location ID was guessed.`, { kind: 'location' });
  locationCache.set(country, found.id);
  return found.id;
}

async function recordMetrics(db, row) {
  try {
    await ensureTables(db);
    await db.query(
      `INSERT INTO ubersuggest_keyword_metrics (user_id, project_id, keyword, country, language, loc_id, external_kd, search_volume, cpc, paid_difficulty, difficulty_updated, provider, status, error, raw_response, retrieved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.userId || '', clip(row.projectId, 255), clip(row.keyword, 255), clip(row.country, 60), row.language, row.locId ?? null, row.externalKd ?? null, row.searchVolume ?? null, row.cpc ?? null, row.paidDifficulty ?? null, row.difficultyUpdated ? 1 : 0, UB_PROVIDER, row.status, row.error ? clip(row.error, 500) : null, row.raw ? clip(row.raw, RAW_MAX) : null, toSql(row.retrievedAt)],
    );
  } catch { /* history is best effort; the live result is still returned */ }
}

const shapeRow = (r) => ({
  country: r.country,
  externalKd: r.external_kd === null ? null : Number(r.external_kd),
  searchVolume: r.search_volume === null ? null : Number(r.search_volume),
  cpc: r.cpc === null ? null : Number(r.cpc),
  paidDifficulty: r.paid_difficulty === null ? null : Number(r.paid_difficulty),
  language: r.language, locId: r.loc_id === null ? null : Number(r.loc_id),
  retrievedAt: iso(r.retrieved_at),
  difficultyUpdated: Boolean(r.difficulty_updated),
});

export async function lastSuccessfulMetrics(db, keyword, country) {
  try {
    await ensureTables(db);
    const row = await db.queryOne(
      `SELECT * FROM ubersuggest_keyword_metrics WHERE keyword = ? AND country = ? AND status = 'ok' ORDER BY id DESC LIMIT 1`,
      [clip(keyword, 255), country],
    );
    return row ? shapeRow(row) : null;
  } catch { return null; }
}

/**
 * External metrics for a keyword. Always resolves { provider, status, message, data, retained, cached }:
 *   status 'ok'      fresh values (or a successful lookup from the last 6 hours, `cached`)
 *   otherwise        why not; `data` is the last successful result when there is one (`retained`), else null.
 */
export async function ubersuggestMetrics({ keyword, country, language = 'en', updateDifficulty = false, userId = '', projectId = '' }, { db, env = {}, fetchImpl = fetch, now = Date.now, freshMs = FRESH_MS } = {}) {
  const base = { provider: UB_PROVIDER, status: 'ok', message: null, data: null, retained: false, cached: false, updateRequested: Boolean(updateDifficulty) };
  if (!db) return { ...base, status: 'not_connected', message: 'Ubersuggest is not connected.' };
  const kw = clip(String(keyword || '').replace(/\s+/g, ' ').trim(), 255);
  try {
    const row = await readRow(db);
    if (!row?.tokens) return { ...base, status: 'not_connected', message: 'Ubersuggest is not connected. Connect the account in Settings > Ubersuggest to get External KD, volume and CPC.' };

    const last = await lastSuccessfulMetrics(db, kw, country);
    if (last && !updateDifficulty && now() - new Date(last.retrievedAt).getTime() < freshMs) return { ...base, data: last, cached: true };

    const result = await withSession({ db, env, fetchImpl }, async (call) => {
      const locId = await resolveLocation(call, country);
      const overview = await call('keyword_overview', { keyword: kw, language, locId });
      let metrics = extractMetrics(overview.data);
      let raw = overview.text;
      let updated = false;
      if (updateDifficulty) {
        const report = await call('keyword_metrics', { keyword: kw, language, locId, metric: 'search_difficulty' });
        const fresh = extractMetrics(report.data);
        if (fresh.externalKd !== null) { metrics = { ...metrics, externalKd: fresh.externalKd }; updated = true; }
        raw = `${raw}\n---\n${report.text}`;
      }
      if (!hasAny(metrics)) throw Object.assign(new UbersuggestError('Ubersuggest returned data this app could not read (no difficulty, volume or CPC found). Nothing was shown.', { kind: 'unrecognized' }), { raw });
      return { metrics, raw, locId, updated };
    });

    const retrievedAt = new Date(now());
    await recordMetrics(db, { userId, projectId, keyword: kw, country, language, locId: result.locId, ...result.metrics, difficultyUpdated: result.updated, status: 'ok', raw: result.raw, retrievedAt });
    await saveRow(db, { status: 'connected', last_success_at: toSql(retrievedAt), last_error: null, last_error_at: null });
    return { ...base, data: { ...result.metrics, language, locId: result.locId, retrievedAt: retrievedAt.toISOString(), difficultyUpdated: result.updated } };
  } catch (error) {
    const kind = error instanceof UbersuggestError ? error.kind : 'unavailable';
    const message = error instanceof UbersuggestError ? error.message : 'Ubersuggest lookup failed.';
    await recordMetrics(db, { userId, projectId, keyword: kw, country, language, status: kind, error: message, raw: error?.raw, retrievedAt: new Date(now()) });
    try { await saveRow(db, { ...(kind === 'reauth_required' ? { status: 'reauth_required' } : {}), last_error: clip(message, 500), last_error_at: toSql(now()) }); } catch { /* ignore */ }
    const last = await lastSuccessfulMetrics(db, kw, country);
    return { ...base, status: kind, message, data: last, retained: Boolean(last) };
  }
}

// ------------------------------------------------------------------------------------------------ settings / status

// ------------------------------------------------------------------------------------------------ per-keyword KD (Content Writer suggestions)

export const KEYWORD_KD_TTL_MS = 30 * 24 * 60 * 60 * 1000; // a looked-up keyword is reused for 30 days
const QUOTA_PAUSE_MS = 10 * 60 * 1000;
const inflight = new Map();
let quotaPausedUntil = 0;

/**
 * KD (and volume, CPC, paid difficulty) for ONE suggestion keyword, as the user ticks it. A keyword looked up in the last
 * 30 days is answered from the database; the same keyword asked twice at once shares one provider call; once the
 * provider reports its quota is used up, no further paid calls are made for 10 minutes. The difficulty report
 * (keyword_metrics) is never requested here: it uses a separate monthly quota.
 */
export async function keywordKd({ keyword, country, language = 'en', userId = '', projectId = '', refresh = false }, { db, env = {}, fetchImpl = fetch, now = Date.now } = {}) {
  const kw = normalizeKeyword(keyword).slice(0, 255);
  if (!kw) return { provider: UB_PROVIDER, status: 'failed', message: 'Empty keyword.', data: null };
  const key = `${country}|${language}|${kw}|${refresh ? 'fresh' : ''}`;
  if (inflight.has(key)) return inflight.get(key);
  if (quotaPausedUntil > now() && db) {
    const last = await lastSuccessfulMetrics(db, kw, country);
    if (last && now() - new Date(last.retrievedAt).getTime() < KEYWORD_KD_TTL_MS) return { provider: UB_PROVIDER, status: 'ok', message: null, data: last, retained: false, cached: true };
    return { provider: UB_PROVIDER, status: 'quota', message: 'Ubersuggest reported its search limit was reached. Lookups are paused for a few minutes; use Retry later.', data: last, retained: Boolean(last), cached: false };
  }
  const work = ubersuggestMetrics({ keyword: kw, country, language, userId, projectId }, { db, env, fetchImpl, now, freshMs: refresh ? 0 : KEYWORD_KD_TTL_MS })
    .then((result) => { if (result.status === 'quota') quotaPausedUntil = now() + QUOTA_PAUSE_MS; return result; })
    .finally(() => inflight.delete(key));
  inflight.set(key, work);
  return work;
}

/** Test hook: forget the quota pause and in-flight lookups. */
export function resetKeywordKdState() { quotaPausedUntil = 0; inflight.clear(); }

/** Saved results only (no provider call): { [original keyword]: data } for keywords looked up in the last 30 days. */
export async function cachedKeywordKd({ keywords, country }, { db, now = Date.now }) {
  const out = {};
  const wanted = new Map();
  for (const original of (keywords || []).slice(0, 300)) {
    const kw = normalizeKeyword(original).slice(0, 255);
    if (kw) wanted.set(kw, [...(wanted.get(kw) || []), original]);
  }
  if (!wanted.size) return out;
  await ensureTables(db);
  const rows = await db.query(
    `SELECT * FROM ubersuggest_keyword_metrics WHERE country = ? AND status = 'ok' AND keyword IN (${[...wanted.keys()].map(() => '?').join(', ')}) ORDER BY id DESC`,
    [country, ...wanted.keys()],
  );
  const seen = new Set();
  for (const row of rows) {
    const kw = normalizeKeyword(row.keyword);
    if (seen.has(kw) || !wanted.has(kw)) continue;
    const data = shapeRow(row);
    if (now() - new Date(data.retrievedAt).getTime() >= KEYWORD_KD_TTL_MS) continue;
    seen.add(kw);
    for (const original of wanted.get(kw)) out[original] = { ...data, provider: UB_PROVIDER };
  }
  return out;
}

/** Connection status for Settings. Never contains a token. */
export async function getStatus({ db, env }) {
  const row = await readRow(db);
  const connected = Boolean(row?.tokens);
  let account = null;
  try { account = row?.account_info ? JSON.parse(row.account_info) : null; } catch { account = null; }
  return {
    provider: UB_PROVIDER,
    encryptionReady: sealingKeyAvailable(env),
    status: connected ? (row.status || 'connected') : 'disconnected',
    connected,
    connectedAt: iso(row?.connected_at),
    lastSuccessAt: iso(row?.last_success_at),
    lastError: row?.last_error || null,
    lastErrorAt: iso(row?.last_error_at),
    account,
    notes: 'Search volume, CPC and difficulty come from your Ubersuggest plan; the plan decides how much data is returned and how many searches you have per day.',
  };
}

/** Test connection: the free auth_status and user_limits tools. Keeps what they say about the plan. */
export async function testConnection({ db, env, fetchImpl = fetch }) {
  try {
    const info = await withSession({ db, env, fetchImpl }, async (call) => {
      const auth = await call('auth_status', {});
      let limits = { text: '', data: null };
      try { limits = await call('user_limits', {}); } catch (error) { if (error.kind === 'reauth_required') throw error; }
      return { auth, limits };
    });
    const usage = info.limits.data?.usage?.account;
    const account = {
      checkedAt: nowIso(),
      authStatus: clip(info.auth.text, 600),
      tier: info.auth.data?.tier ?? info.auth.data?.plan ?? info.auth.data?.accountTier ?? null,
      usage: usage && typeof usage === 'object' ? Object.fromEntries(Object.entries(usage).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => [k, { used: asNumber(v.used), limit: asNumber(v.limit) }])) : null,
      limitsText: usage ? null : clip(info.limits.text, 1200),
    };
    await saveRow(db, { status: 'connected', account_info: JSON.stringify(account), last_success_at: toSql(Date.now()), last_error: null, last_error_at: null });
    return { ok: true, account };
  } catch (error) {
    const message = error instanceof UbersuggestError ? error.message : 'The connection test failed.';
    if (error?.kind !== 'not_connected') await saveRow(db, { last_error: clip(message, 500), last_error_at: toSql(Date.now()) }).catch(() => {});
    return { ok: false, kind: error?.kind || 'unavailable', message };
  }
}
