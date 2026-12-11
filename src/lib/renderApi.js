async function read(response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error || `Request failed (HTTP ${response.status})`);
  return payload;
}

export const renderApi = {
  list: async (projectId) => read(await fetch(`/api/render?projectId=${encodeURIComponent(projectId)}`)),
  page: async (projectId, url) => read(await fetch(`/api/render?projectId=${encodeURIComponent(projectId)}&url=${encodeURIComponent(url)}`)),
  // pages: rows of a browser crawl. Without them the server uses the saved scheduled crawl.
  queue: async (projectId, pages) => read(await fetch("/api/render", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, ...(pages ? { pages } : {}) }),
  })),
};

/** Only what choosing pages needs, with incomplete pages first so the size cap never drops them. */
export function crawlPagesForRender(stats) {
  return (Array.isArray(stats?.latestUrls) ? stats.latestUrls : [])
    .filter((row) => row.status === 200 && /html/i.test(String(row.contentType || "")))
    .map((row) => ({ url: row.url, status: row.status, contentType: row.contentType, title: row.title ? "y" : "", h1: row.h1 ? "y" : "" }))
    .sort((a, b) => Number(!(a.title && a.h1) ? 0 : 1) - Number(!(b.title && b.h1) ? 0 : 1))
    .slice(0, 1000);
}
