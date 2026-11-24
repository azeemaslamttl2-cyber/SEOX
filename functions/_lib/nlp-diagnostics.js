// "Test NLP Engine": asks the Python NLP service what is installed and runs a REAL sample extraction through it.
//
// Honesty rule: the status is "ok" only when the sample extraction really returned entities, n-grams and noun phrases
// from the models the service reports. A missing BERT model is "degraded" (spaCy only), an unreachable service is "down".
// Nothing here is hard-coded to look healthy.

import { analyzeViaNlp } from './nlp-client.js';

const SAMPLE = [
  'Google released the Pixel 9 in Mountain View, California in August 2024. Apple and Samsung compete with Google in the smartphone market.',
  'Solar panels convert sunlight into electricity, and solar panel installation cost depends on roof size, panel efficiency and local labour rates.',
  'How much do solar panels cost? Many homeowners compare solar panel prices before choosing a solar installer in Lahore or Karachi.',
  'Solar panel installation companies in Pakistan offer panel maintenance, inverter replacement and battery storage for homeowners.',
].join(' ');

function baseUrl(env) {
  const configured = String(env?.NLP_SERVICE_URL ?? '').trim();
  if (configured.toLowerCase() === 'off') return null;
  return (configured || 'http://127.0.0.1:8765').replace(/\/+$/, '');
}

async function lastRuns(db) {
  try {
    const ok = await db.queryOne("SELECT completed_at FROM seo_research_sessions WHERE status IN ('completed','partial') ORDER BY id DESC LIMIT 1");
    const failed = await db.queryOne("SELECT error, completed_at FROM seo_research_sessions WHERE status = 'failed' AND error IS NOT NULL ORDER BY id DESC LIMIT 1");
    return { lastSuccessAt: ok?.completed_at || null, lastError: failed ? { message: String(failed.error).slice(0, 300), at: failed.completed_at || null } : null };
  } catch {
    return { lastSuccessAt: null, lastError: null };
  }
}

export async function runNlpDiagnostics({ env = process.env, db = null, fetchImpl = fetch, analyze = analyzeViaNlp } = {}) {
  const checkedAt = new Date().toISOString();
  const url = baseUrl(env);
  const problems = [];
  const report = {
    status: 'down', checkedAt, problems,
    service: { enabled: Boolean(url), reachable: false, ms: null },
    spacy: { installed: false, version: null, model: null },
    nltk: {
      installed: false, version: null,
      datasets: 'Not required: only data-free NLTK functions are used (n-grams, skip-grams, frequency distributions, Porter stemmer). Stopwords come from spaCy.',
    },
    transformers: { loaded: false, model: null, error: null },
    sample: null,
    ...(db ? await lastRuns(db) : { lastSuccessAt: null, lastError: null }),
  };
  if (!url) { problems.push('The NLP service is switched off (NLP_SERVICE_URL=off).'); return report; }

  const started = Date.now();
  try {
    const response = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(5000) });
    report.service.ms = Date.now() - started;
    if (response.ok) {
      const health = await response.json();
      report.service.reachable = true;
      report.spacy.installed = Boolean(health.spacy);
      report.transformers.loaded = Boolean(health.bert);
      report.transformers.model = health.model || null;
      report.transformers.error = health.bert_error || null;
    } else problems.push(`The NLP service answered HTTP ${response.status} on /health.`);
  } catch (error) {
    problems.push(`The NLP service is not reachable (${error?.name === 'TimeoutError' ? 'timed out' : 'connection failed'}).`);
  }
  if (!report.service.reachable) return report;
  if (!report.spacy.installed) problems.push('spaCy is not loaded in the service.');
  if (!report.transformers.loaded) problems.push(`The Hugging Face model is not loaded${report.transformers.error ? `: ${report.transformers.error}` : ''}; entities fall back to spaCy only.`);

  const t0 = Date.now();
  const result = await analyze(SAMPLE, { keyword: 'solar panels', env, timeoutMs: 90000, options: { top: 20, ngram_sizes: [1, 2, 3, 4] }, entities: true });
  if (!result) {
    problems.push('The sample extraction returned nothing.');
    return report;
  }
  const libs = result.libraries || {};
  report.spacy.version = libs.spacy ?? null;
  report.spacy.model = libs.spacy_model ?? null;
  report.nltk.version = libs.nltk ?? null;
  report.nltk.installed = Boolean(libs.nltk);
  report.transformers.model = libs.transformers_model ?? report.transformers.model;
  report.sample = {
    ms: Date.now() - t0, entityEngine: result.entityEngine ?? null,
    entities: (result.entities || []).length, ngrams: Object.values(result.ngrams || {}).reduce((n, list) => n + (list?.length || 0), 0),
    skipGrams: (result.skipGrams || []).length, nounPhrases: (result.nounPhrases || []).length,
    examples: { entities: (result.entities || []).slice(0, 5).map((e) => `${e.entity} (${e.type})`), ngrams: (result.ngrams?.bigrams || []).slice(0, 3).map((g) => g.phrase) },
  };
  if (!report.nltk.installed) problems.push('NLTK is not available in the service.');
  if (!report.sample.entities) problems.push('The sample extraction found no entities.');
  if (!report.sample.ngrams) problems.push('The sample extraction produced no n-grams.');

  const complete = report.spacy.installed && report.nltk.installed && report.sample.entities > 0 && report.sample.ngrams > 0 && report.sample.nounPhrases > 0;
  report.status = complete && report.transformers.loaded ? 'ok' : complete ? 'degraded' : 'down';
  return report;
}
