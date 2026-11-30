import test from "node:test";
import assert from "node:assert/strict";
import {
  computeGscWindow,
  gscRowId,
  fetchSearchAnalytics,
  syncSearchConsole,
} from "../functions/_lib/sync-gsc.js";

const today = new Date("2026-11-10T12:00:00Z");
const project = { user_id: 7, project_id: "proj-1", domain: "example.com", full_url: "https://example.com/" };

test("computeGscWindow full / incremental / null fallback", () => {
  assert.deepEqual(computeGscWindow({ mode: "full", lastStoredDate: null, today }), {
    startDate: "2026-08-10",
    endDate: "2026-11-07",
  });
  assert.deepEqual(computeGscWindow({ mode: "incremental", lastStoredDate: "2026-11-05", today }), {
    startDate: "2026-11-02",
    endDate: "2026-11-07",
  });
  assert.deepEqual(computeGscWindow({ mode: "incremental", lastStoredDate: null, today }), {
    startDate: "2026-08-10",
    endDate: "2026-11-07",
  });
  // start never after end
  const w = computeGscWindow({ mode: "incremental", lastStoredDate: "2026-11-10", today });
  assert.ok(w.startDate <= w.endDate);
});

test("gscRowId is deterministic, 36 chars, and key-sensitive", () => {
  const base = { projectId: "p", siteUrl: "sc-domain:x.com", date: "2026-11-01", query: "q", page: "https://x.com/a" };
  const id = gscRowId(base);
  assert.equal(id, gscRowId({ ...base }));
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.notEqual(id, gscRowId({ ...base, query: "q2" }));
  assert.notEqual(id, gscRowId({ ...base, page: "https://x.com/b" }));
  assert.notEqual(id, gscRowId({ ...base, date: "2026-11-02" }));
});

test("fetchSearchAnalytics paginates until a short page", async () => {
  const calls = [];
  const pages = [[1, 2, 3], [4, 5, 6], [7]];
  const request = async (body) => {
    calls.push(body.startRow);
    return pages[calls.length - 1];
  };
  const rows = await fetchSearchAnalytics({
    request, site: "s", startDate: "2026-01-01", endDate: "2026-01-02", rowLimit: 3,
  });
  assert.equal(rows.length, 7);
  assert.deepEqual(calls, [0, 3, 6]);
});

test("fetchSearchAnalytics honours maxRows", async () => {
  const request = async () => [1, 2, 3];
  const rows = await fetchSearchAnalytics({
    request, site: "s", startDate: "a", endDate: "b", rowLimit: 3, maxRows: 6,
  });
  assert.equal(rows.length, 6);
});

function makeDeps(overrides = {}) {
  const writes = [];
  const rows = [
    { keys: ["2026-11-01", "kw", "https://example.com/a"], clicks: 3, impressions: 10, ctr: 0.3, position: 4.567 },
    { keys: ["2026-11-01", "zero", "https://example.com/b"], clicks: 0, impressions: 0, ctr: 0, position: 0 },
  ];
  return {
    writes,
    options: {
      now: today,
      loadSite: async () => ({ site: "sc-domain:example.com", token: "ya29.SECRET" }),
      request: async () => rows,
      db: {
        query: async (sql, params) => {
          if (/MAX\(snapshot_date\)/i.test(sql)) return [{ last: null }];
          writes.push({ sql, params });
          return { affectedRows: 1 };
        },
      },
      listSitemaps: async () => ({ sitemap: [{ errors: "2", warnings: "1" }, { errors: 0, warnings: 3 }] }),
      ...overrides,
    },
  };
}

test("syncSearchConsole is idempotent: same ids, ON DUPLICATE KEY UPDATE, skips zero impressions", async () => {
  const a = makeDeps();
  const b = makeDeps();
  const r1 = await syncSearchConsole({ env: {}, project, mode: "full", options: a.options });
  await syncSearchConsole({ env: {}, project, mode: "full", options: b.options });
  assert.equal(r1.status, "completed");
  assert.equal(r1.recordsProcessed, 1);
  assert.equal(r1.latestDate, "2026-11-01");
  assert.equal(a.writes.length, 1);
  assert.match(a.writes[0].sql, /ON DUPLICATE KEY UPDATE/);
  assert.deepEqual(a.writes[0].params, b.writes[0].params);
  const p = a.writes[0].params;
  assert.equal(p[1], "7");
  assert.ok(p.includes(30));
  assert.ok(p.includes(4.57));
  assert.deepEqual(r1.summary.sitemaps, { count: 2, errors: 2, warnings: 4 });
});

test("sitemap failure does not fail the sync", async () => {
  const d = makeDeps({ listSitemaps: async () => { throw new Error("nope"); } });
  const r = await syncSearchConsole({ env: {}, project, mode: "full", options: d.options });
  assert.equal(r.status, "completed");
  assert.equal(r.summary.sitemapsError, "nope");
});

test("error mapping", async () => {
  const coded = (code) => makeDeps({ loadSite: async () => { throw Object.assign(new Error("x"), { code }); } }).options;
  const inv = await syncSearchConsole({ env: {}, project, mode: "full", options: coded("GSC_TOKEN_INVALID") });
  assert.equal(inv.status, "needs_reauth");
  const exp = await syncSearchConsole({ env: {}, project, mode: "full", options: coded("GSC_TOKEN_EXPIRED") });
  assert.equal(exp.status, "needs_reauth");
  const nc = await syncSearchConsole({ env: {}, project, mode: "full", options: coded("GSC_NOT_CONNECTED") });
  assert.equal(nc.status, "completed");
  assert.equal(nc.recordsProcessed, 0);
  assert.equal(nc.summary.skipped, "not_connected");
});

test("unexpected errors fail without leaking tokens", async () => {
  const d = makeDeps({
    loadSite: async () => {
      throw new Error("boom Authorization: Bearer ya29.abc-DEF_1 refresh_token=1//xyz&a=b token ya29.zzz");
    },
  });
  const r = await syncSearchConsole({ env: {}, project, mode: "full", options: d.options });
  assert.equal(r.status, "failed");
  assert.ok(r.error.includes("boom"));
  assert.doesNotMatch(r.error, /ya29|Bearer|1\/\/xyz/);
  assert.doesNotMatch(JSON.stringify(r), /ya29/);
});

test("401 from sites list or analytics -> needs_reauth; 403 quota -> failed; invalid_grant message -> needs_reauth", async () => {
  const withStatus = (status, msg = "denied") => Object.assign(new Error(msg), { code: "GSC_API_ERROR", status });
  const run = async (o) => (await syncSearchConsole({ env: {}, project, mode: "full", options: makeDeps(o).options })).status;
  assert.equal(await run({ loadSite: async () => { throw withStatus(401); } }), "needs_reauth");
  assert.equal(await run({ request: async () => { throw withStatus(401); } }), "needs_reauth");
  assert.equal(await run({ request: async () => { throw withStatus(403, "Quota exceeded"); } }), "failed");
  assert.equal(await run({ loadSite: async () => { throw new Error("invalid_grant: Token has been revoked"); } }), "needs_reauth");
});

test("long values are truncated but ids use untruncated values", async () => {
  const prefix = "x".repeat(1000);
  const rows = [
    { keys: ["2026-11-01", "q".repeat(900), prefix + "a"], clicks: 1, impressions: 1, ctr: 1, position: 1 },
    { keys: ["2026-11-01", "q".repeat(900), prefix + "b"], clicks: 1, impressions: 1, ctr: 1, position: 1 },
  ];
  const d = makeDeps({ request: async () => rows });
  const r = await syncSearchConsole({ env: {}, project, mode: "full", options: d.options });
  assert.equal(r.status, "completed");
  const p = d.writes[0].params;
  assert.notEqual(p[0], p[11]);
  assert.equal(p[4].length, 500);
  assert.equal(p[5].length, 1000);
});

test("75-day window is fetched in 3 contiguous slices; capped slice sets truncated", async () => {
  const calls = [];
  const d = makeDeps({ request: async (body) => { calls.push([body.startDate, body.endDate]); return []; } });
  d.options.db.query = async (sql) => (/MAX\(/.test(sql) ? [{ last: "2026-08-28" }] : { affectedRows: 0 });
  const r = await syncSearchConsole({ env: {}, project, mode: "incremental", options: d.options });
  assert.deepEqual(calls, [
    ["2026-08-25", "2026-09-23"],
    ["2026-09-24", "2026-10-23"],
    ["2026-10-24", "2026-11-07"],
  ]);
  assert.equal(r.summary.truncated, undefined);

  const rows = await fetchSearchAnalytics({ request: async () => [1, 2], site: "s", startDate: "a", endDate: "b", rowLimit: 2, maxRows: 4 });
  assert.equal(rows.truncated, true);
  const capped = makeDeps({ request: async () => Array.from({ length: 2 }, (_, i) => ({ keys: ["2026-11-01", "q" + i, "p"], impressions: 1 })) });
  const r2 = await syncSearchConsole({ env: {}, project, mode: "full", options: { ...capped.options, rowLimit: 2, maxRows: 2 } });
  assert.equal(r2.status, "completed");
  assert.equal(r2.summary.truncated, true);
  assert.equal(r2.summary.truncatedSlices, 3);
});

test("rowLimit 0 does not hang", async () => {
  const rows = await fetchSearchAnalytics({ request: async () => [], site: "s", startDate: "a", endDate: "b", rowLimit: 0 });
  assert.equal(rows.length, 0);
});

test("sanitizer strips JSON-style and bare refresh tokens", async () => {
  const d = makeDeps({ loadSite: async () => { throw new Error('bad {"refresh_token": "1//0gABC-d", "x":1} and 1//0gZZZ'); } });
  const r = await syncSearchConsole({ env: {}, project, mode: "full", options: d.options });
  assert.doesNotMatch(r.error, /1\/\/|0gABC|0gZZZ/);
});

test("syncSearchConsole honours options.budgetMs: stops between slices, keeps fetched rows, flags budgetExhausted", async () => {
  let t = 0;
  const reqs = [];
  const d = makeDeps({
    clock: () => t,
    budgetMs: 1000,
    request: async (body) => {
      reqs.push(body.startDate);
      t += 600; // each analytics page costs 600 ms of fake time
      return [{ keys: [body.startDate, "kw", "https://example.com/a"], clicks: 1, impressions: 5, ctr: 0.2, position: 3 }];
    },
  });
  const r = await syncSearchConsole({ env: {}, project, mode: "full", options: d.options });
  assert.equal(r.status, "completed");
  assert.equal(r.summary.budgetExhausted, true);
  assert.equal(reqs.length, 2); // 0ms and 600ms start a page; 1200ms >= 1000ms stops
  assert.equal(r.recordsProcessed, 2);
  assert.equal(d.writes.length, 1);
});

test("syncSearchConsole without a budget never reports budgetExhausted", async () => {
  const d = makeDeps();
  const r = await syncSearchConsole({ env: {}, project, mode: "full", options: d.options });
  assert.equal(r.summary.budgetExhausted, undefined);
});

test("budget expiring mid-window stores only complete slices; next incremental window leaves no gap", async () => {
  let t = 0;
  const reqs = [];
  const d = makeDeps({
    clock: () => t,
    budgetMs: 1000,
    rowLimit: 1,
    request: async (body) => {
      reqs.push({ start: body.startDate, startRow: body.startRow });
      t += 600;
      // each slice has exactly one row on its first day, then an empty second page
      return body.startRow === 0 ? [{ keys: [body.startDate, "kw", "https://example.com/a"], clicks: 1, impressions: 5, ctr: 0.2, position: 3 }] : [];
    },
  });
  const r = await syncSearchConsole({ env: {}, project, mode: "full", options: d.options });
  assert.equal(r.summary.budgetExhausted, true);
  // first slice paginated to completion (2 pages, past the budget), second slice never started
  assert.equal(reqs.length, 2);
  assert.equal(new Set(reqs.map((q) => q.start)).size, 1);
  assert.deepEqual(reqs.map((q) => q.startRow), [0, 1]);
  assert.equal(r.recordsProcessed, 1);
  assert.equal(r.latestDate, reqs[0].start);
  const next = computeGscWindow({ mode: "incremental", lastStoredDate: r.latestDate, today });
  const sliceEnd = new Date(Date.parse(`${reqs[0].start}T00:00:00Z`) + 29 * 86400000).toISOString().slice(0, 10);
  assert.ok(next.startDate <= sliceEnd, "next window starts inside the last complete slice (no gap)");
});
