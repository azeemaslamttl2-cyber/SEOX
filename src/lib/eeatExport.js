// PDF export for the EEAT audit. Built client-side from the result already on screen, so nothing is re-crawled.

import { slugForFilename } from "./auditorExport.js";

export function buildEeatExportModel(result) {
  if (!result?.sections?.length) throw new Error("Run the audit before exporting a PDF.");
  return {
    url: result.url,
    filename: `eeat-audit-${slugForFilename(result.url)}-${new Date().toISOString().slice(0, 10)}.pdf`,
    summary: [
      ["Website", result.url],
      ["Score", `${result.score} / 100 (${result.rating})`],
      ["Passed", `${result.passedChecks} of ${result.totalAutomated}`],
      ["Failed", String(result.failedChecks)],
      ["Manual review", `${result.manualCompleted} of ${result.manualTotal} completed`],
    ],
    sections: result.sections.map((s) => ({
      heading: `${s.title} - ${s.passed} of ${s.total} passed (${s.percent}%)`,
      rows: s.checks.map((c) => [c.name, c.status === "pass" ? "Passed" : "Failed", c.badge, c.desc]),
    })),
  };
}

export async function buildEeatPdf(model) {
  const [{ jsPDF }, autoTableModule] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const autoTable = autoTableModule.autoTable || autoTableModule.default;
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const styles = { fontSize: 8, cellPadding: 3, overflow: "linebreak" };
  const headStyles = { fillColor: [223, 60, 39] };
  const margin = { left: 40, right: 40 };

  doc.setFontSize(16);
  doc.text("EEAT Audit Report", 40, 44);
  autoTable(doc, { startY: 58, head: [["Field", "Value"]], body: model.summary, styles, headStyles, margin });

  for (const section of model.sections) {
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 16,
      head: [
        [{ content: section.heading, colSpan: 4 }],
        ["Check", "Result", "Finding", "What it checks"],
      ],
      body: section.rows,
      styles,
      headStyles,
      columnStyles: { 0: { cellWidth: 140 }, 1: { cellWidth: 45 }, 2: { cellWidth: 130 } },
      margin,
    });
  }
  return doc;
}

export async function exportEeatPdf(result) {
  const model = buildEeatExportModel(result);
  const doc = await buildEeatPdf(model);
  doc.save(model.filename);
}
