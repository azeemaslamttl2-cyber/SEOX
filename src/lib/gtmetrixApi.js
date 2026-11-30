// Thin client for /api/gtmetrix. The session token is added by the app-wide authenticated fetch; the GTmetrix API key
// only ever travels from the settings form to the server and is never returned.

export class GtmetrixApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "GtmetrixApiError";
    this.status = status;
    this.code = code || null;
  }
}

async function call(method, query, body) {
  const url = `/api/gtmetrix${query ? `?${new URLSearchParams(query)}` : ""}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new GtmetrixApiError("Could not reach the server. Check your connection and try again.", 0, "network");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new GtmetrixApiError(data?.error || `Request failed (${response.status}).`, response.status, data?.code);
  return data;
}

export const gtmetrixApi = {
  settings: () => call("GET", { view: "settings" }),
  options: () => call("GET", { view: "options" }),
  dashboard: (projectId) => call("GET", { view: "dashboard", projectId }),
  report: (id, params = {}) => call("GET", { view: "report", id, ...Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== "")) }),
  exportBundle: (id) => call("GET", { view: "export", id }),
  raw: (id, kind) => call("GET", { view: "raw", id, kind }),
  compare: (before, after) => call("GET", { view: "compare", before, after }),
  saveKey: (apiKey) => call("POST", null, { action: "save-key", apiKey }),
  testKey: () => call("POST", null, { action: "test-key" }),
  disconnect: () => call("DELETE"),
  start: (projectId, extra = {}) => call("POST", null, { action: "start", projectId, ...extra }),
  poll: (testId) => call("POST", null, { action: "poll", testId }),
  reconcile: (projectId) => call("POST", null, { action: "reconcile", projectId }),
  aiSummary: (reportId) => call("POST", null, { action: "ai-summary", reportId }),
};
