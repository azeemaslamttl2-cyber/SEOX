import { useState } from "react";
import { Braces, FileJson, FileSpreadsheet, FileText, FileType2, Loader2 } from "lucide-react";
import { Card, StatusChip } from "./ui.jsx";
import { METRIC_ROWS, metricBand } from "../../lib/gtmetrixMetrics.js";
import { gtmetrixApi } from "../../lib/gtmetrixApi.js";
import { formatBytes, formatDate, formatMetric } from "../../lib/gtmetrixFormat.js";

const RAW_KINDS = [["report", "Report"], ["lighthouse", "Lighthouse JSON"], ["har", "HAR"], ["resource_summary", "Resource summary"]];

export default function GtmetrixReportDetails({ report, history, test, rawKinds = {} }) {
  const [exporting, setExporting] = useState("");
  const [exportError, setExportError] = useState("");
  const [raw, setRaw] = useState({ kind: "", text: "", busy: false, error: "", truncated: false });

  async function doExport(format) {
    setExporting(format);
    setExportError("");
    try {
      // Heavy code (PDF / spreadsheet builders) loads only when someone exports.
      const [{ buildExportModel, exportCsv, exportJson, exportPdf, exportXlsx }, bundle] = await Promise.all([import("../../lib/gtmetrixExport.js"), gtmetrixApi.exportBundle(report.id)]);
      const index = history.findIndex((h) => h.id === report.id);
      const previous = index >= 0 ? history[index + 1] : null;
      const comparison = previous ? await gtmetrixApi.compare(previous.id, report.id).catch(() => null) : null;
      const model = buildExportModel({ bundle, history, comparison });
      if (format === "json") exportJson(model, bundle);
      else if (format === "csv") exportCsv(model);
      else if (format === "xlsx") exportXlsx(model);
      else await exportPdf(model);
    } catch (e) {
      setExportError(e.message || "The export failed.");
    } finally {
      setExporting("");
    }
  }

  async function loadRaw(kind) {
    setRaw({ kind, text: "", busy: true, error: "", truncated: false });
    try {
      const data = await gtmetrixApi.raw(report.id, kind);
      const full = JSON.stringify(data, null, 2);
      const LIMIT = 200000; // keep the page responsive; the full file is in the database and in the JSON export
      setRaw({ kind, text: full.slice(0, LIMIT), busy: false, error: "", truncated: full.length > LIMIT });
    } catch (e) {
      setRaw({ kind, text: "", busy: false, error: e.message, truncated: false });
    }
  }

  const cfg = report.config || {};
  const formats = [["pdf", "PDF", FileType2], ["xlsx", "Excel", FileSpreadsheet], ["csv", "CSV", FileText], ["json", "JSON", FileJson]];

  return (
    <div className="space-y-5">
      <Card title="Export report" subtitle="Built from the saved report - no GTmetrix credits are used.">
        <div className="flex flex-wrap gap-2">
          {formats.map(([id, label, Icon]) => (
            <button key={id} type="button" className="ui-button" disabled={Boolean(exporting)} onClick={() => doExport(id)}>
              {exporting === id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />} {label}
            </button>
          ))}
        </div>
        {exportError && <div className="app-alert app-alert-error mt-3">{exportError}</div>}
        <p className="mt-3 text-xs text-white/40">Includes the website URL, test date, metrics, recommendations, resource breakdown, waterfall (first 200 requests), history and a comparison with the previous test when one exists, plus the GTmetrix report ID as the source reference.</p>
      </Card>

      <Card title="Test configuration">
        <dl className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Website", report.url], ["Test date", formatDate(report.reportCreated || report.createdAt)], ["GTmetrix report ID", report.gtReportId],
            ["Test state", test?.state], ["Location (id)", cfg.location], ["Browser (id)", cfg.browser], ["Source", cfg.source], ["Report saved", formatDate(report.createdAt)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2">
              <dt className="text-white/40">{label}</dt>
              <dd className="mt-0.5 break-all font-semibold text-white/85">{value === null || value === undefined || value === "" ? "Not provided" : String(value)}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card title="All metrics" subtitle="Values as returned by GTmetrix. Bands use Google's published thresholds where they exist.">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-sm">
            <thead><tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wider text-white/40"><th className="py-2 font-semibold">Metric</th><th className="py-2 text-right font-semibold">Value</th><th className="py-2 pl-4 font-semibold">Status</th><th className="py-2 font-semibold">What it measures</th></tr></thead>
            <tbody>
              {METRIC_ROWS.map((m) => {
                const value = report.metrics?.[m.key];
                return (
                  <tr key={m.key} className="border-b border-white/[0.05]">
                    <td className="py-2.5 font-semibold">{m.label}</td>
                    <td className="py-2.5 text-right tabular-nums">{value === null || value === undefined ? <span className="text-white/35">Not provided</span> : formatMetric(value, m.unit)}</td>
                    <td className="py-2.5 pl-4">{value === null || value === undefined ? null : <StatusChip status={report.summary?.metrics?.[m.key]?.status ?? metricBand(m, value)} />}</td>
                    <td className="py-2.5 text-xs text-white/45">{m.help}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card title="Raw GTmetrix data" subtitle="The complete responses stored for this report, kept separately from the normalised fields. Only you can open them.">
        <div className="flex flex-wrap gap-2">
          {RAW_KINDS.map(([kind, label]) => {
            const size = rawKinds[kind];
            return (
              <button key={kind} type="button" className="ui-button" disabled={!size || raw.busy} onClick={() => loadRaw(kind)} title={size ? `${formatBytes(size)} compressed` : "Not stored for this report"}>
                {raw.busy && raw.kind === kind ? <Loader2 className="h-4 w-4 animate-spin" /> : <Braces className="h-4 w-4" />} {label}{size ? <span className="text-white/40"> · {formatBytes(size)}</span> : <span className="text-white/30"> · not stored</span>}
              </button>
            );
          })}
        </div>
        {raw.error && <div className="app-alert app-alert-error mt-3">{raw.error}</div>}
        {raw.text && (
          <>
            <pre className="mt-3 max-h-96 overflow-auto rounded-xl border border-white/[0.08] bg-black/30 p-3 text-[11px] leading-relaxed text-white/75">{raw.text}</pre>
            {raw.truncated && <p className="mt-2 text-xs text-amber-300">Shown truncated for display. The JSON export contains the full report.</p>}
          </>
        )}
        {report.notes?.fetch && Object.keys(report.notes.fetch).length > 0 && (
          <p className="mt-3 text-xs text-white/40">Some resources could not be fetched from GTmetrix: {Object.entries(report.notes.fetch).map(([k, v]) => `${k} (${v})`).join("; ")}.</p>
        )}
      </Card>
    </div>
  );
}

