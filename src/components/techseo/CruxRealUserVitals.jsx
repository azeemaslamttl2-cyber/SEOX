import { useState } from "react";
import { Info, Loader2, RefreshCw, Users } from "lucide-react";
import ProvenanceBadge from "../ProvenanceBadge.jsx";
import { useCruxVitals } from "../../hooks/useCruxVitals.js";
import { CORE_METRICS, CRUX_ENABLED, CRUX_THRESHOLDS, RATING_LABEL, formatMetric } from "../../lib/cruxMetrics.js";

const COLOR = { good: "#10b981", "needs-improvement": "#f59e0b", poor: "#f43f5e" };
const ASSESSMENT = {
  passed: { text: "Core Web Vitals assessment: passed", color: "#10b981" },
  failed: { text: "Core Web Vitals assessment: not passed", color: "#f43f5e" },
  unknown: { text: "Not enough metrics for an assessment", color: "#94a3b8" },
};
const UNAVAILABLE_TITLE = {
  no_data: "No real-user data for this device",
  not_configured: "Real-user data is not configured",
  api_not_enabled: "Chrome UX Report API is not enabled",
  invalid_key: "Google API key rejected",
  quota_exceeded: "Chrome UX Report quota reached",
  error: "Real-user data could not be loaded",
};

const dateText = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const whenText = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
const bandText = (m) => {
  const t = CRUX_THRESHOLDS[m];
  const f = (v) => (m === "cls" ? String(v) : v >= 1000 ? `${v / 1000} s` : `${v} ms`);
  return `Good ≤ ${f(t.good)} · Poor > ${f(t.poor)}`;
};

function Spark({ values }) {
  const pts = (values || []).map((v, i) => ({ v, i })).filter((p) => Number.isFinite(p.v));
  if (pts.length < 2) return null;
  const max = Math.max(...pts.map((p) => p.v));
  const min = Math.min(...pts.map((p) => p.v));
  const span = max - min || 1;
  const n = values.length - 1 || 1;
  const d = pts.map((p, k) => `${k ? "L" : "M"}${(p.i / n) * 100},${28 - ((p.v - min) / span) * 24}`).join(" ");
  return <svg viewBox="0 0 100 30" className="mt-2 h-7 w-full" preserveAspectRatio="none" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.5" /></svg>;
}

function Histogram({ histogram }) {
  if (!histogram) return null;
  const parts = [["good", histogram.good], ["needs-improvement", histogram.needsImprovement], ["poor", histogram.poor]];
  return (
    <div className="mt-3" aria-label="Share of Chrome visits by experience">
      <div className="flex h-2 overflow-hidden rounded-full bg-white/10">
        {parts.map(([k, v]) => <span key={k} style={{ width: `${Math.max(0, v) * 100}%`, background: COLOR[k] }} />)}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-white/45">
        {parts.map(([k, v]) => <span key={k}>{Math.round(v * 100)}% {k === "needs-improvement" ? "NI" : k}</span>)}
      </div>
    </div>
  );
}

function MetricCard({ metric, entry, trend, delta }) {
  const rating = entry?.rating;
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-white/45" title={CRUX_THRESHOLDS[metric].label}>{metric.toUpperCase()}</span>
        {rating ? <span className="rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ background: `${COLOR[rating]}22`, color: COLOR[rating] }}>{RATING_LABEL[rating]}</span> : <ProvenanceBadge status="UNAVAILABLE" />}
      </div>
      <div className="mt-2 font-display text-3xl font-bold" style={{ color: rating ? COLOR[rating] : undefined }}>{entry ? formatMetric(metric, entry.p75) : "—"}</div>
      <div className="text-[11px] text-white/40">{CRUX_THRESHOLDS[metric].label} · 75th percentile</div>
      {entry ? <Histogram histogram={entry.histogram} /> : <p className="mt-3 text-[11px] text-white/45">Google returned no value for this metric.</p>}
      <div className="mt-2 text-[10px] text-white/35">{bandText(metric)}</div>
      {Number.isFinite(delta) && delta !== 0 ? <div className="mt-1 text-[10px] text-white/45">{delta > 0 ? "▲" : "▼"} {formatMetric(metric, Math.abs(delta))} vs previous period</div> : null}
      <Spark values={trend} />
    </div>
  );
}

/**
 * Real-user (field) Core Web Vitals from the Chrome UX Report. Never shows lab values; a missing metric is shown as
 * unavailable, an origin-level record is labelled as the whole site's, and saved data stays visible when a refresh fails.
 */
export default function CruxRealUserVitals({ projectId, url = "", psiField = null, compact = false, title = "Real-user Core Web Vitals" }) {
  const { data, loading, refreshing, error, refresh } = useCruxVitals({ projectId, url, enabled: CRUX_ENABLED });
  const [device, setDevice] = useState("mobile");
  if (!CRUX_ENABLED || !projectId) return null;
  const rec = data?.devices?.[device];
  const ok = rec?.status === "ok";
  const psi = !ok && psiField?.[device] ? psiField[device] : null;
  const shown = ok ? rec : psi ? { ...psi, status: "psi" } : null;
  const metrics = shown?.metrics || {};
  const levelLabel = shown?.level === "origin" ? (rec?.fallbackFromUrl ? "Origin (whole site): this page has no URL-level Chrome data" : "Origin (whole site)") : shown?.level === "url" ? "URL (this page)" : "";
  const assessmentKey = ok ? rec.assessment : null;

  return (
    <div className="mt-6 rounded-2xl border border-white/10 bg-white/[0.02] p-5" data-testid="crux-real-user-vitals">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Users className="h-5 w-5 text-sky-400" />
        <span className="font-display text-base font-bold">{title}</span>
        <ProvenanceBadge status="MEASURED" label="CrUX · real Chrome users" title="Field data from the Chrome UX Report: what real visitors experienced over the last 28 days. Different from the Lighthouse lab test." />
        <div className="ml-auto flex items-center gap-2">
          <div className="inline-flex overflow-hidden rounded-lg border border-white/15 text-xs" role="group" aria-label="Device">
            {["mobile", "desktop"].map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={device === k}
                onClick={() => setDevice(k)}
                className="px-3 py-1.5 capitalize"
                style={device === k ? { background: "#1f2a5c", color: "#fff", fontWeight: 700 } : { background: "transparent", color: "inherit", opacity: 0.7 }}
              >{k}</button>
            ))}
          </div>
          <button type="button" onClick={refresh} disabled={loading || refreshing} className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-white/70 hover:bg-white/[0.06] disabled:opacity-50" title="Ask Google for the latest record">
            {loading || refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh
          </button>
        </div>
      </div>

      {loading && !data ? <p className="py-6 text-center text-sm text-white/45">Loading real-user data…</p> : null}
      {error ? <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{error}{data ? " Showing the last saved data." : ""}</p> : null}

      {shown ? (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-white/50">
            {assessmentKey ? <span className="font-semibold" style={{ color: ASSESSMENT[assessmentKey].color }}>{ASSESSMENT[assessmentKey].text}</span> : null}
            <span>Data level: <b className="text-white/70">{levelLabel}</b></span>
            <span>Device: <b className="capitalize text-white/70">{shown.allDevices ? "All devices" : device}</b></span>
            {ok && rec.collectionPeriod ? <span>Period: <b className="text-white/70">{dateText(rec.collectionPeriod.firstDate)} – {dateText(rec.collectionPeriod.lastDate)}</b></span> : null}
            {ok ? <span>Updated: <b className="text-white/70">{whenText(rec.fetchedAt)}</b></span> : null}
            <span>Source: <b className="text-white/70">{ok ? "Chrome UX Report API" : shown.source}</b></span>
          </div>
          {shown.allDevices ? <p className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600">Google has too little {device}-only data for this address, so these figures cover all devices together (mobile, desktop and tablet).</p> : null}
          {ok && rec.stale ? <p className="mb-3 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-white/60"><ProvenanceBadge status="STALE" /> {rec.failure?.message || rec.message || "Showing the last saved record; the latest refresh did not succeed."}</p> : null}
          {psi ? <p className="mb-3 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-white/60">The Chrome UX Report API did not return data ({UNAVAILABLE_TITLE[rec?.status] || "unavailable"}{rec?.message ? `: ${rec.message}` : ""}). These are the field values PageSpeed Insights reported for the last speed test.</p> : null}
          <div className={`grid gap-3 ${compact ? "grid-cols-3" : "sm:grid-cols-3"}`}>
            {CORE_METRICS.map((m) => <MetricCard key={m} metric={m} entry={metrics[m]} trend={ok ? rec.trend?.series?.[m] : null} delta={ok ? rec.previousPeriod?.delta?.[m] : null} />)}
          </div>
          {!compact && (metrics.ttfb || metrics.fcp) ? (
            <div className="mt-3 flex flex-wrap gap-4 text-xs text-white/55">
              {["ttfb", "fcp"].map((m) => metrics[m] ? <span key={m}>{CRUX_THRESHOLDS[m].label}: <b style={{ color: COLOR[metrics[m].rating] }}>{formatMetric(m, metrics[m].p75)}</b> <span className="text-white/35">(supporting metric)</span></span> : null)}
            </div>
          ) : null}
        </>
      ) : !loading || data ? (
        <div className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-sm text-white/60">
          <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-white/40" />
          <div>
            <p className="font-semibold text-white/75">{UNAVAILABLE_TITLE[rec?.status] || "No real-user data yet"}</p>
            <p className="mt-1 text-xs text-white/45">{rec?.message || "Press Refresh to ask Google for this site's Chrome user data."} No substitute or estimated values are shown; the lab results below are a different measurement.</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
