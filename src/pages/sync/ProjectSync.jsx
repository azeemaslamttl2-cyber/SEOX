import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { AlertCircle, AlertTriangle, ChevronLeft, ChevronRight, Loader2, Play, RefreshCw } from "lucide-react";
import { fetchCrawlPages, fetchProjectSync, runProjectSync, saveProjectSync, setProjectPaused } from "../../lib/syncApi.js";
import { DEFAULT_TIMEZONE, deriveRowState, describeModuleFrequencies, describeSourceSummary, formatNextRun, isQueueWatchOver, isRunStale, pickLatestSource, pollIntervalMs, statusInfo } from "./syncStatus.js";
import SyncSettingsForm from "./SyncSettingsForm.jsx";

const POLL_MS = 5000;
const STALE_POLL_MS = 30000;
const RESUME_POLL_MS = 45000;
const PAGES_SIZE = 25;
const GSC_CONNECT_PATH = "/gsc";

const TONE_CLASS = {
  success: "bg-emerald-500/15 text-emerald-300",
  warning: "bg-amber-500/15 text-amber-300",
  error: "bg-red-500/15 text-red-300",
  info: "bg-sky-500/15 text-sky-300",
  muted: "bg-white/[0.06] text-white/50",
};
const TABS = [
  { id: "overview", label: "Overview" },
  { id: "crawl", label: "Website Crawling" },
  { id: "gsc", label: "Search Console" },
  { id: "other", label: "Other Integrations" },
  { id: "history", label: "History" },
  { id: "settings", label: "Settings" },
];
const PAGE_STATES = ["", "new", "updated", "unchanged", "removed", "blocked", "error"];
const SOURCE_LABELS = { gsc: "Search Console", keywords: "Keywords", crawl: "Website crawl", pagespeed: "PageSpeed", eeat: "EEAT Audit", semantic: "Semantic Audit", crawlOptimization: "Crawl Optimization", w3c: "W3C Validation", gtmetrix: "GTmetrix" };
const STATE_TONE = { new: "info", updated: "info", unchanged: "muted", removed: "warning", blocked: "warning", error: "error" };

const panelClass = "rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5";
const thClass = "px-4 py-3 text-left text-[10px] font-semibold uppercase tracking-wider text-white/40";
const num = (v) => (Number(v) || 0).toLocaleString();

function Chip({ tone, children, title }) {
  return (
    <span title={title} className={`inline-flex w-fit items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${TONE_CLASS[tone] || TONE_CLASS.muted}`}>
      {children}
    </span>
  );
}

// Plain-language warnings that go beyond describeSourceSummary().
function extraNotes(summary) {
  const s = summary && typeof summary === "object" ? summary : {};
  const notes = [];
  if (s.budgetExhausted) notes.push("Stopped early because the time budget ran out; the rest will be fetched on a later run.");
  if (s.truncated) notes.push("Results were truncated, so some data is missing.");
  if (s.frontierCapped) notes.push("The list of URLs to crawl hit its cap, so some pages were not discovered.");
  if (s.robotsUnavailable) notes.push("robots.txt could not be fetched, so crawl rules may not have been applied.");
  if (s.truncatedForParse) notes.push(`${num(s.truncatedForParse)} page(s) were too large and only partly read.`);
  if (s.sitemapsError) notes.push("Sitemaps could not be read.");
  return notes;
}

function SourceNotes({ source }) {
  const d = describeSourceSummary(source);
  const notes = [];
  if (d.note) notes.push(d.note);
  for (const n of extraNotes(source?.summary)) if (!notes.some((x) => x.includes(n))) notes.push(n);
  if (!notes.length) return null;
  return (
    <ul className="mt-2 space-y-1">
      {notes.map((n) => (
        <li key={n} className="flex items-start gap-1.5 text-xs text-amber-200/90">
          <AlertTriangle className="mt-0.5 h-3 w-3 flex-shrink-0" />
          {n}
        </li>
      ))}
    </ul>
  );
}

function SourceChip({ source }) {
  const d = describeSourceSummary(source);
  const tone = extraNotes(source?.summary).length && d.tone === "success" ? "warning" : d.tone;
  return <Chip tone={tone}>{d.label}</Chip>;
}

function ReconnectBanner() {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-100">
      <span className="flex items-center gap-2">
        <AlertCircle className="h-4 w-4" />
        Search Console access has expired or was revoked. Syncing it is blocked until you reconnect.
      </span>
      <Link to={GSC_CONNECT_PATH} className="rounded-lg bg-red-500/80 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500">
        Reconnect Search Console
      </Link>
    </div>
  );
}

function Empty({ children }) {
  return <div className="rounded-2xl border border-dashed border-white/10 px-5 py-10 text-center text-sm text-white/45">{children}</div>;
}

function Stat({ label, children }) {
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wider text-white/40">{label}</div>
      <div className="mt-1 text-sm text-white/80">{children}</div>
    </div>
  );
}

// good >= 90, ok 50-89, poor < 50; a missing score is never green.
function scoreTone(value) {
  if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value))) return "muted";
  const n = Number(value);
  if (n >= 90) return "success";
  if (n >= 50) return "warning";
  return "error";
}
function Score({ value }) {
  const tone = scoreTone(value);
  if (tone === "muted") return <Chip tone="muted">No score</Chip>;
  return <Chip tone={tone}>{Math.round(Number(value))}</Chip>;
}

function CrawlTab({ projectId, tz, stats: initialStats }) {
  const [state, setState] = useState("");
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [stats, setStats] = useState(initialStats);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    try {
      const res = await fetchCrawlPages(projectId, { state, limit: PAGES_SIZE + 1, offset: page * PAGES_SIZE });
      if (id !== reqId.current) return;
      const list = Array.isArray(res.pages) ? res.pages : [];
      setHasMore(list.length > PAGES_SIZE);
      setRows(list.slice(0, PAGES_SIZE));
      if (res.stats) setStats(res.stats);
      setError("");
    } catch (err) {
      if (id === reqId.current) setError(err?.message || "Could not load crawled pages.");
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [projectId, state, page]);

  useEffect(() => {
    load();
    return () => {
      reqId.current += 1;
    };
  }, [load]);

  const byState = stats?.byState || {};
  const total = Number(stats?.total) || 0;
  return (
    <div className="space-y-4">
      <div className={`${panelClass} grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8`}>
        <Stat label="Total URLs">{num(total)}</Stat>
        {PAGE_STATES.filter(Boolean).map((s) => <Stat key={s} label={s}>{num(byState[s])}</Stat>)}
        <Stat label="Last crawled">{stats?.lastCrawledAt ? formatNextRun(stats.lastCrawledAt, tz) : "Never"}</Stat>
      </div>
      <div className="flex items-center gap-3">
        <select
          aria-label="Filter by state"
          value={state}
          onChange={(e) => { setPage(0); setState(e.target.value); }}
          className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-sm text-white/70 outline-none focus:border-brand-500/40"
        >
          {PAGE_STATES.map((s) => <option key={s} value={s}>{s ? `State: ${s}` : "All states"}</option>)}
        </select>
        {loading && <Loader2 className="h-4 w-4 animate-spin text-white/40" />}
      </div>
      {error && (
        <div role="alert" className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error} <button onClick={load} className="ml-2 underline">Retry</button>
        </div>
      )}
      {!error && loading && rows.length === 0 ? (
        <div className="py-10 text-center text-sm text-white/40"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading pages...</div>
      ) : !error && rows.length === 0 ? (
        <Empty>{total === 0 ? "No pages crawled yet. Run a crawl to discover this site's URLs." : page > 0 ? "No more results." : "No pages in this state."}</Empty>
      ) : (
        !error && (
          <div aria-busy={loading} className="overflow-hidden rounded-2xl border border-white/10">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[800px]">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th scope="col" className={thClass}>URL</th>
                    <th scope="col" className={thClass}>State</th>
                    <th scope="col" className={thClass}>HTTP</th>
                    <th scope="col" className={thClass}>Title</th>
                    <th scope="col" className={thClass}>Depth</th>
                    <th scope="col" className={thClass}>Last crawled</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id ?? p.url} className="border-b border-white/[0.03]">
                      <td className="max-w-[320px] truncate px-4 py-3 text-[13px] text-white/80" title={p.url}>{p.url}</td>
                      <td className="px-4 py-3"><Chip tone={STATE_TONE[p.state] || "muted"}>{p.state}</Chip></td>
                      <td className="px-4 py-3 text-[13px] text-white/60">{p.status_code ?? "—"}</td>
                      <td className="max-w-[260px] truncate px-4 py-3 text-[13px] text-white/60" title={p.title || undefined}>{p.title || "—"}</td>
                      <td className="px-4 py-3 text-[13px] text-white/60">{p.depth ?? "—"}</td>
                      <td className="px-4 py-3 text-[13px] text-white/60">{formatNextRun(p.last_crawled_at, tz)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t border-white/[0.06] px-5 py-3">
              <span className="text-[11px] text-white/35">Page {page + 1}</span>
              <div className="flex gap-2">
                <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page <= 0 || loading} aria-label="Previous page" className="rounded-lg border border-white/10 p-1.5 text-white/50 hover:text-white disabled:opacity-30"><ChevronLeft className="h-4 w-4" /></button>
                <button onClick={() => setPage((p) => p + 1)} disabled={!hasMore || loading} aria-label="Next page" className="rounded-lg border border-white/10 p-1.5 text-white/50 hover:text-white disabled:opacity-30"><ChevronRight className="h-4 w-4" /></button>
              </div>
            </div>
          </div>
        )
      )}
    </div>
  );
}

function GscTab({ latestSources, tz }) {
  const source = pickLatestSource(latestSources, "gsc");
  if (!source) return <Empty>Search Console has not synced yet. Run a Search Console sync once it is connected.</Empty>;
  const s = source.summary || {};
  return (
    <div className="space-y-4">
      {source.status === "needs_reauth" && <ReconnectBanner />}
      <div className={panelClass}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <SourceChip source={source} />
          <span className="text-xs text-white/40">Last result {formatNextRun(source.started_at, tz)}</span>
        </div>
        {source.error && <p className="mb-3 text-sm text-red-300">{source.error}</p>}
        {s.skipped === "not_connected" && (
          <p className="mb-3 text-sm text-amber-200">
            Search Console is not connected for this project. <Link to={GSC_CONNECT_PATH} className="underline">Connect Search Console</Link>
          </p>
        )}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="Rows stored">{num(source.records_processed)}</Stat>
          <Stat label="Rows fetched">{s.rowsFetched !== undefined ? num(s.rowsFetched) : "—"}</Stat>
          <Stat label="Data from">{s.startDate || "—"}</Stat>
          <Stat label="Data through">{s.endDate || "—"}</Stat>
        </div>
        <SourceNotes source={source} />
      </div>
    </div>
  );
}

function OtherTab({ latestSources, settings, tz }) {
  const hit = pickLatestSource(latestSources, "pagespeed");
  const enabled = (settings.integrations || []).includes("pagespeed");
  const summary = hit?.summary || {};
  const pages = Array.isArray(summary.pages) ? summary.pages : [];
  const failed = hit?.status === "failed";
  return (
    <div className="space-y-4">
      <div className={panelClass}>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold text-white">PageSpeed</h3>
          {hit ? <SourceChip source={hit} /> : <Chip tone={enabled ? "info" : "muted"}>{enabled ? "Enabled, not run yet" : "Off"}</Chip>}
          {hit && <span className="text-xs text-white/40">Last result {formatNextRun(hit.started_at, tz)}</span>}
        </div>
        {!hit && <p className="text-sm text-white/45">No PageSpeed results yet.</p>}
        {hit?.error && <p className="mb-3 text-sm text-red-300">{hit.error}</p>}
        {hit && <SourceNotes source={hit} />}
        {Array.isArray(summary.errors) && summary.errors.map((e) => <p key={e} className="mt-2 text-xs text-amber-200/90">{e}</p>)}
        {hit && !failed && pages.length === 0 && <p className="text-sm text-white/45">The last run returned no page scores.</p>}
        {pages.length > 0 && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[620px]">
              <thead>
                <tr className="border-b border-white/[0.06]">
                  <th scope="col" className={thClass}>Page</th>
                  <th scope="col" className={thClass}>Performance</th>
                  <th scope="col" className={thClass}>Accessibility</th>
                  <th scope="col" className={thClass}>SEO</th>
                  <th scope="col" className={thClass}>Best practices</th>
                  <th scope="col" className={thClass}>LCP</th>
                  <th scope="col" className={thClass}>CLS</th>
                </tr>
              </thead>
              <tbody>
                {pages.map((p) => (
                  <tr key={p.url} className="border-b border-white/[0.03]">
                    <td className="max-w-[260px] truncate px-4 py-3 text-[13px] text-white/80" title={p.url}>{p.url}</td>
                    <td className="px-4 py-3"><Score value={failed ? null : p.performance} /></td>
                    <td className="px-4 py-3"><Score value={failed ? null : p.accessibility} /></td>
                    <td className="px-4 py-3"><Score value={failed ? null : p.seo} /></td>
                    <td className="px-4 py-3"><Score value={failed ? null : p.bestPractices} /></td>
                    <td className="px-4 py-3 text-[13px] text-white/60">{p.lcpMs !== null && p.lcpMs !== undefined && Number.isFinite(Number(p.lcpMs)) ? `${(Number(p.lcpMs) / 1000).toFixed(1)} s` : "—"}</td>
                    <td className="px-4 py-3 text-[13px] text-white/60">{p.cls !== null && p.cls !== undefined && Number.isFinite(Number(p.cls)) ? Number(p.cls).toFixed(2) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className={panelClass}>
        <h3 className="text-sm font-semibold text-white">Business Profile</h3>
        <p className="mt-1 text-sm text-white/55">Business Profile syncs on its own schedule.</p>
      </div>
    </div>
  );
}

function SourceRow({ src }) {
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-32 text-[13px] font-semibold text-white/70">{SOURCE_LABELS[src.source] || src.source}</span>
        <SourceChip source={src} />
        <span className="text-xs text-white/40">{num(src.records_processed)} processed · {num(src.records_changed)} changed</span>
      </div>
      {src.error && <p className="mt-1 text-xs text-red-300">{src.error}</p>}
      <SourceNotes source={src} />
    </li>
  );
}

function HistoryTab({ runs, sources, tz }) {
  if (!runs.length) return <Empty>This project has never been synced. Use a Run button above to start the first sync.</Empty>;
  return (
    <ol className="space-y-3">
      {runs.map((run) => {
        const mine = sources.filter((s) => s.run_id === run.id);
        const info = statusInfo(run.status);
        return (
          <li key={run.id} className={panelClass}>
            <div className="flex flex-wrap items-center gap-3">
              <Chip tone={info.tone}>{run.status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}{info.label}</Chip>
              <span className="text-sm text-white/80">{formatNextRun(run.started_at, tz)}</span>
              <span className="text-xs capitalize text-white/40">{run.trigger_type} · {run.mode}{run.scope && run.scope !== "all" ? ` · ${run.scope} only` : ""}</span>
              {run.finished_at && <span className="text-xs text-white/35">finished {formatNextRun(run.finished_at, tz)}</span>}
            </div>
            {run.error && <p className="mt-2 text-sm text-red-300">{run.error}</p>}
            {mine.length > 0 && <ul className="mt-3 divide-y divide-white/[0.05]">{mine.map((src) => <SourceRow key={src.id} src={src} />)}</ul>}
          </li>
        );
      })}
    </ol>
  );
}

const RUN_BUTTONS = [
  { label: "Run full sync", scope: "all", mode: "full" },
  { label: "Run incremental sync", scope: "all", mode: "incremental" },
  { label: "Crawl only", scope: "crawl" },
  { label: "Search Console only", scope: "gsc" },
  { label: "Keywords only", scope: "keywords" },
  { label: "PageSpeed only", scope: "pagespeed" },
];

export default function ProjectSync() {
  const { projectId } = useParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("overview");
  const [runMsg, setRunMsg] = useState(null);
  const [runningLabel, setRunningLabel] = useState("");
  const [queued, setQueued] = useState(null); // { baselineRunId, at }
  const [toggling, setToggling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(
    async ({ silent = false } = {}) => {
      const id = ++reqId.current;
      if (!silent) setLoading(true);
      try {
        const res = await fetchProjectSync(projectId);
        if (id !== reqId.current) return;
        setData({ settings: res.settings || {}, runs: res.runs || [], sources: res.sources || [], crawlStats: res.crawlStats || null, latestSources: res.latestSources || [] });
        setError("");
      } catch (err) {
        if (id === reqId.current) setError(err?.status === 404 ? "Project not found." : err?.message || "Could not load sync data.");
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    },
    [projectId]
  );

  useEffect(() => {
    load();
    return () => {
      reqId.current += 1;
    };
  }, [load]);

  const settings = data?.settings;
  const runs = useMemo(() => data?.runs || [], [data]);
  const sources = useMemo(() => data?.sources || [], [data]);
  const tz = settings?.timezone || DEFAULT_TIMEZONE;
  const latest = runs[0] || null;
  const stale = isRunStale(latest);
  const running = latest?.status === "running" && !stale;
  const resuming = Boolean(settings?.resumeScope?.length);
  const watching = Boolean(queued) && !running;
  // A resume chain is informational only: the server allows manual runs mid-chain.
  const busy = running || watching;
  const busyReason = running ? "A sync is running." : "A run was just queued.";
  const latestSources = useMemo(() => data?.latestSources || [], [data]);
  const pollMs = busy ? POLL_MS : stale ? STALE_POLL_MS : pollIntervalMs({ running: false, resuming }, { resumingMs: RESUME_POLL_MS });

  // A queued run is "seen" when the latest run id changes or turns running
  // (no clock comparison); a 60 s ceiling is only a fallback.
  useEffect(() => {
    if (!queued) return undefined;
    const check = () => isQueueWatchOver({ baselineRunId: queued.baselineRunId, latest, elapsedMs: Date.now() - queued.at });
    if (check()) {
      setQueued(null);
      return undefined;
    }
    const t = setInterval(() => {
      if (check()) setQueued(null);
    }, 2000);
    return () => clearInterval(t);
  }, [queued, latest]);

  // Poll only while something is in flight and the tab is in front.
  useEffect(() => {
    if (!pollMs) return undefined;
    let timer = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      if (timer || document.hidden) return;
      timer = setInterval(() => load({ silent: true }), pollMs);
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
  }, [pollMs, load]);

  const run = async (btn) => {
    setRunMsg(null);
    setRunningLabel(btn.label);
    try {
      await runProjectSync(projectId, { scope: btn.scope, mode: btn.mode });
      setRunMsg({ ok: true, text: "Queued" });
      setQueued({ baselineRunId: latest ? latest.id : null, at: Date.now() });
      load({ silent: true });
    } catch (err) {
      setRunMsg({ ok: false, text: err?.message || "Could not start the sync." });
    } finally {
      setRunningLabel("");
    }
  };

  const toggleEnabled = async () => {
    setToggling(true);
    try {
      const res = await setProjectPaused(projectId, Boolean(settings.enabled));
      setData((cur) => ({ ...cur, settings: { ...cur.settings, ...(res.settings || {}) } }));
      setRunMsg(null);
    } catch (err) {
      setRunMsg({ ok: false, text: err?.message || "Could not change automation." });
    } finally {
      setToggling(false);
    }
  };

  const save = async (next) => {
    setSaving(true);
    setSaveError("");
    setSaved(false);
    try {
      const res = await saveProjectSync(projectId, next);
      setData((cur) => ({ ...cur, settings: { ...cur.settings, ...next, ...(res.settings || {}) } }));
      setSaved(true);
      return true;
    } catch (err) {
      setSaveError(err?.message || "Could not save settings.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const tabRefs = useRef({});
  const onTabKey = (event) => {
    const i = TABS.findIndex((t) => t.id === tab);
    let next = null;
    if (event.key === "ArrowRight") next = TABS[(i + 1) % TABS.length];
    else if (event.key === "ArrowLeft") next = TABS[(i - 1 + TABS.length) % TABS.length];
    else if (event.key === "Home") next = TABS[0];
    else if (event.key === "End") next = TABS[TABS.length - 1];
    if (next) {
      event.preventDefault();
      setTab(next.id);
      tabRefs.current[next.id]?.focus();
    }
  };

  if (loading && !data) {
    return <div className="py-16 text-center text-sm text-white/40"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading sync...</div>;
  }
  if (!data) {
    return (
      <section className="pb-10">
        <Link to="/sync" className="text-xs text-white/50 hover:text-white">Back to Auto Sync</Link>
        <div role="alert" className="mt-4 flex items-center justify-between rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          <span className="flex items-center gap-2"><AlertCircle className="h-4 w-4" />{error || "Could not load sync data."}</span>
          <button onClick={() => load()} className="text-xs font-semibold underline">Retry</button>
        </div>
      </section>
    );
  }

  const needsReauth = pickLatestSource(latestSources, "gsc")?.status === "needs_reauth";
  const status = running
    ? "running"
    : deriveRowState({ last_run_status: latest?.status, resuming, enabled: settings.enabled, paused_reason: settings.pausedReason });
  const statusChip = statusInfo(status);
  const lastSources = latest ? sources.filter((s) => s.run_id === latest.id) : [];

  return (
    <section className="pb-10">
      <Link to="/sync" className="text-xs text-white/50 hover:text-white">Back to Auto Sync</Link>
      <div className="mb-5 mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-white">Project auto sync</h1>
          <p className="mt-1 text-sm text-white/45">Project {projectId}. Times shown in {tz}.</p>
        </div>
        <button onClick={() => load({ silent: true })} className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs font-semibold text-white/60 hover:bg-white/[0.06] hover:text-white">
          <RefreshCw className="h-3.5 w-3.5" />Refresh
        </button>
      </div>

      {error && <div role="alert" className="mb-4 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</div>}
      {needsReauth && <div className="mb-4"><ReconnectBanner /></div>}
      {stale && (
        <div role="status" className="mb-4 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
          <AlertTriangle className="h-4 w-4" />
          This run looks stuck — it will be cleaned up automatically.
        </div>
      )}

      <div className={`${panelClass} mb-5`}>
        <div className="flex flex-wrap gap-2">
          {RUN_BUTTONS.map((btn) => (
            <button
              key={btn.label}
              onClick={() => run(btn)}
              disabled={busy || Boolean(runningLabel)}
              aria-describedby={busy ? "sync-run-reason" : undefined}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-semibold text-white/75 transition hover:bg-white/[0.08] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              {runningLabel === btn.label ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              {btn.label}
            </button>
          ))}
        </div>
        {busy && <p id="sync-run-reason" className="mt-3 text-xs text-sky-200/80">{busyReason} Run buttons are disabled until it finishes.</p>}
        {runMsg && (
          <p role={runMsg.ok ? "status" : "alert"} className={`mt-3 text-xs font-semibold ${runMsg.ok ? "text-emerald-300" : "text-red-300"}`}>{runMsg.text}</p>
        )}
      </div>

      <div role="tablist" aria-label="Project sync sections" onKeyDown={onTabKey} className="mb-5 flex flex-wrap gap-1 border-b border-white/10">
        {TABS.map((t) => (
          <button
            key={t.id}
            ref={(el) => { tabRefs.current[t.id] = el; }}
            role="tab"
            id={`sync-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={tab === t.id ? `sync-panel-${t.id}` : undefined}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold transition ${tab === t.id ? "border-brand-400 text-white" : "border-transparent text-white/45 hover:text-white/75"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`sync-panel-${tab}`} aria-labelledby={`sync-tab-${tab}`} tabIndex={0}>
        {tab === "overview" && (
          <div className="space-y-4">
            <div className={`${panelClass} grid grid-cols-2 gap-5 sm:grid-cols-4`}>
              <Stat label="Status"><Chip tone={statusChip.tone}>{statusChip.label}</Chip>{resuming && status !== "resuming" && !running && <span className="ml-2 text-[11px] text-sky-200/80">resuming</span>}{resuming && !running && <span className="ml-2 text-[11px] text-sky-200/80">{status === "resuming" ? "Crawl in progress (resuming)" : ""}</span>}</Stat>
              <Stat label="Last run">{latest ? formatNextRun(latest.started_at, tz) : "Never run"}</Stat>
              <Stat label="Next run">{settings.enabled && settings.nextRunAt ? formatNextRun(settings.nextRunAt, tz) : "Not scheduled"}</Stat>
              <Stat label="Frequency">{describeModuleFrequencies(settings)} · {settings.mode}</Stat>
            </div>
            {settings.consecutiveFailures > 0 && (
              <p className="text-xs text-amber-300/90">{settings.consecutiveFailures} failed run{settings.consecutiveFailures === 1 ? "" : "s"} in a row.</p>
            )}
            {settings.pausedReason && !settings.enabled && <p className="text-xs text-white/50">Paused: {settings.pausedReason}</p>}
            <div className={`${panelClass} flex flex-wrap items-center justify-between gap-3`}>
              <div>
                <div className="text-sm font-semibold text-white">Automation is {settings.enabled ? "on" : "off"}</div>
                <p className="text-xs text-white/45">{settings.enabled ? "Pausing stops scheduled runs; manual runs still work." : "Turn on to run on the schedule in Settings."}</p>
              </div>
              <button
                onClick={toggleEnabled}
                disabled={toggling}
                className="rounded-xl border border-white/10 bg-white/[0.04] px-4 py-2 text-xs font-semibold text-white/75 hover:bg-white/[0.08] disabled:opacity-40"
              >
                {toggling ? "Working..." : settings.enabled ? "Pause automation" : "Enable automation"}
              </button>
            </div>
            {!latest && <Empty>This project has never been synced. Configure it in Settings, or use a Run button above.</Empty>}
            {lastSources.length > 0 && (
              <div className={panelClass}>
                <h3 className="mb-2 text-sm font-semibold text-white">Last run results</h3>
                <ul className="divide-y divide-white/[0.05]">{lastSources.map((src) => <SourceRow key={src.id} src={src} />)}</ul>
              </div>
            )}
          </div>
        )}
        {tab === "crawl" && <CrawlTab projectId={projectId} tz={tz} stats={data.crawlStats} />}
        {tab === "gsc" && <GscTab latestSources={latestSources} tz={tz} />}
        {tab === "other" && <OtherTab latestSources={latestSources} settings={settings} tz={tz} />}
        {tab === "history" && <HistoryTab runs={runs} sources={sources} tz={tz} />}
        {tab === "settings" && (
          <SyncSettingsForm
            settings={settings}
            saving={saving}
            error={saveError}
            saved={saved}
            onSave={save}
            latestSources={latestSources}
            busy={busy || Boolean(runningLabel)}
            onRun={(row) => run({ label: row.label, scope: row.key, mode: settings.mode })}
          />
        )}
      </div>
    </section>
  );
}
