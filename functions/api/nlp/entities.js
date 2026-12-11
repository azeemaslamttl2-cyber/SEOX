import { corsHeaders, emptyResponse, jsonResponse, readJson } from '../../_lib/http.js';
import { requireAuthenticatedUser } from '../../_lib/request-auth.js';
import { fetchPageHtml } from '../../_lib/content-fetch.js';
import { extractEntitiesViaNlp } from '../../_lib/nlp-client.js';
import { buildEntityIntelligence, normalizeEntity } from '../../_lib/entity-intelligence.js';
import { runTextTool } from '../../_lib/nlp-text-tools.js';
import { fetchGoogleSuggestions } from '../../_lib/writer-nlp.js';
import { getSourceText } from '../../../src/lib/contentTools.js';
import { extractContentEntities } from '../../../src/lib/entitiesExtractorService.js';

/**
 * POST /api/nlp/entities  (signed-in users)
 *
 * The Entities Extractor page's server-side engine: same inputs as the page ({ mode, content, urls, limit }),
 * entities from the local NLP service (spaCy + BERT) when it is available, otherwise the built-in extractor.
 * `data.engine` says which one answered ("hybrid" | "spacy" | "local"), so the page can show it.
 */
export async function onRequest({ request, env }, deps = {}) {
  const headers = { ...corsHeaders('POST, OPTIONS'), 'Cache-Control': 'no-store' };
  if (request.method === 'OPTIONS') return emptyResponse(204, headers);
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed. Use POST.' }, 405, headers);

  try {
    const authenticate = deps.requireUser || ((req, e) => requireAuthenticatedUser({ headers: { authorization: req.headers.get('authorization') || '' } }, e));
    await authenticate(request, env);

    const body = await readJson(request);

    // N-Grams / NLP Extractor / Unique N-Grams / Skip Gram pages: results from the NLP service (NLTK n-grams and skip-grams,
    // spaCy POS + noun chunks, Hugging Face NER). Pages with a topic or word as input use Google Autocomplete suggestions as
    // the text. Returns data:null when nothing usable came back, so the page keeps its previous behaviour.
    if (typeof body?.nlpTool === 'string') {
      const tool = body.nlpTool;
      if (!['ngrams', 'nlp', 'unique-ngrams', 'skip-gram'].includes(tool)) return jsonResponse({ error: 'Unknown tool.' }, 400, headers);
      let text = '';
      let corpus = null;
      const nl = String.fromCharCode(10);
      if (tool === 'ngrams' || tool === 'nlp') {
        if (body.mode === 'text') text = String(body.text ?? body.content ?? '');
        else text = String(await getSourceText({ mode: 'url', urls: [String(body.url || '')], fetchHtml: deps.fetchHtml || fetchPageHtml }) || '');
      } else {
        const seed = String(tool === 'skip-gram' ? body.word : body.topic || '').trim().slice(0, 200);
        if (!seed) return jsonResponse({ error: 'Enter a ' + (tool === 'skip-gram' ? 'word' : 'topic') + ' first.' }, 400, headers);
        const suggestions = (await (deps.fetchSuggestions || ((k) => fetchGoogleSuggestions(k)))(seed).catch(() => [])).map((item) => item.keyword).filter(Boolean);
        corpus = { suggestions: suggestions.length };
        text = [seed, ...suggestions].join('.' + nl);
      }
      if (!text.trim()) return jsonResponse({ success: true, data: null, reason: 'No text to analyse.' }, 200, headers);
      const out = await (deps.runTextTool || runTextTool)(tool, { text, word: String(body.word || body.topic || ''), env });
      return jsonResponse({ success: true, data: out ? { ...out, corpus } : null, reason: out ? undefined : 'The NLP service returned nothing usable.' }, 200, headers);
    }

    // Entities Generator, Keywords mode without an AI provider: Google Autocomplete suggestions for each keyword are
    // real search phrases; the NLP service (spaCy + NLTK + Hugging Face) extracts the entities and concepts from them.
    if (body?.keywordGroups === true) {
      const keywords = [...new Set((Array.isArray(body.keywords) ? body.keywords : []).map((k) => String(k || '').trim()).filter(Boolean))].slice(0, 8);
      if (!keywords.length) return jsonResponse({ error: 'At least one keyword is required.' }, 400, headers);
      const suggest = deps.fetchSuggestions || ((k) => fetchGoogleSuggestions(k));
      const groups = [];
      let engine = null;
      for (const keyword of keywords) {
        const suggestions = (await suggest(keyword).catch(() => [])).map((item) => item.keyword).filter(Boolean);
        const text = [keyword, ...suggestions].join('.' + String.fromCharCode(10));
        const data = await (deps.buildEntityIntelligence || buildEntityIntelligence)({ sources: [{ ref: keyword, kind: 'current', text }], topic: keyword, limit: 20, env });
        if (data.entities?.length) engine = data.status.libraries;
        const own = normalizeEntity(keyword);
        groups.push({
          keyword,
          suggestions: suggestions.length,
          entities: data.entities.filter((e) => e.key !== own && e.relevance >= 20).slice(0, 12).map((e) => e.display),
          details: data.entities.filter((e) => e.key !== own && e.relevance >= 20).slice(0, 12).map((e) => ({ entity: e.display, category: e.category, sources: e.sources, relevance: e.relevance })),
        });
      }
      return jsonResponse({ success: true, data: { groups, libraries: engine, basis: 'Google Autocomplete suggestions analysed with spaCy, NLTK and Hugging Face NER' } }, 200, headers);
    }

    // Entity Intelligence (Entities Generator "Content" mode): spaCy + NLTK + Hugging Face through the NLP service,
    // merged and ranked; optional competitor pages are analysed separately and compared. See _lib/entity-intelligence.js.
    if (body?.intelligence === true) {
      const failures = [];
      const sources = [];
      const addUrl = async (url, kind) => {
        try {
          const text = await getSourceText({ mode: 'url', urls: [String(url)], fetchHtml: deps.fetchHtml || fetchPageHtml });
          if (String(text || '').trim()) sources.push({ ref: String(url), kind, text: String(text) });
          else failures.push({ ref: String(url), error: 'The page had no readable text.' });
        } catch (error) {
          failures.push({ ref: String(url), error: error?.message || 'The page could not be fetched.' });
        }
      };
      if (typeof body.content === 'string' && body.content.trim()) sources.push({ ref: 'Your content', kind: 'current', text: body.content });
      for (const url of (Array.isArray(body.urls) ? body.urls : []).slice(0, 3)) if (String(url || '').trim()) await addUrl(url, 'current');
      for (const item of (Array.isArray(body.competitors) ? body.competitors : []).slice(0, 5)) {
        if (typeof item === 'string' && item.trim()) await addUrl(item.trim(), 'competitor');
        else if (item?.url) await addUrl(item.url, 'competitor');
        else if (typeof item?.text === 'string' && item.text.trim()) sources.push({ ref: item.ref || 'Competitor text', kind: 'competitor', text: item.text });
      }
      if (!sources.length) return jsonResponse({ error: failures[0]?.error || 'Add content or at least one URL to analyse.', failures }, 400, headers);
      const data = await (deps.buildEntityIntelligence || buildEntityIntelligence)({
        sources, topic: String(body.topic || '').slice(0, 200), headings: Array.isArray(body.headings) ? body.headings.slice(0, 80).map(String) : [],
        limit: Number(body.limit) || 80, env,
      });
      return jsonResponse({ success: true, data: { ...data, fetchFailures: failures } }, 200, headers);
    }

    const result = await extractContentEntities({
      mode: body?.mode,
      content: body?.content,
      text: body?.text,
      urls: body?.urls,
      url: body?.url,
      limit: body?.limit,
      fetchHtml: fetchPageHtml,
      nlp: (text, limit) => extractEntitiesViaNlp(text, { limit, env }),
    });

    return jsonResponse({ success: true, data: result }, 200, headers);
  } catch (error) {
    const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    return jsonResponse({ error: status >= 500 ? 'Unable to extract entities.' : error?.message || 'Request failed.' }, status, headers);
  }
}

export default onRequest;
