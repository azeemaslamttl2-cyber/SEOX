import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDomain, onRequest } from "../functions/api/keywords/bucket.js";

const authHeaders = { authorization: "Bearer x" };

function call(method, { url = "http://localhost/api/keywords/bucket", body, deps } = {}) {
  return onRequest(
    { request: new Request(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env: {} },
    deps
  );
}

test("normalizeDomain accepts urls and bare hosts, rejects junk", () => {
  assert.equal(normalizeDomain("https://www.thetowertech.com/about"), "thetowertech.com");
  assert.equal(normalizeDomain("thetowertech.com"), "thetowertech.com");
  assert.equal(normalizeDomain(""), "");
  assert.equal(normalizeDomain("http://"), "");
});

test("bucket requires a session and rejects other methods", async () => {
  assert.equal((await call("GET")).status, 401);
  assert.equal((await call("DELETE")).status, 405);
});

test("route module imports successfully", async () => {
  assert.equal(typeof (await import("../functions/api/keywords/bucket.js")).onRequest, "function");
});
