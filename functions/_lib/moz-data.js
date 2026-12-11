// Every Moz data request goes through fetchMoz: pick the token, answer from the saved copy when it is fresh, otherwise
// check limits, reserve rows, call Moz once (even if several people ask at the same moment) and settle what it cost.
import { createHash } from 'node:crypto';
import { openSecret } from './ai-secrets.js';
import { mozRpc } from './moz-client.js';
import { METHODS, MozInputError } from './moz-methods.js';
import { MozAccessError, checkCredential, resolveCredential } from './moz-credentials.js';
import * as store from './moz-store.js';

const RECHECK_EXHAUSTED_MS = 60 * 60 * 1000;
const inflight = new Map();

export const cacheKeyFor = (ownerType, ownerId, method, data) =>
  createHash('sha256').update(JSON.stringify([ownerType, ownerId, method, data])).digest('hex');

const answer = (entry, extra) => ({
  source: 'Moz API', data: entry.data, fetchedAt: entry.fetchedAt, expiresAt: entry.expiresAt, stale: false, ...extra,
});

async function assertWithinLimits({ db, now, credential, user, estimate }) {
  const { ownerType, ownerId, cred, config, scope } = credential;
  const check = (used, limit, what) => {
    if (limit !== null && limit !== undefined && used + estimate > limit) {
      throw new MozAccessError(
        `This request could use ${estimate} Moz rows and would go over ${what} of ${limit} rows a month (${used} used).`,
        429, 'MOZ_LIMIT');
    }
  };
  const base = { ownerType, ownerId, now: now() };
  check(await store.usedThisMonth(db, base), cred.monthlyLimit, "the token's limit");
  if (scope === 'shared') {
    check(await store.usedThisMonth(db, base), config.sharedMonthlyLimit, 'the shared limit');
    if (!user.admin) check(await store.usedThisMonth(db, { ...base, userId: user.uid }), config.perUserMonthlyLimit, 'your personal share of the shared limit');
  }
}

/** Blocks requests while the quota is used up, looking again (free) at most hourly so it recovers after a reset. */
async function assertQuotaLeft({ credential, env, injected, now }) {
  let cred = credential.cred;
  if (cred.status !== 'quota_exhausted') return;
  const age = now().getTime() - Date.parse(cred.lastAttemptAt || 0);
  if (!(age < RECHECK_EXHAUSTED_MS)) {
    cred = await checkCredential({ ownerType: credential.ownerType, ownerId: credential.ownerId, env }, injected);
  }
  if (cred.status === 'quota_exhausted') {
    throw new MozAccessError('The Moz quota for this token is used up. Saved results are still available.', 429, 'MOZ_QUOTA');
  }
}

async function recordHistory({ db, now, user, projectId, method, data }) {
  if (!projectId) return;
  const rows = method === 'siteMetricsMultiple' ? data.results : method === 'siteMetrics' || method === 'brandAuthority' ? [data] : [];
  for (const row of rows) {
    if (!row.target) continue;
    const m = method === 'brandAuthority' ? { brand_authority: row.brandAuthority } : {
      domain_authority: row.metrics?.domainAuthority,
      page_authority: row.metrics?.pageAuthority,
      spam_score: row.metrics?.spamScore,
      linking_domains: row.metrics?.linkingDomains,
      inbound_links: row.metrics?.inboundLinks,
    };
    await store.saveSnapshots(db, user.uid, projectId, row.target, m, now());
  }
}

/**
 * @returns {Promise<object>} { source, data, fetchedAt, stale, cached, rowsUsed, credential }
 *   With cacheOnly, nothing is sent to Moz and `null` means nothing has been fetched yet.
 */
export async function fetchMoz({ user, projectId = '', method, input, refresh = false, cacheOnly = false, env }, injected = {}) {
  const definition = Object.hasOwn(METHODS, method) ? METHODS[method] : null;
  if (!definition) throw new MozInputError('Unknown Moz request.');
  const db = injected.db || store.defaultDb;
  const now = injected.now || (() => new Date());
  const data = definition.build(input);
  const credential = await resolveCredential({ user, projectId }, injected);
  const { ownerType, ownerId, config, scope } = credential;
  await store.ensureMozTables(db);
  const key = cacheKeyFor(ownerType, ownerId, method, data);
  const saved = await store.readCache(db, key);
  const fresh = saved && Date.parse(saved.expiresAt) > now().getTime();
  const base = { cached: true, rowsUsed: 0, credential: scope };
  if (cacheOnly) return saved ? answer(saved, { ...base, stale: !fresh }) : null;
  if (fresh && !refresh) return answer(saved, base);

  const estimate = definition.estimate(data);
  const run = async () => {
    await assertQuotaLeft({ credential, env, injected, now });
    await assertWithinLimits({ db, now, credential, user, estimate });
    const token = await openSecret(credential.cred.tokenCipher, env);
    const usageId = await store.reserveUsage(db, { ownerType, ownerId, userId: user.uid, projectId, method: definition.rpc, estimate, now: now() });
    let raw;
    try {
      raw = await mozRpc({
        token, method: definition.rpc, data, fetchImpl: injected.fetchImpl, sleep: injected.sleep,
        paceKey: `${ownerType}:${ownerId}`, minIntervalMs: config.minIntervalMs,
      });
    } catch (error) {
      await store.settleUsage(db, usageId, { rows: 0, status: 'error', errorKind: error?.kind || 'unknown' });
      const at = now();
      if (error?.kind === 'auth') {
        await store.saveCredential(db, ownerType, ownerId, { status: 'invalid_token', authStatus: 'rejected', message: 'Moz rejected this token on the last request.', lastAttemptAt: at }, at);
      } else if (error?.kind === 'quota') {
        await store.saveCredential(db, ownerType, ownerId, { status: 'quota_exhausted', quotaStatus: 'exhausted', message: 'Moz reported that the quota is used up.', lastAttemptAt: at }, at);
      }
      throw error;
    }
    const result = definition.normalize(raw);
    const rows = definition.cost(result, data);
    await store.settleUsage(db, usageId, { rows, status: 'ok' });
    const fetchedAt = now();
    const expiresAt = new Date(fetchedAt.getTime() + config.ttlHours[definition.ttl] * 3_600_000);
    await store.writeCache(db, key, method, result, fetchedAt, expiresAt);
    await recordHistory({ db, now, user, projectId, method, data: result });
    return answer({ data: result, fetchedAt: fetchedAt.toISOString(), expiresAt: expiresAt.toISOString() }, { cached: false, rowsUsed: rows, credential: scope });
  };

  try {
    if (!inflight.has(key)) {
      const promise = run().finally(() => inflight.delete(key));
      inflight.set(key, promise);
    }
    return await inflight.get(key);
  } catch (error) {
    // An older copy is better than nothing, as long as it says it is old and why.
    if (saved && ['MOZ_UNAVAILABLE', 'MOZ_RATE_LIMITED', 'MOZ_QUOTA', 'MOZ_LIMIT'].includes(error?.code)) {
      return answer(saved, { ...base, stale: !fresh, warning: error.message });
    }
    throw error;
  }
}

/** Rows a request could cost, for showing before the user runs it. */
export function estimateRows(method, input) {
  const definition = Object.hasOwn(METHODS, method) ? METHODS[method] : null;
  if (!definition) throw new MozInputError('Unknown Moz request.');
  return definition.estimate(definition.build(input));
}
