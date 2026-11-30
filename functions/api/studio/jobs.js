// POST /api/studio/jobs — drain due Studio jobs. Called by the scheduler (cron).
// Machine auth: shared secret STUDIO_SCHEDULER_TOKEN (X-Studio-Scheduler-Token or Bearer); 503 when unset.

import { createHash, timingSafeEqual as cryptoTimingSafeEqual } from 'node:crypto';
import { corsHeaders, emptyResponse, jsonResponse } from '../../_lib/http.js';
import { configureMysqlConnection } from '../../_lib/mysql.js';
import { runDueJobs as realRunDueJobs, TICK_DEADLINE_MS } from '../../_lib/studio-jobs.js';
import '../../_lib/studio-handlers.js'; // registers every stage handler before runDueJobs

function timingSafeEqual(a, b) {
  const digest = (v) => createHash('sha256').update(String(v || '')).digest();
  return cryptoTimingSafeEqual(digest(a), digest(b));
}

export async function handleStudioJobsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, headers);

  const expected = String(env?.STUDIO_SCHEDULER_TOKEN || '').trim();
  if (!expected) return jsonResponse({ error: 'Studio scheduler is not configured.' }, 503, headers);

  const supplied =
    String(request.headers.get('x-studio-scheduler-token') || '').trim() ||
    String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!timingSafeEqual(supplied, expected)) return jsonResponse({ error: 'Unauthorized' }, 401, headers);

  try {
    (deps.configureDb || configureMysqlConnection)(env);
    const run = deps.runDueJobs || realRunDueJobs;
    const result = await run({ env, limit: 3, deadlineMs: TICK_DEADLINE_MS, chain: true, deps: deps.jobDeps || {} });
    return jsonResponse({ success: true, ...result }, 200, headers);
  } catch (error) {
    console.error('[studio-jobs] tick failed:', String(error?.message || '').split(expected).join('[redacted]').slice(0, 300));
    return jsonResponse({ error: 'Studio tick failed.' }, 500, headers);
  }
}

export const onRequest = (context) => handleStudioJobsRequest(context);
