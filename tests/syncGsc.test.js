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
