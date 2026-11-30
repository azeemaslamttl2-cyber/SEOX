// Entity Schema extractions for the signed-in user's own website.
//
// GET    ?projectId=&page=&pageSize=          previous extractions (newest first)
// GET    ?projectId=&id=                      one extraction with form, entities and page data
// POST   { action: "extract", projectId, url | text }
// POST   { action: "save", projectId, id, form }
// DELETE ?projectId=&id=                     admin only (project data is not removed without an admin)

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireUser as realRequireUser } from '../../_lib/auth-token.js';
import { assertProjectAccess as realAssert } from '../../_lib/studio-access.js';
import { defaultDb as studioDb } from '../../_lib/studio-store.js';
import { entityExtractionStore } from '../../_lib/entity-extraction-store.js';
import { present, runExtraction, saveFormEdits } from '../../_lib/entity-extraction.js';
import { PAGE_SIZE_OPTIONS } from '../../../src/lib/pagination.js';

// The website's domain, to tell a competitor page from the user's own.
async function projectDomain(userId, projectId) {
  try {
    const row = await studioDb.queryOne('SELECT domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);
    return row?.domain || row?.full_url || '';
  } catch {
    return ''; // unknown: the page is then not sent to the AI
  }
}

export async function onRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('GET, POST, DELETE, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const send = (body, status = 200) => jsonResponse(body, status, headers);
  const store = deps.store || entityExtractionStore;

  try {
    if (!['GET', 'POST', 'DELETE'].includes(request.method)) return send({ error: 'Method not allowed' }, 405);
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const userId = user?.uid;
    if (!userId) return send({ error: 'Unauthorized' }, 401);
    const url = new URL(request.url);
    const body = request.method === 'POST' ? (await readJson(request)) || {} : {};
    const projectId = url.searchParams.get('projectId') || body.projectId;
    if (!projectId || typeof projectId !== 'string' || projectId.length > 255) return send({ error: 'Select a website first.' }, 400);
    await (deps.assertProjectAccess || realAssert)(deps.studioDb || studioDb, userId, projectId);
    const id = url.searchParams.get('id') || body.id;

    if (request.method === 'GET') {
      if (id) {
        const record = await store.get(userId, projectId, id);
        return record ? send({ extraction: present(record) }) : send({ error: 'That extraction no longer exists.' }, 404);
      }
      const asked = Number(url.searchParams.get('pageSize'));
      const pageSize = PAGE_SIZE_OPTIONS.includes(asked) ? asked : PAGE_SIZE_OPTIONS[0];
      const page = Math.min(100_000, Math.max(1, Math.floor(Number(url.searchParams.get('page')) || 1)));
      const list = await store.list(userId, projectId, { page, pageSize });
      return send({ items: list.items, total: list.total, page, pageSize });
    }

    if (request.method === 'DELETE') {
      if (!user.admin) return send({ error: 'Only an administrator can delete saved extractions.' }, 403);
      return (await store.remove(userId, projectId, id)) ? send({ deleted: Number(id) }) : send({ error: 'That extraction no longer exists.' }, 404);
    }

    if (body.action === 'extract') {
      const extraction = await runExtraction({
        store, userId, projectId, user, env, deps: { projectDomain, ...deps.run },
        url: typeof body.url === 'string' ? body.url.slice(0, 2000) : '',
        text: typeof body.text === 'string' ? body.text.slice(0, 100_000) : '',
      });
      return send({ extraction });
    }
    if (body.action === 'save') {
      return send({ extraction: await saveFormEdits({ store, userId, projectId, id, form: body.form }) });
    }
    return send({ error: 'Unknown action' }, 400);
  } catch (error) {
    if (!error?.status) console.error('[entity-extractions]', error?.code || error?.name || 'error', String(error?.message || '').slice(0, 200));
    return send({ error: error?.status ? error.message : 'The extraction request failed.' }, error?.status || 500);
  }
}
