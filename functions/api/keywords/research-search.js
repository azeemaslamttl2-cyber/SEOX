import { configureMysqlConnection } from "../../_lib/mysql.js";
import { requireAuthenticatedUser } from "../../_lib/request-auth.js";
import { parseResearchInput } from "../../_lib/keyword-research-service.js";
import { latestQueriesByMode, loadLatestKeywordSearch, saveKeywordSearch } from "../../_lib/keyword-research-store.js";
import { runGscKeywordSearch } from "../../_lib/gsc-keyword-search.js";
import { DATAFORSEO_LOCATIONS } from "../../../src/lib/keywordTools.js";

// Session-authenticated (Bearer) entry point for the /keywords/research page. Results come from the selected
// website's Search Console data (gsc-keyword-search.js). Each successful search is remembered in the existing
// history table; the figures themselves are read live from Google, so they are never stale copies.

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

export async function onRequest({ request, env }) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST" && request.method !== "GET") return json({ success: false, error: "Method not allowed" }, 405);

  let user;
  try {
    user = await requireAuthenticatedUser({ headers: { authorization: request.headers.get("authorization") || "" } }, env);
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Unauthorized" }, caught?.status || 401);
  }

  // GET: what the user last searched for this project, so the page can restore it.
  if (request.method === "GET") {
    try {
      configureMysqlConnection(env);
      const projectId = (new URL(request.url).searchParams.get("project_id") || "").trim();
      const latest = await loadLatestKeywordSearch(user.uid, projectId);
      if (!latest) return json({ success: true, found: false });
      const { search } = latest;
      const restored = { success: true, found: true, ...search, search_id: search.id, last_queries: await latestQueriesByMode(user.uid, projectId), results: [] };
      // Older AI-estimated searches stay in the database; only their form values are restored.
      const location = DATAFORSEO_LOCATIONS.find((item) => item.code === search.location_code);
      if (search.source !== "gsc" || !location) return json(restored);
      const outcome = await runGscKeywordSearch({ userId: user.uid, projectId, mode: search.mode, query: search.query, location, env });
      if (!outcome.ok) return json({ ...restored, gsc_error: outcome.error, code: outcome.code });
      return json({ ...restored, ...outcome.body, searched: true });
    } catch (caught) {
      console.error("[keyword-research] restore failed:", caught?.message || caught);
      return json({ success: false, error: "Could not load your last search." }, caught?.status || 500);
    }
  }

  try {
    const body = await request.json().catch(() => null);
    const input = parseResearchInput(body);
    if (input.error) return json({ success: false, error: input.error }, input.status);

    configureMysqlConnection(env);
    const outcome = await runGscKeywordSearch({ ...input, userId: user.uid, env });
    if (!outcome.ok) return json({ success: false, error: outcome.error, code: outcome.code }, outcome.status);

    let saved = false;
    try {
      await saveKeywordSearch({
        userId: user.uid, projectId: input.projectId, mode: input.mode, query: input.query,
        locationCode: input.location.code, languageCode: input.language, source: "gsc", estimated: false, cost: 0, results: [],
      });
      saved = true;
    } catch (error) {
      console.error("[keyword-research] could not save the search:", error?.message || error);
    }
    return json({ ...outcome.body, saved });
  } catch (caught) {
    console.error("[keyword-research] search failed:", caught?.message || caught);
    return json({ success: false, error: "Keyword search failed. Please try again." }, caught?.status || 500);
  }
}
