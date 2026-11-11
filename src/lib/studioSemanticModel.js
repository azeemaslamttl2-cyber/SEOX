// Pure helpers for the Semantic analysis panel (no React, no network).

export const NO_KEY_TEXT = 'DeepSeek key not configured';
export const BLOCKED_TEXT = 'Blocked until competitor research is finished for this topic.';

export const SEMANTIC_TOOLS = [
  { tool: 'entities_extractor', label: 'Entities Extractor' },
  { tool: 'entities_generator', label: 'Entities Generator' },
  { tool: 'ngrams', label: 'N-Grams' },
  { tool: 'nlp', label: 'NLP' },
  { tool: 'grammar', label: 'Grammar requirements' },
  { tool: 'unique_ngrams', label: 'Unique N-Grams' },
  { tool: 'skip_gram', label: 'Skip-Gram' }
];

export const toolMeta = (tool) => SEMANTIC_TOOLS.find((t) => t.tool === tool) || { tool, label: String(tool) };

/** Fixed display order; missing tools appear as pending; unknown tools are dropped. */
export function orderTools(tools) {
  const byTool = new Map((Array.isArray(tools) ? tools : []).filter((t) => t && typeof t === 'object').map((t) => [t.tool, t]));
  return SEMANTIC_TOOLS.map(({ tool }) => byTool.get(tool) || { tool, status: 'pending', result: null, error: null, source: null, toolVersion: null, analyzedAt: null });
}

const CHIPS = {
  done: { label: 'done', tone: 'success' },
  failed: { label: 'failed', tone: 'danger' },
  awaiting_config: { label: 'awaiting configuration', tone: 'warning' },
  pending: { label: 'pending', tone: 'neutral' },
  running: { label: 'running', tone: 'info' }
};
export const statusChip = (status) => CHIPS[status] || { label: status ? String(status).replace(/_/g, ' ') : 'unknown', tone: 'neutral' };

export function sourceBadge(source) {
  if (source === 'deepseek') return { label: 'AI', tone: 'info' };
  if (source === 'local') return { label: 'local', tone: 'neutral' };
  return null;
}

export const canRetryTool = (t) => !!t && (t.status === 'failed' || t.status === 'awaiting_config');

/** Tools the "Re-run failed tools" button targets (failed only; awaiting-config needs a key first). */
export function retryableTools(tools, { blocked = false } = {}) {
  if (blocked || !Array.isArray(tools)) return [];
  return tools.filter((t) => t?.status === 'failed').map((t) => t.tool);
}

/** Banner above the cards: load error, blocked research, or missing key. null = nothing to say. */
export function panelNotice({ loadError, researchStatus, tools } = {}) {
  if (loadError) return { kind: 'error', message: String(loadError) };
  if (['none', 'failed', 'blocked', 'pending', 'running'].includes(researchStatus)) {
    return { kind: 'blocked', message: BLOCKED_TEXT };
  }
  if (Array.isArray(tools) && tools.some((t) => t?.status === 'awaiting_config')) return { kind: 'awaiting', message: NO_KEY_TEXT };
  return null;
}

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const label = (item, keys) => {
  if (typeof item === 'string') return item.trim();
  if (item && typeof item === 'object') for (const k of keys) if (typeof item[k] === 'string' && item[k].trim()) return item[k].trim();
  return '';
};
const pct = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) : null);
const numOrNull = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const PHRASE_KEYS = ['ngram', 'phrase', 'word', 'text', 'term', 'keyword'];
const phrases = (list) => arr(list).map((x) => label(x, PHRASE_KEYS)).filter(Boolean);
const strings = (list) => arr(list).map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);

const CATEGORY_LABELS = {
  properNouns: 'Proper nouns', commonNouns: 'Common nouns', synonyms: 'Synonyms', antonyms: 'Antonyms',
  hyponyms: 'Hyponyms', hypernyms: 'Hypernyms', meronyms: 'Meronyms', holonyms: 'Holonyms'
};

/** Normalise one tool's stored result into a render-ready shape. Always safe on missing/odd fields. */
export function summarizeResult(tool, data) {
  const d = data && typeof data === 'object' ? data : {};
  switch (tool) {
    case 'entities_extractor': {
      const rows = arr(d.entities).filter((e) => e && typeof e === 'object' && str(e.entity)).map((e) => ({
        entity: str(e.entity), type: str(e.type) || '—', salience: pct(e.salience)
      }));
      return { kind: 'entities', rows, averageSalience: numOrNull(d.averageSalience), empty: !rows.length };
    }
    case 'entities_generator': {
      const groups = arr(d.groups).filter((g) => g && typeof g === 'object').map((g) => ({ keyword: str(g.keyword), entities: strings(g.entities) }));
      return { kind: 'groups', groups, empty: !groups.some((g) => g.entities.length) };
    }
    case 'ngrams': {
      const g = d.ngrams && typeof d.ngrams === 'object' ? d.ngrams : {};
      const tables = [['1-grams', 'unigrams'], ['2-grams', 'bigrams'], ['3-grams', 'trigrams']].map(([lbl, key]) => ({
        label: lbl,
        rows: arr(g[key]).filter((x) => x && typeof x === 'object' && str(x.ngram)).map((x) => ({ ngram: str(x.ngram), count: numOrNull(x.count) }))
      }));
      return { kind: 'ngrams', tables, unique: phrases(d.unique?.ngrams), empty: !tables.some((t) => t.rows.length) };
    }
    case 'nlp': {
      const rows = arr(d.keywords).filter((k) => k && typeof k === 'object' && str(k.keyword)).map((k) => ({
        keyword: str(k.keyword), relevance: numOrNull(k.relevance), type: str(k.type) || '—', sentiment: str(k.sentiment) || '—'
      }));
      return { kind: 'keywords', rows, empty: !rows.length };
    }
    case 'grammar': {
      const rel = d.relations && typeof d.relations === 'object' ? d.relations : {};
      const categories = Object.keys(CATEGORY_LABELS)
        .map((key) => ({ key, label: CATEGORY_LABELS[key], terms: strings(rel[key]) }))
        .filter((c) => c.terms.length);
      return { kind: 'categories', categories, empty: !categories.length };
    }
    case 'unique_ngrams': {
      const items = phrases(d.ngrams);
      return { kind: 'phrases', items, empty: !items.length };
    }
    case 'skip_gram': {
      const items = phrases(d.words);
      return { kind: 'phrases', items, empty: !items.length };
    }
    default:
      return { kind: 'unknown', empty: true };
  }
}

export const isCurrentResponse = ({ seq, current, key, currentKey }) => seq === current && key === currentKey;
