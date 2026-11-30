// Pure model for the Studio Content Calendar page (no React, no network).

const DAY_MS = 86400000;
const MAX_YEARS = 2;

const pad = (n) => String(n).padStart(2, '0');
const toIso = (ms) => new Date(ms).toISOString().slice(0, 10);
const utc = (y, m, d) => Date.UTC(y, m - 1, d);

export function isValidDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export const todayIso = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

/** Monday-first month grid covering every week that touches the month. */
export function monthGrid(year, month, today = null) {
  const first = utc(year, month, 1);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const offset = (new Date(first).getUTCDay() + 6) % 7; // Monday = 0
  const weekCount = Math.ceil((offset + daysInMonth) / 7);
  const start = first - offset * DAY_MS;
  const weeks = [];
  for (let w = 0; w < weekCount; w += 1) {
    const week = [];
    for (let d = 0; d < 7; d += 1) {
      const date = toIso(start + (w * 7 + d) * DAY_MS);
      week.push({ date, day: Number(date.slice(8)), inMonth: date.slice(0, 7) === `${year}-${pad(month)}`, isToday: date === today });
    }
    weeks.push(week);
  }
  return { year, month, weeks, start: weeks[0][0].date, end: weeks[weekCount - 1][6].date };
}

export function monthRange(year, month) {
  const g = monthGrid(year, month);
  return { from: g.start, to: g.end };
}

export function shiftMonth(year, month, delta) {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthLabel = (year, month) => `${MONTHS[month - 1]} ${year}`;

/** { 'YYYY-MM-DD': { items: [...by priority desc], events: [...non-planned events] } } */
export function groupByDay(items, events) {
  const out = {};
  const slot = (d) => (out[d] ||= { items: [], events: [] });
  for (const it of items || []) if (it.plannedDate) slot(it.plannedDate).items.push(it);
  for (const ev of events || []) if (ev.type !== 'planned' && ev.date) slot(ev.date).events.push(ev);
  for (const d of Object.values(out)) d.items.sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.topicId - b.topicId);
  return out;
}

const STATUS = {
  pending: ['Queued', 'neutral'], researching: ['Researching', 'neutral'], analyzing: ['Analyzing', 'neutral'],
  prompt_generated: ['Prompt ready', 'neutral'], generating: ['Generating', 'neutral'], optimizing: ['Optimizing', 'neutral'],
  needs_review: ['Needs review', 'warning'], draft: ['Draft', 'warning'], ready_to_publish: ['Ready to publish', 'info'],
  publishing: ['Publishing', 'info'], published: ['Published', 'success'], failed: ['Failed', 'danger']
};
export const statusTone = (article) => (article ? (STATUS[article.status]?.[1] || 'neutral') : 'neutral');
export const statusLabel = (article) => (article ? (STATUS[article.status]?.[0] || article.status) : 'Planned - no article yet');

export function validatePlannedDate(value, today) {
  if (!value) return 'Choose a date.';
  if (!isValidDate(value)) return 'Enter a valid date.';
  const base = new Date(`${today}T00:00:00Z`);
  const shift = (n) => { const d = new Date(base); d.setUTCFullYear(d.getUTCFullYear() + n); return d.toISOString().slice(0, 10); };
  if (value < shift(-MAX_YEARS)) return `Date must not be more than ${MAX_YEARS} years in the past.`;
  if (value > shift(MAX_YEARS)) return `Date must not be more than ${MAX_YEARS} years in the future.`;
  return null;
}

export function buildAutoScheduleRequest({ startDate, perWeek }, today) {
  const errors = [];
  const dateError = validatePlannedDate(startDate, today);
  if (dateError) errors.push(dateError);
  const n = typeof perWeek === 'string' && perWeek.trim() !== '' ? Number(perWeek) : perWeek;
  if (!Number.isInteger(n) || n < 1 || n > 14) errors.push('Articles per week must be a whole number from 1 to 14.');
  return errors.length ? { ok: false, errors } : { ok: true, body: { action: 'auto-schedule', startDate, perWeek: n } };
}

export function calendarEmptyState({ projectId, loading, error, data }) {
  if (!projectId) return { kind: 'no-project', message: 'Select a project to see its content calendar.' };
  if (!data && loading) return { kind: 'loading', message: 'Loading calendar...' };
  if (!data && error) return { kind: 'error', message: error };
  if (!data) return { kind: 'loading', message: 'Loading calendar...' };
  const hasAny = (data.items?.length || 0) + (data.unscheduled?.length || 0) + (data.events?.length || 0) > 0;
  if (!hasAny) return { kind: 'no-topics', message: 'No approved or scheduled topics yet. Approve topics in Topic Strategy, then schedule them here.' };
  if (!data.items?.length && !data.events?.length) return { kind: 'nothing-scheduled', message: 'Nothing is scheduled in this month. Schedule approved topics from the sidebar.' };
  return { kind: 'ready', message: '' };
}

export const itemHref = (item) => (item?.article?.id ? `/studio/articles/${item.article.id}` : '/studio/topics');

const EVENT_LABELS = { planned: 'Planned', generated: 'Generated', reviewed: 'Approved', published: 'Published' };
export const eventLabel = (type) => EVENT_LABELS[type] || type;
