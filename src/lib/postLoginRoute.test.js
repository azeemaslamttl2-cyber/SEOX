import test from "node:test";
import assert from "node:assert/strict";
import { getPostLoginPath, shouldRedirectToImport } from "./postLoginRoute.js";

test("post-login path is always the dashboard", () => {
  assert.equal(getPostLoginPath(), "/dashboard");
});

test("zero projects redirect to import only when storage is ready and not coming from import", () => {
  assert.equal(shouldRedirectToImport({ storageReady: true, projectCount: 0 }), true);
  assert.equal(shouldRedirectToImport({ storageReady: false, projectCount: 0 }), false);
  assert.equal(shouldRedirectToImport({ storageReady: true, projectCount: 2 }), false);
  assert.equal(shouldRedirectToImport({ storageReady: true, projectCount: 0, cameFromImport: true }), false);
});
