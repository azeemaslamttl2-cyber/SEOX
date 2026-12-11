// The project dashboard's monitoring summary. Reads stored results only, and stays out of the way if it cannot.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Activity } from "lucide-react";
import { duration, millis, monitoringApi, percent, RANGE_LABELS, sslText, STATUS, when } from "../../lib/websiteMonitoring.js";

export default function MonitoringCard({ projectId }) {
  const [range, setRange] = useState("7d");
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    setData(null);
    if (projectId) monitoringApi.overview(projectId, { range }).then((d) => live && setData(d)).catch(() => live && setData({ unavailable: true }));
    return () => { live = false; };
  }, [projectId, range]);

  if (!projectId || !data || data.unavailable || !data.enabled) return null;
  const s = data.summary;
  const items = data.monitors.length ? [
    ["Uptime", percent(s.uptime)],
    ["Average response", millis(s.avgPing)],
    ["Incidents", s.incidents],
    ["SSL", s.ssl ? sslText(s.ssl) : "—"],
    ["Last incident", s.lastIncident ? `${when(s.lastIncident.startedAt)}${s.lastIncident.endedAt ? ` (${duration(s.lastIncident.endedAt - s.lastIncident.startedAt)})` : " (ongoing)"}` : "None in period"],
  ] : [];

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Activity className="h-4 w-4 text-brand-600" />
        <h3 className="mr-auto text-sm font-bold text-slate-900">Website Monitoring</h3>
        {s.status && <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS[s.status].pill}`}>{STATUS[s.status].label}</span>}
        <select className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700" aria-label="Monitoring period" value={range} onChange={(e) => setRange(e.target.value)}>
          {["24h", "7d", "30d", "90d"].map((k) => <option key={k} value={k}>{RANGE_LABELS[k]}</option>)}
        </select>
        <Link to="/tech-seo/monitoring" className="text-xs font-semibold text-brand-600 hover:underline">Open monitoring</Link>
      </div>
      {items.length ? (
        <dl className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-5">
          {items.map(([label, value]) => (
            <div key={label}>
              <dt className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{label}</dt>
              <dd className="text-sm font-bold text-slate-800">{value}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="mt-2 text-xs text-slate-500">No monitoring data available. Add a monitor to track this website.</p>}
    </div>
  );
}
