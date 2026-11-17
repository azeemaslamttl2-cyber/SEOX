import { configureMysqlConnection } from "../../_lib/mysql.js";
import { requireAuthenticatedUser } from "../../_lib/request-auth.js";
import { aiNotConfiguredMessage, resolveCredentialsFromDeps } from "../../_lib/ai-provider.js";
import { analyseBatch, contentIdeas, synthesise } from "../../_lib/keyword-ai/deepseek.js";
import { MAX_SYNTHESIS_KEYWORDS, INTENTS, PRIORITIES, sanitizeKeywords } from "../../_lib/keyword-ai/schema.js";
import {
  addSavedKeywords,
  listSavedKeywords,
  loadLatestAnalysis,
  removeSavedKeyword,
  saveAnalysis,
} from "../../_lib/keyword-ai/store.js";

// Session-authenticated (Bearer) endpoint for AI keyword research. Keyword collection (Google Autocomplete)
// happens in the browser through the existing /api/autocomplete integration; this endpoint only runs the
// DeepSeek analysis steps and stores results per project.
//   GET  ?project_id=            latest saved analysis        (view=latest, default)
//   GET  ?project_id=&view=saved the user's saved keyword list
//   POST { action: "analyze" | "synthesize" | "ideas" | "save" | "addKeywords" | "removeKeyword", ... }

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

const text = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const pick = (value, allowed) => allowed.find((item) => item.toLowerCase() === String(value ?? "").toLowerCase()) || "";

export async function onRequest({ request, env }, deps = {}) {
  const d = {
    analyseBatch, synthesise, contentIdeas,
    saveAnalysis, loadLatestAnalysis, addSavedKeywords, listSavedKeywords, removeSavedKeyword,
    ...deps,
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method !== "POST" && request.method !== "GET") return json({ success: false, error: "Method not allowed" }, 405);

  let user;
  try {
    user = await (deps.requireUser || requireAuthenticatedUser)({ headers: { authorization: request.headers.get("authorization") || "" } }, env);
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Unauthorized" }, caught?.status || 401);
  }

  try {
    configureMysqlConnection(env);

    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const projectId = text(params.get("project_id"), 255);
      if (params.get("view") === "saved") return json({ success: true, keywords: await d.listSavedKeywords(user.uid, projectId) });
      const latest = await d.loadLatestAnalysis(user.uid, projectId);
      return json(latest ? { success: true, found: true, ...latest } : { success: true, found: false });
    }

    const body = await request.json().catch(() => null);
    const action = String(body?.action ?? "");
    const projectId = text(body?.project_id, 255);
    const seed = text(body?.seed, 255);

    if (action === "save") {
      if (!seed || typeof body?.result !== "object" || !body.result) return json({ success: false, error: "Nothing to save." }, 400);
      const id = await d.saveAnalysis({ userId: user.uid, projectId, seed, region: text(body?.region, 64), result: body.result });
      return json({ success: true, id });
    }

    if (action === "addKeywords") {
      const items = sanitizeKeywords(body?.keywords, 200).map((k, i) => ({
        keyword: k.keyword,
        intent: pick(body.keywords[i]?.intent, INTENTS),
        priority: pick(body.keywords[i]?.priority, PRIORITIES),
      }));
      if (!items.length) return json({ success: false, error: "No keywords to add." }, 400);
      const added = await d.addSavedKeywords({ userId: user.uid, projectId, seed, items });
      return json({ success: true, added, requested: items.length });
    }

    if (action === "removeKeyword") {
      const keyword = text(body?.keyword, 255);
      if (!keyword) return json({ success: false, error: "Keyword is required." }, 400);
      return json({ success: true, removed: await d.removeSavedKeyword(user.uid, projectId, keyword) });
    }

    if (action !== "analyze" && action !== "synthesize" && action !== "ideas") return json({ success: false, error: "Unknown action." }, 400);
    if (!seed) return json({ success: false, error: "Seed keyword is required." }, 400);

    let creds = { provider: "deepseek", apiKey: "" };
    try {
      creds = await resolveCredentialsFromDeps(d, { id: user.uid }, env);
    } catch (error) {
      console.error("AI key lookup failed:", error?.message || error);
    }
    const { apiKey, provider } = creds;
    if (!apiKey) return json({ success: false, error: aiNotConfiguredMessage(provider), code: "DEEPSEEK_NOT_CONFIGURED" }, 503);

    try {
      if (action === "analyze") {
        const keywords = sanitizeKeywords(body?.keywords);
        if (!keywords.length) return json({ success: false, error: "No keywords to analyse." }, 400);
        return json({ success: true, analysed: await d.analyseBatch({ apiKey, provider, model: creds.model, seed, keywords }) });
      }
      if (action === "synthesize") {
        const analysed = sanitizeKeywords(body?.keywords, MAX_SYNTHESIS_KEYWORDS).map((k, i) => ({
          keyword: k.keyword,
          intent: pick(body.keywords[i]?.intent, INTENTS) || "Informational",
          priority: pick(body.keywords[i]?.priority, PRIORITIES) || "Low",
        }));
        if (!analysed.length) return json({ success: false, error: "No analysed keywords." }, 400);
        return json({ success: true, plan: await d.synthesise({ apiKey, provider, model: creds.model, seed, analysed }) });
      }
      const keyword = text(body?.keyword, 120);
      if (!keyword) return json({ success: false, error: "Keyword is required." }, 400);
      return json({ success: true, ...(await d.contentIdeas({ apiKey, provider, model: creds.model, seed, keyword, intent: pick(body?.intent, INTENTS) })) });
    } catch (error) {
      console.error(`Keyword AI ${action} failed:`, error?.message || error);
      return json({ success: false, error: error?.message || "DeepSeek analysis failed.", code: "DEEPSEEK_FAILED" }, 502);
    }
  } catch (caught) {
    return json({ success: false, error: caught?.message || "Keyword AI request failed." }, caught?.status || 500);
  }
}
