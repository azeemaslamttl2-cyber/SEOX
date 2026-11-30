import test from "node:test";
import assert from "node:assert/strict";
import { gscSiteToDomain, buildImportedProject } from "./gscImport.js";

test("gscSiteToDomain handles domain properties and URL prefixes", () => {
  assert.equal(gscSiteToDomain("sc-domain:Example.com"), "example.com");
  assert.equal(gscSiteToDomain("https://www.example.com/"), "example.com");
  assert.equal(gscSiteToDomain("https://example.com/blog/"), "example.com/blog");
  assert.equal(gscSiteToDomain("garbage"), "");
  assert.equal(gscSiteToDomain(""), "");
});

test("buildImportedProject mirrors wizard defaults", () => {
  const p = buildImportedProject("example.com", { uid: "7", email: "a@b.c", displayName: "A" });
  assert.equal(p.domain, "example.com");
  assert.equal(p.fullUrl, "https://example.com");
  assert.equal(p.url_limit, 10000);
  assert.equal(p.owner_uid, "7");
  assert.equal(p.project_data.schedule, "weekly");
  assert.match(p.id, /^proj_/);
});
