import { createHash } from 'node:crypto';

export const SEVERITIES = Object.freeze(['Critical', 'High', 'Medium', 'Low', 'Passed']);
export const STATUSES = Object.freeze(['Pending', 'In Progress', 'Resolved', 'Ignored']);

const clamp = (v, max) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.keys(v).sort().reduce((o, k) => { o[k] = sortKeys(v[k]); return o; }, {});
  }
  return v;
}

export function fingerprintResult(result) {
  return createHash('sha256').update(JSON.stringify(sortKeys(result)) ?? 'undefined').digest('hex');
}

export function validateAnalysis(raw, moduleLabel) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Response is not a JSON object' };
  }
  if (!Array.isArray(raw.recommendations)) {
    return { ok: false, error: 'Missing recommendations array' };
  }
  const recommendations = [];
  for (let i = 0; i < raw.recommendations.length; i++) {
    const r = raw.recommendations[i];
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      return { ok: false, error: `Recommendation ${i} is not an object` };
    }
    if (!SEVERITIES.includes(r.severity)) {
      return { ok: false, error: `Recommendation ${i} has invalid severity: ${clamp(r.severity, 40)}` };
    }
    const p = Math.floor(Number(r.priority));
    const steps = Array.isArray(r.implementation_steps) ? r.implementation_steps : [];
    recommendations.push({
      id: clamp(r.id, 80) || `rec-${i + 1}`,
      title: clamp(r.title, 160),
      severity: r.severity,
      category: clamp(r.category, 80),
      problem: clamp(r.problem, 1200),
      why_it_matters: clamp(r.why_it_matters, 1200),
      recommended_solution: clamp(r.recommended_solution, 1200),
      implementation_steps: steps.slice(0, 10).map((s) => clamp(s, 400)).filter(Boolean),
      expected_impact: clamp(r.expected_impact, 400),
      priority: Number.isFinite(p) && p >= 1 ? p : 1,
      implementation_complexity: clamp(r.implementation_complexity, 40),
    });
  }
  return {
    ok: true,
    value: {
      module: moduleLabel,
      overall_assessment: clamp(raw.overall_assessment, 400),
      health_status: clamp(raw.health_status, 80),
      summary: clamp(raw.summary, 1200),
      recommendations,
    },
  };
}
