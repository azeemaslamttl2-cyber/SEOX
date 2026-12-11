// POST /api/sync/jobs — drain due project syncs. Called by the scheduler.
// Machine auth: shared secret SYNC_SCHEDULER_TOKEN (X-Sync-Scheduler-Token or Bearer).

import { corsHeaders, emptyResponse, jsonResponse } from '../../_lib/http.js';
import { configureMysqlConnection } from '../../_lib/mysql.js';
import { runSyncTick as realRunSyncTick } from '../../_lib/sync-runner.js';
import * as realSchedule from '../../_lib/service-schedule.js';

function timingSafeEqual(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i += 1) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

export async function handleSyncJobsRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405, headers);

  const expected = String(env?.SYNC_SCHEDULER_TOKEN || '').trim();
  if (!expected) return jsonResponse({ error: 'Sync scheduler is not configured.' }, 503, headers);

  const supplied =
    String(request.headers.get('x-sync-scheduler-token') || '').trim() ||
    String(request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!timingSafeEqual(supplied, expected)) return jsonResponse({ error: 'Unauthorized' }, 401, headers);

  try {
    const body = await request.json().catch(() => ({}));
    // One project per tick (time bound); body.limit is accepted but clamped to 1.
    const limit = 1;
    (deps.configureDb || configureMysqlConnection)(env);
    const run = deps.runSyncTick || realRunSyncTick;
    const schedule = deps.schedule || realSchedule;
    // Central schedule: an administrator can pause or slow this job on the Schedule page.
    const gate = await schedule.gate('sync-jobs');
    if (!gate.run) return jsonResponse({ success: true, skipped: gate.reason }, 200, headers);
    const started = Date.now();
    const result = await run(env, { limit });
    await schedule.markRan('sync-jobs', { durationMs: Date.now() - started });
    return jsonResponse({ success: true, ...result }, 200, headers);
  } catch (error) {
    console.error('[sync-jobs] tick failed:', String(error?.message || '').split(expected).join('[redacted]').slice(0, 300));
    return jsonResponse({ error: 'Sync tick failed.' }, 500, headers);
  }
}

export const onRequest = (context) => handleSyncJobsRequest(context);
