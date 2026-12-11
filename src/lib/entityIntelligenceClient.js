import { getSessionToken } from "./authSession.js";

/** POST /api/nlp/entities with intelligence:true. Throws an Error with a readable message; never returns made-up data. */
export async function fetchEntityIntelligence(payload, { token = getSessionToken(), fetchImpl = fetch, timeoutMs = 240000 } = {}) {
  if (!token) throw new Error("Sign in again to analyse entities.");
  let response;
  try {
    response = await fetchImpl("/api/nlp/entities", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, intelligence: true }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(error?.name === "TimeoutError" ? "The analysis took too long. Try fewer or shorter pages." : "The analysis could not be reached.");
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error || `The analysis failed (HTTP ${response.status}).`);
  if (!body?.data) throw new Error("The analysis returned no data.");
  return body.data;
}

export const splitLines = (value) => String(value || "").split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);

/** Keyword entity groups from NLP (no AI provider). Returns { groups, basis } or null when the NLP route is unavailable. */
export async function fetchKeywordEntityGroups(keywords, options = {}) {
  try {
    const { token = getSessionToken(), fetchImpl = fetch } = options;
    if (!token) return null;
    const response = await fetchImpl("/api/nlp/entities", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ keywordGroups: true, keywords }),
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) return null;
    const data = (await response.json())?.data;
    return Array.isArray(data?.groups) && data.groups.some((g) => g.entities?.length) ? data : null;
  } catch { return null; }
}

/** One NLP page tool (ngrams | nlp | unique-ngrams | skip-gram). Returns { data, libraries, basis, corpus } or null (page then uses its older path). */
export async function fetchNlpTool(nlpTool, payload, options = {}) {
  try {
    const { token = getSessionToken(), fetchImpl = fetch } = options;
    if (!token) return null;
    const response = await fetchImpl("/api/nlp/entities", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, nlpTool }),
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.data && body.data.data ? body.data : null;
  } catch { return null; }
}
