import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireAuthenticatedUser } from '../../_lib/request-auth.js';
import { fetchPageHtml } from '../../_lib/content-fetch.js';
import { extractEntitiesViaNlp } from '../../_lib/nlp-client.js';
import { extractContentNlpKeywords } from '../../../src/lib/nlpService.js';

/**
 * POST /api/nlp/keywords  (signed-in users)
 *
 * The NLP Keywords page's server-side engine: same inputs as the page ({ mode, text, url }); entity keywords come
 * from the local NLP service (spaCy + BERT) when it is available, otherwise the built-in extractor.
 * `data.engine` says which one answered ("hybrid" | "spacy" | "local").
 */
export async function onRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed. Use POST.' }, 405, headers);

  try {
    const authenticate = deps.requireUser || ((req, e) => requireAuthenticatedUser({ headers: { authorization: req.headers.get('authorization') || '' } }, e));
    await authenticate(request, env);

    const body = await readJson(request);
    const result = await extractContentNlpKeywords({
      mode: body?.mode,
      text: body?.text,
      content: body?.content,
      url: body?.url,
      fetchHtml: fetchPageHtml,
      nlp: (text, limit) => extractEntitiesViaNlp(text, { limit, env }),
    });

    return jsonResponse({ success: true, data: result }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    return jsonResponse({ error: status >= 500 ? 'Unable to extract NLP keywords.' : error?.message || 'Request failed.' }, status, headers);
  }
}

export default onRequest;
