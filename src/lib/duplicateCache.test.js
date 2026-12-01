import test from "node:test";
import assert from "node:assert/strict";
import { compactDuplicateResult, duplicateSignature } from "./duplicateResult.js";
import { duplicateResultCache as cache, purgeDuplicateCache, reconcileSaved, DUPLICATE_CACHE_MAX_AGE_MS } from "./duplicateCache.js";
import { clearAll } from "./projectDataStore.js";

function fakeStorage(limit = Infinity) {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => map.delete(k),
    setItem(k, v) {
      const others = [...map].filter(([key]) => key !== k).reduce((sum, [, value]) => sum + value.length, 0);
      if (others + v.length > limit) throw new Error("QuotaExceededError");
      map.set(k, v);
    },
  };
}
const done = (syncedAt, url = "a") => ({ status: "completed", syncedAt, duplicatePages: [{ url }] });
function reset(limit) {
  clearAll();
  globalThis.localStorage = fakeStorage(limit);
}

test("crawl source is dropped from saved rows and everything else is kept", () => {
  const input = { status: "completed", summary: { a: 1 }, skippedPages: [{ url: "s" }], duplicatePages: [{ url: "u", rawHtml: "<html>", text: "t", matchPercent: 5, matches: [{ text: "m" }] }] };
  const out = compactDuplicateResult(input);
  assert.deepEqual(out.duplicatePages, [{ url: "u", matchPercent: 5, matches: [{ text: "m" }] }]);
  assert.deepEqual(out.summary, input.summary);
  assert.deepEqual(out.skippedPages, input.skippedPages);
  assert.equal(input.duplicatePages[0].rawHtml, "<html>", "input is not mutated");
  assert.equal(compactDuplicateResult(null), null);
});

test("signature changes with a new scan or a recorded failure", () => {
  assert.equal(duplicateSignature({ syncedAt: "2", scannedAt: "1" }), "2|1");
  assert.notEqual(duplicateSignature({ syncedAt: "2" }), duplicateSignature({ syncedAt: "2", lastFailure: { at: "3" } }));
  assert.equal(duplicateSignature({}), "");
});

test("results are cached per user and project, and survive a reload", () => {
  reset();
  cache.write("u1", "p1", "https://a.com", done("1", "a"), "100");
  cache.write("u1", "p2", "https://b.com", done("1", "b"), "200");
  clearAll(); // a reload empties memory; localStorage remains
  assert.equal(cache.read("u1", "p1", "https://a.com").result.duplicatePages[0].url, "a");
  assert.equal(cache.read("u1", "p1", "https://a.com").version, "100");
  assert.equal(cache.read("u1", "p2", "https://b.com").result.duplicatePages[0].url, "b");
  assert.equal(cache.read("u2", "p1", "https://a.com"), null, "another user sees nothing");
  assert.equal(cache.read("u1", "p1", "https://changed.com"), null, "a changed website URL invalidates");
});

test("memory is used when localStorage is unavailable", () => {
  reset(0);
  cache.write("u1", "p1", "x", done("1"), "1");
  assert.equal(cache.read("u1", "p1", "x").version, "1");
});

test("expired, corrupt and unfinished entries are never returned", () => {
  reset();
  const now = Date.now();
  cache.write("u1", "p1", "x", done("1"), "1", now - DUPLICATE_CACHE_MAX_AGE_MS - 1);
  assert.equal(cache.read("u1", "p1", "x"), null);
  localStorage.setItem("seox.duplicate.v1.u1.p3", "{not json");
  assert.equal(cache.read("u1", "p3", "x"), null);
  assert.equal(localStorage.getItem("seox.duplicate.v1.u1.p3"), null);
  cache.write("u1", "p4", "x", { status: "failed", duplicatePages: [] }, "1");
  assert.equal(cache.read("u1", "p4", "x"), null);
});

test("a full localStorage evicts other duplicate entries to keep the newest", () => {
  reset(400);
  localStorage.setItem("unrelated", "keep");
  cache.write("u1", "p1", "x", done("1", "a".repeat(100)), "1");
  cache.write("u1", "p2", "x", done("1", "b".repeat(100)), "1");
  assert.ok(localStorage.getItem("seox.duplicate.v1.u1.p2"));
  assert.equal(localStorage.getItem("seox.duplicate.v1.u1.p1"), null);
  assert.equal(localStorage.getItem("unrelated"), "keep");
});

test("sign-out and user switch purge other users' entries only", () => {
  reset();
  cache.write("u1", "p1", "x", done("1"), "1");
  cache.write("u2", "p1", "x", done("1"), "1");
  purgeDuplicateCache("u1");
  assert.ok(localStorage.getItem("seox.duplicate.v1.u1.p1"));
  assert.equal(localStorage.getItem("seox.duplicate.v1.u2.p1"), null);
  purgeDuplicateCache("");
  assert.equal(localStorage.length, 0);
});

test("a background response only replaces the screen when it is newer", () => {
  const at = (s) => done(`2026-12-01T0${s}:00:00.000Z`);
  const start = at(1).syncedAt;
  assert.equal(reconcileSaved({ shown: at(1), startSyncedAt: start, response: { notModified: true } }), "keep");
  assert.equal(reconcileSaved({ shown: at(1), startSyncedAt: start, response: { result: at(1) } }), "keep");
  assert.equal(reconcileSaved({ shown: at(1), startSyncedAt: start, response: { result: at(2) } }), "replace");
  assert.equal(reconcileSaved({ shown: at(2), startSyncedAt: at(2).syncedAt, response: { result: at(1) } }), "ignore", "older than the screen");
  assert.equal(reconcileSaved({ shown: at(3), startSyncedAt: start, response: { result: null } }), "ignore", "a retest finished meanwhile");
  assert.equal(reconcileSaved({ shown: at(1), startSyncedAt: start, response: { result: null } }), "remove");
  assert.equal(reconcileSaved({ shown: { status: "idle" }, startSyncedAt: undefined, response: { result: at(1) } }), "replace");
});
