// Exports for a saved GTmetrix report: JSON, CSV, Excel (.xlsx) and PDF. Built client-side from data already saved in the
// database (the export bundle), so nothing is fetched from GTmetrix and no credits are spent.

import { zipSync, strToU8 } from "fflate";
import { csvEscape, slugForFilename } from "./auditorExport.js";
import { METRIC_ROWS } from "./gtmetrixMetrics.js";
import { formatMetric, formatDate } from "./gtmetrixFormat.js";

function download(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** The tables every format is built from. `null` stays empty - never a guessed value. */
export function buildExportModel({ bundle, history = [], comparison = null }) {
  const report = bundle?.report;
  if (!report) throw new Error("There is no saved report to export.");
  const summary = [
    ["Website", report.url],
    ["Test date", formatDate(report.reportCreated || report.createdAt)],
    ["GTmetrix report ID", report.gtReportId],
    ["GTmetrix grade", report.grade ?? ""],
    ["GTmetrix score", report.gtmetrixScore ?? ""],
    ["Performance score", report.performanceScore ?? ""],
    ["Structure score", report.structureScore ?? ""],
    ["Location", report.config?.location ?? ""],
    ["Browser", report.config?.browser ?? ""],
  ];
  const metrics = METRIC_ROWS.map((m) => [m.label, report.metrics?.[m.key] ?? "", m.unit === "" ? "unitless" : m.unit, report.summary?.metrics?.[m.key]?.status ?? ""]);
  const recommendations = (bundle.recommendations || []).map((r) => [r.title, r.category, r.severity, r.displayValue ?? "", r.resourceUrl ?? "", r.savingsMs ?? "", r.savingsBytes ?? "", r.description]);
  const resources = (report.resources?.rows || []).map((r) => [r.label, r.count ?? "", r.transferred ?? "", r.uncompressed ?? ""]);
  const waterfall = (bundle.waterfall?.rows || []).map((w) => [w.url, w.resourceType ?? "", w.method ?? "", w.status ?? "", w.startMs ?? "", w.durationMs ?? "", w.sizeBytes ?? "", w.transferBytes ?? ""]);
  const historyRows = history.map((h) => [formatDate(h.date), h.grade ?? "", h.gtmetrixScore ?? "", h.performanceScore ?? "", h.structureScore ?? "", h.lcp ?? "", h.tbt ?? "", h.cls ?? "", h.pageBytes ?? "", h.pageRequests ?? ""]);
  const sec = report.summary?.security;
  const securityRows = sec ? sec.checks.map((c) => [c.label, c.status, c.detail, c.fix ?? ""]) : [];
  const securityHeaders = sec ? sec.headers.map((h) => [h.name, h.value ?? "Not set"]) : [];
  const compareRows = comparison ? comparison.rows.map((r) => [r.label, r.before ?? "", r.after ?? "", r.delta ?? "", r.percent ?? "", r.verdict ?? ""]) : [];
  return {
    sheets: [
      { name: "Summary", header: ["Field", "Value"], rows: summary },
      { name: "Metrics", header: ["Metric", "Value", "Unit", "Status"], rows: metrics },
      { name: "Recommendations", header: ["Recommendation", "Category", "Severity", "Detail", "Resource", "Savings (ms)", "Savings (bytes)", "Description"], rows: recommendations },
      { name: "Resources", header: ["Type", "Requests", "Transferred (bytes)", "Uncompressed (bytes)"], rows: resources },
      { name: "Security", header: ["Check", "Result", "Detail", "How to fix"], rows: securityRows },
      { name: "Security headers", header: ["Header", "Value"], rows: securityHeaders },
      { name: "Waterfall", header: ["URL", "Type", "Method", "Status", "Start (ms)", "Duration (ms)", "Size (bytes)", "Transferred (bytes)"], rows: waterfall },
      { name: "History", header: ["Date", "Grade", "GTmetrix score", "Performance", "Structure", "LCP (ms)", "TBT (ms)", "CLS", "Page size (bytes)", "Requests"], rows: historyRows },
      ...(comparison ? [{ name: "Comparison", header: ["Metric", "Before", "After", "Change", "Change %", "Result"], rows: compareRows }] : []),
    ].filter((s) => s.rows.length || s.name === "Summary"),
    meta: { report, comparison },
  };
}

const baseName = (report) => `gtmetrix-${slugForFilename(report.url || "report")}-${(report.reportCreated || report.createdAt || "").slice(0, 10) || "report"}`;

export function exportJson(model, rawBundle) {
  const payload = { exportedAt: new Date().toISOString(), source: "GTmetrix API 2.0 via AI Smart SEO", report: rawBundle.report, recommendations: rawBundle.recommendations, waterfall: rawBundle.waterfall?.rows, comparison: model.meta.comparison };
  download(`${baseName(model.meta.report)}.json`, new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
}

export function exportCsv(model) {
  const parts = [`# GTmetrix report for ${model.meta.report.url} (${model.meta.report.gtReportId})`];
  for (const sheet of model.sheets) {
    parts.push("", `# ${sheet.name}`, sheet.header.map(csvEscape).join(","), ...sheet.rows.map((r) => r.map(csvEscape).join(",")));
  }
  download(`${baseName(model.meta.report)}.csv`, new Blob([`﻿${parts.join("\r\n")}`], { type: "text/csv;charset=utf-8" }));
}

// ------------------------------------------------------------------ xlsx (minimal OOXML, no extra dependency)

const xmlEscape = (v) => String(v).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
function colName(i) { let s = ""; let n = i + 1; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }
const safeSheetName = (n, used) => { let base = String(n).replace(/[\[\]:*?/\\]/g, " ").slice(0, 31) || "Sheet"; let name = base; let i = 2; while (used.has(name.toLowerCase())) name = `${base.slice(0, 28)} ${i++}`; used.add(name.toLowerCase()); return name; };

function sheetXml(header, rows) {
  const cell = (v, r, c) => {
    const ref = `${colName(c)}${r}`;
    if (v === "" || v === null || v === undefined) return "";
    if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(v)}</t></is></c>`;
  };
  const all = [header, ...rows];
  const body = all.map((row, i) => `<row r="${i + 1}">${row.map((v, c) => cell(v, i + 1, c)).join("")}</row>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

export function buildXlsxBytes(model) {
  const used = new Set();
  const sheets = model.sheets.map((s) => ({ ...s, safe: safeSheetName(s.name, used) }));
  const files = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEscape(s.safe)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`),
  };
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.header, s.rows)); });
  return zipSync(files);
}

export function exportXlsx(model) {
  download(`${baseName(model.meta.report)}.xlsx`, new Blob([buildXlsxBytes(model)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
}

// ------------------------------------------------------------------ pdf

export async function exportPdf(model) {
  const [{ jsPDF }, autoTableModule] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const autoTable = autoTableModule.default || autoTableModule.autoTable;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const { report } = model.meta;
  doc.setFontSize(16);
  doc.text("GTmetrix performance report", 40, 44);
  doc.setFontSize(10);
  doc.setTextColor(90);
  doc.text(`${report.url}`, 40, 62);
  doc.text(`Test date: ${formatDate(report.reportCreated || report.createdAt)}   Report: ${report.gtReportId}`, 40, 76);
  doc.text("Source: GTmetrix API. Values GTmetrix did not provide are left blank.", 40, 90);
  let y = 108;
  for (const sheet of model.sheets) {
    if (sheet.name === "Waterfall") continue; // long; available in the Excel / CSV / JSON exports
    autoTable(doc, {
      startY: y, head: [sheet.header], body: sheet.rows.map((r) => r.map((v) => String(v ?? "").slice(0, 160))),
      styles: { fontSize: 8, cellPadding: 3, overflow: "linebreak" }, headStyles: { fillColor: [223, 60, 39] },
      margin: { left: 40, right: 40 }, didDrawPage: () => {},
    });
    y = (doc.lastAutoTable?.finalY || y) + 18;
    if (y > 760) { doc.addPage(); y = 48; }
  }
  doc.save(`${baseName(report)}.pdf`);
}
