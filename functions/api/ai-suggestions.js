import { configureMysqlConnection, query, queryOne, insert } from '../_lib/mysql.js';
import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { requireUser as realRequireUser } from '../_lib/auth-token.js';
import { consumeRateLimit as realConsumeRateLimit } from '../_lib/rate-limit.js';
import { getModule } from '../_lib/ai-suggestions/registry.js';
import { fingerprintResult, STATUSES } from '../_lib/ai-suggestions/schema.js';
import { generateSuggestions } from '../_lib/ai-suggestions/service.js';
import { loadModuleResult } from '../_lib/ai-suggestions/sources.js';
import {
  getLatestAnalysis,
  listHistory,
  getStatuses,
  setStatus,
} from '../_lib/ai-suggestions/repository.js';

const GENERATE_HTTP = { ok: 200, no_data: 200, busy: 409, invalid_output: 422, no_key: 424, model_error: 502 };

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function apiError(error, headers) {
  const status = Number.isInteger(error?.status) ? error.status : 500;
  const message = status >= 500 ? 'AI suggestions failed.' : error.message;
  if (status >= 500) console.error(error);
  const label = {
    400: 'validation_error', 401: 'unauthorized', 404: 'not_found', 429: 'rate_limited',
  }[status] || 'error';
  return jsonResponse({ success: false, status: label, message, data: null }, status, headers);
}

function text(value, max) {
  return (typeof value === 'string' || typeof value === 'number' ? String(value) : '').trim().slice(0, max);
}

function requireModule(id) {
  const moduleId = text(id, 100);
  const mod = moduleId ? getModule(moduleId) : null;
  if (!mod) fail('Unknown module.', 400);
  return mod;
}

function requireProjectId(id) {
  const projectId = text(id, 255);
  if (!projectId) fail('projectId is required.', 400);
  return projectId;
}

async function loadState(db, userId, projectId, mod) {
  const toolResult = await loadModuleResult(db, userId, projectId, mod);
  const analysis = await getLatestAnalysis(db, userId, projectId, mod.id);
  const hasResult = Boolean(toolResult);
  const statuses = analysis ? await getStatuses(db, userId, analysis.id) : {};
  const history = await listHistory(db, userId, projectId, mod.id);
  const stale = hasResult && analysis ? fingerprintResult(toolResult.result) !== analysis.fingerprint : false;
  return { module: mod.id, hasResult, analysis, statuses, history, stale };
}

export function createHandler({
  requireUser,
  db,
  generate,
  consumeRateLimit,
  getEnvConfig = (env) => configureMysqlConnection(env),
}) {
  return async function handler({ request, env = process.env }) {
    const headers = corsHeaders('GET, POST, OPTIONS');

    if (request.method === 'OPTIONS') return emptyResponse(200, headers);
    if (request.method !== 'GET' && request.method !== 'POST') {
      return jsonResponse({
        success: false, status: 'method_not_allowed', message: 'Method not allowed.', data: null,
      }, 405, headers);
    }

    try {
      const user = await requireUser(request, env);
      getEnvConfig(env);
      const url = new URL(request.url);

      if (request.method === 'GET') {
        const action = url.searchParams.get('action') || 'get';
        if (action !== 'get') fail('Unknown action.', 400);
        const mod = requireModule(url.searchParams.get('module'));
        const projectId = requireProjectId(url.searchParams.get('projectId'));
        const state = await loadState(db, user.id, projectId, mod);
        return jsonResponse({ success: true, ...state }, 200, headers);
      }

      const body = await readJson(request);
      const action = body?.action;

      if (action === 'generate') {
        const mod = requireModule(body.module);
        const projectId = requireProjectId(body.projectId);
        const project = { url: text(body.projectUrl, 500), name: text(body.projectName, 255) };
        await consumeRateLimit(user.id, 'ai:generate');
        const result = await generate({ user, projectId, project, moduleId: mod.id, env, db });
        const code = GENERATE_HTTP[result?.status] ?? 500;
        if (result?.status !== 'ok') {
          return jsonResponse({ success: result?.status === 'no_data', ...result }, code, headers);
        }
        const history = await listHistory(db, user.id, projectId, mod.id);
        return jsonResponse({
          success: true,
          status: 'ok',
          module: mod.id,
          hasResult: true,
          analysis: result.analysis,
          statuses: {},
          stale: false,
          history,
        }, 200, headers);
      }

      if (action === 'status') {
        const analysisId = Number(body.analysisId);
        if (!Number.isInteger(analysisId) || analysisId <= 0) fail('analysisId must be an integer.', 400);
        const recommendationId = text(body.recommendationId, 100);
        if (!recommendationId) fail('recommendationId is required.', 400);
        if (!STATUSES.includes(body.status)) fail('Invalid status.', 400);
        const updated = await setStatus(db, {
          userId: user.id, analysisId, recommendationId, status: body.status,
        });
        if (!updated) fail('Analysis not found.', 404);
        return jsonResponse({ success: true }, 200, headers);
      }

      fail('Unknown action.', 400);
    } catch (error) {
      return apiError(error, headers);
    }
  };
}

export async function onRequest(context) {
  const handler = createHandler({
    requireUser: realRequireUser,
    db: { query, queryOne, insert },
    generate: generateSuggestions,
    consumeRateLimit: realConsumeRateLimit,
  });
  return handler(context);
}
