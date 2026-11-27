// PDF export for the Semantic audit. Built client-side from the saved result on screen, so nothing is re-crawled.
// The Competitors tab is left out on purpose: its figures are estimates derived from the page itself, not measurements.

import { slugForFilename } from "./auditorExport.js";

const STATUS = { pass: "Passed", warning: "Warning", fail: "Failed" };
const yesNo = (v) => (v ? "Yes" : "No");

export function buildSemanticExportModel(result) {
  if (!result?.url || !result.seoAnalysis?.length) throw new Error("Run the audit before exporting a PDF.");
  const list = (v) => (Array.isArray(v) ? v : []);
  const sections = [
    {
      title: "SEO analysis",
      head: ["Criterion", "Value", "Result", "Note"],
      rows: list(result.seoAnalysis).map((r) => [r.criterion, r.value || "empty", STATUS[r.status] || r.status, r.note || ""]),
    },
    { title: "Page title hierarchy", head: ["Tag", "Text"], rows: list(result.headingHierarchy).map((h) => [h.tag, h.text]) },
    {
      title: "Relevant keywords",
      head: ["Keyword", "Count", "Title", "Meta", "H1", "H2", "H3", "URL", "Alt", "Density"],
      rows: list(result.relevantKeywords).map((k) => [k.keyword, k.count, ...[k.inTitle, k.inMeta, k.inH1, k.inH2, k.inH3, k.inUrl, k.inAlt].map(yesNo), k.density]),
    },
    {
      title: "Entities",
      head: ["Entity", "Type", "Confidence"],
      rows: list(result.entities).map((e) => [e.entity, e.englishLogin, Number(e.confidence || 0).toFixed(2)]),
    },
    {
      title: "Outbound links",
      head: ["Link", "Category", "Anchor", "Rel"],
      rows: list(result.hyperlinks).map((l) => [l.link, l.category, l.anchor, l.relAttr]),
    },
    {
      title: "Images",
      head: ["Source", "Alt text", "Title", "Dimensions"],
      rows: list(result.imageAlts).map((i) => [i.source, i.alt || "missing", i.titleAttr, i.dimensions]),
    },
    { title: "Language and encoding", head: ["Criterion", "Value"], rows: list(result.languageEncoding).map((r) => [r.criterion, r.value]) },
    {
      title: "Performance",
      head: ["Metric", "Value", "Result", "Explanation"],
      rows: list(result.performance).map((p) => [p.metric, p.value, STATUS[p.status] || p.status, p.explanation]),
    },
  ];

  return {
    filename: `semantic-audit-${slugForFilename(result.url)}-${new Date().toISOString().slice(0, 10)}.pdf`,
    summary: [
      ["Website", result.url],
      ["SEO score", `${result.seoScore} / 100`],
      ["Semantic score", `${result.semanticScore} / 100`],
      ["Performance score", `${result.performanceScore} / 100`],
      ["Primary term", result.targetKeyword || ""],
      ["Summary", result.summaryAlert || ""],
    ],
    sections: sections.filter((s) => s.rows.length),
    plainText: result.plainText || "",
  };
}

export async function buildSemanticPdf(model) {
  const [{ jsPDF }, autoTableModule] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const autoTable = autoTableModule.autoTable || autoTableModule.default;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const margin = { left: 40, right: 40 };
  const base = { styles: { fontSize: 8, cellPadding: 3, overflow: "linebreak" }, headStyles: { fillColor: [223, 60, 39] }, margin };

  doc.setFontSize(16);
  doc.text("Semantic Audit Report", 40, 44);
  autoTable(doc, { ...base, startY: 58, head: [["Field", "Value"]], body: model.summary });

  for (const section of model.sections) {
    autoTable(doc, {
      ...base,
      startY: doc.lastAutoTable.finalY + 16,
      head: [[{ content: section.title, colSpan: section.head.length }], section.head],
      body: section.rows.map((row) => row.map((v) => String(v ?? "").slice(0, 300))),
    });
  }

  if (model.plainText) {
    // A single column of lines, so long page text flows over page breaks.
    doc.setFontSize(8);
    autoTable(doc, {
      ...base,
      theme: "plain",
      startY: doc.lastAutoTable.finalY + 16,
      head: [["Plain text"]],
      body: doc.splitTextToSize(model.plainText, 500).map((line) => [line]),
      styles: { fontSize: 8, cellPadding: 1 },
    });
  }
  return doc;
}

export async function exportSemanticPdf(result) {
  const model = buildSemanticExportModel(result);
  const doc = await buildSemanticPdf(model);
  doc.save(model.filename);
}
