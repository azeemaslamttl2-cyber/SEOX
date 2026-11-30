import { useEffect, useMemo, useState } from "react";
import { Activity, BarChart3, ChevronDown, ChevronUp, FileText, Gauge, History, ListChecks, Loader2, Play, RefreshCw, Settings2, ShieldCheck, Waves } from "lucide-react";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { useGtmetrix } from "../../hooks/useGtmetrix.js";
import { gtmetrixApi } from "../../lib/gtmetrixApi.js";
import { formatDate } from "../../lib/gtmetrixFormat.js";
import { Card, Empty, Spinner, Tabs } from "../../components/gtmetrix/ui.jsx";
import GtmetrixSettingsCard from "../../components/gtmetrix/GtmetrixSettingsCard.jsx";
import GtmetrixOverview from "../../components/gtmetrix/GtmetrixOverview.jsx";
import GtmetrixRecommendations from "../../components/gtmetrix/GtmetrixRecommendations.jsx";
import GtmetrixSecurity, { securityAttention } from "../../components/gtmetrix/GtmetrixSecurity.jsx";
import GtmetrixWaterfall from "../../components/gtmetrix/GtmetrixWaterfall.jsx";
import GtmetrixHistory from "../../components/gtmetrix/GtmetrixHistory.jsx";
import GtmetrixReportDetails from "../../components/gtmetrix/GtmetrixReportDetails.jsx";
import GtmetrixTestProgress from "../../components/gtmetrix/GtmetrixTestProgress.jsx";
import ModuleRunSchedule from "../../components/techseo/ModuleRunSchedule.jsx";

const STATE_LABEL = { pending: "Submitting", queued: "Queued at GTmetrix", started: "Analysing your page", saving: "Saving the report", completed: "Completed", error: "Failed", failed: "Failed" };

export default function GtmetrixAudit() {
  const { project, projectUrl, hasProject, displayUrl } = useSelectedProjectDomain();
  const projectId = project?.id || "";
  const g = useGtmetrix(projectId);
  const { settings, dashboard, loading, error, running, starting } = g;

  const [tab, setTab] = useState("overview");
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState("");
  const [choice, setChoice] = useState({ location: "", browser: "" });
  const [ai, setAi] = useState({ busy: false, error: "", summary: null, reportId: null });

  const connected = Boolean(settings?.connected);
  const history = dashboard?.history || [];
  const latest = dashboard?.latest || null;
  const viewingId = selectedId || latest?.id || null;
  const viewingLatest = !selectedId || selectedId === latest?.id;

  // Reset per-project view state.
  useEffect(() => { setSelectedId(null); setDetail(null); setTab("overview"); setAi({ busy: false, error: "", summary: null, reportId: null }); }, [projectId]);
  // A new report arrived (test finished): go back to viewing the latest one.
  useEffect(() => { if (latest?.id) { setSelectedId(null); setDetail(null); } }, [latest?.id]);

  // Older reports and the "Report details" tab need the full saved report (raw sizes, its own recommendations).
  const needDetail = Boolean(viewingId) && (!viewingLatest || tab === "details");
  useEffect(() => {
    if (!needDetail) return undefined;
    let live = true;
    setDetailBusy(true);
    gtmetrixApi.report(viewingId, { page: 1 })
      .then((res) => { if (live) setDetail({ id: viewingId, ...res }); })
      .catch(() => { if (live) setDetail(null); })
      .finally(() => { if (live) setDetailBusy(false); });
    return () => { live = false; };
  }, [needDetail, viewingId]);

  const detailReady = detail && detail.id === viewingId;
  const report = viewingLatest ? latest : detailReady ? detail.report : null;
  const recommendations = viewingLatest ? dashboard?.recommendations || [] : detailReady ? detail.recommendations : [];
  const index = history.findIndex((h) => h.id === viewingId);
  const previous = index >= 0 ? history[index + 1] || null : null;
  const insights = viewingLatest ? dashboard?.insights || [] : [];

  async function openOptions() {
    const next = !showOptions;
    setShowOptions(next);
    if (next && !options && connected) {
      try { setOptions(await gtmetrixApi.options()); setOptionsError(""); } catch (e) { setOptionsError(e.message); }
    }
  }

  async function explain() {
    if (!viewingId) return;
    setAi({ busy: true, error: "", summary: null, reportId: viewingId });
    try {
      const { summary } = await gtmetrixApi.aiSummary(viewingId);
      setAi({ busy: false, error: "", summary, reportId: viewingId });
    } catch (e) {
      setAi({ busy: false, error: e.message, summary: null, reportId: viewingId });
    }
  }
  const aiSummary = ai.reportId === viewingId && ai.summary ? ai.summary : report?.notes?.aiSummary || null;

  const run = () => g.runTest({ location: choice.location || undefined, browser: choice.browser || undefined });
  const busyTest = starting || Boolean(running);
  const securityIssues = securityAttention(report?.summary?.security);
  const tabs = useMemo(() => [
    { id: "overview", label: "Overview", icon: <Gauge className="h-4 w-4" /> },
    { id: "recommendations", label: "Recommendations", icon: <ListChecks className="h-4 w-4" />, badge: recommendations.length || null },
    { id: "security", label: "Security", icon: <ShieldCheck className="h-4 w-4" />, badge: securityIssues || null },
    { id: "waterfall", label: "Waterfall", icon: <Waves className="h-4 w-4" /> },
    { id: "history", label: "History", icon: <History className="h-4 w-4" />, badge: history.length || null },
    { id: "details", label: "Report details", icon: <FileText className="h-4 w-4" /> },
    { id: "settings", label: "API settings", icon: <Settings2 className="h-4 w-4" /> },
  ], [recommendations.length, history.length, securityIssues]);

  if (!hasProject) {
    return <Card title="GTmetrix"><Empty icon={Activity} title="Select a website">Choose a website in the navigation to run and view GTmetrix performance tests.</Empty></Card>;
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <section className="rounded-3xl border border-white/[0.08] bg-white/[0.02] p-5 sm:p-6">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl bg-brand-500/15 text-brand-400"><Gauge className="h-6 w-6" /></span>
            <div className="min-w-0">
              <h1 className="font-display text-xl font-bold tracking-tight">GTmetrix <span className="font-normal text-white/50">performance</span></h1>
              <p className="mt-0.5 break-all text-sm text-white/55" title="Change the website from the selector in the navigation">{displayUrl}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/45">
                {running && <span className="inline-flex items-center gap-1.5 font-semibold text-sky-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {STATE_LABEL[running.state] || running.state}</span>}
                {!running && dashboard?.tests?.[0] && ["error", "failed"].includes(dashboard.tests[0].state) && <span className="font-semibold text-rose-400">Last test failed</span>}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="ui-button" onClick={g.reload} disabled={loading || busyTest} title="Reload the saved report (uses no GTmetrix credits)">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh report
            </button>
            <button type="button" className="ui-button" onClick={openOptions} disabled={!connected} aria-expanded={showOptions}>
              Test options {showOptions ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
            <button type="button" className="ui-button ui-button-primary" onClick={run} disabled={!connected || busyTest} title={connected ? "Starts a new GTmetrix test and uses API credits" : "Connect your GTmetrix API key first"}>
              {busyTest ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} {busyTest ? "Test running…" : "Run new test"}
            </button>
          </div>
        </div>

        {showOptions && (
          <div className="mt-4 grid gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4 sm:grid-cols-2">
            {optionsError && <div className="app-alert app-alert-error sm:col-span-2">{optionsError}</div>}
            <label className="text-xs font-semibold text-white/60">Test location
              <select value={choice.location} onChange={(e) => setChoice((c) => ({ ...c, location: e.target.value }))} className="mt-1 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-sm font-normal">
                <option value="">GTmetrix default</option>
                {(options?.locations || []).map((l) => <option key={l.id} value={l.id}>{l.name}{l.region ? ` (${l.region})` : ""}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold text-white/60">Browser
              <select value={choice.browser} onChange={(e) => setChoice((c) => ({ ...c, browser: e.target.value }))} className="mt-1 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-sm font-normal">
                <option value="">GTmetrix default</option>
                {(options?.browsers || []).filter((b) => b.lighthouse).map((b) => <option key={b.id} value={b.id}>{b.name}{b.device ? ` · ${b.device}` : ""}</option>)}
              </select>
            </label>
            <p className="text-xs text-white/40 sm:col-span-2">Each new test uses GTmetrix API credits from your account. Opening this page never starts a test.</p>
          </div>
        )}

        {running && <GtmetrixTestProgress test={running} fallbackUrl={projectUrl} />}
        {error && <div className="app-alert app-alert-error mt-4" role="alert">{error}</div>}
        {g.fromCache && !error && <p className="mt-3 text-[11px] text-white/35">Showing the copy saved in this browser while the latest report loads from the database…</p>}
      </section>

      <ModuleRunSchedule projectId={projectId} module="gtmetrix" label="GTmetrix" result={{ syncedAt: latest?.createdAt }}
        lastRunAt={latest?.reportCreated || latest?.createdAt || ""} hasRun={Boolean(latest)} onNewer={g.reload} />

      {!connected && tab !== "settings" && settings && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-5 py-3.5 text-sm">
          <span className="text-amber-200">{settings.status === "invalid" ? "GTmetrix rejected the saved API key." : "Connect your GTmetrix API key to run new tests."} {history.length ? "Your saved reports are still available below." : ""}</span>
          <button type="button" className="ui-button ui-button-primary" onClick={() => setTab("settings")}>Set up GTmetrix</button>
        </div>
      )}

      <Tabs tabs={tabs} value={tab} onChange={setTab} />

      {loading && !dashboard ? (
        <div className="flex justify-center py-16"><Spinner label="Loading GTmetrix reports…" /></div>
      ) : (
        <>
          {tab === "settings" && (
            <GtmetrixSettingsCard settings={settings} onSave={async (key) => { await g.saveKey(key); await g.reload(); }} onTest={g.testKey} onDisconnect={g.disconnect} onClearCache={g.clearCache} />
          )}

          {tab !== "settings" && !viewingId && (
            <Card>
              <Empty icon={Gauge} title="No GTmetrix report yet">
                {connected ? "Run your first test to see grades, Core Web Vitals, resource weight and recommendations for this website." : "Connect your GTmetrix API key in API settings, then run your first test."}
              </Empty>
              {connected && <div className="flex justify-center pb-2"><button type="button" className="ui-button ui-button-primary" onClick={run} disabled={busyTest}><Play className="h-4 w-4" /> Run first test</button></div>}
            </Card>
          )}

          {tab !== "settings" && viewingId && !viewingLatest && !report && (
            <div className="flex justify-center py-12">{detailBusy ? <Spinner label="Loading report…" /> : <Empty icon={BarChart3} title="That report could not be loaded" />}</div>
          )}

          {tab !== "settings" && report && (
            <>
              {!viewingLatest && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-500/30 bg-brand-500/10 px-4 py-2.5 text-xs">
                  <span>Viewing the report from <strong>{formatDate(report.reportCreated || report.createdAt)}</strong>.</span>
                  <button type="button" className="font-semibold text-brand-300 underline-offset-2 hover:underline" onClick={() => setSelectedId(null)}>Back to the latest report</button>
                </div>
              )}
              {tab === "overview" && <GtmetrixOverview latest={report} previous={previous} insights={insights} recommendations={recommendations} aiSummary={aiSummary} onAiSummary={explain} aiBusy={ai.busy} aiError={ai.reportId === viewingId ? ai.error : ""} onOpenSecurity={() => setTab("security")} />}
              {tab === "security" && <GtmetrixSecurity report={report} />}
              {tab === "recommendations" && <GtmetrixRecommendations recommendations={recommendations} report={report} />}
              {tab === "waterfall" && <GtmetrixWaterfall reportId={report.id} />}
              {tab === "history" && <GtmetrixHistory history={history} selectedId={viewingId} onSelect={(id) => { setSelectedId(id); setTab("overview"); }} />}
              {tab === "details" && (detailReady ? <GtmetrixReportDetails report={report} history={history} test={dashboard?.tests?.find((t) => t.reportId === report.gtReportId)} rawKinds={detail.rawKinds} /> : <div className="flex justify-center py-10"><Spinner label="Loading report details…" /></div>)}
            </>
          )}
        </>
      )}
    </div>
  );
}
