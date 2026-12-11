// Real-user Core Web Vitals for a project: cache -> CrUX API -> saved snapshot, never a made-up value.
//  - A saved snapshot younger than FRESH_MS is served without calling Google (CrUX updates daily).
//  - A live request that fails (quota, key, network) returns the last good snapshot flagged `stale` with the reason.
//  - Only successful records are stored, one row per CrUX collection period, so history is never overwritten by a failure.
import { defaultDb, ready } from "./studio-store.js";
import { StudioError, assertProjectAccess } from "./studio-access.js";
import { getAdminSetting } from "./app-settings.js";
import { parsePublicHttpUrl } from "./url-security.js";
import { fetchFormFactor, FORM_FACTORS } from "./crux.js";
import { consumeRateLimit } from "./rate-limit.js";
import { latestSnapshot, snapshotHistory, saveSnapshot, recordAttempt, targetHashFor } from "./crux-store.js";
import { CORE_METRICS } from "../../src/lib/cruxMetrics.js";

export const FRESH_MS = 24 * 60 * 60 * 1000;

const hostOf = (value) => { try { return new URL(value).hostname.replace(/^www\./i, "").toLowerCase(); } catch { return ""; } };

/** The page address and its origin. The address must belong to the project's own site. */
export function resolveTarget(project, urlInput) {
  const home = project.full_url || (project.domain ? `https://${project.domain}` : "");
  const raw = String(urlInput || "").trim() || home;
  let parsed;
  try { parsed = parsePublicHttpUrl(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch {
    throw new StudioError("A public http(s) address is required.", 400);
  }
  const projectHost = hostOf(home) || String(project.domain || "").replace(/^www\./i, "").toLowerCase();
  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  if (projectHost && host !== projectHost && !host.endsWith(`.${projectHost}`)) {
    throw new StudioError("That address does not belong to this project.", 400);
  }
  const url = parsed.href;
  return { url, origin: parsed.origin };
}

const flagged = (snapshot, extra = {}) => ({
  status: "ok",
  stale: false,
  provenance: "MEASURED",
  ...snapshot,
  ...extra,
});

// Only an earlier period of the same kind of record (same level, same device coverage) is comparable.
function withDelta(current, history) {
  const previous = history.find((h) => h.collectionPeriod?.lastDate !== current.collectionPeriod?.lastDate && h.level === current.level && h.source === current.source);
  if (!previous) return current;
  const delta = {};
  for (const key of CORE_METRICS) {
    const a = current.metrics?.[key]?.p75;
    const b = previous.metrics?.[key]?.p75;
    if (Number.isFinite(a) && Number.isFinite(b)) delta[key] = Math.round((a - b) * 1000) / 1000;
  }
  return { ...current, previousPeriod: { lastDate: previous.collectionPeriod?.lastDate || null, delta } };
}

export async function getVitals({
  userId, projectId, url, refresh = false, db = defaultDb, env, fetchImpl, now = () => new Date(),
  apiKeyOf = (e) => getAdminSetting("pagespeed_api_key", e), consume = consumeRateLimit,
}) {
  await ready(db);
  await assertProjectAccess(db, userId, projectId);
  const project = await db.queryOne("SELECT project_id, domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1", [userId, projectId]);
  const target = resolveTarget(project || {}, url);
  const targetHash = targetHashFor(target);
  const at = now();
  const out = { projectId, requested: target, devices: {}, fieldSource: "CrUX API", generatedAt: at.toISOString() };

  let apiKey; // read lazily: only when a live call is needed
  let limited = false;
  for (const [device, formFactor] of Object.entries(FORM_FACTORS)) {
    const key = { userId, projectId, targetHash, formFactor: device };
    const saved = await latestSnapshot(db, key);
    const fresh = saved?.fetchedAt && at.getTime() - new Date(saved.fetchedAt).getTime() < FRESH_MS;
    if (fresh && !refresh) {
      const history = await snapshotHistory(db, key);
      out.devices[device] = flagged(withDelta(saved, history), { cached: true });
      continue;
    }
    if (limited) {
      out.devices[device] = saved ? flagged(saved, { stale: true, cached: true, message: "Refresh limit reached; showing the last saved data." }) : { status: "quota_exceeded", message: "Refresh limit reached. Try again later." };
      continue;
    }
    try { await consume(userId, "crux:refresh"); } catch (error) {
      if (error?.code !== "RATE_LIMITED") throw error;
      limited = true;
      out.devices[device] = saved ? flagged(saved, { stale: true, cached: true, message: error.message }) : { status: "quota_exceeded", message: error.message };
      continue;
    }
    if (apiKey === undefined) apiKey = (await apiKeyOf(env)) || "";
    const live = await fetchFormFactor({ apiKey, url: target.url, origin: target.origin, formFactor, fetchImpl });
    if (live.status === "ok") {
      const entry = { ...live, formFactor: device, fetchedAt: at.toISOString() };
      await saveSnapshot(db, { userId, projectId, targetHash, result: entry, now: at });
      await recordAttempt(db, { ...key, status: "ok", message: null, now: at });
      const history = await snapshotHistory(db, key);
      out.devices[device] = flagged(withDelta(entry, history), { cached: false });
      continue;
    }
    await recordAttempt(db, { ...key, status: live.status, message: live.message, now: at });
    // The failure never replaces saved data: the last good snapshot is returned, marked stale, with the reason.
    out.devices[device] = saved
      ? flagged(saved, { stale: true, cached: true, failure: { status: live.status, message: live.message } })
      : { status: live.status, message: live.message, formFactor: device, level: live.level || null, requested: live.requested };
  }
  return out;
}

/** Best-effort refresh used by the scheduled PageSpeed run. Never throws. */
export async function refreshProjectVitals(args) {
  try {
    // Scheduled refreshes are already limited to one per 24 h per address, so they do not spend the user's manual-refresh allowance.
    const result = await getVitals({ consume: async () => {}, ...args, refresh: false });
    const devices = Object.values(result.devices || {});
    return { refreshed: devices.filter((d) => d.cached === false).length, devices: Object.fromEntries(Object.entries(result.devices).map(([k, v]) => [k, v.status])) };
  } catch (error) {
    return { refreshed: 0, error: String(error?.message || error).slice(0, 200) };
  }
}
