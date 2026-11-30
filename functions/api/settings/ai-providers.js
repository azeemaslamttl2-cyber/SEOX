import { assertAdmin } from "../../_lib/mysql-storage.js";
import {
  corsHeaders,
  emptyResponse,
  errorResponse,
  jsonResponse,
  readJson,
} from "../../_lib/http.js";
import {
  IntegrationError,
  activateProvider,
  clearProviderKey,
  describeProviders,
  discoverModels,
  saveProvider,
  setProviderDisabled,
  testProvider,
} from "../../_lib/ai-integrations.js";
import { getAiUsageSummary } from "../../_lib/ai-usage.js";

/**
 * Admin-only AI Integrations API.
 *
 * GET                       -> every provider with status, model, capabilities and the active provider
 * GET  ?usage=1[&days=30]   -> usage summary from ai_usage_logs
 * POST { action, provider } -> save | clearKey | models | test | activate | disable | enable
 *
 * API keys are accepted here and never returned: responses carry only a masked preview.
 */
export async function onRequest({ request, env }) {
  const headers = {
    ...corsHeaders("GET, POST, OPTIONS"),
    "Cache-Control": "no-store",
  };

  if (request.method === "OPTIONS") return emptyResponse(204, headers);

  try {
    const decoded = await assertAdmin(request, env);
    const user = { uid: decoded.uid, email: decoded.email };

    if (request.method === "GET") {
      const url = new URL(request.url);
      if (url.searchParams.get("usage")) {
        const days = Number(url.searchParams.get("days")) || 30;
        return jsonResponse({ usage: await getAiUsageSummary({ days }) }, 200, headers);
      }
      return jsonResponse(await describeProviders(env, user), 200, headers);
    }

    if (request.method === "POST") {
      const body = (await readJson(request)) || {};
      const action = String(body.action || "");
      const input = { ...body, provider: String(body.provider || "").toLowerCase() };

      switch (action) {
        case "save":
          await saveProvider(env, user, input);
          break;
        case "clearKey":
          await clearProviderKey(env, user, input);
          break;
        case "models":
          return jsonResponse(await discoverModels(env, user, input), 200, headers);
        case "test": {
          const result = await testProvider(env, user, input);
          return jsonResponse({ result, ...(await describeProviders(env, user)) }, 200, headers);
        }
        case "activate":
          await activateProvider(env, user, input);
          break;
        case "disable":
          await setProviderDisabled(env, user, { ...input, disabled: true });
          break;
        case "enable":
          await setProviderDisabled(env, user, { ...input, disabled: false });
          break;
        default:
          return jsonResponse({ error: "Unknown action." }, 400, headers);
      }
      return jsonResponse({ success: true, ...(await describeProviders(env, user)) }, 200, headers);
    }

    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  } catch (error) {
    if (error instanceof IntegrationError) {
      return jsonResponse(
        { error: error.message, errors: error.errors, kind: error.kind, test: error.test },
        error.status,
        headers
      );
    }
    return errorResponse(error, headers);
  }
}
