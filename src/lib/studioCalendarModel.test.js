import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidDate, monthGrid, monthRange, shiftMonth, monthLabel, groupByDay, statusTone, statusLabel,
  validatePlannedDate, buildAutoScheduleRequest, calendarEmptyState, itemHref, eventLabel
} from './studioCalendarModel.js';

test('isValidDate rejects malformed and impossible dates', () => {
  assert.equal(isValidDate('2026-02-28'), true);
  assert.equal(isValidDate('2026-02-29'), false);
  assert.equal(isValidDate('2028-02-29'), true);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('26-1-1'), false);
  assert.equal(isValidDate(null), false);
});

test('monthGrid: Monday-first 6 weeks max, month boundaries, today flag', () => {
  const g = monthGrid(2026, 11, '2026-11-11'); // Nov 2026 starts on Sunday
  assert.equal(g.weeks.length, 6);
  assert.equal(g.weeks[0][0].date, '2026-10-26');
  assert.equal(g.weeks[0][6].date, '2026-11-01');
  assert.equal(g.weeks[0][6].inMonth, true);
  assert.equal(g.weeks[0][0].inMonth, false);
  assert.equal(g.weeks.flat().filter((d) => d.isToday).map((d) => d.date).join(), '2026-11-11');
  assert.equal(g.weeks.flat().filter((d) => d.inMonth).length, 30);
  assert.ok(g.weeks.every((w) => w.length === 7));
  assert.equal(g.start, '2026-10-26');
  assert.equal(g.end, g.weeks[5][6].date);
});

test('monthGrid: leap year February and year boundary', () => {
  const feb = monthGrid(2028, 2, '2028-02-29');
  assert.equal(feb.weeks.flat().filter((d) => d.inMonth).length, 29);
  assert.ok(feb.weeks.flat().some((d) => d.date === '2028-02-29' && d.inMonth && d.isToday));
  const feb27 = monthGrid(2027, 2, null);
  assert.equal(feb27.weeks.flat().filter((d) => d.inMonth).length, 28);
  assert.equal(feb27.weeks.length, 4); // Feb 2027 starts Monday and has 28 days
  const jan = monthGrid(2027, 1, null);
  assert.equal(jan.weeks[0][0].date, '2026-12-28');
});

test('monthRange spans the visible grid and stays within 366 days', () => {
  const r = monthRange(2026, 11);
  assert.deepEqual(r, { from: '2026-10-26', to: '2026-12-06' });
});

test('shiftMonth wraps years; monthLabel', () => {
  assert.deepEqual(shiftMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(shiftMonth(2026, 1, -1), { year: 2025, month: 12 });
  assert.deepEqual(shiftMonth(2026, 5, 0), { year: 2026, month: 5 });
  assert.equal(monthLabel(2026, 11), 'November 2026');
});

test('groupByDay merges planned items and events per date, sorted by priority', () => {
  const items = [
    { topicId: 1, name: 'A', plannedDate: '2026-11-12', priority: 10, article: null },
    { topicId: 2, name: 'B', plannedDate: '2026-11-12', priority: 80, article: { id: 'x', status: 'draft', score: 70 } },
    { topicId: 3, name: 'C', plannedDate: '2026-11-13', priority: 1, article: null }
  ];
  const events = [
    { date: '2026-11-12', type: 'generated', topicId: 2, articleId: 'x' },
    { date: '2026-11-12', type: 'planned', topicId: 2, articleId: 'x' },
    { date: '2026-11-15', type: 'published', topicId: 9, articleId: 'y' }
  ];
  const by = groupByDay(items, events);
  assert.deepEqual(by['2026-11-12'].items.map((i) => i.name), ['B', 'A']);
  assert.deepEqual(by['2026-11-12'].events.map((e) => e.type), ['generated']); // planned events duplicate the cards
  assert.equal(by['2026-11-15'].items.length, 0);
  assert.equal(by['2026-11-15'].events[0].type, 'published');
  assert.equal(by['2026-11-14'], undefined);
  assert.deepEqual(groupByDay(null, undefined), {});
});

test('statusTone / statusLabel cover every article status and no-article', () => {
  assert.equal(statusTone(null), 'neutral');
  assert.equal(statusTone({ status: 'published' }), 'success');
  assert.equal(statusTone({ status: 'ready_to_publish' }), 'info');
  assert.equal(statusTone({ status: 'failed' }), 'danger');
  assert.equal(statusTone({ status: 'needs_review' }), 'warning');
  assert.equal(statusTone({ status: 'generating' }), 'neutral');
  assert.equal(statusLabel(null), 'Planned - no article yet');
  assert.equal(statusLabel({ status: 'ready_to_publish' }), 'Ready to publish');
});

test('validatePlannedDate', () => {
  const today = '2026-11-11';
  assert.equal(validatePlannedDate('2026-12-01', today), null);
  assert.match(validatePlannedDate('', today), /date/i);
  assert.match(validatePlannedDate('2026-02-31', today), /valid/i);
  assert.match(validatePlannedDate('2020-01-01', today), /past/);
  assert.match(validatePlannedDate('2030-01-01', today), /future/);
});

test('buildAutoScheduleRequest validates and builds the body', () => {
  const today = '2026-11-11';
  assert.deepEqual(buildAutoScheduleRequest({ startDate: '2026-11-16', perWeek: '3' }, today), { ok: true, body: { action: 'auto-schedule', startDate: '2026-11-16', perWeek: 3 } });
  assert.equal(buildAutoScheduleRequest({ startDate: '2026-11-16', perWeek: 0 }, today).ok, false);
  assert.equal(buildAutoScheduleRequest({ startDate: '2026-11-16', perWeek: 15 }, today).ok, false);
  assert.equal(buildAutoScheduleRequest({ startDate: '2026-11-16', perWeek: 1.5 }, today).ok, false);
  assert.equal(buildAutoScheduleRequest({ startDate: 'x', perWeek: 2 }, today).ok, false);
  assert.ok(buildAutoScheduleRequest({ startDate: 'x', perWeek: 0 }, today).errors.length === 2);
});

test('calendarEmptyState is honest', () => {
  assert.equal(calendarEmptyState({ projectId: '' }).kind, 'no-project');
  assert.equal(calendarEmptyState({ projectId: 'p', loading: true, data: null }).kind, 'loading');
  assert.equal(calendarEmptyState({ projectId: 'p', error: 'boom', data: null }).kind, 'error');
  assert.equal(calendarEmptyState({ projectId: 'p', data: { items: [], unscheduled: [], events: [] } }).kind, 'no-topics');
  assert.equal(calendarEmptyState({ projectId: 'p', data: { items: [], unscheduled: [{ topicId: 1 }], events: [] } }).kind, 'nothing-scheduled');
  assert.equal(calendarEmptyState({ projectId: 'p', data: { items: [{ topicId: 1 }], unscheduled: [], events: [] } }).kind, 'ready');
});

test('itemHref and eventLabel', () => {
  assert.equal(itemHref({ topicId: 4, article: { id: 'abc' } }), '/studio/articles/abc');
  assert.equal(itemHref({ topicId: 4, article: null }), '/studio/topics');
  assert.equal(eventLabel('published'), 'Published');
  assert.equal(eventLabel('weird'), 'weird');
});
