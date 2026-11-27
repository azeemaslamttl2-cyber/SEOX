// POST { projectId, keyword, country } -> { provider, urls }
// Fallback for the Semantic Audit competitor comparison when Google search is unavailable: the active AI provider
// suggests competitor websites. An AI cannot know Google positions, and every suggestion is fetched and measured by
// the browser before anything is shown.

import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../_lib/http.js';
import { verifyAccessToken as realVerify } from '../_lib/mysql-storage.js';
import { getOwnedProject as realGetOwnedProject } from '../_lib/page-urls-store.js';
import { suggestCompetitors } from '../_lib/studio-competitor-discovery.js';
import { resolveAiCredentials } from '../_lib/ai-provider.js';
import { PROVIDER_LABELS } from '../_lib/ai-client.js';
import { StudioAiError } from '../_lib/studio-ai.js';

const activeProviderName = async (user, env) => {
  try {
    return PROVIDER_LABELS[(await resolveAiCredentials(user, env)).provider] || 'AI';
  } catch {
    return 'AI';
  }
};

function explain(error, provider) {
  if (!(error instanceof StudioAiError)) return `${provider} request failed.`;
  if (error.code === 'timeout') return `${provider} did not answer in time.`;
  if (error.kind === 'quota') return `${provider} is out of credit. Top up that account or switch the active provider in Settings.`;
  if (error.kind === 'auth') return `${provider} rejected the API key. Check it in Settings.`;
  if (error.kind === 'rate_limit') return `${provider} is rate limiting requests. Try again in a few minutes.`;
  if (error.code === 'invalid_output') return `${provider} returned an unreadable answer.`;
  return `${provider} request failed: ${error.message}`;
}

export async function handleSemanticCompetitors({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  const fail = (status, error) => jsonResponse({ error }, status, headers);
  if (request.method !== 'POST') return fail(405, 'Method not allowed');

  let provider = 'AI';
  try {
    const decoded = await (deps.verifyAccessToken || realVerify)(request, env);
    const userId = decoded.uid;
    const body = (await readJson(request)) || {};
    const projectId = String(body.projectId || '');
    const keyword = String(body.keyword || '').trim().slice(0, 200);
    if (!projectId || !keyword) return fail(400, 'projectId and keyword are required');
    const project = await (deps.getOwnedProject || realGetOwnedProject)(userId, projectId);
    if (!project) return fail(404, 'Project not found');

    provider = await (deps.providerName || activeProviderName)({ id: userId }, env);
    const found = await (deps.suggest || suggestCompetitors)({
      env, userId, projectId, topic: { name: keyword }, geo: String(body.country || '').slice(0, 60),
      ownDomain: project.domain || project.full_url || '',
    });
    if (found.unavailable === 'no_key') return fail(502, `${provider} has no API key configured. Add one in Settings.`);
    const urls = (found.candidates || []).map((c) => c.url || `https://${c.domain}/`);
    if (!urls.length) return fail(502, `${provider} did not name any competitor websites for this keyword.`);
    return jsonResponse({ provider, urls }, 200, headers);
  } catch (error) {
    if (!(error instanceof StudioAiError) && Number(error?.status) >= 400 && Number(error.status) < 500) return fail(error.status, error.message);
    console.error('[semantic-competitors] failed:', String(error?.message || '').slice(0, 300));
    return fail(502, explain(error, provider));
  }
}

export const onRequest = (ctx, deps) => handleSemanticCompetitors(ctx, deps);
