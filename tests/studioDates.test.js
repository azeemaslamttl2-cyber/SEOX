import test from 'node:test';
import assert from 'node:assert/strict';
import { isoFromSql, dateOnlyFromSql, toSqlUtc } from '../functions/_lib/studio-store.js';
import { presentTopic } from '../functions/api/studio/topics.js';

// mysql2 returns DATE/DATETIME as Dates built from LOCAL components, whatever the process TZ is.
test('dateOnlyFromSql reads LOCAL components (DATE as local-midnight Date) and passes strings through', () => {
  assert.equal(dateOnlyFromSql(new Date(2026, 10, 21)), '2026-11-21');
  assert.equal(dateOnlyFromSql(new Date(2026, 10, 21, 23, 59, 59)), '2026-11-21');
  assert.equal(dateOnlyFromSql('2026-11-21'), '2026-11-21');
  assert.equal(dateOnlyFromSql('2026-11-21T00:00:00.000Z'), '2026-11-21');
  assert.equal(dateOnlyFromSql(null), null);
  assert.equal(dateOnlyFromSql(new Date('x')), null);
});

test('isoFromSql treats DATETIME as UTC wall-clock: write then read round-trips for local-time Dates', () => {
  const written = toSqlUtc(new Date(Date.UTC(2026, 10, 11, 8, 30, 15)));
  assert.equal(written, '2026-11-11 08:30:15');
  // mysql2 would build this as a local-time Date from the stored wall-clock string
  const asMysql2 = new Date(2026, 10, 11, 8, 30, 15);
  assert.equal(isoFromSql(asMysql2), '2026-11-11T08:30:15.000Z');
  assert.equal(isoFromSql(written), '2026-11-11T08:30:15.000Z');
  assert.equal(isoFromSql(null), null);
  assert.equal(isoFromSql('garbage'), null);
});

test('regression: planned_date stored as 2026-11-21 reads back 2026-11-21 in the topics API presenter', () => {
  const t = presentTopic({ id: 1, kind: 'main', name: 'n', approval: 'approved', recommended_action: 'create', planned_date: new Date(2026, 10, 21) });
  assert.equal(t.plannedDate, '2026-11-21');
});
