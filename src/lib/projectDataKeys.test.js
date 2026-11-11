import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { clearAll } from './projectDataStore.js';
import {
  ensureProjectDataKey,
  hasFullValue,
  invalidateOmittedKeys,
  isLightValue,
  needsFullLoad,
  readProjectDataKey,
  stripListArtifacts,
} from './projectDataKeys.js';
import { loadProjectDataKey, saveProjectData, saveProjectWithMeta, saveToolResult } from './projectsApi.js';
import { gscMetricsFor } from './keywordAiResearch.js';

const light = { status: 'complete', stats: { crawledCount: 4974, latestUrls: [{ url: 'u0' }], latestUrlsTruncated: true, latestUrlsTotal: 4974 } };
const fullCrawl = { status: 'complete', stats: { crawledCount: 4974, latestUrls: Array.from({ length: 4974 }, (_, i) => ({ url: `u${i}` })) } };

function listProject() {
  return {
    id: 'proj_1',
    name: 'Example',
    domain: 'example.com',
    project_data: { gsc: { status: 'complete' }, crawlState: light, schedule: 'weekly' },
    project_data_omitted: { crawlState: 56_000_000, 'new-keywords': 3_300_000 },
    project_data_omitted_total: 59_300_000,
  };
}

function countingLoader(values) {
  const loader = async (projectId, key) => {
    loader.calls.push([projectId, key]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (values[key] instanceof Error) throw values[key];
    return values[key];
  };
  loader.calls = [];
  return loader;
}

describe('projectDataKeys', () => {
  beforeEach(() => clearAll());

  it('tells complete, light and omitted keys apart', () => {
    const project = listProject();
    assert.equal(isLightValue(light), true);
    assert.equal(isLightValue({ latestUrlsTruncated: true }), true);
    assert.equal(isLightValue(fullCrawl), false);
    assert.equal(hasFullValue(project, 'gsc'), true);
    assert.equal(needsFullLoad(project, 'gsc'), false);
    assert.equal(needsFullLoad(project, 'crawlState'), true, 'a light copy needs the full value');
    assert.equal(needsFullLoad(project, 'new-keywords'), true, 'an omitted key needs loading');
    assert.equal(needsFullLoad(project, 'never-saved'), false);
  });

  it('returns list values without a request', async () => {
    const loader = countingLoader({});
    assert.deepEqual(await ensureProjectDataKey(listProject(), 'gsc', loader), { status: 'complete' });
    assert.equal(await ensureProjectDataKey(listProject(), 'never-saved', loader), null);
    assert.equal(loader.calls.length, 0);
  });

  it('lazy-loads an omitted key once, shares concurrent requests and caches the result', async () => {
    const keywords = { currentRows: [{ keys: ['seo'] }] };
    const loader = countingLoader({ 'new-keywords': keywords, crawlState: fullCrawl });
    const project = listProject();
    assert.equal(readProjectDataKey(project, 'new-keywords'), null, 'nothing before the load');
    const [a, b] = await Promise.all([
      ensureProjectDataKey(project, 'new-keywords', loader),
      ensureProjectDataKey(project, 'new-keywords', loader),
    ]);
    assert.deepEqual(a, keywords);
    assert.equal(a, b);
    assert.deepEqual(await ensureProjectDataKey(project, 'new-keywords', loader), keywords);
    assert.deepEqual(loader.calls, [['proj_1', 'new-keywords']]);
    assert.deepEqual(readProjectDataKey(project, 'new-keywords'), keywords);

    const crawl = await ensureProjectDataKey(project, 'crawlState', loader);
    assert.equal(crawl.stats.latestUrls.length, 4974, 'the light copy is replaced by the full value');
    assert.equal(project.project_data.crawlState, light, 'the project object is never mutated');
  });

  it('a failed load is not cached, so the next call retries', async () => {
    const values = { 'new-keywords': new Error('network') };
    const loader = countingLoader(values);
    await assert.rejects(ensureProjectDataKey(listProject(), 'new-keywords', loader), /network/);
    values['new-keywords'] = { ok: true };
    assert.deepEqual(await ensureProjectDataKey(listProject(), 'new-keywords', loader), { ok: true });
    assert.equal(loader.calls.length, 2);
  });

  it('a forced list refresh marks lazily loaded keys stale', async () => {
    const values = { 'new-keywords': { v: 1 } };
    const loader = countingLoader(values);
    await ensureProjectDataKey(listProject(), 'new-keywords', loader);
    values['new-keywords'] = { v: 2 };
    invalidateOmittedKeys([listProject()]);
    assert.deepEqual(await ensureProjectDataKey(listProject(), 'new-keywords', loader), { v: 2 });
  });

  it('strips list artefacts so a save cannot carry them back', () => {
    const project = listProject();
    const stripped = stripListArtifacts(project);
    assert.equal(stripped.project_data_omitted, undefined);
    assert.equal(stripped.project_data_omitted_total, undefined);
    assert.deepEqual(stripped.project_data, { gsc: { status: 'complete' }, schedule: 'weekly' });
    assert.ok(project.project_data.crawlState, 'input untouched');
  });
});

describe('projectsApi with the size-shaped list', () => {
  const requests = [];
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    requests.length = 0;
    globalThis.window = { location: { origin: 'http://localhost' } };
    globalThis.fetch = async (url, init = {}) => {
      requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      const payload = String(url).includes('action=projectDataKey')
        ? { key: 'crawlState', exists: true, value: fullCrawl }
        : { success: true };
      return { ok: true, status: 200, json: async () => payload };
    };
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });

  it('saveProjectWithMeta never sends light copies or the omitted map', async () => {
    await saveProjectWithMeta('uid-1', listProject(), { selectedProjectId: 'proj_1', deletedProjectIds: [] });
    const sent = requests[0].body.project;
    assert.equal(requests[0].body.action, 'saveProjectWithMeta');
    assert.equal(sent.project_data.crawlState, undefined);
    assert.equal(sent.project_data_omitted, undefined);
    assert.deepEqual(sent.project_data, { gsc: { status: 'complete' }, schedule: 'weekly' });
  });

  it('a successful save of a key invalidates its lazily loaded copy', async () => {
    clearAll();
    const values = { 'new-keywords': { v: 1 }, gsc: { v: 1 } };
    const project = { ...listProject(), project_data_omitted: { 'new-keywords': 1, gsc: 1 } };
    project.project_data = { schedule: 'weekly' };
    const loader = countingLoader(values);
    await ensureProjectDataKey(project, 'new-keywords', loader);
    await ensureProjectDataKey(project, 'gsc', loader);
    values['new-keywords'] = { v: 2 };
    values.gsc = { v: 2 };

    await saveProjectData('uid-1', { projectId: 'proj_1', key: 'new-keywords', value: { v: 2 } });
    assert.deepEqual(await ensureProjectDataKey(project, 'new-keywords', loader), { v: 2 }, 'refetched after save');
    assert.deepEqual(await ensureProjectDataKey(project, 'gsc', loader), { v: 1 }, 'other keys stay cached');

    await saveToolResult('uid-1', { projectId: 'proj_1', toolKey: 'gsc', result: { v: 2 } });
    assert.deepEqual(await ensureProjectDataKey(project, 'gsc', loader), { v: 2 });
  });

  it('a failed save leaves the cached copy alone', async () => {
    clearAll();
    const values = { gsc: { v: 1 } };
    const project = { ...listProject(), project_data: {}, project_data_omitted: { gsc: 1 } };
    const loader = countingLoader(values);
    await ensureProjectDataKey(project, 'gsc', loader);
    globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) });
    await assert.rejects(saveProjectData('uid-1', { projectId: 'proj_1', key: 'gsc', value: { v: 9 } }), /boom/);
    values.gsc = { v: 3 };
    assert.deepEqual(await ensureProjectDataKey(project, 'gsc', loader), { v: 1 });
    assert.equal(loader.calls.length, 1);
  });

  it('loadProjectDataKey asks for one key and returns its value', async () => {
    const value = await loadProjectDataKey('uid-1', { projectId: 'proj_1', key: 'crawlState' });
    assert.equal(value.stats.latestUrls.length, 4974);
    assert.equal(requests[0].method, 'GET');
    assert.match(requests[0].url, /action=projectDataKey/);
    assert.match(requests[0].url, /projectId=proj_1/);
    assert.match(requests[0].url, /key=crawlState/);
  });
});

describe('gscMetricsFor with the size-shaped list', () => {
  it('uses rows when available and treats omitted snapshots as no data', () => {
    const project = listProject();
    project.project_data['lost-keywords'] = {
      selectedSite: 'sc-domain:example.com',
      currentRows: [{ keys: ['kept keyword'], clicks: 3, impressions: 30, ctr: 0.1, position: 4 }],
    };
    // 'new-keywords' is only named in project_data_omitted: no request, no data.
    const fromSnapshots = gscMetricsFor(project.project_data, undefined);
    assert.deepEqual([...fromSnapshots.keys()], ['kept keyword']);
    assert.equal(gscMetricsFor({ crawlState: light }, null).size, 0);
    const fromRows = gscMetricsFor(project.project_data, []);
    assert.equal(fromRows.size, 0, 'rows (even empty) win over snapshots');
  });
});
