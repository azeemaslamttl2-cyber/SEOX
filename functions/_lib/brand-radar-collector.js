// Runs one Brand Radar DataForSEO request with the rules the module needs:
//   saved fresh answer -> serve it, no paid call
//   suspended / backing off -> no paid call, serve the last saved answer with the reason
//   live call -> save success, never overwrite saved data with an empty or failed answer
//   identical requests in flight -> one paid call
import * as realStore from "./brand-radar-store.js";
import { classifyBrandRadarError, hasRecords, noResultsNotice } from "./brand-radar-provider.js";

const inFlight = new Map();
const RETRY_DELAY_MS = 1500;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function providerErrorOf(state) {
  return {
    kind: state.errorKind || "error",
    code: state.errorCode || "BRAND_RADAR_ERROR",
    message: state.errorMessage || "",
    providerStatusCode: state.providerStatusCode,
    suspended: state.suspended,
    nextRetryAt: state.nextRetryAt,
    lastAttemptAt: state.lastAttemptAt,
  };
}

/** Turns what the legacy handler wrote (status + body) into an error classifyBrandRadarError can read. */
export function errorFromResponse({ status, body }) {
  const providerSide = body?.status_code || body?.status_message;
  const http = /DataForSEO HTTP (\d{3})/i.exec(String(body?.message || ""));
  return {
    status: providerSide ? Number(status) || 400 : http ? Number(http[1]) : 0,
    name: /timeout|aborted/i.test(String(body?.message || "")) ? "TimeoutError" : undefined,
    message: String(body?.message || body?.error || ""),
    data: { status_code: body?.status_code, status_message: body?.status_message },
  };
}

function withMeta(body, meta) {
  return { ...body, ...meta };
}

export async function collect({ db, action, request, run, force = false, projectId = null, store = realStore, now = () => new Date(), retryDelayMs = RETRY_DELAY_MS }) {
  const cacheKey = store.cacheKeyFor(action, request);
  const snapshot = await store.getSnapshot(db, cacheKey);
  const state = await store.getState(db);
  const nowDate = now();

  if (!force && snapshot && nowDate.getTime() - new Date(snapshot.collectedAt).getTime() < store.FRESH_MS) {
    return { status: 200, body: withMeta(snapshot.body, { source: "saved", stale: false, collected_at: snapshot.collectedAt }) };
  }

  if (!force && store.shouldHold(state, nowDate)) {
    await store.logCollection(db, { action, cacheKey, outcome: "skipped", errorKind: state.errorKind, errorCode: state.errorCode, providerStatusCode: state.providerStatusCode }, nowDate);
    return fromFailure({ snapshot, providerError: providerErrorOf(state), status: state.errorKind === "auth" ? 502 : 503 });
  }

  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const job = attempt({ db, action, request, run, cacheKey, snapshot, store, now, retryDelayMs, projectId });
  inFlight.set(cacheKey, job);
  try { return await job; } finally { inFlight.delete(cacheKey); }
}

async function attempt({ db, action, request, run, cacheKey, snapshot, store, now, retryDelayMs, projectId }) {
  let result = await run();
  let failure = result.status >= 400 ? classifyBrandRadarError(errorFromResponse(result)) : null;

  // One automatic retry, only for failures that can clear by themselves.
  if (failure?.retryable && failure.kind !== "rate_limit") {
    await wait(retryDelayMs);
    result = await run();
    failure = result.status >= 400 ? classifyBrandRadarError(errorFromResponse(result)) : null;
  }

  const at = now();
  if (failure) {
    await store.recordFailure(db, failure, at);
    await store.logCollection(db, { action, cacheKey, outcome: "failed", errorKind: failure.kind, errorCode: failure.code, providerStatusCode: failure.providerStatusCode, providerMessage: failure.providerMessage, httpStatus: failure.httpStatus }, at);
    return fromFailure({
      snapshot,
      providerError: { kind: failure.kind, code: failure.code, message: failure.message, providerStatusCode: failure.providerStatusCode, suspended: failure.suspend, nextRetryAt: failure.retryable ? new Date(at.getTime() + store.RETRY_BACKOFF_MS).toISOString() : null, lastAttemptAt: at.toISOString() },
      status: result.status,
    });
  }

  const body = result.body || {};
  const cost = Number(body.cost || 0);
  await store.recordSuccess(db, at);

  if (hasRecords(body)) {
    const count = (Array.isArray(body.brands) ? body.brands.length : 0) || (Array.isArray(body.results) ? body.results.length : 0);
    await store.saveSnapshot(db, { cacheKey, action, request, body, cost, resultCount: count, now: at, projectId });
    await store.logCollection(db, { action, cacheKey, outcome: "success", cost }, at);
    return { status: 200, body: withMeta(body, { source: "live", stale: false, collected_at: at.toISOString() }) };
  }

  // DataForSEO answered, but with nothing. Keep what was saved; say so plainly.
  await store.logCollection(db, { action, cacheKey, outcome: "empty", cost }, at);
  const notice = noResultsNotice();
  if (snapshot) {
    return { status: 200, body: withMeta(snapshot.body, { source: "saved", stale: true, collected_at: snapshot.collectedAt, notice }) };
  }
  return { status: 200, body: withMeta(body, { source: "live", stale: false, collected_at: at.toISOString(), notice }) };
}

function fromFailure({ snapshot, providerError, status }) {
  if (snapshot) {
    return {
      status: 200,
      body: withMeta(snapshot.body, { source: "saved", stale: true, collected_at: snapshot.collectedAt, provider_error: providerError }),
    };
  }
  return { status: status >= 400 ? status : 502, body: { error: "DataForSEO request failed", message: providerError.message, provider_error: providerError } };
}

/** For the legacy handler, which writes to `res`: collects what it sends. */
export function captureResponse() {
  const out = { status: 200, body: null };
  const res = {
    status(code) { out.status = code; return res; },
    json(body) { out.body = body; return res; },
  };
  return { res, out };
}
