// Receives browser-side error reports (JS errors, failed API calls) from signed-in users.
// Any authenticated user may report; the endpoint is capped per user, scrubbed, and always answers 204 so a
// reporting problem can never surface to the user.

import { corsHeaders, emptyResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import * as realCore from '../_lib/alerts-core.js';

const buckets = new Map(); // userId -> { start, n }
const LIMIT_PER_MIN = 12;

export async function handleAlertsClientRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') return emptyResponse(405, headers);
  const core = deps.core || realCore;
  try {
    const user = await (deps.requireUser || realRequireUser)(request, env);
    const key = String(user.id ?? user.uid ?? 'anon');
    const now = Date.now();
    const b = buckets.get(key) || { start: now, n: 0 };
    if (now - b.start > 60000) { b.start = now; b.n = 0; }
    b.n += 1;
    buckets.set(key, b);
    if (buckets.size > 2000) buckets.clear();
    if (b.n > LIMIT_PER_MIN) return emptyResponse(204, headers);

    const raw = await readJson(request);
    const kind = ['js', 'promise', 'render', 'http', 'network'].includes(raw?.kind) ? raw.kind : 'js';
    const path = String(raw?.path || '').slice(0, 200).replace(/[?#].*$/, '');
    const status = Number(raw?.status) || null;
    const message = core.sanitizeText(raw?.message, 400);
    const where = core.sanitizeText(raw?.endpoint || path, 200);
    await core.reportIssue({
      module: 'frontend',
      errorClass: `${kind}${status ? `:${status}` : ''}`,
      target: `${where}|${message.slice(0, 80)}`,
      severity: kind === 'render' || (status && status >= 500) ? 'medium' : 'low',
      source: 'client',
      title: kind === 'http' ? `API call failed (${status}) on ${where}` : kind === 'network' ? `Network error calling ${where}` : `Browser ${kind === 'render' ? 'render' : 'script'} error on ${path || '/'}`,
      message,
      stack: raw?.stack,
      url: path || null,
      userId: Number(user.id) || null,
      context: { kind, status, endpoint: raw?.endpoint },
    });
  } catch {
    /* never surface */
  }
  return emptyResponse(204, headers);
}

export const onRequest = (ctx, deps) => handleAlertsClientRequest(ctx, deps);
