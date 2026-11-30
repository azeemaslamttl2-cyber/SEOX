import { requireUser } from "../../_lib/auth-token.js";
import { corsHeaders, emptyResponse, errorResponse, jsonResponse } from "../../_lib/http.js";
import { PROVIDER_LABELS } from "../../_lib/ai-client.js";
import { resolveAiCredentials } from "../../_lib/ai-provider.js";

/**
 * Which AI provider the application is using right now, for any signed-in user.
 *
 * The active provider is chosen once in admin Settings > AI Integrations; this lets screens say "Using Claude" instead
 * of hard-coding a provider name. It reports names and whether the provider is configured, never a key.
 */
export async function onRequest({ request, env }, deps = {}) {
  const headers = {
    ...corsHeaders("GET, OPTIONS"),
    "Cache-Control": "no-store",
  };

  if (request.method === "OPTIONS") return emptyResponse(204, headers);
  if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405, headers);

  try {
    const user = await (deps.requireUser || requireUser)(request, env);
    const creds = await (deps.resolveAiCredentials || resolveAiCredentials)({ id: user.uid, uid: user.uid }, env);
    return jsonResponse(
      {
        provider: creds.provider,
        label: PROVIDER_LABELS[creds.provider] || "AI",
        model: creds.model || "",
        configured: Boolean(creds.apiKey),
      },
      200,
      headers
    );
  } catch (error) {
    return errorResponse(error, headers);
  }
}
