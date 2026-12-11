const BASE = "/api/seo/minhash";

async function request(path, { method = "GET", params, body } = {}) {
  const query = params ? `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v !== undefined && v !== null))}` : "";
  const response = await fetch(`${BASE}/${path}${query}`, {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error || `Request failed (HTTP ${response.status})`);
  return payload;
}

export const minhashApi = {
  health: () => request("health"),
  overview: (projectId) => request("overview", { params: { projectId } }),
  list: (kind, projectId, params) => request(kind, { params: { projectId, ...params } }),
  detail: (projectId, id) => request(`results/${id}`, { params: { projectId } }),
  explain: (projectId, id) => request(`results/${id}/explain`, { method: "POST", body: { projectId } }),
  scan: (projectId, options) => request("scan", { method: "POST", body: { projectId, ...options } }),
  recheck: (projectId, options) => request("recheck", { method: "POST", body: { projectId, ...options } }),
  cancel: (projectId, jobId) => request(`jobs/${jobId}/cancel`, { method: "POST", body: { projectId } }),
  exclude: (projectId, id) => request(`documents/${id}`, { method: "DELETE", params: { projectId } }),
  restore: (projectId, id) => request(`documents/${id}/restore`, { method: "POST", body: { projectId } }),
  /** Every row of a list, for exports. The server returns at most 100 at a time. */
  async all(kind, projectId, params = {}, cap = 2000) {
    const rows = [];
    for (let page = 1; rows.length < cap; page += 1) {
      const data = await request(kind, { params: { projectId, ...params, page, pageSize: 100 } });
      rows.push(...data.rows);
      if (!data.rows.length || rows.length >= data.total) break;
    }
    return rows;
  },
};

export const percent = (score) => `${Math.round(score * 100)}%`;

export const EXPORT_HEAD = ["Source URL", "Matching URL", "Text overlap %", "MinHash estimate %", "Classification", "Source words", "Matching words", "First detected", "Search Console conflict", "Recommended action"];

export const exportRows = (rows) => rows.map((r) => [
  r.source.url, r.matched.url, Math.round(r.score * 100), Math.round(r.estimate * 100), r.identical ? "Identical main text" : r.classification,
  r.source.words, r.matched.words, r.detectedAt?.slice(0, 10) || "",
  r.searchConflicts.map((c) => c.keyword).join("; ") || (r.searchDataAvailable ? "None found" : "No Search Console data"),
  r.recommendation,
]);
