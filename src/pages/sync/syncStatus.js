export const DEFAULT_TIMEZONE = 'Asia/Karachi';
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
    if (minutes % 1440 === 0) return minutes === 1440 ? 'Every day' : `Every ${minutes / 1440} days`;
    if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`;
    return `Every ${minutes} min`;
  }
  return FREQUENCIES[settings.frequency] || String(settings.frequency);
}

// Overview row -> a single state key understood by statusInfo().
export function deriveRowState(row) {
  if (!row) return 'disabled';
  if (row.last_run_status === 'running') return 'running';
  if (row.resuming) return 'resuming';
  if (!row.enabled) return row.paused_reason ? 'paused' : 'disabled';
  if (!row.last_run_status) return 'scheduled';
  return row.last_run_status;
}

const SKIP_NOTES = {
  not_connected: 'Not connected, so this source was skipped.',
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
  if (typeof summary.skipped === 'string') notes.push(SKIP_NOTES[summary.skipped] || `Skipped (${summary.skipped}).`);
  if (Array.isArray(summary.warnings)) {
    for (const w of summary.warnings) notes.push(WARNING_NOTES[w] || `Warning: ${w}.`);
  }
  if (summary.hasMore) notes.push('More data remains and will be fetched on a later run.');
  const base = statusInfo(status);
  let tone = base.tone;
  let label = base.label;
  if (tone === 'success' && notes.length) tone = 'warning';
  if (status === 'skipped') tone = tone === 'error' ? tone : 'warning';
  return { label, tone, note: notes.length ? notes.join(' ') : null };
}
