/**
 * Minimal WordPress REST client for AI Content Studio publishing.
 * - Auth: HTTP Basic with a WordPress Application Password (username:application-password).
 * - Every outbound call goes through parsePublicHttpUrl AND a DNS-pinned connect-time lookup (makeSafeLookup: a hostname that
 *   resolves to any non-public address is refused), so a public-looking name cannot reach the internal network.
 *   Redirects are NOT followed, so the Authorization header can never be replayed to another host.
 * - Errors are normalised to WpError { code, httpStatus, message } and every message is scrubbed of the credentials,
 *   the Basic token and Authorization headers. Nothing here logs.
 * Functions take `conn = { siteUrl, username, applicationPassword }` and `opts = { fetchImpl, timeoutMs }` (tests inject fetchImpl).
 */
import http from 'node:http';
import https from 'node:https';
import { parsePublicHttpUrl } from './url-security.js';
import { makeSafeLookup, isNonPublicIpLiteral } from './sync-crawl-fetch.js';
import { tuneOutboundNetworking } from './google-fetch.js';

export const WP_TIMEOUT_MS = 20000;
const MAX_ERROR_CHARS = 300;

export class WpError extends Error {
  constructor(message, { code = 'wp_error', httpStatus = null } = {}) {
    super(message);
    this.name = 'WpError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** Removes every secret form of the credentials from free text. */
export function redactSecrets(text, conn = {}) {
  let out = String(text ?? '');
  const pw = String(conn.applicationPassword || '');
  const user = String(conn.username || '');
  const basic = pw || user ? Buffer.from(`${user}:${pw}`).toString('base64') : '';
  if (basic) out = out.split(basic).join('[redacted]');
  const compact = pw.replace(/\s+/g, '');
  if (compact.length >= 4) {
    // the password as typed, with or without the spaces WordPress shows between its groups of four
    const esc = (c) => (/[A-Za-z0-9]/.test(c) ? c : `\\${c}`);
    out = out.replace(new RegExp(compact.split('').map(esc).join('\\s*'), 'g'), '[redacted]');
  }
  return out
    .replace(/Basic\s+[A-Za-z0-9+/=_-]{6,}/gi, 'Basic [redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/authorization["']?\s*[:=]\s*["']?[^"',\s}]+/gi, 'authorization: [redacted]');
}

const clip = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_CHARS);

/** Application passwords are shown by WordPress in groups of four; spaces are insignificant. */
export function normalizeAppPassword(value) {
  return String(value || '').replace(/\s+/g, '');
}

function validateConn(conn) {
  if (!conn || !conn.siteUrl) throw new WpError('WordPress site URL is missing.', { code: 'no_site' });
  if (!conn.username || !conn.applicationPassword) throw new WpError('WordPress username or application password is missing.', { code: 'no_credentials' });
  let base;
  try { base = parsePublicHttpUrl(conn.siteUrl, 'WordPress site URL'); } catch (e) {
    throw new WpError(e.message || 'Invalid WordPress site URL.', { code: 'invalid_site_url' });
  }
  return base;
}

function endpoint(base, path) {
  const prefix = base.pathname.replace(/\/+$/, '');
  return `${base.origin}${prefix}/wp-json/wp/v2/${path}`;
}

const MAX_RESPONSE_BYTES = 2_000_000;

/**
 * Node http(s) transport with a connect-time safe lookup. Resolves a minimal fetch-like Response ({ status, headers.get, text() }).
 * `lookupImpl` is a test seam for the DNS resolver. Redirects are returned as-is (never followed).
 */
export function safeNodeFetch(url, init = {}, { lookupImpl } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = parsePublicHttpUrl(url); } catch (e) { reject(Object.assign(new Error(e.message || 'URL not allowed'), { code: 'SSRF_BLOCKED' })); return; }
    if (isNonPublicIpLiteral(u.hostname)) { reject(Object.assign(new Error('address not allowed'), { code: 'SSRF_BLOCKED' })); return; }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: init.method || 'GET', headers: init.body ? { ...init.headers, 'Content-Length': Buffer.byteLength(init.body) } : init.headers, lookup: makeSafeLookup(lookupImpl), signal: init.signal, agent: false }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (c) => { total += c.length; if (total <= MAX_RESPONSE_BYTES) chunks.push(c); });
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode,
          headers: { get: (n) => { const v = res.headers[String(n).toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v ?? null; } },
          text: async () => text
        });
      });
    });
    req.on('error', reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

const defaultFetch = (url, init) => safeNodeFetch(url, init);

function describeHttp(status, json, conn) {
  const wpMessage = clip(redactSecrets(json?.message || '', conn));
  const wpCode = json?.code ? String(json.code).slice(0, 80) : '';
  if (status === 401) return { code: 'unauthorized', message: `WordPress rejected the credentials (HTTP 401${wpCode ? `, ${wpCode}` : ''}). Check the username and application password.` };
  if (status === 403) return { code: 'forbidden', message: `WordPress refused the request (HTTP 403${wpCode ? `, ${wpCode}` : ''}). The user may lack permission, or a security plugin / firewall blocks the REST API.` };
  if (status === 404) return { code: 'not_found', message: 'The WordPress REST API was not found at this URL (HTTP 404). Check the site URL and that permalinks / the REST API are enabled.' };
  if (status === 429) return { code: 'rate_limited', message: 'WordPress rate-limited the request (HTTP 429). Try again later.' };
  if (status >= 300 && status < 400) return { code: 'redirected', message: `The site redirected the request (HTTP ${status}). Use the final site URL (for example the https:// or www version).` };
  if (status >= 500) return { code: 'server_error', message: `WordPress returned a server error (HTTP ${status}).${wpMessage ? ` ${wpMessage}` : ''}` };
  return { code: wpCode || 'wp_error', message: `WordPress rejected the request (HTTP ${status}).${wpMessage ? ` ${wpMessage}` : ''}` };
}

/** One WordPress REST call. Resolves { status, json } for 2xx; throws WpError otherwise. */
export async function wpRequest(conn, method, path, body, { fetchImpl: injected, lookupImpl, timeoutMs = WP_TIMEOUT_MS } = {}) {
  const fetchImpl = injected || (lookupImpl ? (u, i) => safeNodeFetch(u, i, { lookupImpl }) : defaultFetch);
  const base = validateConn(conn);
  const url = endpoint(base, path);
  if (!injected) { try { await tuneOutboundNetworking(); } catch { /* tuning is best-effort */ } }
  const token = Buffer.from(`${conn.username}:${normalizeAppPassword(conn.applicationPassword)}`).toString('base64');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: { Authorization: `Basic ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), 'User-Agent': 'SEOX-Studio/1.0' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: ctrl.signal
    });
  } catch (error) {
    if (error instanceof WpError) throw error;
    if (error?.name === 'AbortError') throw new WpError(`WordPress did not answer within ${Math.round(timeoutMs / 1000)} seconds.`, { code: 'timeout' });
    const blocked = error?.code === 'SSRF_BLOCKED' || /not allowed|private|local|Invalid/i.test(String(error?.message || ''));
    throw new WpError(blocked ? clip(redactSecrets(error.message, conn)) : 'Could not reach the WordPress site (network error).', { code: blocked ? 'blocked_url' : 'network' });
  } finally {
    clearTimeout(timer);
  }

  let text = '';
  try { text = await response.text(); } catch { text = ''; }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }

  if (!response.status || response.status < 200 || response.status >= 300) {
    const d = describeHttp(response.status, json, conn);
    throw new WpError(d.message, { code: d.code, httpStatus: response.status });
  }
  if (json === null || typeof json !== 'object') {
    throw new WpError('WordPress answered with something that is not JSON (a security plugin or maintenance page may be intercepting the REST API).', { code: 'invalid_response', httpStatus: response.status });
  }
  return { status: response.status, json };
}

/** Verifies the credentials. { ok:true, user:{ id, name, canPublish } } or throws WpError. */
export async function testConnection(conn, opts) {
  const { json } = await wpRequest(conn, 'GET', 'users/me?context=edit', null, opts);
  if (!Number.isInteger(Number(json.id)) || Number(json.id) <= 0) {
    throw new WpError('WordPress did not identify the authenticated user. The credentials may not be valid for the REST API.', { code: 'invalid_response' });
  }
  const caps = json.capabilities && typeof json.capabilities === 'object' ? json.capabilities : null;
  return { ok: true, user: { id: Number(json.id), name: clip(json.name || json.slug || ''), canPublish: caps ? caps.publish_posts === true : null, canEdit: caps ? caps.edit_posts === true : null } };
}

export async function listCategories(conn, opts) {
  const { json } = await wpRequest(conn, 'GET', 'categories?per_page=100&_fields=id,name,slug', null, opts);
  return (Array.isArray(json) ? json : []).map((c) => ({ id: Number(c.id), name: clip(c.name), slug: clip(c.slug) })).filter((c) => Number.isInteger(c.id));
}

const WP_STATUSES = ['draft', 'publish', 'pending', 'private'];

function postBody({ title, content, slug, excerpt, status, categories, meta }) {
  const body = {};
  if (title != null) body.title = String(title);
  if (content != null) body.content = String(content);
  if (slug) body.slug = String(slug);
  if (excerpt != null) body.excerpt = String(excerpt);
  if (status) {
    if (!WP_STATUSES.includes(status)) throw new WpError(`Unsupported WordPress post status "${status}".`, { code: 'invalid_input' });
    body.status = status;
  }
  if (Array.isArray(categories) && categories.length) body.categories = categories.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (meta && typeof meta === 'object') body.meta = meta;
  return body;
}

/** The subset of a WordPress post we keep. Never contains credentials; trimmed. */
export function sanitizePostResponse(json) {
  const j = json && typeof json === 'object' ? json : {};
  return {
    id: j.id ?? null, link: typeof j.link === 'string' ? j.link.slice(0, 1000) : null, status: j.status ? String(j.status).slice(0, 24) : null,
    slug: j.slug ? String(j.slug).slice(0, 200) : null, date_gmt: j.date_gmt || null, modified_gmt: j.modified_gmt || null, type: j.type || null
  };
}

export async function createPost(conn, post, opts) {
  const { status, json } = await wpRequest(conn, 'POST', 'posts', postBody(post), opts);
  return { httpStatus: status, json };
}

/** Looks up an existing post by slug in any status (used to adopt a post whose create had an unknown outcome). Returns the post JSON or null. */
export async function findPostBySlug(conn, slug, opts) {
  const { json } = await wpRequest(conn, 'GET', `posts?slug=${encodeURIComponent(String(slug))}&status=any&_fields=id,link,status,slug`, null, opts);
  const list = Array.isArray(json) ? json : [];
  return list.find((p) => p && String(p.slug) === String(slug) && ['draft', 'publish', 'pending', 'future'].includes(String(p.status))) || null;
}

export async function updatePost(conn, postId, post, opts) {
  const id = Number(postId);
  if (!Number.isInteger(id) || id <= 0) throw new WpError('Invalid WordPress post id.', { code: 'invalid_input' });
  const { status, json } = await wpRequest(conn, 'POST', `posts/${id}`, postBody(post), opts);
  return { httpStatus: status, json };
}

/**
 * A CMS confirmation = HTTP 2xx AND a numeric id AND a link. Anything else is NOT a success, whatever the status code.
 * Returns { confirmed, id, link, wpStatus, reason }.
 */
export function confirmPost({ httpStatus, json }) {
  const id = Number(json?.id);
  const link = typeof json?.link === 'string' && /^https?:\/\//i.test(json.link) ? json.link : null;
  const okHttp = httpStatus >= 200 && httpStatus < 300;
  const confirmed = okHttp && Number.isInteger(id) && id > 0 && !!link;
  return { confirmed, id: confirmed ? id : null, link: confirmed ? link : null, wpStatus: json?.status ? String(json.status) : null, reason: confirmed ? null : 'WordPress answered without a post id and link, so the post is not confirmed.' };
}
