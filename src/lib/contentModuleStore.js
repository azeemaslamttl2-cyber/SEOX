// One persistence layer for the AI Content modules (outline, entities, n-grams, NLP, grammar, ...).
// Three layers, newest wins by `syncedAt`:
//   memory  - lives for the browser session, so moving between modules shows results at once
//   browser - localStorage, key aismart_content_{projectId}_{articleId}_{module}
//   database- the existing per-project tool_results table (source of truth), through the existing toolResult API
// Nothing here talks to an AI provider; modules call their own services and hand the finished result to this store.

import { loadToolResult, saveToolResult } from "./projectsApi.js";

export const CONTENT_MODULES = {
  outline: "content-outline",
  "entities-extractor": "content-entities-extractor",
  "entities-generator": "content-entities-generator",
  ngrams: "content-ngrams",
  nlp: "content-nlp",
  grammar: "content-grammar",
  "unique-ngrams": "content-unique-ngrams",
  "skip-gram": "content-skip-gram",
  optimization: "content-optimization",
};
export const DATA_VERSION = 1;

const memory = new Map();

export const storageKey = (projectId, articleId, module) => `aismart_content_${projectId}_${articleId || "none"}_${module}`;
const scopeKey = (projectId, articleId, module) => `${projectId}|${articleId || ""}|${module}`;

/** A saved copy is usable only if it has this schema version, the right module and a timestamp. */
export function isValidEnvelope(value, module) {
  return Boolean(value && typeof value === "object" && value.version === DATA_VERSION && value.module === module && value.data && typeof value.data === "object" && Number.isFinite(Date.parse(value.syncedAt)));
}

export const newer = (a, b) => (Date.parse(a?.syncedAt || "") || 0) > (Date.parse(b?.syncedAt || "") || 0);

export function readMemory(projectId, articleId, module) {
  return memory.get(scopeKey(projectId, articleId, module)) || null;
}

export function writeMemory(projectId, articleId, module, envelope) {
  const key = scopeKey(projectId, articleId, module);
  const current = memory.get(key);
  if (current && !newer(envelope, current) && current.syncedAt !== envelope.syncedAt) return false; // never replace newer with older
  memory.set(key, envelope);
  return true;
}

export function readLocal(projectId, articleId, module) {
  try {
    const raw = localStorage.getItem(storageKey(projectId, articleId, module));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isValidEnvelope(parsed, module) ? parsed : null;
  } catch { return null; }
}

/** Returns false (without throwing) when the browser refuses, e.g. quota; the database copy still stands. */
export function writeLocal(projectId, articleId, module, envelope) {
  const key = storageKey(projectId, articleId, module);
  try {
    const existing = readLocal(projectId, articleId, module);
    if (existing && newer(existing, envelope)) return false;
    localStorage.setItem(key, JSON.stringify(envelope));
    return true;
  } catch {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    return false;
  }
}

export async function readDatabase(userId, projectId, module) {
  const toolKey = CONTENT_MODULES[module];
  const attempt = () => loadToolResult(userId, { projectId, toolKey });
  const stored = await attempt().catch(() => attempt());
  return isValidEnvelope(stored, module) ? stored : null;
}

let lastStamp = 0;
/** Strictly increasing ISO stamps, so two saves in the same millisecond still order correctly. */
export function nextStamp(now = Date.now()) {
  lastStamp = Math.max(now, lastStamp + 1);
  return new Date(lastStamp).toISOString();
}

export function buildEnvelope({ module, data, provider = null, model = null, requestId = "", previous = null }) {
  const stamp = nextStamp();
  return {
    version: DATA_VERSION,
    module,
    data,
    status: "completed",
    provider,
    model,
    requestId,
    createdAt: previous?.createdAt || stamp,
    updatedAt: stamp,
    lastSuccessAt: stamp,
    syncedAt: stamp,
  };
}

/** Saves to the database. Throws when the save did not succeed, so the caller never shows "Saved" for a failure. */
export async function saveToDatabase({ userId, projectId, projectUrl, module, envelope }) {
  const payload = { projectId, projectUrl, toolKey: CONTENT_MODULES[module], result: envelope };
  try { await saveToolResult(userId, payload); } catch { await saveToolResult(userId, payload); }
}

/** True when the value holds something worth saving (not just empty inputs). */
export function isMeaningful(value) {
  if (value == null) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (typeof value === "number") return true;
  if (typeof value === "boolean") return false;
  if (Array.isArray(value)) return value.some(isMeaningful);
  if (typeof value === "object") return Object.values(value).some(isMeaningful);
  return false;
}

export function clearMemory() { memory.clear(); }
