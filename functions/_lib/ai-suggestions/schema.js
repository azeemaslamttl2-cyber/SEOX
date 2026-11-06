import { createHash } from 'node:crypto';

export const SEVERITIES = Object.freeze(['Critical', 'High', 'Medium', 'Low', 'Passed']);
export const STATUSES = Object.freeze(['Pending', 'In Progress', 'Resolved', 'Ignored']);

const clamp = (v, max) => v.trim().slice(0, max);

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

// Returns { v } or { error }. Absent (undefined) optional -> fallback; wrong type -> error.
function str(obj, key, max, { required = false, fallback = '' } = {}, where = '') {
  const v = obj[key];
  if (v === undefined && !required) return { v: fallback };
  if (typeof v !== 'string') return { error: `${where}${key} must be a string` };
  const c = clamp(v, max);
  if (required && !c) return { error: `${where}${key} must not be empty` };
  return { v: c };
}

export function validateAnalysis(raw, moduleLabel) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Response is not a JSON object' };
  }
  if (!Array.isArray(raw.recommendations)) {
    return { ok: false, error: 'Missing recommendations array' };
  }
  const top = {};
  for (const [key, max] of [['overall_assessment', 400], ['health_status', 80], ['summary', 1200]]) {
    const r = str(raw, key, max);
    if (r.error) return { ok: false, error: r.error };
    top[key] = r.v;
  }
  const recommendations = [];
  const seen = new Set();
  for (let i = 0; i < raw.recommendations.length; i++) {
    const r = raw.recommendations[i];
    const where = `Recommendation ${i}: `;
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      return { ok: false, error: `Recommendation ${i} is not an object` };
    }
    const severity = typeof r.severity === 'string'
      ? SEVERITIES.find((x) => x.toLowerCase() === r.severity.toLowerCase())
      : undefined;
    if (!severity) {
      return { ok: false, error: `${where}invalid severity` };
    }
    const f = {};
    const specs = [
      ['id', 80], ['title', 160, true], ['category', 80], ['problem', 1200, true],
      ['why_it_matters', 1200], ['recommended_solution', 1200, true],
      ['expected_impact', 400], ['implementation_complexity', 40],
    ];
    for (const [key, max, required] of specs) {
      const x = str(r, key, max, { required: !!required }, where);
      if (x.error) return { ok: false, error: x.error };
      f[key] = x.v;
    }
    let steps = [];
    if (r.implementation_steps !== undefined) {
      if (!Array.isArray(r.implementation_steps) || r.implementation_steps.some((t) => typeof t !== 'string')) {
        return { ok: false, error: `${where}implementation_steps must be an array of strings` };
      }
      steps = r.implementation_steps.slice(0, 10).map((t) => clamp(t, 400)).filter(Boolean);
    }
    let id = f.id || `rec-${i + 1}`;
    if (seen.has(id)) {
      let n = 2;
      while (seen.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    seen.add(id);
    const p = Math.floor(Number(r.priority));
    recommendations.push({
      id,
      title: f.title,
      severity,
      category: f.category,
      problem: f.problem,
      why_it_matters: f.why_it_matters,
      recommended_solution: f.recommended_solution,
      implementation_steps: steps,
      expected_impact: f.expected_impact,
      priority: Number.isFinite(p) && p >= 1 ? p : 1,
      implementation_complexity: f.implementation_complexity,
    });
  }
  return { ok: true, value: { module: moduleLabel, ...top, recommendations } };
}
