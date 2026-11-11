import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shouldFlushCrawlState } from './crawlFlushPolicy.js';

const crawled = (extra = {}) => ({ status: 'complete', stats: { crawledCount: 700, latestUrls: [], ...extra } });

describe('shouldFlushCrawlState', () => {
  it('writes a crawl produced in this session', () => {
    assert.equal(shouldFlushCrawlState(crawled(), { hydrated: false }), true);
  });

  it('never writes back a state read at hydration (server, IndexedDB or localStorage)', () => {
    // e.g. the server list had the crawl only as a light copy, or the IndexedDB
    // copy won the merge: writing it ~750 ms after load would overwrite the
    // server crawl with a stale browser copy.
    assert.equal(shouldFlushCrawlState(crawled(), { hydrated: true }), false);
    assert.equal(shouldFlushCrawlState(crawled(), { hydrated: true, serverHasProject: true }), false);
  });

  it('never writes a light list copy, even if modified in this session', () => {
    assert.equal(shouldFlushCrawlState(crawled({ latestUrlsTruncated: true }), { hydrated: false }), false);
  });

  it('skips empty and missing states', () => {
    assert.equal(shouldFlushCrawlState(null), false);
    assert.equal(shouldFlushCrawlState({ status: 'idle', stats: { crawledCount: 0 } }), false);
  });

  it('a hydrated state of a project the server does not know may still be written', () => {
    assert.equal(shouldFlushCrawlState(crawled(), { hydrated: true, serverHasProject: false }), true);
  });
});
