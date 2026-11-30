import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { canonicalJson, keySizes, planTrim } from "../scripts/trim-project-data.mjs";

function crawlState(rows, outlinks) {
  return {
    status: "complete",
    stats: {
      crawledCount: rows,
      latestUrls: Array.from({ length: rows }, (_, i) => ({
        id: `r${i}`, url: `https://example.com/${i}`, status: 200,
        outlinks: Array.from({ length: outlinks }, (_, j) => ({ url: `https://example.com/o${j}` })),
      })),
    },
  };
}

test("planTrim keeps every row by default, counts outlinks and drops an exact W3C duplicate", () => {
  const w3 = { b: 2, a: { c: [1, 2] } };
  const data = {
    crawlState: crawlState(4974, 20),
    w3_validation: w3,
    "w3c-validation": { a: { c: [1, 2] }, b: 2 }, // same content, different key order
    "new-keywords": { rows: [1, 2, 3] },
  };
  const snapshot = JSON.stringify(data);
  const plan = planTrim(data);

  assert.equal(JSON.stringify(data), snapshot, "the input is never modified");
  assert.equal(plan.set.crawlState.stats.latestUrls.length, 4974, "no row is dropped without --cap-rows");
  assert.equal(plan.set.crawlState.stats.latestUrls[4973].url, "https://example.com/4973");
  assert.equal(plan.set.crawlState.stats.latestUrls[0].outlinks, 20);
  assert.equal(plan.set.crawlState.stats.crawledCount, 4974);
  assert.deepEqual(plan.remove, ["w3_validation"]);
  assert.deepEqual(Object.keys(plan.set), ["crawlState"], "no other key is touched");
  assert.equal(plan.actions.length, 2);
  assert.ok(plan.nextTotalBytes < plan.totalBytes / 5);
  assert.match(plan.actions[0], /all 4974 rows kept/);
});

test("--cap-rows is opt-in and the plan says it drops rows", () => {
  const plan = planTrim({ crawlState: crawlState(800, 0) }, { capRows: 500 });
  assert.equal(plan.set.crawlState.stats.latestUrls.length, 500);
  assert.equal(plan.set.crawlState.stats.latestUrls[0].url, "https://example.com/0", "newest rows kept");
  assert.ok(plan.actions[0].includes("DROPS 300 of 800 rows (--cap-rows 500)"));
  const counted = crawlState(800, 0);
  counted.stats.latestUrls.forEach((row) => { row.outlinks = 3; });
  assert.deepEqual(planTrim({ crawlState: counted }).actions, [], "nothing to do without the option");
  assert.equal(plan.sizes[0].key, "crawlState", "sizes are listed largest first");
});

test("planTrim keeps differing W3C reports and small crawls", () => {
  const plan = planTrim({
    crawlState: { status: "complete", stats: { latestUrls: [{ url: "u", outlinks: 3 }] } },
    w3_validation: { a: 1 },
    "w3c-validation": { a: 2 },
  });
  assert.deepEqual(plan.set, {});
  assert.deepEqual(plan.remove, []);
  assert.deepEqual(plan.actions, []);
});

test("planTrim tolerates empty or non-object project_data", () => {
  for (const input of [null, undefined, [], "x", {}]) {
    const plan = planTrim(input);
    assert.deepEqual(plan.actions, []);
  }
});

test("canonicalJson and keySizes", () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] }), '{"a":[{"c":2,"d":1}],"b":1}');
  assert.deepEqual(keySizes({ a: "xx", b: "x" }).map((entry) => entry.key), ["a", "b"]);
});

test("the CLI refuses to run without --project and never applies by default", () => {
  const result = spawnSync(process.execPath, ["scripts/trim-project-data.mjs"], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Usage: .*--project <project_id>.*\[--apply\]/);
  const help = spawnSync(process.execPath, ["scripts/trim-project-data.mjs", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  const bad = spawnSync(process.execPath, ["scripts/trim-project-data.mjs", "--project", "x", "--force"], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown argument: --force/);
  assert.ok(help.stdout.includes("--cap-rows N (DELETES older crawl rows)"));
});
