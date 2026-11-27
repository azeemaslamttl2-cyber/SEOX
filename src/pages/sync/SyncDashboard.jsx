import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RefreshCw,
  RefreshCcw,
} from "lucide-react";
import { fetchOverview } from "../../lib/syncApi.js";
import { deriveRowState, describeModuleFrequencies, describeSourceCell, formatNextRun, isRowResumingNote, pollIntervalMs, statusInfo, DEFAULT_TIMEZONE } from "./syncStatus.js";

const PAGE_SIZE = 50;
const REFRESH_MS = 15000;
const RESUME_REFRESH_MS = 60000;

const TONE_CLASS = {
  success: "bg-emerald-500/15 text-emerald-300",
  warning: "bg-amber-500/15 text-amber-300",
  error: "bg-red-500/15 text-red-300",
  info: "bg-sky-500/15 text-sky-300",
  muted: "bg-white/[0.06] text-white/50",
};

const STATUS_FILTERS = [
  { value: "", label: "All run statuses" },
  { value: "running", label: "Running" },
  { value: "completed", label: "Completed" },
  { value: "completed_with_errors", label: "Completed with errors" },
  { value: "failed", label: "Failed" },
];
const AUTOMATION_FILTERS = [
  { value: "", label: "Automation: any" },
  { value: "on", label: "Automation on" },
  { value: "off", label: "Automation off" },
];
const MODE_FILTERS = [
  { value: "", label: "Any mode" },
  { value: "incremental", label: "Incremental" },
  { value: "full", label: "Full" },
];

const selectClass =
  "rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-sm text-white/70 outline-none transition focus:border-brand-500/40";
const thClass = "px-4 py-3 text-left text-[10px] font-semibold uppercase tracking-wider text-white/40";

function Chip({ tone, children, title }) {
  return (
    <span
      title={title}
      className={`inline-flex w-fit items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${TONE_CLASS[tone] || TONE_CLASS.muted}`}
    >
      {children}
    </span>
  );
}

function StatusChip({ row }) {
  const state = deriveRowState(row);
  const { label, tone } = statusInfo(state);
  const title = row.last_run_error ? String(row.last_run_error) : undefined;
  return (
    <div className="flex flex-col gap-1">
      <Chip tone={tone} title={title}>
        {(state === "running" || state === "resuming") && <Loader2 className="h-3 w-3 animate-spin" />}
        {(state === "failed" || state === "needs_reauth" || state === "completed_with_errors") && (
          <AlertTriangle className="h-3 w-3" />
        )}
        {label}
      </Chip>
      {isRowResumingNote(row) && <span className="text-[11px] text-sky-200/80">resuming</span>}
      {row.consecutive_failures > 0 && state !== "failed" && (
        <span className="text-[11px] text-amber-300/80">
          {row.consecutive_failures} failed run{row.consecutive_failures === 1 ? "" : "s"} in a row
        </span>
      )}
      {row.paused_reason && !row.enabled && (
        <span className="max-w-[180px] truncate text-[11px] text-white/35" title={row.paused_reason}>
          {row.paused_reason}
        </span>
      )}
    </div>
  );
}

// Latest result for this source (across runs); with no result it is configuration
// only ("Not run yet"), never green.
function SourceCell({ sources, keys, enabled }) {
  const cell = describeSourceCell(sources, keys, enabled);
  if (!cell.hasResult && !keys.length) return <span className="text-white/35">{"—"}</span>;
  return (
    <div className="flex max-w-[180px] flex-col gap-1">
      <Chip tone={cell.tone} title={cell.note || undefined}>
        {(cell.tone === "warning" || cell.tone === "error") && <AlertTriangle className="h-3 w-3" />}
        {cell.label}
      </Chip>
      {cell.hasResult && cell.at && <span className="text-[11px] text-white/35">Last result {formatNextRun(cell.at)}</span>}
      {!cell.hasResult && <span className="text-[11px] text-white/35">Auto sync {cell.note === "Enabled" ? "enabled" : "off"}</span>}
    </div>
  );
}

// Compact keywords line under the Search Console cell; only shown once keywords has a result.
function KeywordsLine({ sources }) {
  const cell = describeSourceCell(sources, ["keywords"], true);
  if (!cell.hasResult) return null;
  return (
    <div className="mt-1 flex max-w-[180px] items-center gap-1">
      <span className="text-[11px] text-white/35">Keywords</span>
      <Chip tone={cell.tone} title={cell.note || undefined}>
        {(cell.tone === "warning" || cell.tone === "error") && <AlertTriangle className="h-3 w-3" />}
        {cell.label}
      </Chip>
    </div>
  );
}

function otherKeys(row) {
  const keys = (row.last_run_sources || []).map((x) => x.source).filter((k) => k !== "gsc" && k !== "crawl" && k !== "keywords");
  return keys.length ? keys : ["pagespeed"];
}

function otherApisCount(row) {
  const cfg = row.integrations_enabled;
  if (!cfg || typeof cfg !== "object") return null;
  return Object.values(cfg).filter(Boolean).length;
}

function lastRunText(row) {
  const at = row.last_run_started_at || row.last_run_finished_at || row.last_run_at;
  return at ? formatNextRun(at, row.timezone) : null;
}

const num = (value) => (Number(value) || 0).toLocaleString();

export default function SyncDashboard() {
  const navigate = useNavigate();
  const [filters, setFilters] = useState({ status: "", automation: "", mode: "", failed: false });
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [hasLoaded, setHasLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const requestId = useRef(0);

  const load = useCallback(
    async ({ silent = false } = {}) => {
      const id = ++requestId.current;
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const payload = await fetchOverview({
          limit: PAGE_SIZE + 1,
          offset: page * PAGE_SIZE,
          status: filters.status,
          automation: filters.automation,
          mode: filters.mode,
          failed: filters.failed,
        });
        if (id !== requestId.current) return;
        const list = Array.isArray(payload.projects) ? payload.projects : [];
        setHasMore(list.length > PAGE_SIZE);
        setRows(list.slice(0, PAGE_SIZE));
        setError("");
        setHasLoaded(true);
      } catch (err) {
        if (id !== requestId.current) return;
        setError(err?.message || "Could not load sync status.");
      } finally {
        if (id === requestId.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [filters, page]
  );

  useEffect(() => {
    load();
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  // Poll only while something visible is in flight and the tab is in front.
  const anyRunning = rows.some((row) => deriveRowState(row) === "running");
  const anyResuming = rows.some((row) => Boolean(row.resuming));
  const refreshMs = pollIntervalMs({ running: anyRunning, resuming: anyResuming }, { runningMs: REFRESH_MS, resumingMs: RESUME_REFRESH_MS });
  useEffect(() => {
    if (!refreshMs) return undefined;
    let timer = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      if (timer || document.hidden) return;
      timer = setInterval(() => load({ silent: true }), refreshMs);
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        load({ silent: true });
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refreshMs, load]);

  const setFilter = (key) => (event) => {
    setPage(0);
    setFilters((current) => ({ ...current, [key]: event.target.value }));
  };
  const filtered = Boolean(filters.status || filters.automation || filters.mode || filters.failed);
  const canNext = hasMore;

  return (
    <section className="pb-10">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-3 font-display text-2xl font-bold tracking-tight text-white">
            <RefreshCcw className="h-6 w-6 text-brand-400" />
            Auto Sync
          </h1>
          <p className="mt-1 text-sm text-white/45">
            Scheduled crawl, Search Console and API syncs for every project. Times are shown in {DEFAULT_TIMEZONE} unless a project sets its own timezone.
          </p>
        </div>
        <button
          onClick={() => load({ silent: true })}
          disabled={loading || refreshing}
          className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-semibold text-white/60 transition hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing || (loading && hasLoaded) ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4" />
            {error}
          </span>
          <button onClick={() => load()} className="text-xs font-semibold underline">
            Retry
          </button>
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <select value={filters.status} onChange={setFilter("status")} className={selectClass} aria-label="Run status">
          {STATUS_FILTERS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <select value={filters.automation} onChange={setFilter("automation")} className={selectClass} aria-label="Automation">
          {AUTOMATION_FILTERS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <select value={filters.mode} onChange={setFilter("mode")} className={selectClass} aria-label="Mode">
          {MODE_FILTERS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
        <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-sm text-white/70">
          <input
            type="checkbox"
            checked={filters.failed}
            onChange={(event) => {
              setPage(0);
              setFilters((current) => ({ ...current, failed: event.target.checked }));
            }}
          />
          Failed only
        </label>
      </div>

      <div aria-busy={loading || refreshing} className="overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px]">
            <thead>
              <tr className="border-b border-white/[0.06]">
                <th scope="col" className="px-5 py-3 text-left text-[10px] font-semibold uppercase tracking-wider text-white/40">Project</th>
                <th scope="col" className={thClass}>Website</th>
                <th scope="col" className={thClass}>Automation</th>
                <th scope="col" className={thClass}>Mode</th>
                <th scope="col" className={thClass}>Frequency</th>
                <th scope="col" className={thClass}>Last run</th>
                <th scope="col" className={thClass}>Next run</th>
                <th scope="col" className={thClass}>URLs (total / new / updated)</th>
                <th scope="col" className={thClass}>GSC</th>
                <th scope="col" className={thClass}>Other APIs</th>
                <th scope="col" className={thClass}>Status</th>
              </tr>
            </thead>
            <tbody>
              {loading && !hasLoaded && (
                <tr>
                  <td colSpan={11} className="px-5 py-10 text-center text-sm text-white/40">
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
                    Loading sync status...
                  </td>
                </tr>
              )}

              {!loading && !error && rows.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-5 py-12 text-center text-sm text-white/45">
                    {page > 0
                      ? "No more results."
                      : filtered
                      ? "No projects match your filters."
                      : "No projects have auto sync configured yet. Open a project's sync settings to turn on scheduled syncs."}
                  </td>
                </tr>
              )}

              {(hasLoaded || !loading) &&
                rows.map((row) => {
                  const last = lastRunText(row);
                  const byState = row.crawl_stats?.byState || {};
                  const crawled = Number(row.crawl_stats?.total) || 0;
                  const apis = otherApisCount(row);
                  const tz = row.timezone || DEFAULT_TIMEZONE;
                  const lastStatus = row.last_run_status ? statusInfo(row.last_run_status) : null;
                  return (
                    <tr
                      key={row.project_id}
                      onClick={() => navigate(`/sync/${encodeURIComponent(row.project_id)}`)}
                      className="cursor-pointer border-b border-white/[0.03] transition hover:bg-white/[0.02]"
                    >
                      <td className="px-5 py-3.5">
                        <Link
                          to={`/sync/${encodeURIComponent(row.project_id)}`}
                          onClick={(event) => event.stopPropagation()}
                          className="truncate text-[13px] font-semibold text-white hover:text-brand-300 focus:underline"
                        >
                          {row.project_name || row.domain || "Untitled"}
                        </Link>
                      </td>
                      <td className="px-4 py-3.5 text-[13px] text-white/60">{row.domain || "—"}</td>
                      <td className="px-4 py-3.5">
                        {row.enabled ? <Chip tone="info">On</Chip> : <Chip tone="muted">Off</Chip>}
                      </td>
                      <td className="px-4 py-3.5 text-[13px] capitalize text-white/60">{row.mode || "—"}</td>
                      <td className="px-4 py-3.5 text-[13px] text-white/60">{describeModuleFrequencies(row)}</td>
                      <td className="px-4 py-3.5 text-[13px] text-white/60">
                        {last ? (
                          <div className="flex flex-col gap-1">
                            <span>{last}</span>
                            {lastStatus && <Chip tone={lastStatus.tone}>{lastStatus.label}</Chip>}
                          </div>
                        ) : (
                          <span className="text-white/35">Never run</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-[13px] text-white/60" title={tz}>
                        {row.enabled && row.next_run_at ? formatNextRun(row.next_run_at, tz) : "—"}
                      </td>
                      <td className="px-4 py-3.5 text-[13px] text-white/60">
                        {crawled > 0 ? (
                          <span>
                            {num(crawled)} / {num(byState.new)} / {num(byState.updated)}
                          </span>
                        ) : (
                          <span className="text-white/35">No URLs yet</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <SourceCell sources={row.last_run_sources} keys={["gsc"]} enabled={Boolean(row.gsc_enabled)} />
                        <KeywordsLine sources={row.last_run_sources} />
                      </td>
                      <td className="px-4 py-3.5">
                        <SourceCell
                          sources={row.last_run_sources}
                          keys={otherKeys(row)}
                          enabled={apis === null ? false : apis > 0}
                        />
                      </td>
                      <td className="px-4 py-3.5"><StatusChip row={row} /></td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>

        {hasLoaded && (rows.length > 0 || page > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-3">
            <span className="text-[11px] text-white/35">
              Showing {page * PAGE_SIZE + (rows.length ? 1 : 0)}–{page * PAGE_SIZE + rows.length}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                disabled={page <= 0 || loading}
                className="rounded-lg border border-white/10 p-1.5 text-white/50 transition hover:text-white disabled:opacity-30"
                aria-label="Previous page"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-[11px] text-white/45">Page {page + 1}</span>
              <button
                onClick={() => setPage((p) => p + 1)}
                disabled={!canNext || loading}
                className="rounded-lg border border-white/10 p-1.5 text-white/50 transition hover:text-white disabled:opacity-30"
                aria-label="Next page"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
