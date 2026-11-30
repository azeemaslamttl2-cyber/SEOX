import test from 'node:test';
import assert from 'node:assert/strict';
import { formatUntil, lastRunTime } from '../src/lib/speedSchedule.js';
import { withRunTime } from '../functions/_lib/tool-run-time.js';

test('time until the next run reads naturally', () => {
  const now = new Date('2026-11-27T10:00:00Z');
  assert.equal(formatUntil('2026-11-27T10:00:30Z', now), 'in 1 minute');
  assert.equal(formatUntil('2026-11-27T13:00:00Z', now), 'in 3 hours');
  assert.equal(formatUntil('2026-12-02T06:12:00Z', now), 'in 4 days');
  assert.equal(formatUntil('2026-11-27T09:00:00Z', now), '');
  assert.equal(formatUntil('', now), '');
});

test('the run time comes from the result itself, whichever field it uses', () => {
  assert.equal(lastRunTime({ analyzedAt: 'a', syncedAt: 's' }), 'a');
  assert.equal(lastRunTime({ generatedAt: 'g' }), 'g');
  assert.equal(lastRunTime({ syncedAt: 's' }), 's');
  assert.equal(lastRunTime({}), '');
  assert.equal(lastRunTime(null), '');
});

test('older saved results get the database save time, but never a failed or unknown one', () => {
  const epoch = Date.parse('2026-11-20T08:00:00Z') / 1000;
  assert.equal(withRunTime({ score: 1 }, epoch).syncedAt, '2026-11-20T08:00:00.000Z');
  assert.equal(withRunTime({ syncedAt: 'kept' }, epoch).syncedAt, 'kept');
  assert.equal(withRunTime({ generatedAt: 'g' }, epoch).syncedAt, undefined);
  for (const result of [{ status: 'failed' }, { status: 'error' }, { error: 'x' }, { score: 1, lastFailure: { at: 'f' } }]) {
    assert.equal(withRunTime(result, epoch).syncedAt, undefined, JSON.stringify(result));
  }
  assert.equal(withRunTime({ score: 1 }, null).syncedAt, undefined);
  assert.equal(withRunTime(null, epoch), null);
});
