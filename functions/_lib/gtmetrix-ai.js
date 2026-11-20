// Optional AI explanation of a stored GTmetrix report. Kept out of gtmetrix-service.js so the core integration never
// depends on an AI provider being configured. Grounded in stored findings only.

import { defaultDb } from './studio-store.js';
import * as store from './gtmetrix-store.js';
import { buildInsights, GtmetrixServiceError } from './gtmetrix-service.js';

const AI_SYSTEM = [
  'You explain one GTmetrix website performance report to a site owner.',
  'Use ONLY the facts in the DATA block. Do not invent issues, metrics, resources or causes that DATA does not show.',
  'Say which findings are measured (metrics, audits) and keep suggestions general and tied to a listed audit.',
  'Never promise or estimate ranking or traffic gains. If something is not in DATA, say it was not provided.',
  'Reply in plain text: a 2-3 sentence summary, then up to 5 prioritised bullet points ("- ").',
].join(' ');

export async function generateAiSummary({ db = defaultDb, env, userId, reportId, deps = {} }) {
  const row = await store.getReportRow(db, userId, reportId);
  if (!row) throw new GtmetrixServiceError('Report not found.', 404, 'not_found');
  const [{ resolveAiCredentials, aiNotConfiguredMessage }, { callAi }] = await Promise.all([import('./ai-provider.js'), import('./ai-client.js')]);
  const creds = await (deps.resolveAiCredentials || resolveAiCredentials)({ id: userId }, env);
  if (!creds.apiKey) throw new GtmetrixServiceError(aiNotConfiguredMessage(creds.provider), 409, 'ai_not_configured');

  const report = store.presentReport(row);
  const recommendations = (await store.listRecommendations(db, Number(row.id))).slice(0, 12);
  const data = {
    url: report.url,
    grade: report.grade,
    scores: { gtmetrix: report.gtmetrixScore, performance: report.performanceScore, structure: report.structureScore },
    metrics: report.summary?.metrics,
    resources: report.resources?.rows,
    recommendations: recommendations.map((r) => ({ title: r.title, severity: r.severity, category: r.category, displayValue: r.displayValue, savingsMs: r.savingsMs, savingsBytes: r.savingsBytes })),
    findings: buildInsights({ report, recommendations }).map((i) => ({ title: i.title, detail: i.detail })),
  };

  let result;
  try {
    result = await (deps.callAi || callAi)({
      provider: creds.provider, apiKey: creds.apiKey, configuredModel: creds.model, system: AI_SYSTEM,
      prompt: `DATA:\n${JSON.stringify(data)}`, maxTokens: 900, timeoutMs: 45000,
    });
  } catch (error) {
    throw new GtmetrixServiceError(`The AI explanation could not be generated: ${String(error?.message || 'provider error').slice(0, 200)}`, 502, 'ai_failed');
  }

  const summary = { text: String(result.text || '').trim().slice(0, 4000), provider: result.provider, model: result.model, at: new Date().toISOString() };
  await db.update('UPDATE gtmetrix_reports SET notes = ? WHERE id = ? AND user_id = ?', [JSON.stringify({ ...(report.notes || {}), aiSummary: summary }), Number(row.id), userId]);
  return summary;
}
