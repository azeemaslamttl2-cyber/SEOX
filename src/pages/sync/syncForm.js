// Pure helpers for the sync settings form. Limits mirror the server validator
// (the crawler additionally hard-caps concurrency at 5).
export const FREQUENCY_OPTIONS = [
  { value: '1h', label: 'Every hour' },
  { value: '3h', label: 'Every 3 hours' },
  { value: '6h', label: 'Every 6 hours' },
  { value: '12h', label: 'Every 12 hours' },
  { value: 'daily', label: 'Daily' },
  { value: '2d', label: 'Every 2 days' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'custom', label: 'Custom interval' }
];
export const MODE_OPTIONS = [
  { value: 'incremental', label: 'Incremental' },
  { value: 'full', label: 'Full' }
];
export const LIMITS = {
  customIntervalMinutes: [60, 525600],
  maxUrls: [1, 100000],
  maxDepth: [1, 20],
  concurrency: [1, 5],
  delayMs: [0, 10000],
  timeoutMs: [1000, 60000]
};
export const MAX_PATTERNS = 50;
export const MAX_PATTERN_LENGTH = 200;
const DEFAULT_TZ = 'Asia/Karachi';
const HAS_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
const NUMERIC = ['maxUrls', 'maxDepth', 'concurrency', 'delayMs', 'timeoutMs'];

const textOf = (v) => (v === null || v === undefined ? '' : String(v));
const linesOf = (list) => (Array.isArray(list) ? list.join('\n') : '');
const parseLines = (text) =>
  String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

export function settingsToForm(settings) {
  const s = settings || {};
  const pick = (key, fallback) => (s[key] === undefined || s[key] === null ? fallback : s[key]);
  return {
    enabled: Boolean(s.enabled),
    frequency: pick('frequency', 'daily'),
    customIntervalMinutes: textOf(s.customIntervalMinutes),
    startAt: textOf(s.startAt),
    timezone: pick('timezone', DEFAULT_TZ),
    mode: pick('mode', 'incremental'),
    crawlEnabled: Boolean(s.crawlEnabled),
    gscEnabled: s.gscEnabled === undefined ? true : Boolean(s.gscEnabled),
    integrations: Array.isArray(s.integrations) ? [...s.integrations] : [],
    respectRobots: s.respectRobots === undefined ? true : Boolean(s.respectRobots),
    maxUrls: textOf(pick('maxUrls', 5000)),
    maxDepth: textOf(pick('maxDepth', 10)),
    concurrency: textOf(pick('concurrency', 3)),
    delayMs: textOf(pick('delayMs', 250)),
    timeoutMs: textOf(pick('timeoutMs', 15000)),
    includePatterns: linesOf(s.includePatterns),
    excludePatterns: linesOf(s.excludePatterns)
  };
}

export function formToSettings(form) {
  const f = form || {};
  const out = {
    enabled: Boolean(f.enabled),
    frequency: f.frequency,
    customIntervalMinutes: f.frequency === 'custom' && textOf(f.customIntervalMinutes).trim() !== '' ? Number(f.customIntervalMinutes) : null,
    startAt: textOf(f.startAt).trim() || null,
    timezone: textOf(f.timezone).trim(),
    mode: f.mode,
    crawlEnabled: Boolean(f.crawlEnabled),
    gscEnabled: Boolean(f.gscEnabled),
    integrations: Array.isArray(f.integrations) ? [...f.integrations] : [],
    respectRobots: Boolean(f.respectRobots)
  };
  for (const key of NUMERIC) out[key] = Number(f[key]);
  out.includePatterns = parseLines(f.includePatterns);
  out.excludePatterns = parseLines(f.excludePatterns);
  return out;
}

function validTimezone(tz) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function checkInt(form, key, label, errors) {
  const raw = textOf(form[key]).trim();
  const [min, max] = LIMITS[key];
  const n = Number(raw);
  if (raw === '' || !Number.isInteger(n) || n < min || n > max) {
    errors[key] = `${label} must be a whole number from ${min.toLocaleString()} to ${max.toLocaleString()}.`;
  }
}

function checkPatterns(text, key, label, errors) {
  const list = parseLines(text);
  if (list.length > MAX_PATTERNS) errors[key] = `${label}: at most ${MAX_PATTERNS} patterns.`;
  else if (list.some((p) => p.length > MAX_PATTERN_LENGTH)) errors[key] = `${label}: each pattern must be ${MAX_PATTERN_LENGTH} characters or fewer.`;
}

export function validateForm(form) {
  const f = form || {};
  const errors = {};
  if (!FREQUENCY_OPTIONS.some((o) => o.value === f.frequency)) errors.frequency = 'Choose a frequency.';
  if (f.frequency === 'custom') checkInt(f, 'customIntervalMinutes', 'Custom interval (minutes)', errors);
  if (!MODE_OPTIONS.some((o) => o.value === f.mode)) errors.mode = 'Choose a mode.';
  if (!validTimezone(textOf(f.timezone).trim())) errors.timezone = 'Enter a valid IANA timezone, e.g. Asia/Karachi.';
  const start = textOf(f.startAt).trim();
  if (start && !(HAS_OFFSET.test(start) && !Number.isNaN(new Date(start).getTime()))) {
    errors.startAt = 'Enter a date and time with an explicit offset or Z, e.g. 2026-11-12T09:00:00+05:00.';
  }
  checkInt(f, 'maxUrls', 'Max URLs', errors);
  checkInt(f, 'maxDepth', 'Max depth', errors);
  checkInt(f, 'concurrency', 'Concurrency', errors);
  const conc = Number(textOf(f.concurrency).trim());
  if (errors.concurrency && Number.isInteger(conc) && conc > 5 && conc <= 10) {
    errors.concurrency = 'Saved value is above the form maximum of 5. Lower it to save.';
  }
  checkInt(f, 'delayMs', 'Delay (ms)', errors);
  checkInt(f, 'timeoutMs', 'Timeout (ms)', errors);
  checkPatterns(f.includePatterns, 'includePatterns', 'Include patterns', errors);
  checkPatterns(f.excludePatterns, 'excludePatterns', 'Exclude patterns', errors);
  return { ok: Object.keys(errors).length === 0, errors };
}
