// Pure form helpers for the brand & keyword settings panel. Mirrors functions/_lib/kw-settings.js.

export const MAX_BRANDS = 50;
export const MAX_BRAND_LEN = 100;

// key -> { label, min, max }
export const NUMBER_FIELDS = Object.freeze({
  lowHangingMinPosition: { label: 'Low hanging min position', min: 1, max: 100 },
  lowHangingMaxPosition: { label: 'Low hanging max position', min: 1, max: 100 },
  minImpressions: { label: 'Minimum impressions', min: 0, max: 100000000 },
  lostMinPrevImpressions: { label: 'Lost min previous impressions', min: 0, max: 100000000 },
  lostConfirmChecks: { label: 'Lost confirm checks', min: 1, max: 30 },
  declinePct: { label: 'Decline %', min: 1, max: 100 },
  visibleMinScore: { label: 'Relevance visible min score', min: 0, max: 100 },
  partialMinScore: { label: 'Relevance partial min score', min: 0, max: 100 },
  defaultLimit: { label: 'Default list size', min: 5, max: 50 },
  aiBatchesPerRun: { label: 'AI batches per run', min: 0, max: 20 },
});

const DEFAULTS = {
  lowHangingMinPosition: 4, lowHangingMaxPosition: 20, minImpressions: 50, lostMinPrevImpressions: 50,
  lostConfirmChecks: 2, declinePct: 50, visibleMinScore: 60, partialMinScore: 40, defaultLimit: 10, aiBatchesPerRun: 3,
};

export function normalizeBrandList(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const s = String(raw ?? '').trim();
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out;
}

export const addBrand = (list, value) => normalizeBrandList([...(list || []), value]);

export function settingsToForm(settings) {
  const s = settings || {};
  const form = { brandVariations: normalizeBrandList(s.brandVariations) };
  for (const key of Object.keys(NUMBER_FIELDS)) form[key] = String(s[key] ?? DEFAULTS[key]);
  return form;
}

// The server requires real integers: coerce the text inputs (empty/garbage -> NaN, caught by validation).
function toNumber(v) {
  if (typeof v === 'number') return v;
  const t = String(v ?? '').trim();
  return t === '' ? NaN : Number(t);
}

export function formToSettings(form) {
  const out = { brandVariations: normalizeBrandList(form?.brandVariations) };
  for (const key of Object.keys(NUMBER_FIELDS)) out[key] = toNumber(form?.[key]);
  return out;
}

export function validateKeywordSettings(form) {
  const errors = {};
  const s = formToSettings(form);
  for (const [key, { label, min, max }] of Object.entries(NUMBER_FIELDS)) {
    const v = s[key];
    if (!Number.isInteger(v) || v < min || v > max) errors[key] = `${label} must be a whole number between ${min} and ${max}.`;
  }
  const raw = Array.isArray(form?.brandVariations) ? form.brandVariations : [];
  if (raw.length > MAX_BRANDS || s.brandVariations.length > MAX_BRANDS) errors.brandVariations = `Use at most ${MAX_BRANDS} brand variations.`;
  else if (raw.some((b) => typeof b !== 'string' || b.trim().length > MAX_BRAND_LEN)) errors.brandVariations = `Each brand variation must be at most ${MAX_BRAND_LEN} characters.`;
  if (!errors.lowHangingMinPosition && !errors.lowHangingMaxPosition && s.lowHangingMinPosition >= s.lowHangingMaxPosition) {
    errors.lowHangingMinPosition = 'Low hanging min position must be less than the max position.';
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

export function changedKeys(form, saved) {
  const next = formToSettings(form);
  const base = formToSettings(settingsToForm(saved));
  const keys = [];
  if (JSON.stringify(next.brandVariations) !== JSON.stringify(base.brandVariations)) keys.push('brandVariations');
  for (const key of Object.keys(NUMBER_FIELDS)) {
    if (!Object.is(next[key], base[key])) keys.push(key);
  }
  return keys;
}

export const isFormChanged = (form, saved) => changedKeys(form, saved).length > 0;
