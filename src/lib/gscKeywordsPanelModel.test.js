import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPanelView } from './gscKeywordsPanelModel.js';

const rows = [{ keyword: 'a' }];

test('no project -> idle', () => assert.equal(selectPanelView({ projectId: '' }).kind, 'idle'));
test('loading without data', () => assert.equal(selectPanelView({ projectId: 'p', loading: true }).kind, 'loading'));
test('error is a muted notice', () => {
  const v = selectPanelView({ projectId: 'p', error: new Error('x') });
  assert.equal(v.kind, 'error');
  assert.equal(v.tone, 'muted');
});
test('rows win over any state', () => {
  assert.equal(selectPanelView({ projectId: 'p', data: { rows, syncState: 'syncing', syncing: true } }).kind, 'rows');
});
test('no_gsc / syncing / no_data / pending / no_relevant map through describeSyncState', () => {
  for (const s of ['no_gsc', 'syncing', 'no_data', 'pending_classification', 'no_relevant']) {
    assert.equal(selectPanelView({ projectId: 'p', data: { rows: [], syncState: s } }).kind, s);
  }
});
test('ready with no rows -> filter_empty', () => {
  assert.equal(selectPanelView({ projectId: 'p', data: { rows: [], syncState: 'ready' } }).kind, 'filter_empty');
});
