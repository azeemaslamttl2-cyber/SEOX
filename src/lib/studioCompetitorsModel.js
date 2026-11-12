// Pure helpers for the Competitor research panel (no React, no network).

export const SERP_NOT_CONFIGURED = 'SERP provider not configured — add DataForSEO credentials in Admin → APIs';

const CHIPS = {
  fetched: { label: 'fetched', tone: 'success' },
  skipped: { label: 'skipped (robots.txt)', tone: 'warning' },
  failed: { label: 'failed', tone: 'danger' }
};
export const pageStatusChip = (status) => CHIPS[status] || { label: status ? String(status).replace(/_/g, ' ') : 'unknown', tone: 'neutral' };

/** Only http(s) URLs may become links. Returns the normalised URL or null. */
export function safeHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

/** Overall panel state from the topic's research stage status + the API payload. */
export function researchState({ stageStatus, research, pages, loadError } = {}) {
  if (loadError) return { kind: 'error', message: String(loadError) };
  if (/^awaiting/.test(String(stageStatus || ''))) return { kind: 'awaiting', message: SERP_NOT_CONFIGURED };
  if (stageStatus === 'failed' || research?.status === 'failed') {
    return { kind: 'failed', message: `failed: ${research?.error || 'unknown error'}` };
  }
  if (research?.status === 'ready') return { kind: 'ready', message: 'Research ready' };
  if (stageStatus && stageStatus !== 'none' && stageStatus !== 'done') return { kind: 'running', message: `Competitor research ${String(stageStatus).replace(/_/g, ' ')}` };
  if ((pages || []).length) return { kind: 'running', message: 'Competitor pages collected; summary not ready yet' };
  return { kind: 'none', message: 'Competitor research has not started for this topic yet.' };
}

const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);
const num = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : 0);

export function normalizeSummary(summary) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const d = s.depth_benchmark && typeof s.depth_benchmark === 'object' ? s.depth_benchmark : null;
  const w = d?.words && typeof d.words === 'object' ? d.words : null;
  // An AI baseline has no observed competitor pages: never show word-count figures for it.
  const isBaseline = s.sources?.basis === 'ai_baseline';
  const out = {
    isBaseline,
    baselineNote: isBaseline ? (typeof s.sources.note === 'string' && s.sources.note ? s.sources.note : 'AI baseline — no competitor data was observed.') : '',
    coveredSubtopics: strList(s.covered_subtopics),
    commonStructure: strList(s.common_structure),
    faqs: strList(s.faqs),
    depth: d ? {
      level: typeof d.level === 'string' ? d.level : '', notes: typeof d.notes === 'string' ? d.notes : '',
      words: w && !isBaseline ? { min: num(w.min), median: num(w.median), max: num(w.max), pages: num(w.pages) } : null
    } : null
  };
  out.hasAny = !!(out.coveredSubtopics.length || out.commonStructure.length || out.faqs.length || out.depth);
  return out;
}

export function groupPages(pages) {
  const list = (Array.isArray(pages) ? pages : []).filter(Boolean);
  const sorted = [...list].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || (a.id ?? 0) - (b.id ?? 0));
  const counts = { fetched: 0, skipped: 0, failed: 0, other: 0, total: sorted.length };
  sorted.forEach((p) => { if (p.status in CHIPS) counts[p.status] += 1; else counts.other += 1; });
  return { pages: sorted, counts };
}

/** True when a response still belongs to the latest request for the same project+topic. */
export const isCurrentResponse = ({ seq, current, key, currentKey }) => seq === current && key === currentKey;
