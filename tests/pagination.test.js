import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_SIZE_OPTIONS, DEFAULT_PAGE_SIZE, pageItems, pageRange } from '../src/lib/pagination.js';

test('10 records per page by default, with larger choices the API accepts', () => {
  assert.equal(DEFAULT_PAGE_SIZE, 10);
  assert.deepEqual(PAGE_SIZE_OPTIONS, [10, 25, 50, 100]);
});

test('page numbers keep first, last and the neighbours, with gaps elided', () => {
  assert.deepEqual(pageItems(1, 1), [1]);
  assert.deepEqual(pageItems(3, 7), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(pageItems(1, 37), [1, 2, 3, 4, 5, 'gap-end', 37]);
  assert.deepEqual(pageItems(18, 37), [1, 'gap-start', 17, 18, 19, 'gap-end', 37]);
  assert.deepEqual(pageItems(37, 37), [1, 'gap-start', 33, 34, 35, 36, 37]);
});

test('visible record range', () => {
  assert.deepEqual(pageRange(1, 10, 365), [1, 10]);
  assert.deepEqual(pageRange(37, 10, 365), [361, 365]);
  assert.deepEqual(pageRange(1, 10, 0), [0, 0]);
});
