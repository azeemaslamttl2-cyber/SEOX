// Client for /api/content/writing-quality, and the text handling that lets a correction be applied to a draft.

const BASE = "/api/content/writing-quality";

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

export const writingApi = {
  health: () => request("health"),
  check: (body) => request("check", { method: "POST", body }),
  checkUrl: (body) => request("check-url", { method: "POST", body }),
  explain: (body) => request("explain", { method: "POST", body }),
  overview: (projectId) => request("overview", { params: { projectId } }),
  list: (kind, projectId, params) => request(kind, { params: { projectId, ...params } }),
  page: (projectId, id) => request(`pages/${id}`, { params: { projectId } }),
  scan: (projectId, body) => request("scan", { method: "POST", body: { projectId, ...body } }),
  recheck: (projectId, body) => request("recheck", { method: "POST", body: { projectId, ...body } }),
  cancel: (projectId, id) => request(`jobs/${id}/cancel`, { method: "POST", body: { projectId } }),
  decide: (projectId, id, decision) => request(`issues/${id}/decision`, { method: "POST", body: { projectId, decision } }),
  ignore: (projectId, kind, value) => request("dictionary", { method: "POST", body: { projectId, kind, value } }),
  unignore: (projectId, id) => request(`dictionary/${id}`, { method: "DELETE", params: { projectId } }),
  /** Every finding, for exports. The server returns at most 100 at a time. */
  async allIssues(projectId, params = {}, cap = 5000) {
    const rows = [];
    for (let page = 1; rows.length < cap; page += 1) {
      const data = await request("issues", { params: { projectId, ...params, page, pageSize: 100 } });
      rows.push(...data.rows);
      if (!data.rows.length || rows.length >= data.total) break;
    }
    return rows;
  },
};

export const CATEGORY_LABELS = {
  grammar: "Grammar", spelling: "Spelling", punctuation: "Punctuation", capitalization: "Capitalization",
  repetition: "Repeated words", style: "Style", structure: "Sentence structure",
};

/** How far a waiting or running scan is. Reading the pages is the first half, checking them the second. */
export function scanProgress(job) {
  if (job.status === "queued") return { percent: 0, label: "Waiting for the scan worker…" };
  const share = (done, total) => (total ? Math.min(1, done / total) : 0);
  const checking = job.phase === "checking";
  const total = checking ? job.summary?.toCheck : job.total;
  const done = checking ? job.checked : job.processed;
  const percent = Math.round((checking ? 50 : 0) + share(done, total) * 50);
  const what = checking ? "Step 2 of 2, checking grammar" : "Step 1 of 2, reading pages";
  return { percent, label: job.status === "cancelling" ? "Stopping…" : total ? `${what}: ${done} of ${total}` : `${what}…` };
}

/** Where a finding is now, even after the text around it was edited. -1 when it cannot be placed with certainty. */
export function locate(text, issue) {
  if (text.slice(issue.offset, issue.offset + issue.original.length) === issue.original) return issue.offset;
  const lead = (issue.before || "").slice(-15);
  const withLead = lead ? text.indexOf(lead + issue.original) : -1;
  if (withLead >= 0) return withLead + lead.length;
  const first = text.indexOf(issue.original);
  return first >= 0 && text.indexOf(issue.original, first + 1) < 0 ? first : -1;
}

/** The findings still valid after one replacement, with later positions moved by the change in length. */
export function remaining(issues, applied, at, replacement) {
  const end = at + applied.original.length;
  const shift = replacement.length - applied.original.length;
  return issues
    .filter((i) => i !== applied && (i.offset + i.length <= at || i.offset >= end))
    .map((i) => (i.offset >= end ? { ...i, offset: i.offset + shift } : i));
}

const BLOCK = /^(P|DIV|LI|H[1-6]|BLOCKQUOTE|PRE|TD|TH|TR|SECTION|ARTICLE|FIGCAPTION)$/;

/** The text of an editable element, with a line break between blocks, and where each text node sits in it. */
export function domText(root) {
  let text = "";
  const segments = [];
  const visit = (node) => {
    if (node.nodeType === 3) {
      const value = node.data.replace(/ /g, " ");
      segments.push({ node, start: text.length });
      text += value;
      return;
    }
    if (node.nodeType !== 1) return;
    const block = BLOCK.test(node.tagName);
    if ((block || node.tagName === "BR") && text && !text.endsWith("\n")) text += "\n";
    node.childNodes.forEach(visit);
    if (block && text && !text.endsWith("\n")) text += "\n";
  };
  root.childNodes.forEach(visit);
  return { text, segments };
}

/** Replaces one finding inside an editable element. False when it is gone or runs across formatting. */
export function applyToDom(root, issue, replacement) {
  const { text, segments } = domText(root);
  const at = locate(text, issue);
  if (at < 0) return false;
  const segment = segments.find((s) => at >= s.start && at + issue.original.length <= s.start + s.node.data.length);
  if (!segment) return false;
  const from = at - segment.start;
  segment.node.data = segment.node.data.slice(0, from) + replacement + segment.node.data.slice(from + issue.original.length);
  return true;
}
