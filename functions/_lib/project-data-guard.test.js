import test from "node:test";
import assert from "node:assert/strict";
import {
  LIGHT_FLAG,
  LIGHT_LATEST_URLS,
  LIGHT_TOTAL,
  LIGHT_VALUE_LIMIT,
  LIST_KEY_LIMIT,
  MAX_VALUE_BYTES,
  SAVE_LATEST_URLS_CAP,
  buildProjectDataPatch,
  capCrawlValueForStorage,
  isLightValue,
  jsonByteSize,
  keyPath,
  lightEntry,
  lightenCrawlValue,
  loadShapedProjectData,
  planCrawlKeyWrite,
  prepareKeyWrite,
  resetListShapingFallback,
  serializeForStorage,
  shapeProjectDataForList,
  stripListArtifactsFromProjectData,
} from "./project-data-guard.js";

const quiet = { log: null };

function row(i, outlinks = 3) {
  return {
    id: `r${i}`,
    url: `https://example.com/p${i}`,
    time: "2026-10-01T00:00:00.000Z",
    status: 200,
    loadTime: 120,
    sizeKb: 10,
    contentType: "text/html",
    outlinks: Array.from({ length: outlinks }, (_, j) => ({ url: `https://example.com/o${j}`, anchor: "a" })),
    links: [{ url: "https://example.com/x" }],
    contentText: "body text",
    audit: { titleText: "T" },
  };
}

function crawl(rows, outlinks = 3) {
  return {
    status: "complete",
    stats: {
      crawledCount: rows,
      byStatus: { "2xx": rows },
      auditIssues: { a: { count: 1, urls: [] } },
      latestUrls: Array.from({ length: rows }, (_, i) => row(i, outlinks)),
    },
  };
}

/** A value whose serialized size is exactly `bytes`. */
function valueOfSize(bytes) {
  const value = { s: "" };
  value.s = "x".repeat(bytes - jsonByteSize(value));
  assert.equal(jsonByteSize(value), bytes);
  return value;
}

test("list shaping keeps keys at the limit and omits larger ones with their size", () => {
  const atLimit = valueOfSize(LIST_KEY_LIMIT);
  const over = valueOfSize(LIST_KEY_LIMIT + 1);
  const shaped = shapeProjectDataForList({ small: { a: 1 }, atLimit, "new-keywords": over, schedule: "weekly" });
  assert.deepEqual(Object.keys(shaped.projectData).sort(), ["atLimit", "schedule", "small"]);
  assert.deepEqual(shaped.omitted, { "new-keywords": LIST_KEY_LIMIT + 1 });
  assert.equal(shaped.omittedTotal, LIST_KEY_LIMIT + 1);
  assert.equal(shaped.projectData.atLimit, atLimit, "small values are passed through untouched");
});

test("list shaping replaces a large crawlState with a light copy and records the full size", () => {
  const full = crawl(1200, 40);
  const size = jsonByteSize(full);
  assert.ok(size > LIST_KEY_LIMIT);
  const shaped = shapeProjectDataForList({ crawlState: full, gsc: { ok: true } });
  const light = shaped.projectData.crawlState;
  assert.equal(shaped.omitted.crawlState, size);
  assert.equal(light.status, "complete");
  assert.equal(light.stats.crawledCount, 1200);
  assert.deepEqual(light.stats.auditIssues, full.stats.auditIssues);
  assert.equal(light.stats[LIGHT_FLAG], true);
  assert.equal(light.stats[LIGHT_TOTAL], 1200);
  assert.equal(light.stats.latestUrls.length, LIGHT_LATEST_URLS);
  assert.equal(light.stats.latestUrls[0].url, "https://example.com/p0", "newest rows (list head) are kept");
  assert.equal(light.stats.latestUrls[0].outlinks, 40, "outlinks list becomes its count");
  assert.equal(light.stats.latestUrls[0].links, undefined);
  assert.equal(light.stats.latestUrls[0].contentText, undefined);
  assert.ok(jsonByteSize(light) <= LIGHT_VALUE_LIMIT);
  assert.ok(isLightValue(light));
  assert.equal(full.stats.latestUrls.length, 1200, "input is not mutated");
  assert.ok(Array.isArray(full.stats.latestUrls[0].outlinks));
});

test("light copy also handles an auditor stored as a bare stats object", () => {
  const auditor = { crawledCount: 900, latestUrls: crawl(900, 40).stats.latestUrls };
  const shaped = shapeProjectDataForList({ auditor });
  assert.equal(shaped.projectData.auditor[LIGHT_FLAG], true);
  assert.equal(shaped.projectData.auditor.latestUrls.length, LIGHT_LATEST_URLS);
  assert.equal(shaped.projectData.auditor.crawledCount, 900);
});

test("a crawl key whose remainder is too large is omitted outright", () => {
  const huge = crawl(150, 1);
  huge.stats.auditIssues = { big: { urls: ["x".repeat(LIGHT_VALUE_LIMIT + 10)] } };
  const shaped = shapeProjectDataForList({ crawlState: huge });
  assert.equal(shaped.projectData.crawlState, undefined);
  assert.ok(shaped.omitted.crawlState > LIGHT_VALUE_LIMIT);
});

test("non-crawl keys are never lightened", () => {
  const shaped = shapeProjectDataForList({ duplicate: { latestUrls: crawl(2000).stats.latestUrls } });
  assert.equal(shaped.projectData.duplicate, undefined);
  assert.ok(shaped.omitted.duplicate > 0);
});

test("list shaping is deterministic", () => {
  const input = { crawlState: crawl(700, 30), "lost-keywords": valueOfSize(LIST_KEY_LIMIT * 2), eeat: { score: 1 } };
  assert.deepEqual(shapeProjectDataForList(input), shapeProjectDataForList(structuredClone(input)));
  assert.equal(JSON.stringify(shapeProjectDataForList(input)), JSON.stringify(shapeProjectDataForList(input)));
});

test("lightEntry keeps only small scalar row fields", () => {
  assert.deepEqual(lightEntry({ ...row(1, 5), title: "x".repeat(5000), h1: "H", extra: "dropped" }), {
    id: "r1", url: "https://example.com/p1", time: "2026-10-01T00:00:00.000Z", status: 200,
    contentType: "text/html", loadTime: 120, sizeKb: 10, outlinks: 5, h1: "H",
  });
  assert.equal(lightEntry({ url: "u", outlinks: 7 }).outlinks, 7);
});

test("list loader falls back to Node shaping when JSON_TABLE is unavailable", async () => {
  resetListShapingFallback();
  const stored = { 1: { crawlState: crawl(300, 30), eeat: { score: 2 } } };
  const calls = [];
  const db = {
    async query(sql, params) {
      calls.push(sql);
      if (/JSON_TABLE/.test(sql)) {
        const error = new Error("You have an error in your SQL syntax");
        error.code = "ER_PARSE_ERROR";
        throw error;
      }
      return [{ id: params[0], project_data: stored[params[0]] }];
    },
  };
  const result = await loadShapedProjectData(db, [1], quiet);
  assert.deepEqual(result.get("1"), shapeProjectDataForList(stored[1]));
  await loadShapedProjectData(db, [1], quiet);
  assert.equal(calls.filter((sql) => /JSON_TABLE/.test(sql)).length, 1, "SQL path is not retried after it failed");
  resetListShapingFallback();
});

test("save guard caps crawl rows at 500 and reduces outlinks lists to counts", () => {
  const value = crawl(800, 4);
  value.extra = { keep: true };
  const { value: capped, changed } = capCrawlValueForStorage(value, quiet);
  assert.equal(changed, true);
  assert.equal(capped.stats.latestUrls.length, SAVE_LATEST_URLS_CAP);
  assert.equal(capped.stats.latestUrls[0].url, "https://example.com/p0", "the newest rows are kept");
  assert.equal(capped.stats.latestUrls[0].outlinks, 4);
  assert.deepEqual(capped.stats.latestUrls[0].links, value.stats.latestUrls[0].links, "other row fields are untouched");
  assert.deepEqual(capped.extra, { keep: true });
  assert.equal(capped.stats.crawledCount, 800);
  assert.equal(value.stats.latestUrls.length, 800, "input not mutated");
});

test("save guard leaves small crawls with numeric outlinks alone", () => {
  const value = crawl(10, 0);
  value.stats.latestUrls.forEach((entry, i) => { entry.outlinks = i; });
  const result = capCrawlValueForStorage(value, quiet);
  assert.equal(result.changed, false);
  assert.equal(result.value, value);
});

test("a light write never replaces the stored row list", () => {
  const light = lightenCrawlValue(crawl(4974, 50));
  light.status = "complete";
  light.stats.crawledCount = 4975;
  const plan = planCrawlKeyWrite({ incoming: light, storedListPaths: ["$.stats.latestUrls"], log: null });
  assert.deepEqual(plan.preservePaths, ["$.stats.latestUrls"]);
  assert.equal(plan.value.stats.latestUrls, undefined, "the truncated list is not sent");
  assert.equal(plan.value.stats[LIGHT_FLAG], undefined, "flags are never stored");
  assert.equal(plan.value.stats[LIGHT_TOTAL], undefined);
  assert.equal(plan.value.stats.crawledCount, 4975, "other fields are updated");
});

test("a light write with nothing stored keeps its rows but drops the flags", () => {
  const light = lightenCrawlValue(crawl(300, 5));
  const plan = planCrawlKeyWrite({ incoming: light, storedListPaths: [], log: null });
  assert.deepEqual(plan.preservePaths, []);
  assert.equal(plan.value.stats.latestUrls.length, LIGHT_LATEST_URLS);
  assert.equal(isLightValue(plan.value), false);
});

test("auditor writes keep the old shallow merge and the stored list when none is sent", () => {
  const plan = planCrawlKeyWrite({
    incoming: { status: "complete", stats: { crawledCount: 7 } },
    existingRest: { status: "crawling", note: "kept", stats: { crawledCount: 5, extra: 1 } },
    storedListPaths: ["$.stats.latestUrls"],
    mergeExisting: true,
    log: null,
  });
  assert.deepEqual(plan.value, { status: "complete", note: "kept", stats: { crawledCount: 7, extra: 1 } });
  assert.deepEqual(plan.preservePaths, ["$.stats.latestUrls"]);
});

test("auditor writes that send a new list replace (and cap) it", () => {
  const plan = planCrawlKeyWrite({
    incoming: crawl(600, 2),
    existingRest: { stats: { extra: 1 } },
    storedListPaths: ["$.stats.latestUrls"],
    mergeExisting: true,
    log: null,
  });
  assert.deepEqual(plan.preservePaths, []);
  assert.equal(plan.value.stats.latestUrls.length, SAVE_LATEST_URLS_CAP);
  assert.equal(plan.value.stats.extra, 1);
});

test("patch builder keeps the bare JSON_SET(JSON_REMOVE(project_data)) form MySQL can update in place", () => {
  const patch = buildProjectDataPatch({
    sets: [
      { path: '$."w3c-validation"', json: '{"a":1}' },
      { path: '$."crawlState"."status"', json: '"complete"' },
    ],
    removes: ['$."toolResults"', '$."w3_validation"'],
  });
  assert.equal(patch.sql, "project_data = JSON_SET(JSON_REMOVE(project_data, ?, ?), ?, CAST(? AS JSON), ?, CAST(? AS JSON))");
  assert.deepEqual(patch.params, [
    '$."toolResults"', '$."w3_validation"',
    '$."w3c-validation"', '{"a":1}',
    '$."crawlState"."status"', '"complete"',
  ]);
  assert.equal(buildProjectDataPatch({}), null);
});

/** Fake db answering probeCrawlKey's two queries from a stored crawl value. */
function probeDb(storedValue) {
  const { stats: { latestUrls: _list, ...statsRest }, ...top } = storedValue;
  return {
    async query(sql) {
      if (/JSON_KEYS/.test(sql)) {
        return [{ type: "OBJECT", topKeys: Object.keys(storedValue), statsType: "OBJECT", statsKeys: Object.keys(storedValue.stats), list0: "ARRAY", list1: null }];
      }
      return [{ rest: { ...top, stats: statsRest } }];
    },
  };
}

test("an unchanged echo of a light crawl copy writes nothing", async () => {
  const stored = crawl(900, 20);
  const light = lightenCrawlValue(stored);
  const write = await prepareKeyWrite(probeDb(stored), { where: "id = ?", whereParams: [1], key: "crawlState", value: light, log: null });
  assert.equal(write.keyLevel, false);
  assert.deepEqual(write.sets, []);
  assert.deepEqual(write.removes, []);
});

test("a changed light copy writes only the changed fields, never the row list", async () => {
  const stored = { ...crawl(900, 20), note: "old" };
  const light = lightenCrawlValue(stored);
  light.status = "crawling";
  light.stats.crawledCount = 901;
  delete light.note;
  const write = await prepareKeyWrite(probeDb(stored), { where: "id = ?", whereParams: [1], key: "crawlState", value: light, log: null });
  assert.deepEqual(write.sets.map((set) => [set.path, set.json]).sort(), [
    ['$."crawlState"."stats"."crawledCount"', "901"],
    ['$."crawlState"."status"', '"crawling"'],
  ]);
  assert.deepEqual(write.removes, ['$."crawlState"."note"']);
});

test("keyPath quotes special characters", () => {
  assert.equal(keyPath("new-keywords"), '$."new-keywords"');
  assert.equal(keyPath('a"b\\c'), '$."a\\"b\\\\c"');
});

test("values over the packet budget are rejected with 413 before any write", () => {
  assert.throws(
    () => serializeForStorage({ s: "x".repeat(MAX_VALUE_BYTES) }, "project_data.crawlState"),
    (error) => error.status === 413 && /too large/.test(error.message)
  );
  assert.equal(serializeForStorage({ a: 1 }), '{"a":1}');
});

test("list artefacts are stripped from outgoing project_data", () => {
  const light = lightenCrawlValue(crawl(200));
  assert.deepEqual(stripListArtifactsFromProjectData({ crawlState: light, gsc: { a: 1 } }), { gsc: { a: 1 } });
});
