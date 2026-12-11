import { configureMysqlConnection } from "../../_lib/mysql.js";
import { requireAuthenticatedUser } from "../../_lib/request-auth.js";
import {
  cleanBrandTerms,
  loadLatestKeywordUbersuggestSearch,
  normalizeUbersuggestResults,
  saveKeywordUbersuggestSearch,
  setKeywordOverride,
} from "../../_lib/keyword-ubersuggest-store.js";
import { AUTOCOMPLETE_REGIONS } from "../../../src/lib/keywordTools.js";

// Session-authenticated (Bearer) persistence for /keywords/ubersuggest, per project.
//   POST: save a generated result set, then return it as read back from MySQL.
//   GET ?project_id=: the latest saved result set for that project.
//   PATCH { project_id, id, action }: Include / Exclude (or reset) one unique keyword.
// Responses carry `data` (raw suggestions per category + modifier, the shape other pages read) plus
// `keywords` (unique, classified rows) and `summary` (counts).
// The admin-token API /api/keywords/ubersuggest is unchanged.

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

export async function onRequest({ request, env }, deps = {}) {
  const d = { saveKeywordUbersuggestSearch, loadLatestKeywordUbersuggestSearch, setKeywordOverride, ...deps };
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (!["POST", "GET", "PATCH"].includes(request.method)) return json({ success: false, error: "Method not allowed" }, 405);

  let user;
  try {
    user = await requireAuthenticatedUser({ headers: { authorization: request.headers.get("authorization") || "" } }, env);
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Unauthorized" }, caught?.status || 401);
  }

  try {
    configureMysqlConnection(env);

    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const projectId = (params.get("project_id") || "").trim();
      const latest = await d.loadLatestKeywordUbersuggestSearch(user.uid, projectId, { brandTerms: cleanBrandTerms(params.get("brand_terms")) });
      if (!latest) return json({ success: true, found: false });
      return json({
        success: true,
        found: true,
        search_id: latest.search.id,
        keyword: latest.search.keyword,
        region_code: latest.search.region_code,
        data: latest.results,
        keywords: latest.keywords,
        summary: latest.summary,
        saved: true,
      });
    }

    if (request.method === "PATCH") {
      const body = await request.json().catch(() => null);
      const projectId = String(body?.project_id ?? "").trim().slice(0, 255);
      const updated = await d.setKeywordOverride(user.uid, projectId, body?.id, String(body?.action ?? ""));
      if (!updated) return json({ success: false, error: "Keyword not found." }, 404);
      return json({ success: true });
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

    const brandTerms = cleanBrandTerms(body?.brand_terms);

    let searchId = null;
    let saved = false;
    let data = results;
    let keywords = null;
    let summary = null;
    try {
      searchId = await d.saveKeywordUbersuggestSearch({ userId: user.uid, projectId, keyword, regionCode, results, brandTerms });
      const latest = await d.loadLatestKeywordUbersuggestSearch(user.uid, projectId, { brandTerms });
      data = latest.results;
      keywords = latest.keywords;
      summary = latest.summary;
      saved = true;
    } catch (error) {
      console.error("Ubersuggest save failed:", error?.message || error);
      searchId = null;
    }
    return json({ success: true, found: true, search_id: searchId, keyword, region_code: regionCode, data, keywords, summary, saved });
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Ubersuggest request failed." }, caught?.status || 500);
  }
}
