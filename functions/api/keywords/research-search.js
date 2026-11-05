import { configureMysqlConnection } from "../../_lib/mysql.js";
import { requireAuthenticatedUser } from "../../_lib/request-auth.js";
import { parseResearchInput, runKeywordResearch } from "../../_lib/keyword-research-service.js";

// Session-authenticated (Bearer) entry point for the /keywords/research page.
// Same pipeline as /api/keywords/research; the response keeps the shape the
// page already reads from /api/proxy (success, action, results, cost, total_count)
// plus source, estimated, search_id and saved.

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

export async function onRequest({ request, env }) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);

  let user;
  try {
    user = await requireAuthenticatedUser({ headers: { authorization: request.headers.get("authorization") || "" } }, env);
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Unauthorized" }, caught?.status || 401);
  }

  try {
    const body = await request.json().catch(() => null);
    const input = parseResearchInput(body);
    if (input.error) return json({ success: false, error: input.error }, input.status);

    configureMysqlConnection(env);
    const outcome = await runKeywordResearch({ ...input, userId: user.uid, env });
    if (!outcome.ok) return json({ success: false, error: outcome.error, code: outcome.code }, outcome.status);
    return json(outcome.body);
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Keyword research failed." }, caught?.status || 500);
  }
}
