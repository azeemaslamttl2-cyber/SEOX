import { Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownRight, ArrowUpRight, Info, Lightbulb, Minus, ShieldAlert, ShieldCheck, Sparkles, Loader2 } from "lucide-react";
import { Card, GradeRing, StatusChip } from "./ui.jsx";
import { SecurityChip, securityAttention } from "./GtmetrixSecurity.jsx";
import { metricByKey, metricBand } from "../../lib/gtmetrixMetrics.js";
import { RESOURCE_COLORS, STATUS_STYLE, SEVERITY_STYLE, formatBytes, formatMetric, scoreTone } from "../../lib/gtmetrixFormat.js";

const SUMMARY_KEYS = ["lcp", "tbt", "cls", "speedIndex", "fullyLoaded", "pageBytes", "pageRequests"];
const LOWER_BETTER = new Set(["lcp", "fcp", "tbt", "cls", "speedIndex", "tti", "ttfb", "onload", "fullyLoaded", "pageBytes", "pageRequests", "htmlBytes"]);

function Delta({ metricKey, now, before }) {
  if (now === null || now === undefined || before === null || before === undefined) return <span className="text-[11px] text-white/30">No previous value</span>;
  const diff = now - before;
  if (diff === 0) return <span className="inline-flex items-center gap-1 text-[11px] text-white/40"><Minus className="h-3 w-3" /> No change</span>;
  const better = LOWER_BETTER.has(metricKey) ? diff < 0 : diff > 0;
  const Icon = diff > 0 ? ArrowUpRight : ArrowDownRight;
  const metric = metricByKey[metricKey];
  const text = metric ? formatMetric(Math.abs(diff), metric.unit) : String(Math.abs(Math.round(diff * 10) / 10));
  return <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${better ? "text-emerald-400" : "text-rose-400"}`}><Icon className="h-3 w-3" /> {text} vs previous</span>;
}

function MetricCard({ metric, value, band, previous }) {
  const s = STATUS_STYLE[band];
  return (
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-4" title={metric.help}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-white/40">{metric.short}</span>
        {band ? <StatusChip status={band} /> : null}
      </div>
      <div className={`mt-2 font-display text-2xl font-black tabular-nums ${s ? s.text : "text-white"}`}>
        {value === null || value === undefined ? <span className="text-base font-semibold text-white/35">Not provided</span> : formatMetric(value, metric.unit)}
      </div>
      <div className="mt-1.5 min-h-[16px]"><Delta metricKey={metric.key} now={value} before={previous} /></div>
    </div>
  );
}

function ScoreBar({ label, score, previous }) {
  const hasScore = score !== null && score !== undefined;
  return (
    <div>
      <div className="flex items-baseline justify-between text-xs">
        <span className="font-semibold text-white/70">{label}</span>
        <span className="tabular-nums text-white/50">{hasScore ? `${Math.round(score)}%` : "Not provided"}{hasScore && previous !== null && previous !== undefined ? <span className={`ml-2 font-semibold ${score >= previous ? "text-emerald-400" : "text-rose-400"}`}>{score - previous >= 0 ? "+" : ""}{Math.round((score - previous) * 10) / 10}</span> : null}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-white/[0.08]" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={hasScore ? Math.round(score) : undefined}>
        <div className="h-full rounded-full transition-all duration-700" style={{ width: `${hasScore ? Math.max(2, Math.min(100, score)) : 0}%`, background: scoreTone(score) }} />
      </div>
    </div>
  );
}

export default function GtmetrixOverview({ latest, previous, insights, recommendations, aiSummary, onAiSummary, aiBusy, aiError, onOpenSecurity }) {
  const m = latest.metrics || {};
  const pm = previous || {};
  const bandFor = (key) => latest.summary?.metrics?.[key]?.status ?? metricBand(metricByKey[key], m[key]);
  const resourceRows = (latest.resources?.rows || []).filter((r) => (r.transferred || 0) > 0 || (r.count || 0) > 0);
  const totalTransferred = resourceRows.reduce((n, r) => n + (r.transferred || 0), 0);
  const pieData = resourceRows.map((r) => ({ name: r.label, type: r.type, value: r.transferred || 0, count: r.count }));
  const missing = latest.notes?.missingAttributes || [];

  return (
    <div className="space-y-5">
      <Card title="Performance overview" subtitle={`Tested ${latest.url}`}>
        <div className="grid gap-6 lg:grid-cols-[auto_1fr] lg:items-center">
          <div className="flex items-center gap-5">
            <div className="text-center">
              <GradeRing grade={latest.grade} score={latest.gtmetrixScore} label="GTmetrix grade" />
              <div className="mt-2 text-[11px] font-bold uppercase tracking-wider text-white/40">GTmetrix grade</div>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <ScoreBar label="Performance score" score={latest.performanceScore} previous={previous?.performanceScore} />
            <ScoreBar label="Structure score" score={latest.structureScore} previous={previous?.structureScore} />
            <p className="text-xs text-white/40 sm:col-span-2">
              The GTmetrix grade combines the Performance and Structure scores. Structure checks how well the page is built for speed; Performance is measured by Lighthouse.
            </p>
          </div>
        </div>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {SUMMARY_KEYS.map((key) => <MetricCard key={key} metric={metricByKey[key]} value={m[key]} band={bandFor(key)} previous={pm[key]} />)}
      </div>

      <Card title="Core Web Vitals" subtitle="Lab measurements from GTmetrix, interpreted with Google's published thresholds.">
        <div className="grid gap-3 md:grid-cols-3">
          {["lcp", "cls"].map((key) => <VitalRow key={key} metric={metricByKey[key]} value={m[key]} band={bandFor(key)} />)}
          <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
            <div className="flex items-center justify-between"><span className="text-xs font-bold">Interaction to Next Paint (INP)</span><StatusChip status={null} /></div>
            <p className="mt-2 flex items-start gap-1.5 text-xs text-white/45"><Info className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" /> GTmetrix does not report INP in its lab tests, so none is shown. Total Blocking Time (above) is a different metric and is not used as a substitute.</p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {["fcp", "tti", "ttfb", "onload"].map((key) => (
            <div key={key} className="rounded-xl border border-white/[0.06] px-3 py-2.5" title={metricByKey[key].help}>
              <div className="text-[11px] text-white/40">{metricByKey[key].label}</div>
              <div className="mt-0.5 flex items-center justify-between gap-2"><span className="font-semibold tabular-nums">{formatMetric(m[key], metricByKey[key].unit)}</span>{bandFor(key) ? <StatusChip status={bandFor(key)} /> : null}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card title="Page resources" subtitle={resourceRows.length ? `${formatBytes(totalTransferred)} transferred · ${m.pageRequests ?? "—"} requests${latest.resources?.source === "har" ? " · breakdown derived from the HAR file" : ""}` : undefined}>
        {resourceRows.length ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="h-64" aria-label="Page weight by resource type">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={pieData} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke="none">
                    {pieData.map((d) => <Cell key={d.type} fill={RESOURCE_COLORS[d.type] || RESOURCE_COLORS.other} />)}
                  </Pie>
                  <Tooltip formatter={(v, n) => [formatBytes(v), n]} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-white/10 text-left text-white/40"><th className="py-2 font-semibold">Type</th><th className="py-2 text-right font-semibold">Requests</th><th className="py-2 text-right font-semibold">Transferred</th><th className="py-2 text-right font-semibold">Uncompressed</th></tr></thead>
                <tbody>
                  {resourceRows.map((r) => (
                    <tr key={r.type} className="border-b border-white/[0.05]">
                      <td className="py-2"><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ background: RESOURCE_COLORS[r.type] || RESOURCE_COLORS.other }} />{r.label}</td>
                      <td className="py-2 text-right tabular-nums">{r.count ?? "—"}</td>
                      <td className="py-2 text-right tabular-nums">{formatBytes(r.transferred)}</td>
                      <td className="py-2 text-right tabular-nums">{formatBytes(r.uncompressed)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-4 h-24">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={pieData} layout="vertical" margin={{ left: 0, right: 8 }}>
                    <XAxis type="number" hide />
                    <YAxis type="category" dataKey="name" width={90} tick={{ fontSize: 10 }} axisLine={false} tickLine={false} />
                    <Tooltip formatter={(v) => formatBytes(v)} />
                    <Bar dataKey="value" radius={4}>{pieData.map((d) => <Cell key={d.type} fill={RESOURCE_COLORS[d.type] || RESOURCE_COLORS.other} />)}</Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        ) : (
          <p className="text-sm text-white/40">GTmetrix did not provide a resource breakdown for this report.</p>
        )}
      </Card>

      <SecurityCard security={latest.summary?.security} note={latest.notes?.security} onOpen={onOpenSecurity} />

      <Card
        title="What stands out"
        subtitle="Derived only from this report's measured data. No ranking or traffic gains are implied."
        action={onAiSummary && (
          <button type="button" className="ui-button" onClick={onAiSummary} disabled={aiBusy}>
            {aiBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {aiSummary ? "Regenerate AI explanation" : "Explain with AI"}
          </button>
        )}
      >
        {insights?.length ? (
          <ul className="space-y-2.5">
            {insights.map((i) => {
              const s = SEVERITY_STYLE[i.severity] || SEVERITY_STYLE.info;
              return (
                <li key={i.id} className={`rounded-xl border px-4 py-3 ${s.border} ${s.bg}`}>
                  <div className={`flex items-center gap-2 text-sm font-bold ${s.text}`}><Lightbulb className="h-4 w-4" /> {i.title}</div>
                  <p className="mt-1 text-xs text-white/65">{i.detail}</p>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-white/40">{recommendations?.length ? "No standout findings beyond the recommendations list." : "GTmetrix reported no failing audits and no poor metrics for this test."}</p>
        )}
        {aiError && <div className="app-alert app-alert-error mt-4">{aiError}</div>}
        {aiSummary?.text && (
          <div className="mt-4 rounded-xl border border-brand-500/30 bg-brand-500/[0.06] p-4">
            <div className="mb-2 flex items-center gap-2 text-xs font-bold text-brand-300"><Sparkles className="h-3.5 w-3.5" /> AI explanation <span className="font-normal text-white/35">({aiSummary.provider}{aiSummary.model ? ` · ${aiSummary.model}` : ""}) based on the findings above</span></div>
            <div className="whitespace-pre-wrap text-sm leading-relaxed text-white/80">{aiSummary.text}</div>
          </div>
        )}
      </Card>

      {missing.length > 0 && (
        <p className="text-xs text-white/35">GTmetrix did not return: {missing.join(", ")}. These are shown as "Not provided" rather than estimated.</p>
      )}
    </div>
  );
}

function SecurityCard({ security, note, onOpen }) {
  if (!security) {
    return (
      <Card title="Security">
        <p className="text-sm text-white/45">{note ? `Security checks ${note}.` : "Security observations are not available for this report."}</p>
      </Card>
    );
  }
  const attention = securityAttention(security);
  const bad = security.checks.filter((c) => c.status === "fail" || c.status === "warn");
  return (
    <Card
      title="Security"
      subtitle="Observed from the headers and requests GTmetrix recorded in this test. Not a security scan."
      action={onOpen && <button type="button" className="ui-button" onClick={onOpen}>View security details</button>}
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${attention ? "border-amber-500/30 bg-amber-500/10 text-amber-400" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"}`}>
          {attention ? <ShieldAlert className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
          {attention ? `${attention} check${attention > 1 ? "s" : ""} need attention` : "No issues observed"}
        </span>
        <span className="text-xs text-white/50 tabular-nums">{security.counts.pass} passed · {security.counts.warn} warning{security.counts.warn === 1 ? "" : "s"} · {security.counts.fail} failed</span>
      </div>
      {bad.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {bad.slice(0, 4).map((c) => (
            <li key={c.id} className="flex items-start gap-2 text-xs">
              <SecurityChip status={c.status} />
              <span className="text-white/75"><strong className="font-semibold">{c.label}.</strong> {c.detail}</span>
            </li>
          ))}
          {bad.length > 4 && <li className="text-xs text-white/40">and {bad.length - 4} more in the Security tab.</li>}
        </ul>
      )}
    </Card>
  );
}

function VitalRow({ metric, value, band }) {
  const s = STATUS_STYLE[band];
  const max = metric.poor * 1.5;
  const pct = value === null || value === undefined ? 0 : Math.min(100, (value / max) * 100);
  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4" title={metric.help}>
      <div className="flex items-center justify-between"><span className="text-xs font-bold">{metric.label} ({metric.short})</span><StatusChip status={band} /></div>
      <div className={`mt-2 font-display text-2xl font-black tabular-nums ${s ? s.text : "text-white"}`}>{formatMetric(value, metric.unit)}</div>
      <div className="relative mt-3 h-2 rounded-full" style={{ background: "linear-gradient(90deg,#10b981 0 " + (metric.good / max) * 100 + "%,#f59e0b " + (metric.good / max) * 100 + "% " + (metric.poor / max) * 100 + "%,#f43f5e " + (metric.poor / max) * 100 + "% 100%)" }} aria-hidden="true">
        {value !== null && value !== undefined && <span className="absolute -top-1 h-4 w-1 rounded bg-white shadow" style={{ left: `calc(${pct}% - 2px)` }} />}
      </div>
      <div className="mt-1.5 flex justify-between text-[10px] text-white/35"><span>Good ≤ {formatMetric(metric.good, metric.unit)}</span><span>Poor &gt; {formatMetric(metric.poor, metric.unit)}</span></div>
    </div>
  );
}

