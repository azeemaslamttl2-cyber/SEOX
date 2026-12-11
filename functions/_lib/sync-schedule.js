/**
 * Pure schedule math and settings validation for automated project sync.
 * No DB, no network. Uses Intl for timezone conversion (no dependencies).
 */

export const FREQUENCIES = Object.freeze({
  '1h': 60,
  '3h': 180,
  '6h': 360,
  '12h': 720,
  daily: 1440,
  '2d': 2880,
  weekly: 10080,
  monthly: null,
  custom: null
});

export const SYNC_INTEGRATION_KEYS = Object.freeze(['pagespeed', 'gbp', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix', 'malware']);

export const MIN_CUSTOM_INTERVAL_MINUTES = 60;
export const MAX_CUSTOM_INTERVAL_MINUTES = 525600;

export const DEFAULT_SYNC_SETTINGS = Object.freeze({
  enabled: false,
  crawlEnabled: false,
  gscEnabled: true,
  integrations: Object.freeze([]),
  frequency: 'daily',
  customIntervalMinutes: null,
  startAt: null,
  timezone: 'Asia/Karachi',
  mode: 'incremental',
  respectRobots: true,
  maxUrls: 5000,
  maxDepth: 10,
  concurrency: 3,
  delayMs: 250,
  timeoutMs: 15000,
  includePatterns: Object.freeze([]),
  excludePatterns: Object.freeze([])
});

/** Failure backoff: min(5 * 2^n, 360) minutes, n = failures before this one. */
export function backoffMinutes(n) {
  const k = Math.max(0, Math.min(Number(n) | 0, 20));
  return Math.min(5 * 2 ** k, 360);
}

const MINUTE = 60000;
const DAY = 86400000;
const CALENDAR_STEP_DAYS = { daily: 1, '2d': 2, weekly: 7 };

const formatterCache = new Map();
function formatter(timeZone) {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

/** Wall-clock parts of an instant in a zone. */
function zonedParts(date, timeZone) {
  const out = {};
  for (const p of formatter(timeZone).formatToParts(date)) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second };
}

/** Offset (ms) of the zone from UTC at a given instant. */
function offsetAt(ms, timeZone) {
  const p = zonedParts(new Date(ms), timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Wall-clock -> UTC ms. Non-existent local times (DST gap) resolve to the
 * instant just after the gap; ambiguous times resolve to the first occurrence.
 */
function zonedToUtcMs(y, mo, d, h, mi, s, timeZone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const t1 = guess - offsetAt(guess, timeZone);
  const off1 = offsetAt(t1, timeZone);
  if (guess - off1 === t1) {
    // Prefer the earlier of two valid candidates (ambiguous fall-back hour).
    const alt = guess - offsetAt(t1 - 3 * 3600000, timeZone);
    if (alt < t1 && offsetAt(alt, timeZone) === guess - alt) return alt;
    return t1;
  }
  const t2 = guess - off1;
  if (offsetAt(t2, timeZone) === off1) return t2;
  return Math.max(t1, t2); // gap
}

function toDate(v) {
  if (v == null || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function intervalMinutes(settings) {
  const { frequency } = settings;
  if (frequency === 'custom') {
    const n = Number(settings.customIntervalMinutes);
    if (!Number.isInteger(n) || n < MIN_CUSTOM_INTERVAL_MINUTES) {
      throw new RangeError('customIntervalMinutes must be an integer >= 60');
    }
    return n;
  }
  if (!Object.prototype.hasOwnProperty.call(FREQUENCIES, frequency)) {
    throw new RangeError(`Unknown frequency: ${frequency}`);
  }
  return FREQUENCIES[frequency];
}

/** Next slot strictly after `from`. */
export function nextRunAt(settings, from) {
  const fromMs = from.getTime();
  const timeZone = settings.timezone || DEFAULT_SYNC_SETTINGS.timezone;
  const anchor = toDate(settings.startAt) || from;
  const anchorMs = anchor.getTime();
  const { frequency } = settings;

  if (frequency === 'monthly') {
    const a = zonedParts(anchor, timeZone);
    const f = zonedParts(from, timeZone);
    let k = Math.max(0, (f.year - a.year) * 12 + (f.month - a.month) - 1);
    for (;;) {
      const idx = a.month - 1 + k;
      const y = a.year + Math.floor(idx / 12);
      const mo = (idx % 12) + 1;
      const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      const ms = zonedToUtcMs(y, mo, Math.min(a.day, dim), a.hour, a.minute, a.second, timeZone);
      if (ms > fromMs) return new Date(ms);
      k++;
    }
  }

  if (CALENDAR_STEP_DAYS[frequency]) {
    const step = CALENDAR_STEP_DAYS[frequency];
    const a = zonedParts(anchor, timeZone);
    const anchorDay = Date.UTC(a.year, a.month - 1, a.day);
    let k = Math.max(0, Math.floor((fromMs - anchorMs) / (step * DAY)) - 1);
    for (;;) {
      const c = new Date(anchorDay + k * step * DAY);
      const ms = zonedToUtcMs(
        c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate(), a.hour, a.minute, a.second, timeZone
      );
      if (ms > fromMs) return new Date(ms);
      k++;
    }
  }

  const stepMs = intervalMinutes(settings) * MINUTE;
  if (fromMs < anchorMs) return new Date(anchorMs);
  const k = Math.floor((fromMs - anchorMs) / stepMs) + 1;
  return new Date(anchorMs + k * stepMs);
}

/**
 * Next run after a restart/outage. Always a single future slot (> now): any
 * missed slots are skipped rather than replayed.
 */
export function catchUpNextRunAt(settings, lastRunAt, now) {
  const base = lastRunAt && lastRunAt.getTime() < now.getTime() ? lastRunAt : now;
  const next = nextRunAt(settings, base);
  return next.getTime() > now.getTime() ? next : nextRunAt(settings, now);
}

function coerceBool(v) {
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1') return true;
  if (v === 0 || v === '0') return false;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === 'yes' || s === 'on') return true;
    if (s === 'false' || s === 'no' || s === 'off' || s === '') return false;
  }
  return Boolean(v);
}

function validTimezone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const CRAWL_LIMITS = {
  maxUrls: [1, 100000],
  maxDepth: [1, 20],
  concurrency: [1, 10],
  delayMs: [0, 10000],
  timeoutMs: [1000, 60000]
};

function has(input, key) {
  return input[key] !== undefined && input[key] !== null && input[key] !== '';
}

export function validateSyncSettings(input) {
  const src = input && typeof input === 'object' ? input : {};
  const errors = [];
  const value = { ...DEFAULT_SYNC_SETTINGS, integrations: [], includePatterns: [], excludePatterns: [] };

  if (src.enabled !== undefined) value.enabled = coerceBool(src.enabled);
  if (src.respectRobots !== undefined) value.respectRobots = coerceBool(src.respectRobots);
  if (src.crawlEnabled !== undefined) value.crawlEnabled = coerceBool(src.crawlEnabled);
  if (src.gscEnabled !== undefined) value.gscEnabled = coerceBool(src.gscEnabled);

  if (src.integrations !== undefined && src.integrations !== null) {
    const arr = src.integrations;
    if (!Array.isArray(arr) || arr.length > 10) {
      errors.push('integrations must be an array of at most 10 entries');
    } else if (arr.some((k) => typeof k !== 'string' || !SYNC_INTEGRATION_KEYS.includes(k))) {
      errors.push(`integrations entries must be one of: ${SYNC_INTEGRATION_KEYS.join(', ')}`);
    } else {
      value.integrations = [...new Set(arr)];
    }
  }

  if (has(src, 'frequency')) {
    if (typeof src.frequency === 'string' && Object.prototype.hasOwnProperty.call(FREQUENCIES, src.frequency)) {
      value.frequency = src.frequency;
    } else {
      errors.push(`frequency must be one of: ${Object.keys(FREQUENCIES).join(', ')}`);
    }
  }

  if (value.frequency === 'custom') {
    const n = Number(src.customIntervalMinutes);
    if (!has(src, 'customIntervalMinutes') || !Number.isInteger(n)
      || n < MIN_CUSTOM_INTERVAL_MINUTES || n > MAX_CUSTOM_INTERVAL_MINUTES) {
      errors.push(`customIntervalMinutes must be an integer between ${MIN_CUSTOM_INTERVAL_MINUTES} and ${MAX_CUSTOM_INTERVAL_MINUTES}`);
    } else {
      value.customIntervalMinutes = n;
    }
  } else {
    value.customIntervalMinutes = null;
  }

  if (has(src, 'startAt')) {
    const d = toDate(src.startAt);
    if (!d) errors.push('startAt must be a valid date');
    else value.startAt = d.toISOString();
  }

  if (has(src, 'timezone')) {
    if (validTimezone(src.timezone)) value.timezone = src.timezone;
    else errors.push('timezone must be a valid IANA time zone');
  }

  if (has(src, 'mode')) {
    if (src.mode === 'full' || src.mode === 'incremental') value.mode = src.mode;
    else errors.push('mode must be "full" or "incremental"');
  }

  for (const [key, [min, max]] of Object.entries(CRAWL_LIMITS)) {
    if (!has(src, key)) continue;
    const n = Number(src[key]);
    if (!Number.isInteger(n) || n < min || n > max) errors.push(`${key} must be an integer between ${min} and ${max}`);
    else value[key] = n;
  }

  for (const key of ['includePatterns', 'excludePatterns']) {
    if (src[key] === undefined || src[key] === null) continue;
    const arr = src[key];
    if (!Array.isArray(arr) || arr.length > 50) {
      errors.push(`${key} must be an array of at most 50 strings`);
    } else if (arr.some((p) => typeof p !== 'string' || p.length > 200)) {
      errors.push(`${key} entries must be strings of at most 200 characters`);
    } else {
      value[key] = arr.map((p) => p.trim()).filter(Boolean);
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, value };
}
