// Client for the local NLP service (nlp-service/server.py: spaCy + BERT named-entity extraction).
//
// The service is an optional enhancement. Every failure (not running, slow, error status, unexpected answer,
// empty answer) returns null so the caller keeps using the built-in extractor: nothing depends on the service.
//
//   NLP_SERVICE_URL   address of the service, default http://127.0.0.1:8765 ; "off" disables it entirely.

const DEFAULT_URL = 'http://127.0.0.1:8765';
const MAX_CHARS = 200000;
const DEFAULT_TIMEOUT_MS = 30000;

function baseUrl(env) {
  const configured = String(env?.NLP_SERVICE_URL ?? '').trim();
  if (configured.toLowerCase() === 'off') return null;
  return (configured || DEFAULT_URL).replace(/\/+$/, '');
}

/**
 * Entities for `text` from the NLP service, in the shape the Entities Extractor already uses:
 * [{ entity, type, mentions, salience, confidence }] (array also carries `.engine`), or null when unavailable.
 */
export async function extractEntitiesViaNlp(text, { limit = 40, env = process.env, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const url = baseUrl(env);
  const body = String(text ?? '').slice(0, MAX_CHARS);
  if (!url || !body.trim()) return null;

  try {
    const response = await fetchImpl(`${url}/entities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: body, limit }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!Array.isArray(data?.entities) || data.entities.length === 0) return null;

    const entities = data.entities.map((item) => ({
      entity: item?.entity,
      type: String(item?.type || 'Named Entity'),
      mentions: Number(item?.mentions) || 1,
      salience: Number(item?.salience) || 0,
      ...(item?.confidence !== undefined ? { confidence: Number(item.confidence) } : {}),
    }));
    if (entities.some((item) => typeof item.entity !== 'string' || !item.entity.trim())) return null;

    entities.engine = String(data.engine || 'nlp');
    return entities;
  } catch {
    return null;
  }
}

/**
 * Unified SEO analysis from the NLP service (POST /analyze): n-grams, unique n-grams, skip-grams, word frequency,
 * POS, lemmas, noun phrases, relations, questions, keyword density, intent and entities. Returns the service's JSON
 * object, or null when the service is off / down / slow / answers badly (callers record that, never invent data).
 *   NLP_SERVICE_TOKEN  optional shared secret, sent as X-NLP-Token (must match the service's NLP_SERVICE_TOKEN).
 */
export async function analyzeViaNlp(text, { keyword = null, options = {}, entities = true, bertMaxChars = null, env = process.env, fetchImpl = fetch, timeoutMs = 60000 } = {}) {
  const url = baseUrl(env);
  const body = String(text ?? '').slice(0, MAX_CHARS);
  if (!url || !body.trim()) return null;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (env?.NLP_SERVICE_TOKEN) headers['X-NLP-Token'] = String(env.NLP_SERVICE_TOKEN);
    const response = await fetchImpl(`${url}/analyze`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: body, keyword, options, entities, ...(bertMaxChars ? { bertMaxChars } : {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return data && typeof data === 'object' && data.stats && data.ngrams ? data : null;
  } catch {
    return null;
  }
}
