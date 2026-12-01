import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE_KEYS, createArticleSaveQueue, extraStateFields } from './writerAutosave.js';

function fakeTimers() {
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (fn) => { const id = next++; pending.set(id, fn); return id; },
    clearTimeout: (id) => pending.delete(id),
    async run() {
      const due = [...pending.values()];
      pending.clear();
      due.forEach((fn) => fn());
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function setup({ save } = {}) {
  const writes = [];
  const statuses = [];
  const timers = fakeTimers();
  const queue = createArticleSaveQueue({
    save: save || (async (id, state) => { writes.push([id, state.content]); }),
    onStatus: (s) => statuses.push([s.id, s.state]),
    timers,
  });
  return { queue, writes, statuses, timers };
}

test('editing a second article does not drop the first one\'s waiting save', async () => {
  const { queue, writes, timers } = setup();
  queue.schedule('a', { content: '1' });
  queue.schedule('b', { content: '2' });
  await timers.run();
  assert.deepEqual(writes, [['a', '1'], ['b', '2']]);
});

test('only the newest state of an article is saved, and reported', async () => {
  const { queue, writes, statuses, timers } = setup();
  queue.schedule('a', { content: '1' });
  queue.schedule('a', { content: '2' });
  await timers.run();
  assert.deepEqual(writes, [['a', '2']]);
  assert.deepEqual(statuses, [['a', 'saving'], ['a', 'saved']]);
});

test('an unchanged article is not written, and undoing a change cancels its save', async () => {
  const { queue, writes, timers } = setup();
  queue.markClean('a', { content: 'same' });
  queue.schedule('a', { content: 'same' });
  queue.schedule('a', { content: 'changed' });
  queue.schedule('a', { content: 'same' });
  await timers.run();
  await queue.flush('a');
  assert.deepEqual(writes, []);
});

test('a failed save is kept, reported, and retried by flush', async () => {
  let fail = true;
  const writes = [];
  const { queue, statuses, timers } = setup({ save: async (id, state) => { if (fail) throw new Error('offline'); writes.push(state.content); } });
  queue.schedule('a', { content: 'keep me' });
  await timers.run();
  assert.deepEqual(statuses.at(-1), ['a', 'error']);
  await assert.rejects(() => queue.flush('a'), /offline/);
  fail = false;
  await queue.flush('a');
  assert.deepEqual(writes, ['keep me']);
});

test('a cancelled (deleted) article is not written afterwards', async () => {
  const { queue, writes, timers } = setup();
  queue.schedule('a', { content: '1' });
  await queue.cancel('a');
  await timers.run();
  await queue.flush('a');
  assert.deepEqual(writes, []);
});

test('saves of one article never overlap, and cancel waits for the one running', async () => {
  const log = [];
  const releases = [];
  const { queue } = setup({ save: (id, state) => { log.push(`start ${state.content}`); return new Promise((r) => releases.push(() => { log.push(`end ${state.content}`); r(); })); } });
  queue.schedule('a', { content: '1' });
  const first = queue.flush('a');
  await new Promise((r) => setImmediate(r)); // the first save is now running
  queue.schedule('a', { content: '2' });
  const second = queue.flush('a');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(log, ['start 1']);
  releases.shift()();
  await first;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(log, ['start 1', 'end 1', 'start 2']);
  let cancelled = false;
  const cancel = queue.cancel('a').then(() => { cancelled = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(cancelled, false);
  releases.shift()();
  await Promise.all([second, cancel]);
  assert.equal(cancelled, true);
});

test('fields the editor does not manage are kept', () => {
  const stored = { mainKeyword: 'k', content: 'c', currentArticleId: 'a', studioArticleId: 's', studioContentHash: 'h' };
  assert.deepEqual(extraStateFields(stored), { studioArticleId: 's', studioContentHash: 'h' });
  assert.deepEqual(extraStateFields(null), {});
  assert.ok(STATE_KEYS.includes('checkedKeywords') && STATE_KEYS.includes('keywordData'));
});
