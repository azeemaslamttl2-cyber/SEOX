// Browser side of the Moz integration. Talks only to iSmart's own routes; the browser never sees a Moz token again
// after it is typed in.
async function read(response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error || `Request failed (HTTP ${response.status})`);
    error.code = payload?.code || "";
    throw error;
  }
  return payload;
}
const post = async (url, body) => read(await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const query = (projectId) => (projectId ? `?projectId=${encodeURIComponent(projectId)}` : "");

export const mozSettings = {
  status: async (projectId) => read(await fetch(`/api/integrations/moz${query(projectId)}`)),
  act: (action, body = {}) => post("/api/integrations/moz", { action, ...body }),
};

export const mozData = {
  run: async (action, { projectId, input, refresh = false, cacheOnly = false }) =>
    (await post("/api/moz", { action, projectId, input, refresh, cacheOnly })).result,
  analyze: (projectId, kind, targets) => post("/api/moz", { action: "ai-analysis", projectId, input: { kind, targets } }),
  snapshots: async (projectId) => read(await fetch(`/api/moz${query(projectId)}`)),
};

export const show = (value, suffix = "") =>
  value === null || value === undefined || value === "" ? "Not available" : `${typeof value === "number" ? value.toLocaleString("en-US") : value}${suffix}`;

export const when = (iso) => (iso ? new Date(iso).toLocaleString() : "Not available");

export function toCsv(columns, rows) {
  const cell = (v) => {
    let text = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@]/.test(text)) text = `'${text}`; // a spreadsheet must not run text from another website as a formula
    return `"${text.replace(/"/g, '""')}"`;
  };
  return [columns.map((c) => cell(c.label)).join(","), ...rows.map((r) => columns.map((c) => cell(r[c.key])).join(","))].join("\r\n");
}

export const projectIdOf = (project) => String(project?.id || project?.project_id || "");
