import { getSessionToken } from "./authSession.js";

/**
 * Browser helper for the server-side NLP routes (/api/nlp/entities, /api/nlp/keywords: spaCy + BERT).
 *
 * Returns the route's `data`, or null for ANY problem (signed out, HTTP error, bad body, network error, timeout),
 * so every caller keeps its in-browser extractor as the fallback and the tool can never fail because of this.
 */
export async function fetchServerNlp(path, payload, { token = getSessionToken(), fetchImpl = fetch, timeoutMs = 45000 } = {}) {
  if (!token) return null;
  try {
    const response = await fetchImpl(path, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.data && typeof body.data === "object" ? body.data : null;
  } catch {
    return null;
  }
}

/** Entities for already-extracted page text (used by audits), or null when the server engine is unavailable. */
export async function fetchServerEntities(text, limit = 12, options) {
  const data = await fetchServerNlp(
    "/api/nlp/entities",
    { mode: "text", content: String(text || "").slice(0, 60000), limit },
    options
  );
  return Array.isArray(data?.entities) && data.entities.length ? data.entities : null;
}
