// The AI call used by the Schema SEO pages. Every failure becomes a message the user can act on.

class SchemaAiError extends Error {}

function advice(message, status) {
  if (/credit|quota|billing|insufficient|payment|402/i.test(message)) return "Add credit to that account, or switch provider in Settings → AI Integrations.";
  if (status === 401 || status === 403 || /api key|authentication|permission/i.test(message)) return "Check the API key in Settings → AI Integrations.";
  if (status === 429 || /rate limit|too many requests/i.test(message)) return "Please wait a minute and try again.";
  if (/model/i.test(message)) return "Check the selected model in Settings → AI Integrations.";
  if (/timed out|timeout|overloaded|unavailable|network/i.test(message)) return "Please try again in a moment.";
  return "";
}

/** POST /api/deepseek (the app's active AI provider). Resolves { text, ... }; rejects with a readable message. */
export async function askSchemaAi(body, fetchImpl = (...args) => fetch(...args)) {
  let response;
  try {
    response = await fetchImpl("/api/deepseek", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new SchemaAiError("Could not reach the server. Check your connection and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    const message = String(data?.error?.message || data?.error || `The AI request failed (HTTP ${response.status}).`);
    throw new SchemaAiError(`${message} ${advice(message, response.status)}`.trim());
  }
  if (!String(data?.text || "").trim()) throw new SchemaAiError("The AI returned no answer. Please try again.");
  return data;
}

export function parseAiJson(text) {
  try {
    return JSON.parse(String(text).replace(/```json\n?|```\n?/g, "").trim());
  } catch {
    throw new SchemaAiError("The AI answered, but not in a readable format. Please try again.");
  }
}

/** What to show for any error from an AI step. Programming errors are not shown raw. */
export const schemaErrorMessage = (error) =>
  error instanceof SchemaAiError ? error.message : "Could not build the schema from the AI answer. Please try again.";
