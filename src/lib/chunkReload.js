// Recovers from a JS chunk that failed to download (flaky network, or a deploy
// that replaced hashed files). One automatic reload is attempted; a time guard
// stops a reload loop if the chunk is genuinely unavailable.
const KEY = "chunk-auto-reload-at";
const WINDOW_MS = 15000;

export const CHUNK_ERROR_RE =
  /dynamically imported module|Importing a module script|Loading chunk|Loading CSS chunk|ChunkLoadError|error loading dynamically/i;

export function isChunkLoadError(error) {
  return CHUNK_ERROR_RE.test(String(error?.message || error || ""));
}

/** Reloads once per WINDOW_MS. Returns true if a reload was triggered. */
export function autoReloadOnce() {
  try {
    const last = Number(sessionStorage.getItem(KEY) || 0);
    if (Date.now() - last < WINDOW_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

export function installChunkReload() {
  // Vite fires this when a dynamic import's preload fails.
  window.addEventListener("vite:preloadError", (event) => {
    if (autoReloadOnce()) event.preventDefault();
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (isChunkLoadError(event.reason)) autoReloadOnce();
  });
}
