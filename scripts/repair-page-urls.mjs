// Repairs the On-Page Analyzer page registry: resolves shortlink / redirecting URLs to their real permalinks and
// re-detects page types from the live pages. Never deletes or inserts rows, and never touches reports.
//
//   node scripts/repair-page-urls.mjs            dry run: fetches and prints what would change
//   node scripts/repair-page-urls.mjs --apply    writes the changes
//   add --project=<project_id> to limit it to one project
//
// Back up project_page_urls before --apply. Safe to run again.

import fs from 'node:fs';
import { configureMysqlConnection, getPool } from '../functions/_lib/mysql.js';
import { fetchPublicHttpUrl } from '../functions/_lib/url-security.js';
import { parseCrawlText } from '../functions/_handlers/crawler-fetch.js';
import * as store from '../functions/_lib/page-urls-store.js';

const apply = process.argv.includes('--apply');
const only = process.argv.find((a) => a.startsWith('--project='))?.slice('--project='.length);
const CONCURRENCY = 2;
const PAUSE_MS = 300;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const env = { ...process.env };
for (const file of ['.env', '.env.local']) {
  try {
    for (const line of fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^(MYSQL_\w+)=(.*)$/);
      if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  } catch { /* optional */ }
}
configureMysqlConnection(env);

async function fetchOnce(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetchPublicHttpUrl(url, {
      maxRedirects: 0,
      signal: controller.signal,
      headers: { 'user-agent': 'SEOXBot/1.0 (+https://seox.local/crawler; compatible; site-audit)', accept: 'text/html,application/xhtml+xml,*/*;q=0.5' },
    });
    const contentType = response.headers.get('content-type') || '';
    const location = response.headers.get('location');
    const text = contentType.includes('html') ? (await response.text()).slice(0, 2_000_000) : '';
    const audit = text ? parseCrawlText(text, contentType, url).audit || {} : {};
    return {
      retryAfter: Number(response.headers.get('retry-after')) || 0,
      row: {
        url, status: response.status, contentType,
        redirectTo: location ? new URL(location, url).toString() : '',
        title: audit.titleText || '', canonicalUrl: audit.canonicalUrl || '', robotsMeta: audit.robotsMeta || '',
        xRobotsTag: response.headers.get('x-robots-tag') || '', signals: audit.pageSignals,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Follow a URL to the page it really is. Returns null when the site could not answer (row is left as it is). */
async function resolve(url) {
  let next = url;
  for (let hop = 0; hop < 6; hop += 1) {
    let result = await fetchOnce(next);
    if (result.row.status === 429) {
      await sleep(Math.min(120, result.retryAfter || 30) * 1000);
      result = await fetchOnce(next);
    }
    const { row } = result;
    if (row.status === 429 || row.status >= 500) return null;
    const target = store.aliasTarget(row);
    if (target) { next = target; continue; }
    // http->https or trailing-slash redirects point at the same page: keep following.
    if (row.status >= 300 && row.status < 400) {
      if (!row.redirectTo || row.redirectTo === next) return null;
      next = row.redirectTo;
      continue;
    }
    return row;
  }
  return null;
}

const [projects] = await getPool().query(
  `SELECT DISTINCT p.user_id, p.project_id, u.domain, u.full_url
     FROM project_page_urls p JOIN user_projects u
       ON u.user_id = p.user_id AND u.project_id = p.project_id COLLATE utf8mb4_general_ci`,
);

for (const project of projects) {
  if (only && project.project_id !== only) continue;
  const { user_id: userId, project_id: projectId } = project;
  const siteUrl = project.full_url || project.domain || '';
  const [rows] = await getPool().query(
    "SELECT url FROM project_page_urls WHERE user_id = ? AND project_id = ? AND last_crawl_status <> 'redirected'",
    [userId, projectId],
  );
  console.log(`\n== ${siteUrl} (${projectId}): ${rows.length} pages, ${apply ? 'APPLY' : 'dry run'}`);

  const queue = rows.map((r) => r.url);
  const resolved = [];
  let failed = 0;
  let done = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const url = queue.shift();
      try {
        const final = await resolve(url);
        if (final) resolved.push({ url, final });
        else failed += 1;
      } catch {
        failed += 1;
      }
      if ((done += 1) % 100 === 0) console.log(`  fetched ${done}/${rows.length}`);
      await sleep(PAUSE_MS);
    }
  }));

  const moved = resolved.filter(({ url, final }) => store.pageKey(url) !== store.pageKey(final.url));
  const records = new Map();
  for (const { final } of resolved) {
    const record = store.toPageRecord(final);
    if (record && store.hostAllowed(record.url, siteUrl, project.scope || 'subdomain')) records.set(record.hash, record);
  }
  const types = {};
  for (const r of records.values()) types[r.pageType] = (types[r.pageType] || 0) + 1;
  console.log(`  redirect/shortlink URLs: ${moved.length}; real pages: ${records.size}; could not fetch: ${failed}`);
  console.log(`  page types: ${JSON.stringify(types)}`);
  for (const { url, final } of moved.slice(0, 5)) console.log(`  e.g. ${url} -> ${final.url}`);

  if (!apply) continue;
  const outcome = {};
  for (const { url, final } of moved) {
    const result = await store.applyRedirect(userId, projectId, url, final.url, siteUrl);
    outcome[result] = (outcome[result] || 0) + 1;
  }
  let updated = 0;
  for (const record of records.values()) updated += (await store.refreshPage(userId, projectId, record)) ? 1 : 0;
  console.log(`  applied: ${JSON.stringify(outcome)}; pages refreshed: ${updated}`);
  console.log(`  now listed: ${JSON.stringify(await store.pageSummary(userId, projectId))}`);
}

await getPool().end();
