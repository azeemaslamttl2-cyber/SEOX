import { DEFAULT_TIMEZONE } from '../../lib/appTimezone.js';

export { DEFAULT_TIMEZONE };
const DASH = '—';

const STATUS_INFO = {
  running: { label: 'Running', tone: 'info' },
  completed: { label: 'Completed', tone: 'success' },
  completed_with_errors: { label: 'Completed with errors', tone: 'warning' },
  failed: { label: 'Failed', tone: 'error' },
  disabled: { label: 'Disabled', tone: 'muted' },
  scheduled: { label: 'Scheduled', tone: 'info' },
  paused: { label: 'Paused', tone: 'warning' },
  resuming: { label: 'Resuming', tone: 'info' },
  needs_reauth: { label: 'Needs reconnect', tone: 'error' },
  warning: { label: 'Warning', tone: 'warning' },
  skipped: { label: 'Skipped', tone: 'warning' }
};
const UNKNOWN = { label: 'Unknown', tone: 'muted' };

export function statusInfo(status) {
  const info = STATUS_INFO[status];
  return info ? { ...info } : { ...UNKNOWN };
}
export const statusLabel = (status) => statusInfo(status).label;
export const statusTone = (status) => statusInfo(status).tone;

export function formatNextRun(iso, timezone) {
  if (!iso) return DASH;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return DASH;
  const make = (tz) => new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  let fmt;
  try { fmt = make(timezone || DEFAULT_TIMEZONE); } catch { fmt = make(DEFAULT_TIMEZONE); }
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`;
}

const FREQUENCIES = {
  '1h': 'Every hour',
  '3h': 'Every 3 hours',
  '6h': 'Every 6 hours',
  '12h': 'Every 12 hours',
  daily: 'Daily',
  '2d': 'Every 2 days',
  weekly: 'Weekly',
  monthly: 'Monthly'
};

export function describeFrequency(settings) {
  if (!settings || !settings.frequency) return DASH;
  if (settings.frequency === 'custom') {
    const minutes = Number(settings.customIntervalMinutes ?? settings.custom_interval_minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) return 'Custom';
    if (minutes % 1440 === 0) return `Every ${minutes / 1440} day${minutes === 1440 ? '' : 's'}`;
    if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`;
    return `Every ${minutes} min`;
  }
  return FREQUENCIES[settings.frequency] || String(settings.frequency);
}

// One label when every switched-on module runs equally often, otherwise "Set per module".
export function describeModuleFrequencies(settings) {
  const on = Object.values(settings?.modules || {}).filter((m) => m.enabled);
  if (!on.length) return describeFrequency(settings);
  const labels = new Set(on.map(describeFrequency));
  return labels.size === 1 ? [...labels][0] : 'Set per module';
}

// Overview row -> a single state key understood by statusInfo().
export function deriveRowState(row) {
  if (!row) return 'disabled';
  if (row.last_run_status === 'running') return 'running';
  if (row.resuming) {
    // A resume chain must never hide a bad last run behind a neutral chip.
    return row.last_run_status === 'failed' || row.last_run_status === 'completed_with_errors' ? row.last_run_status : 'resuming';
  }
  if (!row.enabled) return row.paused_reason ? 'paused' : 'disabled';
  if (!row.last_run_status) return 'scheduled';
  return row.last_run_status;
}

// True when the chip should carry a small 'resuming' note (state is not already 'resuming').
export const isRowResumingNote = (row) => Boolean(row?.resuming) && deriveRowState(row) !== 'resuming' && deriveRowState(row) !== 'running';

// Polling interval: fast only while a run is actually running; slow while merely resuming.
export function pollIntervalMs({ running, resuming }, { runningMs, resumingMs = 45000 } = {}) {
  if (running) return runningMs;
  if (resuming) return resumingMs;
  return null;
}

// Latest source row for a key from the server's per-source latest list.
export function pickLatestSource(latestSources, key) {
  return (Array.isArray(latestSources) ? latestSources : []).find((s) => s?.source === key) || null;
}

const SHORT = {
  not_configured: 'Not configured',
  deadline: 'Skipped: time budget',
  not_connected: 'Not connected',
  no_gsc_data: 'No Search Console data yet',
  robots_unavailable: 'Robots.txt unavailable',
  hasMore: 'Partial: more to fetch'
};
const SKIP_NOTES = {
  not_configured: 'PageSpeed API key not configured',
  not_connected: 'Not connected, so this source was skipped.',
  no_gsc_data: 'No Search Console data has been synced yet, so keywords were not processed.',
  deadline: 'Stopped early because the run hit its time limit; the rest will be picked up next run.'
};
const WARNING_NOTES = {
  robots_unavailable: 'robots.txt could not be fetched, so crawl rules may not have been applied.'
};

// Source run row ({status, summary}) -> {label, tone, note}. Skips, warnings and
// partial (hasMore) results are never presented as plain success.
export function describeSourceSummary(source) {
  const status = source?.status;
  const summary = source?.summary && typeof source.summary === 'object' ? source.summary : {};
  const notes = [];
  let warned = false; // any note that is more than information
  const warn = (text) => { warned = true; notes.push(text); };
  const info = (text) => { notes.push(text); };
  if (typeof summary.skipped === 'string') warn(SKIP_NOTES[summary.skipped] || `Skipped (${summary.skipped}).`);
  if (Array.isArray(summary.warnings)) {
    for (const w of summary.warnings) warn(WARNING_NOTES[w] || `Warning: ${w}.`);
  }
  if (summary.contextThin) info('The project description and crawled pages are thin, so keyword relevance is less certain.');
  if (summary.aiStopped) warn('AI scoring stopped early, so some keywords stay in review until the next run.');
  if (Number(summary.needsReview) > 0) info(`${Number(summary.needsReview).toLocaleString()} keywords are waiting for review.`);
  if (summary.progressSaveFailed) warn('Keyword progress could not be saved; it will start over next run.');
  if (summary.hasMore) warn('More data remains and will be fetched on a later run.');
  const base = statusInfo(status);
  let tone = base.tone;
  let label = base.label;
  if (summary.skipped === 'not_configured') label = 'PageSpeed API key not configured';
  if (tone === 'success' && notes.length) tone = warned ? 'warning' : 'info';
  if (status === 'skipped') tone = tone === 'error' ? tone : 'warning';
  return { label, tone, note: notes.length ? notes.join(' ') : null };
}

// Table cell for one or more sources (e.g. ['gsc'] or ['pagespeed']) from the
// last run's per-source results. With no result it is configuration only and
// never success-toned.
const TONE_RANK = { error: 3, warning: 2, info: 1, success: 0, muted: 0 };
export function describeSourceCell(sources, keys, enabled) {
  const wanted = Array.isArray(keys) ? keys : [keys];
  const mine = (Array.isArray(sources) ? sources : []).filter((s) => wanted.includes(s.source));
  if (!mine.length) {
    return { label: 'Not run yet', tone: enabled ? 'info' : 'muted', note: enabled ? 'Enabled' : 'Off', hasResult: false };
  }
  let worst = null;
  for (const src of mine) {
    const d = describeSourceSummary(src);
    const summary = src.summary && typeof src.summary === 'object' ? src.summary : {};
    let label = d.label;
    if (typeof summary.skipped === 'string') label = SHORT[summary.skipped] || 'Skipped';
    else if (Array.isArray(summary.warnings) && summary.warnings.length) label = SHORT[summary.warnings[0]] || 'Warning';
    else if (summary.hasMore && d.tone === 'warning') label = SHORT.hasMore;
    const cell = { label, tone: d.tone, note: d.note, hasResult: true, at: src.started_at || null };
    if (!worst || TONE_RANK[cell.tone] > TONE_RANK[worst.tone]) worst = cell;
  }
  return worst;
}

export const STALE_RUN_MS = 20 * 60 * 1000;
export const QUEUE_WATCH_MS = 60 * 1000;

// A 'running' run older than 20 minutes is probably dead; the server cleans it
// up. A missing/invalid started_at is not treated as stale.
export function isRunStale(run, now = Date.now()) {
  if (!run || run.status !== 'running' || !run.started_at) return false;
  const started = new Date(run.started_at).getTime();
  if (Number.isNaN(started)) return false;
  return now - started > STALE_RUN_MS;
}

// Run-id comparison, so client/server clock skew is irrelevant. The wait ends
// when the latest run changes or turns running, or after the 60 s ceiling.
export function isQueueWatchOver({ baselineRunId, latest, elapsedMs }) {
  if (latest && (latest.id !== baselineRunId || latest.status === 'running')) return true;
  return elapsedMs >= QUEUE_WATCH_MS;
}
