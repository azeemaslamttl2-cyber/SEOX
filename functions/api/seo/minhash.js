// Page similarity API. Session auth, project ownership on every call. Scans only queue work; the worker does it.
//   GET    /api/seo/minhash/health
//   GET    /api/seo/minhash/overview | results | results/:id | clusters | clusters/:id | pages | jobs/:id   ?projectId=
//   POST   /api/seo/minhash/scan | scan-bulk | recheck | jobs/:id/cancel | results/:id/explain | documents/:id/restore
//   DELETE /api/seo/minhash/documents/:id    excludes the page from comparisons (reversible; nothing is deleted)
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssertProjectAccess } from '../../_lib/studio-access.js';
import { consumeRateLimit as realConsumeRateLimit, getHeartbeat as realGetHeartbeat } from '../../_lib/rate-limit.js';
import * as realStore from '../../_lib/minhash-store.js';
import * as realClient from '../../_lib/minhash-client.js';
import { classify, recommend, BANDS } from '../../_lib/minhash-text.js';
import { cleanUrl, hostOf, DEFAULTS, DEFAULT_PAGES, MAX_PAGES } from '../../_lib/minhash-run.js';
import { searchConflicts as realSearchConflicts, explainPair } from '../../_lib/minhash-insight.js';

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const clamp = (value, low, high, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Math.min(high, Math.max(low, Number(value))) : fallback);

export function scanOptions(body) {
  return {
    maxPages: Math.round(clamp(body.maxPages, 2, MAX_PAGES, DEFAULT_PAGES)),
    threshold: clamp(body.threshold, 0.25, 1, DEFAULTS.threshold),
    shingleSize: Math.round(clamp(body.shingleSize, 1, 10, DEFAULTS.shingleSize)),
    numPerm: DEFAULTS.numPerm,
  };
}

const withPages = (match, pages, conflicts) => {
  const source = pages.get(match.sourceId);
  const matched = pages.get(match.matchedId);
  if (!source || !matched) return null;
  const shared = conflicts ? conflicts(source.url, matched.url) : null;
  return {
    ...match, source, matched,
    classification: classify(match.score),
    recommendation: recommend({ score: match.score, identical: match.identical, source, matched }),
    searchConflicts: shared || [],
    searchDataAvailable: Boolean(conflicts),
  };
};

export async function handleMinhash({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, DELETE, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const reply = (body, status = 200) => jsonResponse(body, status, headers);
  const store = deps.store || realStore;
  const client = deps.client || realClient;
  try {
    const user = await (deps.requireUser || realRequireUser)(request, env);
    if (!user?.uid) return reply({ error: 'Unauthorized' }, 401);
    const db = deps.db || store.defaultDb;
    const url = new URL(request.url);
    const [resource = '', id = '', action = ''] = url.pathname.replace(/^\/api\/seo\/minhash\/?/, '').split('/').filter(Boolean);
    const method = request.method;
    const params = url.searchParams;

    if (resource === 'health' && method === 'GET') {
      const [service, beat] = await Promise.all([
        client.health({ env }).then((h) => ({ ok: Boolean(h.ok), datasketch: h.datasketch })).catch(() => ({ ok: false })),
        (deps.getHeartbeat || realGetHeartbeat)('minhash').catch(() => null),
      ]);
      const worker = { running: Boolean(beat?.everRan && !beat.stale), lastSeenAt: beat?.lastSeenAt || null };
      return reply({ ok: service.ok && worker.running, service, worker });
    }

    const body = method === 'POST' ? await readJson(request) : {};
    const projectId = String(body.projectId || params.get('projectId') || '').trim();
    if (!projectId) throw bad('projectId is required.');
    await (deps.assertProjectAccess || realAssertProjectAccess)(db, user.uid, projectId);
    await store.ensureTables(db);

    const numericId = /^\d{1,15}$/.test(id) ? Number(id) : null;
    if (id && numericId === null) throw bad('Not found.', 404);
    const pageSize = Math.round(clamp(params.get('pageSize'), 1, 100, 25));
    const offset = (Math.round(clamp(params.get('page'), 1, 100_000, 1)) - 1) * pageSize;
    const latestDone = () => store.latestJob(db, user.uid, projectId, 'completed');
    const conflicts = () => (deps.searchConflicts || realSearchConflicts)(user.uid, projectId);

    if (method === 'GET') {
      if (resource === 'overview') {
        const [latest, done, pages] = await Promise.all([store.latestJob(db, user.uid, projectId), latestDone(), store.listPages(db, user.uid, projectId, { limit: 1 })]);
        const summary = done ? await store.jobSummary(db, done.id) : null;
        const counts = done ? await store.matchCounts(db, user.uid, projectId, done.id) : null;
        const ids = [...(summary?.repeatedSections || []), ...(summary?.repeatedIntros || [])].flatMap((s) => s.pageIds);
        const urls = ids.length ? await store.documentsById(db, user.uid, projectId, ids) : new Map();
        const named = (list) => (list || []).map(({ pageIds, ...s }) => ({ ...s, urls: pageIds.map((i) => urls.get(i)?.url).filter(Boolean) }));
        return reply({
          job: latest, lastCompleted: done, totalPages: pages.total, counts,
          summary: summary && { ...summary, repeatedSections: named(summary.repeatedSections), repeatedIntros: named(summary.repeatedIntros) },
          bands: BANDS, defaults: { ...DEFAULTS, maxPages: DEFAULT_PAGES, limit: MAX_PAGES },
        });
      }
      if (resource === 'jobs' && numericId) {
        const job = await store.getJob(db, user.uid, projectId, numericId);
        if (!job) throw bad('Scan not found.', 404);
        return reply({ job });
      }
      if (resource === 'pages' && !id) return reply(await store.listPages(db, user.uid, projectId, { limit: pageSize, offset }));
      if (resource === 'results' && !id) {
        const done = await latestDone();
        if (!done) return reply({ total: 0, rows: [] });
        const list = await store.listMatches(db, user.uid, projectId, done.id, { min: clamp(params.get('min'), 0, 1, 0), q: String(params.get('q') || '').slice(0, 200), limit: pageSize, offset });
        const pages = await store.documentsById(db, user.uid, projectId, list.rows.flatMap((r) => [r.sourceId, r.matchedId]));
        const shared = list.rows.length ? await conflicts() : null;
        return reply({ total: list.total, rows: list.rows.map((r) => withPages(r, pages, shared)).filter(Boolean) });
      }
      if (resource === 'clusters') {
        if (numericId) {
          const cluster = await store.getCluster(db, user.uid, projectId, numericId);
          if (!cluster) throw bad('Cluster not found.', 404);
          const pages = await store.documentsById(db, user.uid, projectId, cluster.memberIds);
          return reply({ cluster: { ...cluster, primary: pages.get(cluster.primaryId), pages: cluster.memberIds.map((i) => pages.get(i)).filter(Boolean) } });
        }
        const done = await latestDone();
        if (!done) return reply({ total: 0, rows: [] });
        const list = await store.listClusters(db, user.uid, projectId, done.id, { limit: pageSize, offset });
        const pages = await store.documentsById(db, user.uid, projectId, list.rows.flatMap((c) => c.memberIds.slice(0, 50)));
        return reply({ total: list.total, rows: list.rows.map(({ memberIds, ...c }) => ({ ...c, primary: pages.get(c.primaryId), pages: memberIds.slice(0, 50).map((i) => pages.get(i)).filter(Boolean) })) });
      }
    }

    // One pair, in detail, for reading and for the AI explanation.
    const pairDetail = async () => {
      const match = await store.getMatch(db, user.uid, projectId, numericId);
      if (!match) throw bad('Result not found.', 404);
      const pages = await store.documentsById(db, user.uid, projectId, [match.sourceId, match.matchedId]);
      const row = withPages(match, pages, await conflicts());
      if (!row) throw bad('Result not found.', 404);
      const done = await latestDone();
      const [a, b] = await Promise.all([store.documentText(db, user.uid, projectId, match.sourceId), store.documentText(db, user.uid, projectId, match.matchedId)]);
      let overlap = null;
      try { overlap = await client.compare({ a, b, shingleSize: done?.options?.shingleSize }, { env }); } catch { /* the stored scores still show */ }
      return { ...row, overlap, semanticScore: null };
    };
    if (method === 'GET' && resource === 'results' && numericId) return reply({ result: await pairDetail() });

    if (method === 'POST') {
      if (resource === 'results' && numericId && action === 'explain') {
        await (deps.consumeRateLimit || realConsumeRateLimit)(user.uid, 'ai:generate');
        const detail = await pairDetail();
        const brief = (p) => ({ url: p.url, title: p.title, words: p.words, canonical: p.canonical, noindex: p.noindex });
        const facts = { pageA: brief(detail.source), pageB: brief(detail.matched), textOverlapPercent: Math.round(detail.score * 100), identicalMainText: detail.identical,
          sharedPassages: detail.overlap?.passages || [], searchConsoleConflicts: detail.searchDataAvailable ? detail.searchConflicts : 'Search Console data is not available' };
        return reply(await (deps.explainPair || explainPair)({ user, env, facts }));
      }
      if (resource === 'jobs' && numericId && action === 'cancel') {
        if (!(await store.cancelJob(db, user.uid, projectId, numericId))) throw bad('That scan is not waiting or running.', 409);
        return reply({ cancelled: true });
      }
      if (resource === 'documents' && numericId && action === 'restore') {
        if (!(await store.setExcluded(db, user.uid, projectId, numericId, false))) throw bad('Page not found.', 404);
        return reply({ excluded: false });
      }
      if ((resource === 'scan' || resource === 'scan-bulk' || resource === 'recheck') && !id) {
        await (deps.consumeRateLimit || realConsumeRateLimit)(user.uid, 'minhash:scan');
        const options = scanOptions(body);
        let scanType = resource === 'recheck' ? 'recheck' : 'site';
        let urls = null;
        if (resource !== 'recheck' && Array.isArray(body.urls) && body.urls.length) {
          const project = await db.queryOne('SELECT domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [user.uid, projectId]);
          const site = hostOf(project?.full_url || project?.domain || '');
          urls = [...new Set(body.urls.slice(0, MAX_PAGES).map((u) => cleanUrl(/^https?:\/\//i.test(String(u).trim()) ? u : `https://${String(u).trim()}`, site)).filter(Boolean))];
          if (!urls.length) throw bad(`Enter page addresses of ${site || 'this website'}.`);
          scanType = 'urls';
        } else if (resource === 'scan-bulk') throw bad('urls is required.');
        const jobId = await store.createJob(db, { userId: user.uid, projectId, scanType, options, urls });
        return reply({ jobId, scanType, urls: urls?.length || null, ignored: urls ? body.urls.length - urls.length : 0 }, 202);
      }
    }

    if (method === 'DELETE' && resource === 'documents' && numericId) {
      if (!(await store.setExcluded(db, user.uid, projectId, numericId, true))) throw bad('Page not found.', 404);
      return reply({ excluded: true });
    }
    return reply({ error: 'Not found.' }, 404);
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (status >= 500 && status !== 503) console.error('Similarity API failed:', error?.message || error);
    return reply({ error: status === 500 ? 'The similarity request could not be completed.' : error.message }, status);
  }
}

export const onRequest = (context) => handleMinhash(context);
