// Content Writer keyword difficulty: the pieces shared by the panel and the server, and the API client.

export const KD_COUNTRIES = ['Pakistan', 'United States', 'United Kingdom', 'India', 'United Arab Emirates', 'Saudi Arabia', 'Canada', 'Australia'];

const ENDINGS = { pk: 'Pakistan', uk: 'United Kingdom', in: 'India', ae: 'United Arab Emirates', sa: 'Saudi Arabia', ca: 'Canada', au: 'Australia' };

export function defaultCountry(domainOrUrl) {
  const text = String(domainOrUrl || '').trim().toLowerCase();
  const host = text.replace(/^[a-z]+:\/\//, '').split(/[/?#:]/)[0];
  return ENDINGS[host.split('.').pop()] || 'United States';
}

export function isHomeUrl(url) {
  try { return new URL(url).pathname.replace(/\/+$/, '') === ''; } catch { return false; }
}

/** The competitor URLs counted when there is no live search result: ticks override "inner pages yes, home pages no". */
export function rankingUrls(competitors, ticks = {}) {
  return (competitors || []).map((u) => String(u || '').trim()).filter(Boolean)
    .filter((url) => ticks[url] ?? !isHomeUrl(url));
}

function csvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}

/** { entries: { urlOrDomain: referringDomains }, skipped, error } */
export function parseBacklinkCsv(text) {
  const [header, ...rows] = csvRows(text);
  const none = (error) => ({ entries: {}, skipped: 0, error });
  if (!header) return none('The file is empty.');
  const names = header.map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ''));
  const target = names.findIndex((h) => ['url', 'domain', 'target', 'page', 'address'].includes(h));
  const count = names.findIndex((h) => ['referringdomains', 'refdomains', 'linkingdomains', 'domains'].includes(h));
  if (target < 0 || count < 0) return none('The file needs a "url" or "domain" column and a "referring domains" column.');
  const entries = {};
  let skipped = 0;
  for (const row of rows.slice(0, 500)) {
    const key = String(row[target] || '').trim();
    const raw = String(row[count] || '').replace(/[,\s]/g, '');
    if (!key || !/^\d+$/.test(raw)) { skipped += 1; continue; }
    entries[key] = Number(raw);
  }
  return { entries, skipped, error: Object.keys(entries).length ? null : 'No usable rows were found.' };
}

// ---------------------------------------------------------------- API client

async function request(url, init) {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error || `Keyword difficulty request failed (HTTP ${response.status}).`);
  return body;
}

const query = ({ projectId, articleId }, extra = {}) => `/api/content/writer-kd?${new URLSearchParams({ projectId, articleId, ...extra })}`;

export const fetchKd = async (ids, id) => (await request(query(ids, id ? { id: String(id) } : {}))).run;
export const fetchKdHistory = async (ids) => (await request(query(ids, { history: '1' }))).runs;
export const startKd = (input) => request('/api/content/writer-kd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'analyze', ...input }) });

/** Polls `read` until the run is no longer "running". */
export async function waitForKd(read, { delay = 3000, attempts = 200, signal } = {}) {
  for (let i = 0; i < attempts; i += 1) {
    const run = await read();
    if (signal?.aborted) return null;
    if (run && run.status !== 'running') return run;
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (signal?.aborted) return null;
  }
  throw new Error('The analysis is still running. Reopen this step to check again.');
}
