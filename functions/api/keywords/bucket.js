import { configureMysqlConnection } from "../../_lib/mysql.js";
import { requireAuthenticatedUser } from "../../_lib/request-auth.js";
import { aiNotConfiguredMessage, resolveCredentialsFromDeps } from "../../_lib/ai-provider.js";
import { generateKeywordsWithDeepSeek } from "../../_lib/deepseek-keywords.js";
import { loadKeywordBucket, saveKeywordBucket } from "../../_lib/keyword-bucket-store.js";

// Session-authenticated (Bearer) endpoint for the Dashboard Keyword Bucket, per project.
//   GET  ?project_id=            -> the saved bucket for that project (found: false when none).
//   POST { project_id, domain }  -> generate with DeepSeek, save, return the saved bucket.
// DeepSeek has no live search data, so volumes and CPC are estimates.

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

export function normalizeDomain(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

const bucketBody = (bucket) => ({
  success: true,
  found: true,
  estimated: true,
  generated_at: bucket.generated_at,
  domain: bucket.domain,
  keywords: bucket.keywords,
  total_count: bucket.keywords.length,
});

export async function onRequest({ request, env }, deps = {}) {
  const d = { loadKeywordBucket, saveKeywordBucket, generateKeywordsWithDeepSeek, ...deps };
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
      const bucket = await d.loadKeywordBucket(user.uid, projectId);
      return json(bucket ? bucketBody(bucket) : { success: true, found: false });
    }

    const body = await request.json().catch(() => null);
    const projectId = String(body?.project_id ?? "").trim().slice(0, 255);
    const domain = normalizeDomain(body?.domain);
    if (!domain) return json({ success: false, error: "The selected project has no website domain." }, 400);

    let creds = { provider: "deepseek", apiKey: "" };
    try {
      creds = await resolveCredentialsFromDeps(d, { id: user.uid }, env);
    } catch (error) {
      console.error("AI key lookup failed:", error?.message || error);
    }
    const { apiKey, provider } = creds;
    if (!apiKey) return json({ success: false, error: aiNotConfiguredMessage(provider), code: "DEEPSEEK_NOT_CONFIGURED" }, 503);

    let keywords;
    try {
      keywords = await d.generateKeywordsWithDeepSeek({
        apiKey,
        provider,
        model: creds.model,
        mode: "domain",
        query: domain,
        countryName: "United States",
        languageCode: "en",
      });
    } catch (error) {
      console.error("DeepSeek keyword bucket failed:", error?.message || error);
      return json({ success: false, error: error?.message || "DeepSeek keyword generation failed.", code: "DEEPSEEK_FAILED" }, 502);
    }

    try {
      await d.saveKeywordBucket({ userId: user.uid, projectId, domain, keywords });
      const saved = await d.loadKeywordBucket(user.uid, projectId);
      if (saved) return json({ ...bucketBody(saved), saved: true });
    } catch (error) {
      console.error("Keyword bucket save failed:", error?.message || error);
    }
    // A save failure never fails the generation: return the fresh keywords unsaved.
    return json({
      success: true,
      found: true,
      estimated: true,
      saved: false,
      generated_at: new Date().toISOString(),
      domain,
      keywords: keywords.map(({ keyword, search_volume, cpc, competition }) => ({ keyword, search_volume, cpc, competition })),
      total_count: keywords.length,
    });
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Keyword bucket request failed." }, caught?.status || 500);
  }
}
