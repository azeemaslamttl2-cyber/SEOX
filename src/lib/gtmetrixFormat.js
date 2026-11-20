// Display helpers for the GTmetrix dashboard. Pure; never invent a value: null renders as "—" / "Not provided".

export const NOT_PROVIDED = "Not provided";

export function formatBytes(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  const a = Math.abs(n); // size the unit by magnitude so negative deltas format like positive ones
  if (a < 1024) return `${Math.round(n)} B`;
  if (a < 1024 * 1024) return `${(n / 1024).toFixed(a < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function formatMs(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const n = Number(value);
  const a = Math.abs(n);
  if (a >= 1000) return `${(n / 1000).toFixed(a >= 10000 ? 1 : 2)} s`;
  return `${Math.round(n)} ms`;
}

export function formatMetric(value, unit) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  if (unit === "ms") return formatMs(value);
  if (unit === "bytes") return formatBytes(value);
  if (unit === "count") return String(Math.round(Number(value)));
  if (unit === "") return Number(value).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return String(value);
}

export function formatDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatDelta(row) {
  if (row.delta === null || row.delta === undefined) return "—";
  const sign = row.delta > 0 ? "+" : "";
  return `${sign}${formatMetric(row.delta, row.unit === "score" ? "" : row.unit)}${row.percent !== null && row.percent !== undefined ? ` (${sign}${row.percent}%)` : ""}`;
}

export const STATUS_STYLE = {
  good: { label: "Good", text: "text-emerald-400", bg: "bg-emerald-500/10", border: "border-emerald-500/30", bar: "#10b981" },
  "needs-improvement": { label: "Needs improvement", text: "text-amber-400", bg: "bg-amber-500/10", border: "border-amber-500/30", bar: "#f59e0b" },
  poor: { label: "Poor", text: "text-rose-400", bg: "bg-rose-500/10", border: "border-rose-500/30", bar: "#f43f5e" },
};

export function gradeTone(grade) {
  const g = String(grade || "").toUpperCase();
  if (g === "A") return "#10b981";
  if (g === "B") return "#84cc16";
  if (g === "C") return "#f59e0b";
  if (g === "D") return "#f97316";
  if (g === "E" || g === "F") return "#f43f5e";
  return "#94a3b8";
}

export function scoreTone(score) {
  if (score === null || score === undefined) return "#94a3b8";
  if (score >= 90) return "#10b981";
  if (score >= 75) return "#84cc16";
  if (score >= 50) return "#f59e0b";
  return "#f43f5e";
}

export const SEVERITY_STYLE = {
  high: { label: "High", text: "text-rose-400", bg: "bg-rose-500/10", border: "border-rose-500/30" },
  medium: { label: "Medium", text: "text-amber-400", bg: "bg-amber-500/10", border: "border-amber-500/30" },
  low: { label: "Low", text: "text-sky-400", bg: "bg-sky-500/10", border: "border-sky-500/30" },
  info: { label: "Info", text: "text-slate-400", bg: "bg-slate-500/10", border: "border-slate-500/30" },
};

export const RESOURCE_COLORS = {
  document: "#6366f1", stylesheet: "#8b5cf6", script: "#f59e0b", image: "#10b981", font: "#ec4899", media: "#06b6d4", other: "#94a3b8",
};

export function shortUrl(url, max = 70) {
  const s = String(url || "");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
