import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Activity, Download, Loader2, Pause, Pencil, Play, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import Pager from "../../components/Pager.jsx";
import { CARD, ConnectionPanel, INPUT, MonitorForm } from "../../components/monitoring/MonitorForms.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import {
  duration, exportCsv, exportPdf, millis, monitoringApi, NO_DATA, percent, RANGE_LABELS, SSL_LABELS, sslText, STATUS, TYPE_LABELS, when,
} from "../../lib/websiteMonitoring.js";

const BUTTON = "inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-700 hover:border-brand-500 disabled:opacity-40";
const HEADING = "text-sm font-bold text-slate-900";
const SEVERITY = { critical: "bg-red-100 text-red-800", high: "bg-orange-100 text-orange-800", medium: "bg-amber-100 text-amber-800", low: "bg-sky-100 text-sky-800", informational: "bg-slate-100 text-slate-600" };
const CHECK_COLOUR = ["bg-red-500", "bg-emerald-500", "bg-amber-400", "bg-slate-400"];
const CHECK_NAME = ["Failed", "Successful", "Retrying", "Maintenance"];

const Status = ({ value }) => (
  <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS[value].pill}`}>
    <span className={`h-2 w-2 rounded-full ${STATUS[value].dot}`} />{STATUS[value].label}
  </span>
);

const Kpi = ({ label, value, note, title }) => (
  <div className={`${CARD} !p-3`} title={title}>
    <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{label}</p>
    <p className={`mt-1 font-display font-black ${value === NO_DATA ? "text-sm text-slate-400" : "text-lg text-slate-900"}`}>{value}</p>
    {note && <p className="truncate text-[11px] text-slate-500">{note}</p>}
  </div>
);

function Detail({ projectId, monitor, period, version }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    monitoringApi.detail(projectId, monitor.id, period).then((d) => { if (live) { setData(d); setError(""); } }).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [projectId, monitor.id, period, version]);

  if (error) return <div className={`${CARD} text-xs text-red-600`}>{error}</div>;
  if (!data) return <div className={`${CARD} text-xs text-slate-500`}><Loader2 className="inline h-4 w-4 animate-spin" /> Loading…</div>;
  const daily = data.series.step >= 86_400_000;
  const points = data.series.points.map((p) => ({ ...p, label: new Date(p.at).toLocaleString([], daily ? { month: "short", day: "numeric" } : { day: "numeric", hour: "2-digit", minute: "2-digit" }) }));
  const recent = [...data.checks].reverse();
  const change = monitor.current.avgPing !== null && monitor.previous.avgPing !== null ? monitor.current.avgPing - monitor.previous.avgPing : null;
  const { ssl } = monitor;

  return (
    <div className={`${CARD} space-y-4`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={HEADING}>{monitor.name}</h2>
        <Status value={monitor.status} />
        <span className="truncate text-xs text-slate-500">{monitor.target}{monitor.type === "port" ? `:${monitor.port}` : ""}</span>
      </div>
      <p className="text-xs text-slate-600">
        Average {millis(data.summary.avgPing)} · Minimum {millis(data.summary.minPing)} · Maximum {millis(data.summary.maxPing)}
        {change !== null && ` · ${change === 0 ? "No change" : `${Math.abs(change)} ms ${change > 0 ? "slower" : "faster"}`} than the period before`}
      </p>
      {data.summary.checks ? (
        <>
          <div>
            <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Response time (ms). Breaks in the line are periods with no data.</p>
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={points} margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
                  <CartesianGrid strokeOpacity={0.08} vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} minTickGap={24} />
                  <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} width={44} />
                  <Tooltip contentStyle={{ fontSize: 12 }} />
                  <Line name="Average" dataKey="avgPing" stroke="#2563eb" strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
                  <Line name="Slowest" dataKey="maxPing" stroke="#94a3b8" strokeWidth={1} dot={false} connectNulls={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
          <div>
            <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Uptime (%)</p>
            <div className="h-24">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={points} margin={{ left: 0, right: 8, top: 2, bottom: 0 }}>
                  <XAxis dataKey="label" hide />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 10 }} axisLine={false} tickLine={false} width={44} />
                  <Tooltip contentStyle={{ fontSize: 12 }} />
                  <Bar name="Uptime %" dataKey="uptime" fill="#10b981" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      ) : <p className="text-xs text-slate-500">No monitoring data available for this period.</p>}
      {recent.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Last {recent.length} checks</p>
          <div className="flex h-6 gap-px">
            {recent.map((c) => <span key={c.at} className={`min-w-1 flex-1 rounded-sm ${CHECK_COLOUR[c.status]}`} title={`${when(c.at)} · ${CHECK_NAME[c.status]}${c.ping !== null ? ` · ${c.ping} ms` : ""}${c.message ? ` · ${c.message}` : ""}`} />)}
          </div>
        </div>
      )}
      <div className="grid gap-3 text-xs text-slate-600 sm:grid-cols-2">
        <div>
          <p>Last successful check: <strong>{when(monitor.lastOkAt)}</strong></p>
          <p>Last failed check: <strong>{when(monitor.lastFailAt)}</strong></p>
          <p>Latest response: <strong>{millis(monitor.lastPing)}</strong></p>
          <p className="truncate" title={monitor.lastMessage}>Latest result: {monitor.lastMessage || "—"}</p>
        </div>
        {ssl && (
          <div>
            <p>SSL certificate: <strong className={ssl.status === "valid" ? "text-emerald-700" : ssl.status === "unavailable" ? "text-slate-500" : "text-red-700"}>{SSL_LABELS[ssl.status]}</strong></p>
            {ssl.expiresAt && <p>Expires {new Date(ssl.expiresAt).toLocaleDateString()} ({ssl.daysLeft} days)</p>}
            {ssl.issuer && <p>Issued by {ssl.issuer}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

function Incidents({ projectId, monitors, period, version }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [monitorId, setMonitorId] = useState("");
  const [state, setState] = useState("");
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(0);
  const [error, setError] = useState("");
  const [mailing, setMailing] = useState(0);
  const [note, setNote] = useState("");
  const [reload, setReload] = useState(0);
  const mail = async (id) => {
    setMailing(id); setNote(""); setError("");
    try { const r = await monitoringApi.emailIncident(projectId, id); setNote(`E-mail sent to ${r.sent.join(", ")}.`); setReload((n) => n + 1); } catch (e) { setError(e.message); }
    setMailing(0);
  };
  useEffect(() => { setPage(1); }, [period, monitorId, state]);
  useEffect(() => {
    monitoringApi.incidents(projectId, { ...period, monitorId, state, page, pageSize }).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [projectId, period, monitorId, state, page, pageSize, version, reload]);

  return (
    <div className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={`${HEADING} mr-auto`}>Incident history</h2>
        <select className={INPUT} aria-label="Incident monitor" value={monitorId} onChange={(e) => setMonitorId(e.target.value)}>
          <option value="">All monitors</option>
          {monitors.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <select className={INPUT} aria-label="Incident status" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">Open and resolved</option>
          <option value="open">Open</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      {note && <p role="status" className="text-xs text-emerald-700">{note}</p>}
      {data && !data.total && <p className="text-xs text-slate-500">No incidents in this period.</p>}
      {data?.rows.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {data.rows.map((i) => (
            <li key={i.id} className="px-3 py-2 text-xs">
              <button type="button" aria-expanded={open === i.id} onClick={() => setOpen(open === i.id ? 0 : i.id)} className="flex w-full flex-wrap items-center gap-3 rounded-none border-0 bg-white p-0 text-left shadow-none">
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${i.endedAt ? STATUS.operational.pill : i.stopped ? STATUS.paused.pill : STATUS.down.pill}`}>{i.endedAt ? "Recovered" : i.stopped ? "Monitoring stopped" : "Open"}</span>
                <span className="font-semibold text-slate-800">{i.monitor}</span>
                <span className="text-slate-500">{when(i.startedAt)}</span>
                <span className="ml-auto text-slate-600">{i.endedAt ? duration(i.endedAt - i.startedAt) : i.stopped ? "—" : "Ongoing"}</span>
              </button>
              {open === i.id && (
                <div className="mt-2 grid gap-1 rounded-lg bg-slate-50 p-3 text-slate-600">
                  <p>Started: {when(i.startedAt)}</p>
                  <p>Ended: {i.endedAt ? when(i.endedAt) : i.stopped ? "The monitor was removed before it recovered" : "Not recovered yet"}</p>
                  <p>Time to recover: {i.endedAt ? duration(i.endedAt - i.startedAt) : "—"}</p>
                  <p>Reason: {i.reason || "Not reported"}</p>
                  {!i.stopped && (
                    <p className="flex flex-wrap items-center gap-2">
                      <span>Monitor person: {i.emailedAt ? `e-mailed ${when(i.emailedAt)} (${i.emailedTo})` : "not e-mailed"}</span>
                      <button type="button" className="ui-button ui-button-secondary" disabled={mailing === i.id} onClick={() => mail(i.id)}>{mailing === i.id && <Loader2 className="h-3 w-3 animate-spin" />} {i.emailedAt ? "Send again" : "E-mail monitor person"}</button>
                    </p>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {data?.total > 0 && <Pager page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />}
    </div>
  );
}

function Insights({ projectId, period, version }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { monitoringApi.insights(projectId, period).then(setData).catch((e) => setError(e.message)); }, [projectId, period, version]);
  const review = async () => {
    setBusy(true);
    setError("");
    try { setData(await monitoringApi.review(projectId, period)); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const problems = data?.findings.some((f) => f.severity !== "informational");

  return (
    <div className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={`${HEADING} mr-auto`}>Findings and recommendations</h2>
        {data?.ai && <span className="text-[11px] text-slate-500">AI review {when(data.ai.generatedAt)}{data.ai.outdated ? " · there are newer findings" : ""}</span>}
        <button type="button" className="ui-button ui-button-secondary" disabled={busy || !problems} onClick={review} title={problems ? "" : "There is nothing to explain"}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {data?.ai ? "Refresh AI review" : "Explain with AI"}
        </button>
      </div>
      <p className="text-[11px] text-slate-500">Each finding and its evidence is measured from your checks. Text marked “AI suggestion” is an interpretation.</p>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      {data && !data.findings.length && <p className="text-xs text-slate-500">No monitoring data available yet.</p>}
      <ul className="space-y-2">
        {data?.findings.map((f) => (
          <li key={f.key} className="rounded-xl border border-slate-200 p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${SEVERITY[f.severity]}`}>{f.severity}</span>
              <span className="font-semibold text-slate-900">{f.finding}</span>
              <span className="ml-auto text-[11px] text-slate-400">{f.monitor} · {when(f.detectedAt)}</span>
            </div>
            <p className="mt-1 text-slate-600"><span className="font-semibold">Evidence:</span> {f.evidence}</p>
            {f.severity !== "informational" && (
              <>
                <p className="text-slate-600"><span className="font-semibold">Possible impact:</span> {f.impact}</p>
                <p className="text-slate-600"><span className="font-semibold">Recommended action:</span> {f.action}</p>
              </>
            )}
            {f.aiAction && <p className="mt-1 rounded-lg bg-sky-50 p-2 text-slate-700"><span className="font-semibold">AI suggestion:</span> {f.aiImpact} {f.aiAction}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function WebsiteMonitoring() {
  const { project, projectUrl } = useSelectedProjectDomain();
  const projectId = String(project?.id || "");
  const [options, setOptions] = useState(null);
  const [data, setData] = useState(null);
  const [range, setRange] = useState("24h");
  const [dates, setDates] = useState({ from: "", to: "" });
  const [period, setPeriod] = useState({ range: "24h" });
  const [selected, setSelected] = useState(0);
  const [form, setForm] = useState(null);
  const [showConnection, setShowConnection] = useState(false);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (range !== "custom") setPeriod({ range });
    else if (dates.from && dates.to) setPeriod({ range, ...dates });
  }, [range, dates]);

  const loadOptions = useCallback(() => { monitoringApi.status().then(setOptions).catch((e) => setError(e.message)); }, []);
  useEffect(() => { loadOptions(); }, [loadOptions]);
  const load = useCallback(() => {
    if (!projectId) return;
    monitoringApi.overview(projectId, period).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [projectId, period]);
  useEffect(() => { setData(null); setSelected(0); setForm(null); }, [projectId]);
  useEffect(() => { load(); }, [load, version]);
  // Stored results are re-read once a minute; this never calls Uptime Kuma.
  useEffect(() => {
    const timer = setInterval(() => setVersion((v) => v + 1), 60_000);
    return () => clearInterval(timer);
  }, []);

  const changed = () => setVersion((v) => v + 1);
  const act = async (name, action) => {
    setBusy(name);
    setError("");
    try { await action(); changed(); } catch (e) { setError(e.message); }
    setBusy("");
  };
  const download = (format) => act(format, async () => {
    const report = await monitoringApi.report(projectId, period);
    await (format === "pdf" ? exportPdf : exportCsv)(report, project?.name || project?.domain);
  });

  const monitors = data?.monitors || [];
  const chosen = monitors.find((m) => m.id === selected) || monitors[0];
  const s = data?.summary;
  const ready = options?.configured && options?.enabled;

  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-500/10"><Activity className="h-6 w-6 text-brand-600" /></span>
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-xl font-black text-slate-900">Website Monitoring</h1>
          <p className="text-xs text-slate-500">Uptime, response time, incidents and SSL certificates, checked by Uptime Kuma on our own server.</p>
        </div>
        {data?.lastSyncAt && <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[11px] text-slate-500">Last synchronisation: {when(data.lastSyncAt)}</span>}
        {options?.admin && <button type="button" className="ui-button ui-button-secondary" aria-expanded={showConnection} onClick={() => setShowConnection(!showConnection)}>Connection</button>}
      </div>

      {showConnection && <ConnectionPanel onSaved={() => { loadOptions(); changed(); }} />}
      {options && !ready && <div className={`${CARD} text-xs text-amber-800`}>Monitoring is {options.configured ? "switched off" : "not connected yet"}. {options.admin ? "Open Connection to set it up." : "Ask an administrator to set it up."}</div>}
      {ready && options.status === "disconnected" && <div className={`${CARD} text-xs text-amber-800`}>The monitoring service cannot be reached right now. What you see below is the last data received.</div>}
      {error && <div role="alert" className={`${CARD} text-xs text-red-600`}>{error}</div>}

      {!projectId ? <div className={`${CARD} text-xs text-slate-500`}>Select a website in the top bar.</div> : (
        <>
          <div className={`${CARD} flex flex-wrap items-center gap-2 !py-3`}>
            <select className={INPUT} aria-label="Period" value={range} onChange={(e) => setRange(e.target.value)}>
              {Object.entries(RANGE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            {range === "custom" && ["from", "to"].map((k) => <input key={k} className={INPUT} type="date" aria-label={k === "from" ? "From date" : "To date"} value={dates[k]} onChange={(e) => setDates((d) => ({ ...d, [k]: e.target.value }))} />)}
            <span className="flex-1" />
            <button type="button" className="ui-button ui-button-secondary" disabled={!ready || !monitors.length || busy === "refresh"} onClick={() => act("refresh", () => monitoringApi.refresh(projectId))}>
              <RefreshCw className={`h-4 w-4 ${busy === "refresh" ? "animate-spin" : ""}`} /> Refresh
            </button>
            <button type="button" className="ui-button ui-button-secondary" disabled={!monitors.length || busy === "csv"} onClick={() => download("csv")}><Download className="h-4 w-4" /> CSV</button>
            <button type="button" className="ui-button ui-button-secondary" disabled={!monitors.length || busy === "pdf"} onClick={() => download("pdf")}><Download className="h-4 w-4" /> PDF</button>
            <Link className="ui-button ui-button-primary" to={`/sync/${encodeURIComponent(projectId)}?tab=settings`}><Plus className="h-4 w-4" /> Add monitor</Link>
          </div>

          {form && <MonitorForm key={form.monitor?.id || "new"} projectId={projectId} projectUrl={projectUrl} monitor={form.monitor} options={options} onCancel={() => setForm(null)} onDone={() => { setForm(null); changed(); }} />}

          {!data ? !error && <div className={`${CARD} text-xs text-slate-500`}><Loader2 className="inline h-4 w-4 animate-spin" /> Loading…</div>
            : !monitors.length ? <div className={`${CARD} text-center text-xs text-slate-500`}>No monitors for this website yet. Add one to start collecting data.</div>
              : (
                <>
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                    <Kpi label="Current status" value={STATUS[s.status].label} note={`${monitors.length} monitor${monitors.length === 1 ? "" : "s"}; worst shown`} />
                    <Kpi label="Uptime 24 hours" value={percent(s.uptime24h)} title="Share of checks that succeeded. A retry counts as down, as in Uptime Kuma." />
                    <Kpi label="Uptime 7 days" value={percent(s.uptime7d)} />
                    <Kpi label="Uptime 30 days" value={percent(s.uptime30d)} />
                    <Kpi label="Average response" value={millis(s.avgPing)} note={RANGE_LABELS[data.range]} />
                    <Kpi label="Total downtime" value={s.checks ? duration(s.downtimeMs) : NO_DATA} note="Added across monitors" />
                    <Kpi label="Incidents" value={s.checks || s.incidents ? s.incidents : NO_DATA} note={RANGE_LABELS[data.range]} />
                    <Kpi label="SSL certificate" value={s.ssl ? sslText(s.ssl) : "—"} note={s.ssl ? `${s.ssl.monitor}: ${SSL_LABELS[s.ssl.status]}` : "No HTTPS monitor"} />
                    <Kpi label="Last successful check" value={s.lastOkAt ? new Date(s.lastOkAt).toLocaleTimeString() : NO_DATA} note={s.lastOkAt ? new Date(s.lastOkAt).toLocaleDateString() : ""} />
                    <Kpi label="Last failed check" value={s.lastFailAt ? new Date(s.lastFailAt).toLocaleTimeString() : "None seen"} note={s.lastFailAt ? new Date(s.lastFailAt).toLocaleDateString() : ""} />
                  </div>

                  <div className={`${CARD} overflow-x-auto`}>
                    <table className="w-full min-w-[820px] text-left text-xs">
                      <thead className="text-[11px] uppercase tracking-wide text-slate-400">
                        <tr>{["Monitor", "Status", "Uptime", "Response", "Avg", "Incidents", "Last check", ""].map((h) => <th key={h} className="pb-2 pr-3 font-bold">{h}</th>)}</tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {monitors.map((m) => (
                          <tr key={m.id} className={chosen?.id === m.id ? "bg-slate-50" : ""}>
                            <td className="max-w-72 py-2 pr-3">
                              <button type="button" onClick={() => setSelected(m.id)} aria-pressed={chosen?.id === m.id} className="block max-w-full rounded-none border-0 bg-white p-0 text-left shadow-none">
                                <span className="block truncate font-semibold text-slate-900 hover:text-brand-600">{m.name}</span>
                                <span className="block truncate text-[11px] text-slate-500">{TYPE_LABELS[m.type]} · {m.target}</span>
                              </button>
                            </td>
                            <td className="pr-3"><Status value={m.status} /></td>
                            <td className="pr-3">{percent(m.current.uptime)}</td>
                            <td className="pr-3">{millis(m.lastPing)}</td>
                            <td className="pr-3">{millis(m.current.avgPing)}</td>
                            <td className="pr-3">{m.incidents.length}</td>
                            <td className="pr-3 text-slate-500">{when(m.lastCheckAt)}</td>
                            <td className="whitespace-nowrap text-right">
                              <button type="button" className={BUTTON} title={m.enabled ? "Pause" : "Resume"} aria-label={`${m.enabled ? "Pause" : "Resume"} ${m.name}`} disabled={!ready || busy === `t${m.id}`} onClick={() => act(`t${m.id}`, () => monitoringApi.toggle(projectId, m.id, !m.enabled))}>{m.enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}</button>{" "}
                              <button type="button" className={BUTTON} title="Edit" aria-label={`Edit ${m.name}`} disabled={!ready} onClick={() => setForm({ monitor: m })}><Pencil className="h-3 w-3" /></button>{" "}
                              <button type="button" className={BUTTON} title="Remove" aria-label={`Remove ${m.name}`} disabled={!ready} onClick={() => { if (window.confirm(`Stop monitoring ${m.name}? Its past results are kept.`)) act(`d${m.id}`, () => monitoringApi.remove(projectId, m.id)); }}><Trash2 className="h-3 w-3" /></button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {chosen && <Detail key={chosen.id} projectId={projectId} monitor={chosen} period={period} version={version} />}
                  <Insights key={`i${projectId}`} projectId={projectId} period={period} version={version} />
                  <Incidents key={`n${projectId}`} projectId={projectId} monitors={monitors} period={period} version={version} />
                </>
              )}
        </>
      )}
    </div>
  );
}
