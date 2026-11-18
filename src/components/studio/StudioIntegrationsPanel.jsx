import { Search, Sparkles, Radar, Plug, FileText, CheckCircle2, AlertTriangle, CircleDashed } from "lucide-react";
import { integrationRows, integrationSummary } from "../../lib/studioOverviewModel.js";

const ICONS = { search: Search, ai: Sparkles, serp: Radar, cms: FileText };

// Visual treatment per status. `ring` frames a row, `tile` colours the icon tile, `dot` is the status light.
const LOOK = {
  connected: { tile: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20", dot: "bg-emerald-400", pill: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300", label: "Connected", Icon: CheckCircle2 },
  not_configured: { tile: "bg-white/[0.04] text-white/40 ring-white/10", dot: "bg-white/30", pill: "border-white/10 bg-white/[0.04] text-white/55", label: "Not configured", Icon: CircleDashed },
  error: { tile: "bg-rose-500/10 text-rose-300 ring-rose-500/20", dot: "bg-rose-400", pill: "border-rose-500/30 bg-rose-500/10 text-rose-300", label: "Error", Icon: AlertTriangle },
};
const lookFor = (status) => LOOK[status] || { ...LOOK.not_configured, label: String(status || "Unknown").replace(/_/g, " ") };

function Row({ row, fmt }) {
  const look = lookFor(row.status);
  const Icon = ICONS[row.icon] || Plug;
  const standby = row.ai && !row.active;
  const inUseGap = row.ai && row.active && row.status !== "connected";
  return (
    <li
      className={`group relative flex items-center gap-3.5 rounded-xl border p-3.5 transition-colors ${
        row.ai && row.active ? "border-brand-500/40 bg-brand-500/[0.06]" : "border-white/10 bg-white/[0.02] hover:bg-white/[0.04]"
      } ${standby ? "opacity-80" : ""}`}
    >
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ring-1 ${look.tile}`}>
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-semibold text-white">{row.label}</span>
          {row.ai && row.active && (
            <span className="inline-flex items-center gap-1 rounded-full bg-brand-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-300">
              <Sparkles className="h-3 w-3" aria-hidden="true" /> In use
            </span>
          )}
          {standby && <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/45">Standby</span>}
        </div>
        <p className="mt-0.5 truncate text-xs text-white/45">
          {row.lastSyncedAt ? `Last synced ${fmt(row.lastSyncedAt)}` : row.detail || row.blurb}
        </p>
        {row.model && (
          <p className="mt-1.5">
            <span className="rounded-md border border-white/10 bg-black/20 px-1.5 py-0.5 font-mono text-[10.5px] text-white/60" title="Model used for AI calls">
              {row.model}
            </span>
          </p>
        )}
        {inUseGap && <p className="mt-1.5 text-xs text-amber-300">This is the active AI provider but it has no API key. Add one in Settings, or switch provider.</p>}
      </div>

      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${look.pill}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${look.dot}`} aria-hidden="true" />
        {look.label}
      </span>
    </li>
  );
}

/** Services the workflow depends on, including which AI provider (DeepSeek / Claude) is in use. */
export default function StudioIntegrationsPanel({ integrations, fmt }) {
  const rows = integrationRows(integrations);
  const summary = integrationSummary(rows);
  const activeAi = integrations?.activeAi;
  return (
    <section className="flex flex-col rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-500/15 text-brand-300">
            <Plug className="h-[18px] w-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-white">Integrations</h2>
            <p className="text-xs text-white/45">
              {activeAi ? `AI provider in use: ${activeAi.label}${activeAi.model ? ` · ${activeAi.model}` : ""}` : "Services the workflow depends on"}
            </p>
          </div>
        </div>
        {summary.total > 0 && (
          <span
            className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
              summary.allReady ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-amber-500/30 bg-amber-500/10 text-amber-300"
            }`}
            title="Integrations the workflow uses that are connected"
          >
            {summary.connected}/{summary.total} ready
          </span>
        )}
      </header>
      <ul className="space-y-2.5">
        {rows.map((row) => <Row key={row.key} row={row} fmt={fmt} />)}
      </ul>
    </section>
  );
}
