import { Fragment, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Info, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import { Card, Empty } from "./ui.jsx";
import { shortUrl } from "../../lib/gtmetrixFormat.js";

export const SECURITY_STATUS = {
  pass: { label: "Pass", text: "text-emerald-400", bg: "bg-emerald-500/10", border: "border-emerald-500/30", Icon: CheckCircle2 },
  warn: { label: "Warning", text: "text-amber-400", bg: "bg-amber-500/10", border: "border-amber-500/30", Icon: AlertTriangle },
  fail: { label: "Failed", text: "text-rose-400", bg: "bg-rose-500/10", border: "border-rose-500/30", Icon: XCircle },
  info: { label: "Info", text: "text-slate-400", bg: "bg-slate-500/10", border: "border-slate-500/30", Icon: Info },
};

export function SecurityChip({ status }) {
  const s = SECURITY_STATUS[status] || SECURITY_STATUS.info;
  return <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${s.text} ${s.bg} ${s.border}`}><s.Icon className="h-3 w-3" />{s.label}</span>;
}

/** Number of checks that need action (warnings + failures). Used for the tab badge and the overview card. */
export function securityAttention(security) {
  return security?.counts ? (security.counts.fail || 0) + (security.counts.warn || 0) : 0;
}

function Evidence({ check }) {
  const e = check.evidence;
  if (!e) return null;
  return (
    <div className="mt-2 space-y-1.5 text-xs">
      {e.header && <div><span className="text-white/40">Header value: </span><code className="break-all rounded bg-white/5 px-1.5 py-0.5">{e.header}</code></div>}
      {e.server && <div><span className="text-white/40">Server: </span><code className="rounded bg-white/5 px-1.5 py-0.5">{e.server}</code></div>}
      {e.poweredBy && <div><span className="text-white/40">X-Powered-By: </span><code className="rounded bg-white/5 px-1.5 py-0.5">{e.poweredBy}</code></div>}
      {e.url && <div><span className="text-white/40">URL: </span><span className="break-all">{e.url}</span></div>}
      {Array.isArray(e.urls) && e.urls.length > 0 && (
        <div>
          <div className="mb-1 text-white/40">Insecure requests{e.total > e.urls.length ? ` (showing ${e.urls.length} of ${e.total})` : ""}:</div>
          <ul className="space-y-1">{e.urls.map((u) => <li key={u} className="break-all rounded bg-white/[0.03] px-2 py-1" title={u}>{shortUrl(u, 110)}</li>)}</ul>
        </div>
      )}
      {Array.isArray(e.cookies) && e.cookies.length > 0 && (
        <div><span className="text-white/40">Cookies without Secure ({e.total} set in total): </span>{e.cookies.map((c) => <code key={c} className="mr-1 rounded bg-white/5 px-1.5 py-0.5">{c}</code>)}</div>
      )}
      {Array.isArray(e.hosts) && e.hosts.length > 0 && (
        <div><span className="text-white/40">Hosts: </span>{e.hosts.map((h) => <code key={h} className="mr-1 inline-block rounded bg-white/5 px-1.5 py-0.5">{h}</code>)}</div>
      )}
    </div>
  );
}

export default function GtmetrixSecurity({ report }) {
  const security = report?.summary?.security;
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState("all");

  if (!security) {
    const reason = report?.notes?.security;
    return (
      <Card title="Security observations">
        <Empty icon={ShieldAlert} title="No security data for this report">
          {reason ? `Security checks ${reason}.` : "Security observations were not computed for this report."} They are built from the HAR file of the test, so they appear on reports where GTmetrix provided one.
        </Empty>
      </Card>
    );
  }

  const { counts, checks } = security;
  const attention = securityAttention(security);
  const shown = filter === "all" ? checks : checks.filter((c) => c.status === filter);
  const order = { fail: 0, warn: 1, info: 2, pass: 3 };
  const rows = [...shown].sort((a, b) => order[a.status] - order[b.status]);

  return (
    <div className="space-y-5">
      <Card
        title="Security observations"
        subtitle={`${security.requests} request${security.requests === 1 ? "" : "s"} recorded for ${shortUrl(security.pageUrl, 80)}`}
        action={(
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${attention ? "border-amber-500/30 bg-amber-500/10 text-amber-400" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"}`}>
            {attention ? <ShieldAlert className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
            {attention ? `${attention} need${attention === 1 ? "s" : ""} attention` : "No issues observed"}
          </span>
        )}
      >
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-sky-500/25 bg-sky-500/[0.07] px-4 py-3 text-xs text-white/70">
          <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-sky-400" />
          <span>{security.note} GTmetrix itself does not run security audits, so this tab is derived from the recorded network traffic only.</span>
        </div>

        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter checks by result">
          {[["all", "All", checks.length], ["fail", "Failed", counts.fail], ["warn", "Warnings", counts.warn], ["pass", "Passed", counts.pass], ["info", "Info", counts.info]].map(([id, label, n]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${filter === id ? "bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30" : "text-white/45 hover:bg-white/[0.05]"}`}>
              {label} <span className="tabular-nums opacity-70">{n}</span>
            </button>
          ))}
        </div>

        {rows.length === 0 ? <p className="py-6 text-center text-sm text-white/40">No checks with this result.</p> : (
          <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08]">
            {rows.map((c) => {
              const isOpen = open === c.id;
              const expandable = Boolean(c.fix || c.evidence);
              return (
                <Fragment key={c.id}>
                  <li className="px-4 py-3">
                    <div className="flex items-start gap-3">
                      <div className="pt-0.5"><SecurityChip status={c.status} /></div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold">{c.label}</div>
                        <p className="mt-0.5 text-xs text-white/60">{c.detail}</p>
                        {isOpen && (
                          <div className="mt-2">
                            {c.fix && <p className="rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-white/75"><strong className="text-white/90">How to fix: </strong>{c.fix}</p>}
                            <Evidence check={c} />
                          </div>
                        )}
                      </div>
                      {expandable && (
                        <button type="button" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} details for ${c.label}`} onClick={() => setOpen(isOpen ? null : c.id)} className="rounded p-1 text-white/40 hover:bg-white/5">
                          {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                      )}
                    </div>
                  </li>
                </Fragment>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title="Security headers on the main document" subtitle="Exactly what the server sent with the page. “Not set” means the header was absent in this test.">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-xs">
            <thead><tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wider text-white/40"><th className="py-2 font-semibold">Header</th><th className="py-2 font-semibold">Value</th></tr></thead>
            <tbody>
              {security.headers.map((h) => (
                <tr key={h.name} className="border-b border-white/[0.05] align-top">
                  <td className="py-2 pr-4 font-mono">{h.name}</td>
                  <td className="py-2 break-all">{h.value === null ? <span className="text-white/35">Not set</span> : h.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Cookies set during the load" subtitle={security.cookies.length ? undefined : "No cookies were set during this page load."}>
          {security.cookies.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wider text-white/40"><th className="py-2 font-semibold">Name</th><th className="py-2 font-semibold">Secure</th><th className="py-2 font-semibold">HttpOnly</th><th className="py-2 font-semibold">SameSite</th></tr></thead>
                <tbody>
                  {security.cookies.map((c, i) => (
                    <tr key={`${c.name}-${i}`} className="border-b border-white/[0.05]">
                      <td className="py-2 pr-3 font-mono">{c.name}</td>
                      <td className={`py-2 font-semibold ${c.secure ? "text-emerald-400" : "text-amber-400"}`}>{c.secure ? "Yes" : "No"}</td>
                      <td className="py-2 text-white/60">{c.httpOnly ? "Yes" : "No"}</td>
                      <td className="py-2 text-white/60">{c.sameSite || "Not set"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Connections" subtitle="Context for the checks above, not a pass/fail result.">
          <dl className="space-y-3 text-xs">
            <div><dt className="text-white/40">Protocols used</dt><dd className="mt-0.5 font-semibold">{security.protocols.length ? security.protocols.join(", ") : "Not provided"}</dd></div>
            <div>
              <dt className="text-white/40">Third-party hosts contacted ({security.thirdPartyHosts.length})</dt>
              <dd className="mt-1 flex flex-wrap gap-1.5">
                {security.thirdPartyHosts.length ? security.thirdPartyHosts.map((h) => <code key={h} className="rounded bg-white/5 px-1.5 py-0.5">{h}</code>) : <span className="font-semibold">None</span>}
              </dd>
            </div>
          </dl>
        </Card>
      </div>
    </div>
  );
}
