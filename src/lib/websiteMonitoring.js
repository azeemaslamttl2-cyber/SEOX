// Client for /api/tech-seo/monitoring, how values are written on screen, and the report exports.
import { csvEscape, downloadTextFile } from "./auditorExport.js";

const BASE = "/api/tech-seo/monitoring";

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

export const monitoringApi = {
  status: () => request("status"),
  settings: () => request("settings"),
  saveSettings: (body) => request("settings", { method: "PUT", body }),
  testSettings: (body) => request("settings/test", { method: "POST", body }),
  removeCredentials: () => request("settings/credentials", { method: "DELETE" }),
  overview: (projectId, period) => request("overview", { params: { projectId, ...period } }),
  detail: (projectId, id, period) => request(`monitors/${id}`, { params: { projectId, ...period } }),
  create: (projectId, body) => request("monitors", { method: "POST", body: { projectId, ...body } }),
  update: (projectId, id, body) => request(`monitors/${id}`, { method: "PUT", body: { projectId, ...body } }),
  toggle: (projectId, id, enabled) => request(`monitors/${id}/${enabled ? "resume" : "pause"}`, { method: "POST", body: { projectId } }),
  remove: (projectId, id) => request(`monitors/${id}`, { method: "DELETE", params: { projectId } }),
  emailIncident: (projectId, id) => request(`incidents/${id}/email`, { method: "POST", body: { projectId } }),
  incidents: (projectId, params) => request("incidents", { params: { projectId, ...params } }),
  refresh: (projectId) => request("refresh", { method: "POST", body: { projectId } }),
  insights: (projectId, period) => request("insights", { params: { projectId, ...period } }),
  review: (projectId, period) => request("insights", { method: "POST", body: { projectId, ...period } }),
  report: (projectId, period) => request("report", { params: { projectId, ...period } }),
};

export const STATUS = {
  operational: { label: "Operational", pill: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" },
  degraded: { label: "Degraded", pill: "bg-amber-50 text-amber-700", dot: "bg-amber-500" },
  down: { label: "Down", pill: "bg-red-50 text-red-700", dot: "bg-red-500" },
  pending: { label: "Pending", pill: "bg-sky-50 text-sky-700", dot: "bg-sky-500" },
  paused: { label: "Paused", pill: "bg-slate-100 text-slate-600", dot: "bg-slate-400" },
  unknown: { label: "Unknown", pill: "bg-slate-100 text-slate-600", dot: "bg-slate-300" },
};
export const TYPE_LABELS = { http: "HTTP / HTTPS", port: "TCP port", dns: "DNS record", ping: "Ping" };
export const SSL_LABELS = { valid: "Valid", expiring: "Expiring soon", expired: "Expired", invalid: "Not trusted", unavailable: "SSL check unavailable" };
export const RANGE_LABELS = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", custom: "Custom dates" };

export const NO_DATA = "No data";
export const percent = (value) => (value === null || value === undefined ? NO_DATA : `${value}%`);
export const millis = (value) => (value === null || value === undefined ? NO_DATA : `${value.toLocaleString("en-US")} ms`);
export const when = (value) => (value ? new Date(value).toLocaleString() : "—");

export function duration(ms) {
  if (!ms) return "None";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export const sslText = (ssl) => (!ssl ? "Not an HTTPS monitor" : ssl.daysLeft === null ? SSL_LABELS.unavailable : ssl.status === "expired" ? "Expired" : `${ssl.daysLeft} days left`);

// ── Report ──────────────────────────────────────────────────────────────────────

/** The report as titled tables, shared by both formats. */
export function reportSections(data, projectName) {
  const incidents = data.monitors.flatMap((m) => m.incidents).sort((a, b) => b.startedAt - a.startedAt);
  return [
    {
      title: "Report", head: ["Item", "Value"], rows: [
        ["Project", projectName], ["Period", `${when(data.from)} to ${when(data.to)}`], ["Last synchronisation", when(data.lastSyncAt)],
        ["Uptime", percent(data.summary.uptime)], ["Downtime", duration(data.summary.downtimeMs)], ["Incidents", data.summary.incidents],
        ["Average response time", millis(data.summary.avgPing)],
      ],
    },
    {
      title: "Monitors", head: ["Monitor", "Address", "Type", "Status", "Uptime", "Downtime", "Incidents", "Avg response", "SSL"],
      rows: data.monitors.map((m) => [m.name, m.target, TYPE_LABELS[m.type], STATUS[m.status].label, percent(m.current.uptime), duration(m.downtimeMs), m.incidents.length, millis(m.current.avgPing), m.ssl ? `${SSL_LABELS[m.ssl.status]}${m.ssl.expiresAt ? ` (${new Date(m.ssl.expiresAt).toLocaleDateString()})` : ""}` : "—"]),
    },
    {
      title: "Response time trend", head: ["Monitor", "From", "Average", "Minimum", "Maximum", "Uptime", "Checks"],
      rows: (data.trends || []).flatMap((t) => t.points.filter((p) => p.checks).map((p) => [t.name, when(p.at), millis(p.avgPing), millis(p.minPing), millis(p.maxPing), percent(p.uptime), p.checks])),
    },
    {
      title: "Incidents", head: ["Monitor", "Started", "Ended", "Duration", "Reason"],
      rows: incidents.map((i) => [i.monitor, when(i.startedAt), i.endedAt ? when(i.endedAt) : "Still open", i.endedAt ? duration(i.endedAt - i.startedAt) : "Ongoing", i.reason || "Not reported"]),
    },
    {
      title: "Findings and recommendations", head: ["Severity", "Monitor", "Finding", "Evidence", "Recommended action", "Written by"],
      rows: (data.findings || []).map((f) => [f.severity, f.monitor, f.finding, f.evidence, f.aiAction || f.action, f.aiAction ? "AI" : "Rule"]),
    },
  ];
}

const fileName = (projectName, data, extension) => `monitoring-${String(projectName || "project").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${new Date(data.to).toISOString().slice(0, 10)}.${extension}`;

// A cell that starts like a formula is written as text, so a spreadsheet never runs it.
const cell = (value) => csvEscape(typeof value === "string" && /^[=+\-@\t]/.test(value) ? `'${value}` : value);

export const reportCsv = (data, projectName) => `﻿${reportSections(data, projectName)
  .map((s) => [s.title, ...[s.head, ...s.rows].map((row) => row.map(cell).join(","))].join("\r\n"))
  .join("\r\n\r\n")}`;

export function exportCsv(data, projectName) {
  downloadTextFile(fileName(projectName, data, "csv"), reportCsv(data, projectName), "text/csv;charset=utf-8");
}

export async function exportPdf(data, projectName) {
  const [{ jsPDF }, autoTableModule] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const autoTable = autoTableModule.default || autoTableModule.autoTable;
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" });
  doc.setFontSize(16);
  doc.text("Website monitoring report", 40, 40);
  let y = 60;
  for (const section of reportSections(data, projectName)) {
    if (y > 480) { doc.addPage(); y = 40; }
    doc.setFontSize(12);
    doc.text(section.title, 40, y);
    autoTable(doc, { startY: y + 8, head: [section.head], body: section.rows.length ? section.rows.map((r) => r.map(String)) : [["No data for this period", ...section.head.slice(1).map(() => "")]], styles: { fontSize: 8, cellPadding: 3 }, margin: { left: 40, right: 40 } });
    y = doc.lastAutoTable.finalY + 28;
  }
  doc.save(fileName(projectName, data, "pdf"));
}
