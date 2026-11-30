import test from "node:test";
import assert from "node:assert/strict";
import { GSC_MODULES, isFreshGscResult, resolveGscData } from "./gsc-server.js";

const audit = (fetchedAt) => ({ signedIn: true, metrics: {}, topQueries: [], fetchedAt });
const insights = (fetchedAt) => ({ signedIn: true, summary: {}, keywords: [], fetchedAt });

test("only the audit and insights keys are managed, never the shared gsc key", () => {
  assert.deepEqual(Object.keys(GSC_MODULES), ["gsc_audit", "gsc_insights"]);
});

test("freshness needs a usable result with a recent fetchedAt", () => {
  const now = Date.parse("2026-10-02T12:00:00Z");
  assert.equal(isFreshGscResult("gsc_audit", audit("2026-10-02T00:00:00Z"), now), true);
  assert.equal(isFreshGscResult("gsc_audit", audit("2026-09-30T00:00:00Z"), now), false);
  assert.equal(isFreshGscResult("gsc_audit", audit(undefined), now), false);
  assert.equal(isFreshGscResult("gsc_audit", insights(new Date().toISOString()), now), false);
  assert.equal(isFreshGscResult("gsc_insights", insights("2026-10-02T00:00:00Z"), now), true);
});

test("fresh saved results are served without calling Google", async () => {
  const now = new Date().toISOString();
  const saved = { gsc_audit: audit(now), gsc_insights: insights(now) };
  const result = await resolveGscData({ env: {}, project: { user_id: 1, project_id: "p" }, saved });
  assert.equal(result.gsc_audit.status, "cached");
  assert.equal(result.gsc_insights.data, saved.gsc_insights);
});

import { findSiteAcrossConnections } from "./gsc-server.js";

const conn = (id, email) => ({ id, google_email: email, access_token: `t${id}`, refresh_token: "r", expires_at: "2099-01-01 00:00:00" });
const sitesByToken = { t3: [{ siteUrl: "https://thetowertech.com/" }, { siteUrl: "https://ucp.edu.pk/" }], t2: [{ siteUrl: "https://zerocarbon.com.pk/" }] };
const mkDeps = (connections, over = {}) => ({
  loadConnections: async () => connections,
  tokenFor: async (env, c) => c.access_token,
  listSites: async (token) => { if (!sitesByToken[token]) throw new Error("revoked"); return sitesByToken[token]; },
  ...over
});
const args = { env: {}, userId: 2, projectId: "p", fullUrl: "https://zerocarbon.com.pk", domain: "zerocarbon.com.pk" };

test("with several Google accounts connected, the one that owns the property is used (not just the newest)", async () => {
  // newest account (id 3) has other sites; the older account (id 2) owns zerocarbon.com.pk
  const found = await findSiteAcrossConnections({ ...args, deps: mkDeps([conn(3, "new@x.com"), conn(2, "owner@x.com")]) });
  assert.equal(found.site, "https://zerocarbon.com.pk/");
  assert.equal(found.token, "t2");
  assert.equal(found.email, "owner@x.com");
});

test("the newest account still wins when it has the property", async () => {
  const found = await findSiteAcrossConnections({ ...args, fullUrl: "https://thetowertech.com", domain: "thetowertech.com", deps: mkDeps([conn(3, "new@x.com"), conn(2, "owner@x.com")]) });
  assert.equal(found.token, "t3");
});

test("a revoked account does not hide a working one; no match lists the accounts that were checked", async () => {
  const found = await findSiteAcrossConnections({ ...args, deps: mkDeps([conn(9, "dead@x.com"), conn(2, "owner@x.com")]) });
  assert.equal(found.token, "t2");
  await assert.rejects(
    findSiteAcrossConnections({ ...args, domain: "nowhere.com", fullUrl: "https://nowhere.com", deps: mkDeps([conn(3, "new@x.com"), conn(2, "owner@x.com")]) }),
    (e) => e.code === "GSC_SITE_NOT_FOUND" && /checked new@x\.com, owner@x\.com/.test(e.message)
  );
});

test("only broken accounts: the real error surfaces; no accounts: not connected", async () => {
  await assert.rejects(findSiteAcrossConnections({ ...args, deps: mkDeps([conn(9, "dead@x.com")]) }), /revoked/);
  await assert.rejects(findSiteAcrossConnections({ ...args, deps: mkDeps([]) }), (e) => e.code === "GSC_NOT_CONNECTED");
});
