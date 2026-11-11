import test from "node:test";
import assert from "node:assert/strict";
import {
  LIGHT_FLAG,
  LIGHT_LATEST_URLS,
  LIGHT_TOTAL,
  LIGHT_VALUE_LIMIT,
  LIST_KEY_LIMIT,
  MAX_VALUE_BYTES,
  LIGHT_ISSUE_URLS,
  LIGHT_PER_MINUTE,
  SQL_SHAPING_RETRY_MS,
  applyProjectDataWrites,
  buildProjectDataPatch,
  isLightValue,
  normalizeCrawlValueForStorage,
  wholeKeyWrite,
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

test("crawl keys are never omitted: large non-row parts are trimmed, counts kept", () => {
  const big = crawl(400, 5);
  big.stats.auditIssues = Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [`issue-${i}`, {
      slug: `issue-${i}`, title: "T", count: 250,
      urls: Array.from({ length: 250 }, (_, j) => ({ url: `https://example.com/issue/${i}/${j}`, detail: "x".repeat(200) })),
    }])
  );
  big.stats.perMinute = Array.from({ length: 900 }, (_, m) => ({ minute: m, total: 1 }));
  const restBytes = jsonByteSize({ ...big, stats: { ...big.stats, latestUrls: undefined } });
  assert.ok(restBytes > LIGHT_VALUE_LIMIT, "fixture: non-row part over the light limit");
  const light = shapeProjectDataForList({ crawlState: big }).projectData.crawlState;
  assert.ok(light, "never omitted");
  assert.ok(isLightValue(light));
  assert.ok(jsonByteSize(light) <= LIGHT_VALUE_LIMIT);
  assert.equal(light.stats.auditIssues["issue-3"].count, 250, "issue counts preserved");
  assert.equal(light.stats.auditIssues["issue-3"].urls.length, LIGHT_ISSUE_URLS);
  assert.equal(light.stats.perMinute.length, LIGHT_PER_MINUTE);
  assert.equal(light.stats.perMinute.at(-1).minute, 899, "latest minutes kept");
  assert.equal(light.stats.latestUrls.length, LIGHT_LATEST_URLS);
  assert.equal(light.stats.crawledCount, 400);
});

test("a non-row part that cannot be trimmed small enough becomes a bounded skeleton", () => {
  const huge = crawl(150, 1);
  huge.stats.blob = { text: "x".repeat(LIGHT_VALUE_LIMIT * 2) };
  huge.stats.note = "y".repeat(5000);
  const light = shapeProjectDataForList({ crawlState: huge }).projectData.crawlState;
  assert.ok(light, "still not omitted");
  assert.ok(jsonByteSize(light) <= LIGHT_VALUE_LIMIT);
  assert.equal(light.stats.blob, undefined);
  assert.equal(light.stats.note, undefined, "long strings dropped");
  assert.deepEqual(light.stats.byStatus, { "2xx": 150 });
  assert.equal(light.stats.crawledCount, 150);
  assert.equal(light.stats[LIGHT_TOTAL], 150);
});

test("a crawl object without a row list is still flagged light", () => {
  const value = { status: "complete", stats: { crawledCount: 3, pad: "z".repeat(LIST_KEY_LIMIT) } };
  const light = shapeProjectDataForList({ auditState: value }).projectData.auditState;
  assert.equal(light.stats[LIGHT_FLAG], true);
  assert.deepEqual(light.stats.latestUrls, []);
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
  let clock = 1_000;
  const options = { log: null, now: () => clock };
  const result = await loadShapedProjectData(db, [1], options);
  assert.deepEqual(result.get("1"), shapeProjectDataForList(stored[1]));
  await loadShapedProjectData(db, [1], options);
  assert.equal(calls.filter((sql) => /JSON_TABLE/.test(sql)).length, 1, "not retried within the back-off");
  clock += SQL_SHAPING_RETRY_MS;
  await loadShapedProjectData(db, [1], options);
  assert.equal(calls.filter((sql) => /JSON_TABLE/.test(sql)).length, 2, "SQL retried after the back-off");
  resetListShapingFallback();
});

test("save guard keeps every crawl row and only reduces outlinks lists to counts", () => {
  const value = crawl(1700, 4);
  value.extra = { keep: true };
  const { value: capped, changed } = normalizeCrawlValueForStorage(value, quiet);
  assert.equal(changed, true);
  assert.equal(capped.stats.latestUrls.length, 1700, "no row cap");
  assert.equal(capped.stats.latestUrls[1699].url, "https://example.com/p1699");
  assert.equal(capped.stats.latestUrls[0].outlinks, 4);
  assert.deepEqual(capped.stats.latestUrls[0].links, value.stats.latestUrls[0].links, "other row fields are untouched");
  assert.deepEqual(capped.extra, { keep: true });
  assert.equal(capped.stats.crawledCount, 1700);
  assert.equal(value.stats.latestUrls.length, 1700, "input not mutated");
});

test("save guard leaves small crawls with numeric outlinks alone", () => {
  const value = crawl(10, 0);
  value.stats.latestUrls.forEach((entry, i) => { entry.outlinks = i; });
  const result = normalizeCrawlValueForStorage(value, quiet);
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

test("auditor writes that send a new list replace it, keeping every row", () => {
  const plan = planCrawlKeyWrite({
    incoming: crawl(600, 2),
    existingRest: { stats: { extra: 1 } },
    storedListPaths: ["$.stats.latestUrls"],
    mergeExisting: true,
    log: null,
  });
  assert.deepEqual(plan.preservePaths, []);
  assert.equal(plan.value.stats.latestUrls.length, 600);
  assert.equal(plan.value.stats.latestUrls[0].outlinks, 2);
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

test("a changed light copy writes only changed scalar fields, never rows or trimmed members", async () => {
  const stored = { ...crawl(900, 20), note: "old" };
  stored.stats.auditIssues = { a: { count: 60, urls: Array.from({ length: 60 }, (_, i) => ({ url: `u${i}` })) } };
  stored.stats.perMinute = Array.from({ length: 500 }, (_, m) => ({ minute: m, total: 1 }));
  const light = lightenCrawlValue(stored);
  assert.equal(light.stats.auditIssues.a.urls.length, 20, "fixture: the light copy is trimmed");
  light.status = "crawling";
  light.stats.crawledCount = 901;
  light.stats.byStatus = { "2xx": 901 };
  delete light.note;
  const write = await prepareKeyWrite(probeDb(stored), { where: "id = ?", whereParams: [1], key: "crawlState", value: light, log: null });
  assert.deepEqual(write.sets.map((set) => [set.path, set.json]).sort(), [
    ['$."crawlState"."stats"."byStatus"', '{"2xx":901}'],
    ['$."crawlState"."stats"."crawledCount"', "901"],
    ['$."crawlState"."status"', '"crawling"'],
  ]);
  assert.deepEqual(write.removes, [], "members missing from a light copy are never removed");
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

function recordingDb(affectedRows) {
  const statements = [];
  return {
    statements,
    async update(sql, params) {
      statements.push({ sql, params });
      return { affectedRows: statements.length === 1 ? affectedRows : 1 };
    },
  };
}

test("writes use the in-place form, falling back to one object-or-{} statement only when no object row matched", async () => {
  const fast = recordingDb(1);
  await applyProjectDataWrites(fast, { where: "id = ?", whereParams: [7], writes: [wholeKeyWrite("gsc", { a: 1 })] });
  assert.equal(fast.statements.length, 1);
  assert.ok(fast.statements[0].sql.includes("SET project_data = JSON_SET(project_data, ?, CAST(? AS JSON))"));
  assert.ok(fast.statements[0].sql.includes("AND JSON_TYPE(project_data) = 'OBJECT'"));

  const nullRow = recordingDb(0);
  await applyProjectDataWrites(nullRow, { where: "id = ?", whereParams: [7], writes: [wholeKeyWrite("gsc", { a: 1 })], removeKeys: ["toolResults"] });
  assert.equal(nullRow.statements.length, 2);
  const fallback = nullRow.statements[1];
  assert.ok(fallback.sql.includes(
    "project_data = JSON_SET(JSON_REMOVE(CASE WHEN JSON_TYPE(project_data) = 'OBJECT' THEN project_data ELSE JSON_OBJECT() END, ?), ?, CAST(? AS JSON))"
  ));
  assert.ok(fallback.sql.trim().endsWith("WHERE id = ?"), "fallback is not limited to object rows");
  assert.deepEqual(fallback.params, ['$."toolResults"', '$."gsc"', '{"a":1}', 7]);

  const nothing = recordingDb(1);
  assert.deepEqual(await applyProjectDataWrites(nothing, { where: "id = ?", whereParams: [7], writes: [] }), { written: false });
  assert.equal(nothing.statements.length, 0);
});
