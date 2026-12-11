/**
 * Per-module sync schedules: the pure rules. No DB, no network.
 * A "module" is what the Auto Sync page schedules; keywords always follow Search Console.
 */
import { FREQUENCIES, backoffMinutes, nextRunAt, validateSyncSettings } from './sync-schedule.js';

export const MODULE_KEYS = Object.freeze(['crawl', 'gsc', 'pagespeed', 'eeat', 'semantic', 'crawlOptimization', 'w3c', 'gtmetrix', 'malware']);
/** These retry with backoff after a failure; the others wait for their next slot (public validators, paid credits). */
export const RETRYING = Object.freeze(['crawl', 'gsc', 'pagespeed']);
/** Each GTmetrix test spends account credits; a malware scan downloads the site's files (the scanner's own minimum is 6 hours). */
export const MIN_INTERVAL_MINUTES = Object.freeze({ gtmetrix: 1440, malware: 360 });
const MIN_REASON = { gtmetrix: 'can run at most once a day (each test uses credits).', malware: 'can run at most every 6 hours (a scan downloads the site files).' };
const LABELS = { crawl: 'Website crawling', gsc: 'Search Console', pagespeed: 'PageSpeed', eeat: 'EEAT Audit', semantic: 'Semantic Audit', crawlOptimization: 'Crawl Optimization', w3c: 'W3C Validation', gtmetrix: 'GTmetrix', malware: 'Malware & Virus Scanner' };
// 4.5 min (not 5): work released at tick start + 4:30 is always due by the next */5 cron tick.
export const RESUME_DELAY_MS = 4.5 * 60000;

export const moduleOf = (source) => (source === 'keywords' ? 'gsc' : source);

const time = (value) => {
  const t = Date.parse(value || '');
  return Number.isNaN(t) ? null : t;
};

const intervalOf = (frequency, custom) => (frequency === 'custom' ? Number(custom) : frequency === 'monthly' ? 43200 : FREQUENCIES[frequency]);

const enabledInProject = (settings, key) => {
  if (key === 'crawl') return Boolean(settings.crawlEnabled);
  if (key === 'gsc') return Boolean(settings.gscEnabled);
  return Boolean(settings.integrations?.includes(key));
};

/** Module schedules for a website that has none stored yet: a copy of its project-wide schedule. */
export function seedModules(settings = {}) {
  const resume = settings.resumeScope || [];
  const normal = resume.length ? settings.normalNextRunAt || null : null;
  return Object.fromEntries(MODULE_KEYS.map((key) => {
    const enabled = enabledInProject(settings, key);
    let frequency = settings.frequency || 'daily';
    let customIntervalMinutes = frequency === 'custom' ? settings.customIntervalMinutes ?? null : null;
    if (intervalOf(frequency, customIntervalMinutes) < (MIN_INTERVAL_MINUTES[key] || 0)) {
      frequency = 'daily';
      customIntervalMinutes = null;
    }
    const resumeSources = normal && enabled ? resume.filter((source) => moduleOf(source) === key) : [];
    const projectNext = resumeSources.length ? settings.nextRunAt : normal || settings.nextRunAt;
    return [key, {
      enabled,
      frequency,
      customIntervalMinutes,
      startAt: settings.startAt || normal || settings.nextRunAt || null,
      nextRunAt: enabled ? projectNext || null : null,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      consecutiveFailures: enabled ? settings.consecutiveFailures || 0 : 0,
      resumeSources,
      normalNextRunAt: resumeSources.length ? normal : null,
    }];
  }));
}

const asBool = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';

/** Validates the schedule part of each given module: enabled, frequency, interval, start. */
export function validateModules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['modules must be an object'] };
  const errors = [];
  const value = {};
  for (const [key, entry] of Object.entries(input)) {
    if (!MODULE_KEYS.includes(key)) {
      errors.push(`Unknown module: ${String(key).slice(0, 40)}`);
      continue;
    }
    const checked = validateSyncSettings({ frequency: entry?.frequency, customIntervalMinutes: entry?.customIntervalMinutes, startAt: entry?.startAt });
    if (!checked.ok) {
      errors.push(...checked.errors.map((e) => `${LABELS[key]}: ${e}`));
      continue;
    }
    const { frequency, customIntervalMinutes, startAt } = checked.value;
    if (intervalOf(frequency, customIntervalMinutes) < (MIN_INTERVAL_MINUTES[key] || 0)) {
      errors.push(`${LABELS[key]} ${MIN_REASON[key] || 'cannot run that often.'}`);
      continue;
    }
    value[key] = { enabled: asBool(entry?.enabled), frequency, customIntervalMinutes, startAt };
  }
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

// Start times are compared to the minute: the page's date-time box has no seconds.
const minute = (value) => (time(value) === null ? null : Math.floor(time(value) / 60000));

export function scheduleChanged(a, b) {
  return a.enabled !== b.enabled || a.frequency !== b.frequency
    || (a.customIntervalMinutes ?? null) !== (b.customIntervalMinutes ?? null) || minute(a.startAt) !== minute(b.startAt);
}

export function dueModules(modules, now) {
  return MODULE_KEYS.filter((key) => {
    const next = time(modules?.[key]?.nextRunAt);
    return modules?.[key]?.enabled && next !== null && next <= now.getTime();
  });
}

/** The next regular slot after `now` on the module's own grid. */
export function nextSlot(module, timezone, now) {
  try {
    return nextRunAt({
      frequency: module.frequency, customIntervalMinutes: module.customIntervalMinutes,
      startAt: module.startAt || module.nextRunAt, timezone,
    }, now);
  } catch {
    return new Date(now.getTime() + 86400000);
  }
}

const isUnfinished = (r) => r.summary?.hasMore === true || r.summary?.budgetExhausted === true || r.summary?.skipped === 'deadline';

function statusOf(results) {
  if (results.some((r) => r.status === 'failed')) return 'failed';
  if (results.some((r) => r.status === 'needs_reauth')) return 'needs_reauth';
  if (results.every((r) => r.status === 'skipped')) return 'skipped';
  return results.some((r) => r.warnings?.length) ? 'completed_with_errors' : 'completed';
}

/** Unfinished work is resumed only until the module's regular slot; after that the module runs in full again. */
export const isResuming = (module, now) => Boolean(module?.resumeSources?.length) && Date.parse(module.normalNextRunAt || '') > now.getTime();

/** What a scheduled run changes on one module, from the results of that module's sources. */
export function afterRun(module, key, results, { timezone, now }) {
  const kept = time(module.normalNextRunAt);
  const normal = kept !== null && kept > now.getTime() ? new Date(kept) : nextSlot(module, timezone, now);
  const failed = results.filter((r) => r.status === 'failed');
  const retry = failed.length > 0 && RETRYING.includes(key);
  const pending = [...new Set(results.filter((r) => isUnfinished(r) || (retry && r.status === 'failed')).map((r) => r.source))];
  const failures = module.consecutiveFailures || 0;

  let next = normal;
  if (retry) next = new Date(Math.min(normal.getTime(), now.getTime() + backoffMinutes(failures) * 60000));
  else if (pending.length) next = new Date(Math.min(normal.getTime(), now.getTime() + RESUME_DELAY_MS));

  const neverStarted = results.every((r) => r.summary?.skipped === 'deadline');
  let consecutiveFailures = isResuming(module, now) ? failures : 0;
  if (failed.length) consecutiveFailures = failures + 1;
  return {
    nextRunAt: next.toISOString(),
    normalNextRunAt: pending.length ? normal.toISOString() : null,
    resumeSources: pending,
    consecutiveFailures,
    lastRunAt: neverStarted ? module.lastRunAt : now.toISOString(),
    lastStatus: neverStarted ? module.lastStatus : statusOf(results),
    lastError: neverStarted ? module.lastError : results.find((r) => r.error)?.error || null,
  };
}
