import { emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { adminApiHeaders, apiErrorResponse, requireAdminToken } from '../../_lib/admin-auth.js';
import { resolveContentAi } from '../../_lib/ai-provider.js';
import { generateEntityGroups } from '../../../src/lib/entitiesGeneratorService.js';

/**
 * POST /api/content/entities-generator
 *
 * JSON interface to the same logic behind the /content/entities-generator page:
 * AI-generated SEO entities per keyword; unavailable (no template output) when the AI fails.
 */

function apiError(error, headers) {
  return apiErrorResponse(error, headers, 'Unable to generate entities.');
}

export async function onRequest({ request, env }) {
  // admin_token body field only - no Authorization header is read or accepted.
  const headers = adminApiHeaders();

  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') {
    return apiError(
      Object.assign(new Error('Method not allowed. Use POST.'), { status: 405 }),
      headers
    );
  }

  try {
    const body = await readJson(request);

    // Authentication first - nothing below runs for an unauthenticated caller.
    const adminUser = await requireAdminToken(body, env);
    const { credential: apiKey, notConfigured } = await resolveContentAi(adminUser, env);

    const result = await generateEntityGroups({
      keywords: body?.keywords,
      apiKey: apiKey || undefined,
    });

    if (!apiKey && !result.ai.applied) {
      result.ai.reason = notConfigured;
    }

    return jsonResponse(
      {
        success: true,
        status: 'success',
        message: result.ai.applied
          ? 'Entities generated successfully.'
          : 'Entities unavailable: the AI provider did not return a result. No placeholder results are shown.',
        data: result,
      },
      200,
      headers
    );
  } catch (error) {
    return apiError(error, headers);
  }
}

export default onRequest;
