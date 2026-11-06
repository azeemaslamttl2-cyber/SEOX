import test from "node:test";
import assert from "node:assert/strict";
import { buildGscBucketList } from "../src/lib/keywordBucketLists.js";

const row = (keyword, clicks, impressions, position) => ({ keys: [keyword, "https://x.com/p"], clicks, impressions, position });
const projectData = {
  "new-keywords": {
    selectedSite: "https://x.com/",
    fetchedAt: "2026-11-06T10:00:00Z",
    currentRows: [row("fresh", 1, 50, 5), row("kept", 2, 20, 3), row("fresh big", 0, 90, 12)],
    previousRows: [row("kept", 2, 20, 3), row("gone", 3, 40, 9)],
  },
  "low-hanging-keywords": { currentRows: [row("near", 1, 30, 12), row("top", 9, 80, 2), row("far", 0, 5, 45)], previousRows: [] },
  "lost-keywords": { currentRows: [row("kept", 2, 20, 3)], previousRows: [row("kept", 2, 20, 3), row("gone", 3, 40, 9), row("gone big", 5, 70, 6)] },
};

test("new keywords are those with impressions now and none before, biggest first", () => {
  const { rows, hasData, fetchedAt } = buildGscBucketList(projectData, "new");
  assert.equal(hasData, true);
  assert.equal(fetchedAt, "2026-11-06T10:00:00Z");
  assert.deepEqual(rows.map((r) => r.keyword), ["fresh big", "fresh"]);
});

test("low hanging keywords rank 8-30 with impressions", () => {
  assert.deepEqual(buildGscBucketList(projectData, "low-hanging").rows.map((r) => r.keyword), ["near"]);
});

test("lost keywords had impressions before and none now, biggest first", () => {
  assert.deepEqual(buildGscBucketList(projectData, "lost").rows.map((r) => r.keyword), ["gone big", "gone"]);
});

test("a kind with no saved snapshot reports hasData false", () => {
  assert.deepEqual(buildGscBucketList({}, "lost"), { rows: [], fetchedAt: "", hasData: false });
  assert.equal(buildGscBucketList(null, "new").hasData, false);
  assert.equal(buildGscBucketList({ "new-keywords": { fetchedAt: "x" } }, "new").hasData, false);
});

test("saved snapshots under the camelCase alias are read too", () => {
  const data = { lostKeywords: projectData["lost-keywords"] };
  assert.equal(buildGscBucketList(data, "lost").rows.length, 2);
});
