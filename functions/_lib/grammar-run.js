// One grammar scan: find and read the website's pages (the similarity scan's reader), then check the pages whose
// text changed. Text repeated across the site is checked once, on its own row, instead of once per page.
import * as realStore from './grammar-store.js';
import * as realEngine from './grammar-engine.js';
import { fetchPage } from './sync-crawl-fetch.js';
import { discover, readPage, readRobots, hostOf, MAX_PAGES, DEFAULT_PAGES } from './minhash-run.js';
import { prepareDocuments, sha, wordCount } from './minhash-text.js';
import { getRender } from './render-store.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CONCURRENCY = 4;
export const TEMPLATE_SUFFIX = '#shared-template-text';

/** Blocks that prepareDocuments removed from pages as boilerplate, once each. */
export function templateBlocks(stored, prepared) {
  const kept = new Map(prepared.map((d) => [d.id, new Set(d.text.split('\n').map((b) => b.toLowerCase()))]));
  const removed = new Map();
  for (const doc of stored) {
    for (const block of doc.blocks) if (!kept.get(doc.id)?.has(block.toLowerCase())) removed.set(block.toLowerCase(), block);
  }
  return [...removed.values()];
}

async function checkStored(job, origin, { db, store, engine, env, beat }) {
  const language = job.options.language || 'auto';
  const engineVersion = await engine.version({ env });
  const dictionary = await store.dictionary(db, job.userId, job.projectId);
  const stored = await store.loadCheckable(db, job.userId, job.projectId);
  const { documents } = prepareDocuments(stored);
  const byId = new Map(stored.map((d) => [d.id, d]));
  const queue = documents.map((d) => ({ id: d.id, text: d.text, oldKey: byId.get(d.id).checkKey }));

  const repeated = templateBlocks(stored, documents);
  if (repeated.length) {
    const url = `${origin}/${TEMPLATE_SUFFIX}`;
    const text = repeated.join('\n').slice(0, 30_000);
    await store.savePage(db, { userId: job.userId, projectId: job.projectId, url, status: 'template', title: 'Shared template text (repeated on most pages)' });
    queue.push({ id: await store.findPage(db, job.userId, job.projectId, url), text, oldKey: null });
  }

  let done = 0;
  let reused = 0;
  let unsupported = 0;
  let errors = 0;
  if (!(await store.saveCheckProgress(db, job.id, 0, queue.length))) return null;
  for (const page of queue) {
    const checkKey = sha(`${engineVersion}|${language}|${page.text}`);
    if (page.oldKey === checkKey) reused += 1;
    else {
      try {
        const result = await engine.checkText(page.text, { language, env });
        await store.saveFindings(db, { userId: job.userId, projectId: job.projectId, pageId: page.id, text: page.text, language: result.language, checkKey, issues: engine.applyDictionary(result.issues, dictionary) });
      } catch (error) {
        if (error?.status === 503) throw error;
        if (error?.status === 422) unsupported += 1; else errors += 1;
        // No findings is the truth for a page that cannot be checked; the key stops it being retried until it changes.
        await store.saveFindings(db, { userId: job.userId, projectId: job.projectId, pageId: page.id, text: page.text, language: error?.status === 422 ? 'unsupported' : 'error', checkKey: error?.status === 422 ? checkKey : null, issues: [] });
      }
    }
    done += 1;
    await beat();
    if (!(await store.saveCheckProgress(db, job.id, done, queue.length))) return null;
  }
  return { checked: done - reused, reused, unsupported, errors, engineVersion, words: documents.reduce((sum, d) => sum + wordCount(d.text), 0) };
}

export async function runScan(job, deps = {}) {
  const { db = realStore.defaultDb, store = realStore, engine = realEngine, fetchImpl = fetchPage, render = getRender, beat = async () => {}, env = process.env } = deps;
  const cancelled = async () => { await store.endJob(db, job.id, 'cancelled'); return { status: 'cancelled' }; };
  try {
    const project = await db.queryOne('SELECT domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [job.userId, job.projectId]);
    const siteUrl = project?.full_url || project?.domain || '';
    const site = hostOf(siteUrl);
    if (!site) throw new Error('This project has no website address.');
    const max = Math.min(MAX_PAGES, Math.max(1, Number(job.options.maxPages) || DEFAULT_PAGES));
    const origin = new URL(siteUrl.startsWith('http') ? siteUrl : `https://${siteUrl}`).origin;
    const robots = await readRobots(origin, fetchImpl);
    const context = { db, store, siteUrl, site, origin, robots, fetchImpl, render, max };
    if (!job.urls) job.urls = job.scanType === 'recheck' ? await store.knownUrls(db, job.userId, job.projectId) : await discover(job, context);
    const queued = new Set(job.urls.map(sha));

    const delay = Math.min(10_000, robots.crawlDelayMs || 0);
    const width = delay ? 1 : CONCURRENCY;
    while (job.processed < job.urls.length) {
      const batch = job.urls.slice(job.processed, job.processed + width);
      const results = await Promise.all(batch.map((url) => readPage(url, job, context).catch(async (error) => {
        await store.savePage(db, { userId: job.userId, projectId: job.projectId, url, status: 'failed', reason: error?.message });
        return { links: [], failed: true };
      })));
      for (const result of results) {
        if (result.failed) job.failed += 1;
        if (job.scanType !== 'site') continue;
        for (const link of result.links) {
          if (job.urls.length >= max) break;
          if (!queued.has(sha(link))) { queued.add(sha(link)); job.urls.push(link); }
        }
      }
      job.processed += batch.length;
      await beat();
      if (!(await store.saveProgress(db, job))) return cancelled();
      if (delay) await sleep(delay);
    }

    const outcome = await checkStored(job, origin, { db, store, engine, env, beat });
    if (!outcome) return cancelled();
    // The totals at the end of each scan are the history that later scans are compared with.
    const summary = { ...outcome, ...(await store.totals(db, job.userId, job.projectId)) };
    await store.endJob(db, job.id, 'completed', { summary });
    return { status: 'completed', summary };
  } catch (error) {
    console.error(`Grammar scan ${job.id} failed:`, error?.message || error);
    await store.endJob(db, job.id, 'failed', { error: String(error?.message || 'The scan failed') });
    return { status: 'failed' };
  }
}
