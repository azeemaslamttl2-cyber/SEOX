// Browser cache for the saved Duplicate Checker result: memory (projectDataStore) first, then localStorage.
// The database stays the source of truth; every page visit revalidates what is shown from here.
import { getSnapshot, setData } from "./projectDataStore.js";
import { duplicateSignature } from "./duplicateResult.js";

const PREFIX = "seox.duplicate.v1.";
const DATA_KEY = "toolResult:duplicate";
export const DUPLICATE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const keyFor = (userId, projectId) => `${PREFIX}${userId}.${projectId}`;

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null; // blocked by browser settings
  }
}

function storedKeys() {
  const store = storage();
  if (!store) return [];
  return Array.from({ length: store.length }, (_, i) => store.key(i)).filter((key) => key?.startsWith(PREFIX));
}

function isUsable(entry, userId, projectUrl) {
  return Boolean(
    entry
    && entry.userId === userId
    && entry.projectUrl === projectUrl
    && entry.result?.status === "completed"
    && Array.isArray(entry.result.duplicatePages)
    && Date.now() - entry.savedAt < DUPLICATE_CACHE_MAX_AGE_MS
  );
}

function remove(userId, projectId) {
  if (getSnapshot(projectId, DATA_KEY).data) setData(projectId, DATA_KEY, null);
  try { storage()?.removeItem(keyFor(userId, projectId)); } catch { /* ignore */ }
}

function read(userId, projectId, projectUrl) {
  if (!userId || !projectId) return null;
  const memory = getSnapshot(projectId, DATA_KEY).data;
  if (isUsable(memory, userId, projectUrl)) return memory;
  try {
    const raw = storage()?.getItem(keyFor(userId, projectId));
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!isUsable(entry, userId, projectUrl)) throw new Error("stale entry");
    setData(projectId, DATA_KEY, entry);
    return entry;
  } catch {
    remove(userId, projectId);
    return null;
  }
}

/** `version` is the server's stamp for this copy; "" means unknown, so the next visit downloads it again. */
function write(userId, projectId, projectUrl, result, version = "", savedAt = Date.now()) {
  // Only a finished analysis is worth showing before the database answers.
  if (!userId || !projectId || result?.status !== "completed") return;
  const entry = { userId, projectUrl, result, version, savedAt };
  setData(projectId, DATA_KEY, entry);
  const store = storage();
  if (!store) return;
  const key = keyFor(userId, projectId);
  const json = JSON.stringify(entry);
  try {
    store.setItem(key, json);
  } catch {
    // Full: make room by dropping other projects' copies, which the database can resend.
    storedKeys().forEach((other) => store.removeItem(other));
    try { store.setItem(key, json); } catch { /* memory and the database still have it */ }
  }
}

export const duplicateResultCache = { read, write, remove };

/** Removes every cached copy that does not belong to `keepUserId` (all of them when signed out). */
export function purgeDuplicateCache(keepUserId = "") {
  const keep = keepUserId ? `${PREFIX}${keepUserId}.` : "";
  storedKeys().filter((key) => !keep || !key.startsWith(keep)).forEach((key) => storage().removeItem(key));
}

/**
 * What to do with the database's answer to a background refresh:
 * "keep" (same data), "replace", "remove" (nothing stored any more) or "ignore" (the screen is already newer).
 */
export function reconcileSaved({ shown, startSyncedAt, response }) {
  if (shown?.syncedAt !== startSyncedAt) return "ignore"; // a retest finished while the request was in flight
  if (response.notModified) return "keep";
  if (!response.result) return "remove";
  const shownAt = Date.parse(shown?.syncedAt || "");
  if (Number.isFinite(shownAt) && shownAt > Date.parse(response.result.syncedAt || 0)) return "ignore";
  return duplicateSignature(shown) && duplicateSignature(shown) === duplicateSignature(response.result) ? "keep" : "replace";
}
