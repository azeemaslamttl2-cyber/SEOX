// Client side of the Content Writer's real NLP research (server: functions/_lib/writer-nlp.js).
//
// The writer keeps its extraction results as plain string lists (keywordData.competitorEntities, .competitorNgrams, ...),
// and the exclusion clicks, AI picks and the Mega Prompt all read those lists. This module turns the server's detailed
// NLP results into exactly those lists, so real spaCy / NLTK / Hugging Face output flows through the existing machinery.

const API = '/api/content/writer-nlp';
const MARKER = /<hr\s*\/?>\s*<p><em>---\s*Extracted from:\s*(.+?)\s*---<\/em><\/p>/i;

export const NLP_STATUS = Object.freeze({
  idle: { label: 'Not started', tone: 'neutral' },
  not_started: { label: 'Not started', tone: 'neutral' },
  processing: { label: 'Processing', tone: 'info' },
  completed: { label: 'Completed', tone: 'success' },
  partial: { label: 'Completed (some pages failed)', tone: 'warning' },
  failed: { label: 'Failed', tone: 'error' },
  needs_refresh: { label: 'Needs refresh', tone: 'warning' },
});

// What flows into the writer's lists (and so into the Mega Prompt). Only the strongest items, never everything:
// keyword stuffing is avoided by capping and by the relevance ranking the server already applied.
export const LIST_LIMITS = Object.freeze({ entities: 60, ngrams: 50, keywords: 40, skipGrams: 30, suggestions: 40 });

export function htmlToPlainText(html) {
  return String(html ?? '')
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote)>|<br\s*\/?>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/(\.\s*){2,}/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The writer stores all extracted competitor pages in one HTML blob, each later page preceded by a
 * "--- Extracted from: URL ---" marker. Split it back into pages so the server can count how many PAGES contain a term.
 * `manual` is text the user pasted by hand. Returns [{ url, text }].
 */
export function splitCompetitorSources({ competitorContent = '', manualCompetitorContent = '', outlines = {} } = {}) {
  const sources = [];
  const html = String(competitorContent || '');
  if (html.trim()) {
    const parts = html.split(new RegExp(MARKER.source, 'ig')); // [chunk0, url1, chunk1, url2, chunk2, ...]
    const first = htmlToPlainText(parts[0]);
    if (first.length >= 80) sources.push({ url: 'Competitor content (first page)', text: first });
    for (let i = 1; i < parts.length; i += 2) {
      const text = htmlToPlainText(parts[i + 1] || '');
      if (text.length >= 80) sources.push({ url: parts[i].trim(), text });
    }
  }
  const manual = htmlToPlainText(manualCompetitorContent);
  if (manual.length >= 80) sources.push({ url: 'Pasted competitor content', text: manual });
  if (!sources.length) {
    // Last resort the writer itself already used: the competitors' heading text (labelled by its URL).
    for (const [url, outline] of Object.entries(outlines || {})) {
      const text = (outline?.headings || []).map((h) => h.text).join('. ');
      if (text.length >= 80) sources.push({ url, text });
    }
  }
  return sources;
}

// Small non-cryptographic hash (FNV-1a): enough to notice that a page's text changed.
const textHash = (text) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
};

/** Cheap, stable summary of what an extraction was run on; a different value means the results are out of date. */
export function fingerprint(keyword, sources) {
  return `${String(keyword || '').trim().toLowerCase()}|${sources.map((s) => `${s.url}:${s.text.length}:${textHash(s.text)}`).join(',')}`;
}

/** Whether moving to the Entities step should start an analysis. */
export function needsExtraction({ blocked = null, status = 'idle', runFingerprint = null, currentFingerprint = null, hasEntities = false } = {}) {
  if (blocked || status === 'processing') return false;
  const current = (status === 'completed' || status === 'partial') && runFingerprint === currentFingerprint;
  return !(current && hasEntities);
}

/**
 * Whether a stored run should fill the article's lists when the article is opened: it finished after the writer left.
 * keywordData.nlpVersion is the run already applied (0 = one was started). Articles from before that field keep their lists.
 */
export function shouldApplyStored(state, keywordData = {}) {
  if (!state?.results || !state.version) return false;
  if (keywordData.nlpVersion === undefined) return !keywordData.competitorEntities?.length;
  return state.version > keywordData.nlpVersion;
}

async function call(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || `NLP request failed (${response.status})`), { status: response.status });
  return payload;
}

export const startNlpExtraction = ({ projectId, articleId, keyword, sources, force = false }) =>
  call(API, { method: 'POST', body: { action: 'extract', projectId, articleId, keyword, sources, force } });

export const fetchNlpResults = ({ projectId, articleId, history = false }) =>
  call(`${API}?${new URLSearchParams({ projectId, articleId, ...(history ? { history: '1' } : {}) })}`);

export const fetchNlpCoverage = ({ projectId, articleId, text }) =>
  call(API, { method: 'POST', body: { action: 'coverage', projectId, articleId, text } });

/** Polls until the run is no longer processing (or `maxMs` passes). `onUpdate` receives every status. */
export async function waitForNlp({ projectId, articleId, onUpdate = () => {}, intervalMs = 2500, maxMs = 8 * 60 * 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const started = Date.now();
  for (;;) {
    const state = await fetchNlpResults({ projectId, articleId });
    onUpdate(state);
    if (state.status !== 'processing') return state;
    if (Date.now() - started > maxMs) return { ...state, status: 'needs_refresh', error: 'The extraction is taking too long. Try refreshing it.' };
    await sleep(intervalMs);
  }
}

// ---------------------------------------------------------------------------------------- results -> writer lists

// Keeps the FIRST spelling of each item (the list arrives best-first), dropping case-insensitive repeats.
const uniqueStrings = (values) => {
  const seen = new Map();
  for (const v of values) {
    const text = String(v ?? '').trim();
    if (text && !seen.has(text.toLowerCase())) seen.set(text.toLowerCase(), text);
  }
  return [...seen.values()];
};

/** The string lists the writer's existing steps, exclusions and Mega Prompt already understand. */
export function keywordDataFromResults(results, limits = LIST_LIMITS) {
  if (!results) return null;
  const entities = (results.entities || []).filter((e) => e.relevance >= 20);
  return {
    competitorEntities: uniqueStrings(entities.slice(0, limits.entities).map((e) => e.entity)),
    // multi-word phrases only: a single repeated word is not a phrase to write around
    competitorNgrams: uniqueStrings((results.ngrams || []).filter((n) => n.n >= 2).sort((a, b) => b.relevance - a.relevance).slice(0, limits.ngrams).map((n) => n.phrase)),
    nlpKeywords: uniqueStrings((results.keywords || []).slice(0, limits.keywords).map((k) => k.keyword)),
    skipGrams: uniqueStrings((results.skipGrams || []).slice(0, limits.skipGrams).map((s) => s.phrase)),
    autoSuggest: uniqueStrings((results.suggestions || []).slice(0, limits.suggestions).map((s) => s.keyword)),
  };
}

// ----------------------------------------------------------------------------------------------- table helpers

/** Search + type filter + sort for the detail tables. Pure, so the panel stays declarative. */
export function filterRows(rows, { query = '', type = 'all', sort = 'relevance', textKey, typeKey }) {
  const q = String(query).trim().toLowerCase();
  let out = (rows || []).filter((r) => (!q || String(r[textKey]).toLowerCase().includes(q)) && (type === 'all' || r[typeKey] === type));
  const by = {
    relevance: (a, b) => b.relevance - a.relevance || b.frequency - a.frequency,
    frequency: (a, b) => b.frequency - a.frequency || b.relevance - a.relevance,
    coverage: (a, b) => (b.coverage ?? -1) - (a.coverage ?? -1) || b.frequency - a.frequency,
    alpha: (a, b) => String(a[textKey]).localeCompare(String(b[textKey])),
  }[sort] || null;
  if (by) out = [...out].sort(by);
  return out;
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : Array.isArray(v) ? v.join(' | ') : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(rows, columns) {
  const head = columns.map((c) => csvCell(c.label)).join(',');
  const body = (rows || []).map((r) => columns.map((c) => csvCell(typeof c.value === 'function' ? c.value(r) : r[c.key])).join(','));
  return [head, ...body].join('\r\n');
}

/**
 * Bulk include/exclude for a table's rows. Returns a NEW Set; the input is never mutated.
 * mode "select": the set holds the SELECTED items (auto-suggest keywords) - on=true adds, on=false removes.
 * mode "exclude": the set holds the EXCLUDED items (entities, n-grams, ...) - on=true (include) removes, on=false adds.
 */
export function applyBulk(current, items, on, mode = 'select') {
  const next = new Set(current || []);
  for (const item of items || []) {
    const shouldContain = mode === 'select' ? on : !on;
    if (shouldContain) next.add(item);
    else next.delete(item);
  }
  return next;
}
