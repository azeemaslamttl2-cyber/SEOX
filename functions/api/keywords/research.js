import { configureMysqlConnection, queryOne } from "../../_lib/mysql.js";
import { parseResearchInput, runKeywordResearch } from "../../_lib/keyword-research-service.js";

const MAX_TOKEN_LENGTH = 512;

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

function error(message, status = 400) {
  return json({ success: false, error: message }, status);
}

export async function onRequest({ request, env }) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return error("Method not allowed", 405);

  try {
    const body = await request.json().catch(() => null);
    const adminToken = typeof body?.admin_token === "string" ? body.admin_token.trim() : "";
    if (!adminToken) return error("Admin token is required.", 401);
    if (adminToken.length > MAX_TOKEN_LENGTH) return error("Invalid admin token.", 401);

    configureMysqlConnection(env);
    const admin = await queryOne(
      `SELECT id FROM users
       WHERE admin_token = ? AND is_active = 1 AND deleted_at IS NULL
       LIMIT 1`,
      [adminToken]
    );
    if (!admin) return error("Invalid admin token.", 401);

    const input = parseResearchInput(body);
    if (input.error) return error(input.error, input.status);

    const outcome = await runKeywordResearch({ ...input, userId: admin.id, env });
    if (!outcome.ok) {
      return json({ success: false, error: outcome.error, code: outcome.code }, outcome.status);
    }
    return json({ success: true, data: outcome.body });
  } catch (caught) {
    return error(caught?.message || "Keyword research failed.", caught?.status || 500);
  }
}