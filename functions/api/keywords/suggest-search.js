import { configureMysqlConnection } from "../../_lib/mysql.js";
import { requireAuthenticatedUser } from "../../_lib/request-auth.js";
import {
  loadKeywordSuggestGroups,
  loadLatestKeywordSuggestSearch,
  normalizeSuggestGroups,
  saveKeywordSuggestSearch,
} from "../../_lib/keyword-suggest-store.js";

// Session-authenticated (Bearer) persistence for /keywords/suggest, per project.
//   POST: save a generated result set, then return it as read back from MySQL.
//   GET ?project_id=: the latest saved result set for that project.

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

export async function onRequest({ request, env }, deps = {}) {
  const d = { saveKeywordSuggestSearch, loadKeywordSuggestGroups, loadLatestKeywordSuggestSearch, ...deps };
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
      const latest = await d.loadLatestKeywordSuggestSearch(user.uid, projectId);
      if (!latest) return json({ success: true, found: false });
      return json({
        success: true,
        found: true,
        search_id: latest.search.id,
        keyword: latest.search.keyword,
        region_code: latest.search.region_code,
        suggestions: latest.suggestions,
        letters: latest.letters,
        numbers: latest.numbers,
        saved: true,
      });
    }

    const body = await request.json().catch(() => null);
    const keyword = String(body?.keyword ?? "").trim();
    if (!keyword) return json({ success: false, error: "Base keyword is required." }, 400);
    const regionCode = String(body?.region_code ?? "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(regionCode)) return json({ success: false, error: "Country is required or invalid." }, 422);
    const projectId = String(body?.project_id ?? "").trim().slice(0, 255);
    const groups = normalizeSuggestGroups(body);

    let searchId = null;
    let saved = false;
    let result = groups;
    try {
      searchId = await d.saveKeywordSuggestSearch({ userId: user.uid, projectId, keyword, regionCode, groups });
      result = await d.loadKeywordSuggestGroups(searchId);
      saved = true;
    } catch (error) {
      console.error("Keyword suggest save failed:", error?.message || error);
      searchId = null;
    }
    return json({ success: true, found: true, search_id: searchId, keyword, region_code: regionCode, ...result, saved });
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Keyword suggestions request failed." }, caught?.status || 500);
  }
}
