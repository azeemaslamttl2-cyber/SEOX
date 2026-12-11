import { prepareExpiredDomainInput } from "../../../../src/lib/expiredDomainChecker.js";
import { configureMysqlConnection, queryOne } from "../../../_lib/mysql.js";
import { checkDomains, MAX_DOMAINS } from "../../../_lib/rdap.js";

const MAX_TOKEN_LENGTH = 512;

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

function error(message, status = 400) {
  return json({ success: false, error: message }, status);
}

function domainsFromBody(body) {
  if (Array.isArray(body?.domains)) return body.domains.join("\n");
  if (typeof body?.domains === "string") return body.domains;
  if (typeof body?.domainList === "string") return body.domainList;
  return "";
}

/** Same scheme as /api/seo-tools/da-pa-checker: configured ADMIN_TOKEN, else an active users.admin_token. */
async function authenticate(adminToken, env, deps) {
  const configured = String(env?.ADMIN_TOKEN || "").trim();
  if (configured) return adminToken === configured;
  if (deps.lookupAdmin) return Boolean(await deps.lookupAdmin(adminToken));
  configureMysqlConnection(env);
  const row = await queryOne(
    `SELECT id FROM users WHERE admin_token = ? AND is_active = 1 AND deleted_at IS NULL LIMIT 1`,
    [adminToken],
  );
  return Boolean(row);
}

export async function onRequest({ request, env = {}, deps = {} }) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return error("Method not allowed", 405);

  try {
    const body = await request.json().catch(() => null);
    const authorization = String(request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const adminToken = typeof body?.admin_token === "string" ? body.admin_token.trim() : authorization;
    if (!adminToken) return error("admin_token is required.", 401);
    if (adminToken.length > MAX_TOKEN_LENGTH) return error("Invalid admin token.", 401);
    if (!(await authenticate(adminToken, env, deps))) return error("Invalid admin token.", 401);

    const domains = domainsFromBody(body);
    if (!domains.trim()) return error("Domain list is required.", 400);

    const prepared = prepareExpiredDomainInput(domains);
    if (!prepared.normalized.length) return error("No valid domains were provided.", 422);

    const toCheck = prepared.normalized.slice(0, MAX_DOMAINS);
    const results = await checkDomains(toCheck, { fetchImpl: deps.fetchImpl || fetch });
    const count = (status) => results.filter((r) => r.status === status).length;

    return json({
      success: true,
      data: results,
      normalizedDomains: prepared.normalized,
      rejectedDomains: prepared.rejected,
      removedCount: prepared.rejected.length,
      truncated: prepared.normalized.length > MAX_DOMAINS,
      maxDomains: MAX_DOMAINS,
      summary: {
        not_registered: count("not_registered"),
        registered: count("registered"),
        expiring_soon: count("expiring_soon"),
        redemption: count("redemption"),
        unknown: count("unknown"),
      },
      method: "Registration status from the registry's RDAP server (IANA bootstrap). 'not_registered' means RDAP returned 404 - likely available, but registries may still reserve names. 'unknown' means no conclusion could be drawn.",
    });
  } catch (caught) {
    return error(caught?.status && caught.status < 500 ? caught.message : "Expired domain check failed.", caught?.status || 500);
  }
}

export default onRequest;
