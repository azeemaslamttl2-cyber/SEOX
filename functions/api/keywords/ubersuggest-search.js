import { configureMysqlConnection } from "../../_lib/mysql.js";
import { requireAuthenticatedUser } from "../../_lib/request-auth.js";
import {
  loadKeywordUbersuggestResults,
  loadLatestKeywordUbersuggestSearch,
  normalizeUbersuggestResults,
  saveKeywordUbersuggestSearch,
} from "../../_lib/keyword-ubersuggest-store.js";
import { AUTOCOMPLETE_REGIONS } from "../../../src/lib/keywordTools.js";

// Session-authenticated (Bearer) persistence for /keywords/ubersuggest, per project.
//   POST: save a generated result set, then return it as read back from MySQL.
//   GET ?project_id=: the latest saved result set for that project.
// The admin-token API /api/keywords/ubersuggest is unchanged.

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

export async function onRequest({ request, env }, deps = {}) {
  const d = { saveKeywordUbersuggestSearch, loadKeywordUbersuggestResults, loadLatestKeywordUbersuggestSearch, ...deps };
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST" && request.method !== "GET") return json({ success: false, error: "Method not allowed" }, 405);

  let user;
  try {
    user = await requireAuthenticatedUser({ headers: { authorization: request.headers.get("authorization") || "" } }, env);
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Unauthorized" }, caught?.status || 401);
  }

  try {
    configureMysqlConnection(env);

    if (request.method === "GET") {
      const projectId = (new URL(request.url).searchParams.get("project_id") || "").trim();
      const latest = await d.loadLatestKeywordUbersuggestSearch(user.uid, projectId);
      if (!latest) return json({ success: true, found: false });
      return json({
        success: true,
        found: true,
        search_id: latest.search.id,
        keyword: latest.search.keyword,
        region_code: latest.search.region_code,
        data: latest.results,
        saved: true,
      });
    }

    const body = await request.json().catch(() => null);
    const keyword = String(body?.keyword ?? "").trim();
    if (!keyword) return json({ success: false, error: "Keyword is required." }, 400);
    const regionCode = String(body?.region_code ?? "").trim().toUpperCase();
    if (!AUTOCOMPLETE_REGIONS.some((region) => region.gl === regionCode)) {
      return json({ success: false, error: "Country is required or invalid." }, 422);
    }
    const projectId = String(body?.project_id ?? "").trim().slice(0, 255);
    const results = normalizeUbersuggestResults(body?.data);

    let searchId = null;
    let saved = false;
    let data = results;
    try {
      searchId = await d.saveKeywordUbersuggestSearch({ userId: user.uid, projectId, keyword, regionCode, results });
      data = await d.loadKeywordUbersuggestResults(searchId);
      saved = true;
    } catch (error) {
      console.error("Ubersuggest save failed:", error?.message || error);
      searchId = null;
    }
    return json({ success: true, found: true, search_id: searchId, keyword, region_code: regionCode, data, saved });
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Ubersuggest request failed." }, caught?.status || 500);
  }
}
