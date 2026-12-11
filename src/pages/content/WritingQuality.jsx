import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, Download, ExternalLink, Loader2, Search, SpellCheck, StopCircle, X } from "lucide-react";
import Pager from "../../components/Pager.jsx";
import TextChecker, { AiExplain, Finding, LanguageSelect, TONES } from "../../components/writing/TextChecker.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { csvEscape, downloadTextFile } from "../../lib/techSeoTools.js";
import { CATEGORY_LABELS, scanProgress, writingApi } from "../../lib/writingQuality.js";

const CARD = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm";
const INPUT = "h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700 outline-none focus:border-brand-500";
const BUTTON = "inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:border-brand-500 disabled:opacity-40";
const LABEL = "flex flex-col gap-1 text-[11px] font-bold uppercase tracking-wide text-slate-400";
const HEADING = "text-sm font-bold text-slate-900";
const ACTIVE = new Set(["queued", "running", "cancelling"]);
const TABS = [["issues", "Findings"], ["pages", "Pages"], ["dictionary", "Ignored words and rules"], ["text", "Check text"]];
const when = (value) => (value ? new Date(value).toLocaleString() : "—");
const count = (value) => (value ?? 0).toLocaleString();

/** The part of the address that tells pages of one website apart. */
const shortUrl = (url) => {
  try {
    const u = new URL(url);
    if (u.hash === "#shared-template-text") return "Shared template text";
    return decodeURI(u.pathname + u.search) === "/" ? "Home page" : decodeURI(u.pathname + u.search);
  } catch {
    return url;
  }
};
const Link = ({ url, className = "" }) => (
  <a href={url} target="_blank" rel="noreferrer" title={url} className={`inline-flex min-w-0 items-center gap-1 text-slate-800 hover:text-brand-600 ${className}`}>
    <span className="truncate">{shortUrl(url)}</span><ExternalLink className="h-3 w-3 flex-shrink-0 text-slate-400" />
  </a>
);

function Review({ projectId, issue, onChanged }) {
  const run = (action) => action().then(onChanged);
  const decide = (decision) => run(() => writingApi.decide(projectId, issue.id, decision));
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {issue.replacements.length > 0 && <span className="text-[11px] text-slate-400">Suggested:</span>}
      {issue.replacements.slice(0, 3).map((r) => <span key={r} className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">{r}</span>)}
      <span className="flex-1" />
      {issue.decision === "open" ? (
        <>
          <button type="button" className={BUTTON} onClick={() => decide("accepted")}><Check className="h-3 w-3 text-emerald-600" /> Accept (to fix)</button>
          <button type="button" className={BUTTON} onClick={() => decide("rejected")}><X className="h-3 w-3 text-rose-600" /> Reject</button>
        </>
      ) : (
        <>
          <span className={`text-[11px] font-bold ${issue.decision === "accepted" ? "text-emerald-700" : "text-slate-400"}`}>{issue.decision === "accepted" ? "Accepted: to be fixed on the website" : "Rejected"}</span>
          <button type="button" className={BUTTON} onClick={() => decide("open")}>Undo</button>
        </>
      )}
      {issue.category === "spelling"
        ? <button type="button" className={BUTTON} onClick={() => run(() => writingApi.ignore(projectId, "word", issue.original))}>Add to dictionary</button>
        : <button type="button" className={BUTTON} onClick={() => run(() => writingApi.ignore(projectId, "rule", issue.ruleId))}>Ignore this rule</button>}
      <AiExplain issue={issue} />
    </div>
  );
}

const position = (issue) => `characters ${issue.offset}–${issue.offset + issue.length}`;

/** Findings arrive ordered by page, so each page needs naming only once. */
const byPage = (rows) => rows.reduce((groups, issue) => {
  const last = groups[groups.length - 1];
  if (last?.pageId === issue.pageId) last.issues.push(issue);
  else groups.push({ pageId: issue.pageId, url: issue.url, issues: [issue] });
  return groups;
}, []);

function Issues({ projectId, version, onChanged, category, onCategory }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [filter, setFilter] = useState({ decision: "", q: "" });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const load = useCallback(() => {
    writingApi.list("issues", projectId, { page, pageSize, category, ...filter }).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [projectId, page, pageSize, category, filter]);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => { setPage(1); }, [category]);
  const set = (key) => (e) => { setFilter((f) => ({ ...f, [key]: e.target.value })); setPage(1); };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const rows = await writingApi.allIssues(projectId, { category, ...filter });
      const head = ["URL", "Type", "Original", "Suggestions", "Explanation", "Position", "Length", "Decision"];
      const body = rows.map((r) => [r.url, CATEGORY_LABELS[r.category], r.original, r.replacements.join("; "), r.message, r.offset, r.length, r.decision]);
      downloadTextFile(`writing-quality-${new Date().toISOString().slice(0, 10)}.csv`, [head, ...body].map((r) => r.map(csvEscape).join(",")).join("\n"), "text/csv;charset=utf-8");
    } catch (e) {
      setError(e.message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${INPUT} w-64`} placeholder="Search text or URL" aria-label="Search findings" value={filter.q} onChange={set("q")} />
        <select className={INPUT} aria-label="Type" value={category} onChange={(e) => onCategory(e.target.value)}>
          <option value="">All types</option>
          {Object.entries(CATEGORY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className={INPUT} aria-label="Decision" value={filter.decision} onChange={set("decision")}>
          <option value="">Any decision</option><option value="open">Not reviewed</option><option value="accepted">Accepted</option><option value="rejected">Rejected</option>
        </select>
        <span className="flex-1" />
        <button type="button" className="ui-button ui-button-secondary" onClick={exportCsv} disabled={!data?.total || exporting}>
          {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} CSV
        </button>
      </div>
      {error && <div className="app-alert app-alert-error">{error}</div>}
      {data && !data.rows.length && <p className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">No findings to show.</p>}
      <div className="space-y-3 text-xs">
        {byPage(data?.rows || []).map((group) => (
          <div key={group.pageId} className="overflow-hidden rounded-xl border border-slate-200">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2">
              <Link url={group.url} className="text-xs font-bold" />
              <span className="flex-shrink-0 text-[11px] text-slate-400">{group.issues.length} shown here</span>
            </div>
            <ul className="divide-y divide-slate-100">
              {group.issues.map((issue) => (
                <li key={issue.id} className={`px-4 py-3 ${issue.decision === "rejected" ? "opacity-50" : ""}`}>
                  <Finding issue={issue} note={position(issue)}><Review projectId={projectId} issue={issue} onChanged={() => { load(); onChanged(); }} /></Finding>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {data?.total > 0 && <Pager page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />}
    </div>
  );
}

function PageDetail({ projectId, id, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => { writingApi.page(projectId, id).then(setData).catch((e) => setError(e.message)); }, [projectId, id]);
  useEffect(() => { load(); }, [load]);
  if (error) return <p className="text-red-600">{error}</p>;
  if (!data) return <Loader2 className="h-4 w-4 animate-spin" />;
  return (
    <ul className="divide-y divide-slate-100">
      {!data.issues.length && <li className="text-slate-500">No findings on this page.</li>}
      {data.issues.map((issue) => (
        <li key={issue.id} className="py-3"><Finding issue={issue} note={position(issue)}><Review projectId={projectId} issue={issue} onChanged={() => { load(); onChanged(); }} /></Finding></li>
      ))}
    </ul>
  );
}

function Pages({ projectId, version, onChanged }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [q, setQ] = useState("");
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    writingApi.list("pages", projectId, { page, pageSize, q }).then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message));
  }, [projectId, page, pageSize, q, version]);
  return (
    <div className="space-y-3">
      <input className={INPUT} placeholder="Search URL" aria-label="Search pages" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
      {error && <div className="app-alert app-alert-error">{error}</div>}
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 text-xs">
        {data?.rows.map((p) => (
          <li key={p.id} className="px-4 py-2.5">
            <div className="flex items-center gap-3">
              <span className={`w-12 flex-shrink-0 rounded-md py-0.5 text-center text-[11px] font-bold ${p.total ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-500"}`}>{p.checkedAt ? p.total : "–"}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold text-slate-800">{p.title || shortUrl(p.url)}</span>
                <Link url={p.url} className="max-w-full text-[11px]" />
              </span>
              <span className="hidden flex-shrink-0 text-[11px] text-slate-400 sm:block">
                {p.status === "failed" || p.status === "gone" || p.status === "skipped" ? p.reason
                  : p.language === "unsupported" ? "Language not supported"
                    : p.checkedAt ? `${count(p.words)} words · ${p.language}` : "Not checked"}
              </span>
              {p.checkedAt && <button type="button" className={BUTTON} onClick={() => setOpen(open === p.id ? 0 : p.id)}>{open === p.id ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />} Review</button>}
            </div>
            {open === p.id && <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50/50 px-4"><PageDetail projectId={projectId} id={p.id} onChanged={onChanged} /></div>}
          </li>
        ))}
      </ul>
      {data?.total > 0 && <Pager page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />}
    </div>
  );
}

function Dictionary({ projectId, version, onChanged }) {
  const [rows, setRows] = useState([]);
  const [word, setWord] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(() => { writingApi.list("dictionary", projectId).then((d) => setRows(d.rows)).catch((e) => setError(e.message)); }, [projectId]);
  useEffect(() => { load(); }, [load, version]);
  const run = (action) => action().then(() => { load(); onChanged(); }).catch((e) => setError(e.message));
  return (
    <div className="space-y-3 text-xs">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (word.trim()) run(() => writingApi.ignore(projectId, "word", word.trim()).then(() => setWord(""))); }}>
        <input className={INPUT} placeholder="Brand or product name" aria-label="Word to ignore" value={word} onChange={(e) => setWord(e.target.value)} />
        <button type="submit" className="ui-button ui-button-secondary">Add word</button>
      </form>
      {error && <div className="app-alert app-alert-error">{error}</div>}
      {!rows.length && <p className="text-slate-500">Nothing is ignored for this website.</p>}
      <ul className="space-y-1">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-2">
            <span className="w-12 text-slate-400">{r.kind}</span><span className="flex-1 text-slate-700">{r.value}</span>
            <button type="button" className={BUTTON} onClick={() => run(() => writingApi.unignore(projectId, r.id))}>Remove</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function WritingQuality() {
  const { project } = useSelectedProjectDomain();
  const projectId = String(project?.id || "");
  const [overview, setOverview] = useState(null);
  const [health, setHealth] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("issues");
  const [scope, setScope] = useState("site");
  const [urls, setUrls] = useState("");
  const [maxPages, setMaxPages] = useState(200);
  const [language, setLanguage] = useState("en-US");
  const [draft, setDraft] = useState("");
  const [category, setCategory] = useState("");
  const [changes, setChanges] = useState(0);

  const load = useCallback(async () => {
    if (!projectId) return;
    try { setOverview(await writingApi.overview(projectId)); setError(""); } catch (e) { setError(e.message); }
  }, [projectId]);
  useEffect(() => { setOverview(null); setMessage(""); load(); writingApi.health().then(setHealth).catch(() => {}); }, [load]);

  const job = overview?.job;
  const running = ACTIVE.has(job?.status);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [load, running]);

  // Links found while reading add pages to the total; the bar never moves backwards for that.
  const reached = useRef({ id: 0, percent: 0 });
  const progress = running ? scanProgress(job) : null;
  if (progress) reached.current = { id: job.id, percent: reached.current.id === job.id ? Math.max(reached.current.percent, progress.percent) : progress.percent };

  const run = async (kind) => {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const body = { language, maxPages: Number(maxPages) };
      if (kind === "scan" && scope === "urls") {
        body.urls = urls.split(/[\s,]+/).filter(Boolean);
        if (!body.urls.length) throw new Error("Enter at least one page address.");
      }
      const reply = await writingApi[kind](projectId, body);
      if (reply.ignored > 0) setMessage(`${reply.ignored} addresses were ignored: duplicates, files, or not on this website.`);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const readFile = async (event) => {
    const file = event.target.files?.[0];
    if (file) setUrls((await file.text()).split(/[\s,;"]+/).filter((v) => /^https?:\/\//i.test(v)).join("\n"));
    event.target.value = "";
  };

  const totals = overview?.totals;
  const history = overview?.history || [];
  const previous = history[1]?.summary;
  const change = (now, before) => (before === undefined || now === before ? "" : `${now > before ? "+" : ""}${now - before}`);
  const busiest = Math.max(1, ...history.map((h) => h.summary.issues));
  const version = `${history[0]?.id || 0}-${changes}`;
  const changed = () => { setChanges((n) => n + 1); load(); };
  const show = (key) => { setCategory(category === key ? "" : key); setTab("issues"); };

  return (
    <div className="ctool-page space-y-4 pb-6">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-500/10"><SpellCheck className="h-6 w-6 text-brand-600" /></span>
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-xl font-black text-slate-900">Grammar &amp; Writing Quality</h1>
          <p className="text-xs text-slate-500">Checked by LanguageTool on our own server. The text does not leave it, and your website is never changed.</p>
        </div>
        {history[0] && <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[11px] text-slate-500">Last scan: {when(history[0].completedAt)}</span>}
      </div>

      {health && !health.ok && (
        <div className="app-alert app-alert-warning">
          {health.service?.ok ? "The scan worker is not running, so new scans will wait." : "The grammar service is not running. Saved results are still shown."}
        </div>
      )}

      {!projectId && <div className="app-alert app-alert-info">Select a website in the nav to scan its pages. You can still check pasted text below.</div>}

      {projectId && (
        <>
          <section className={`${CARD} space-y-3`}>
            <div className="flex flex-wrap items-end gap-3">
              <label className={LABEL}>Scan
                <select className={`${INPUT} w-56 font-normal normal-case`} value={scope} onChange={(e) => setScope(e.target.value)}>
                  <option value="site">Whole website</option><option value="urls">Selected pages (one or many)</option>
                </select>
              </label>
              {scope === "site" && <label className={LABEL}>Max pages<input className={`${INPUT} w-28 font-normal`} type="number" min="1" max="2000" value={maxPages} onChange={(e) => setMaxPages(e.target.value)} /></label>}
              <label className={LABEL}>Language<span className="flex font-normal normal-case"><LanguageSelect value={language} onChange={setLanguage} /></span></label>
              <span className="flex-1" />
              {totals?.pages > 0 && <button type="button" className="ui-button ui-button-secondary" disabled={busy || running} onClick={() => run("recheck")}>Recheck scanned pages</button>}
              <button type="button" className="ui-button ui-button-primary" disabled={busy || running} onClick={() => run("scan")}>
                {busy || running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} {running ? "Scanning…" : "Start scan"}
              </button>
            </div>
            {scope === "urls" && (
              <div className="space-y-1">
                <textarea className={`${INPUT} h-24 w-full py-2`} aria-label="Page addresses" placeholder="One page address of this website per line." value={urls} onChange={(e) => setUrls(e.target.value)} />
                <label className="text-xs text-slate-500">Or load a list (.txt or .csv): <input type="file" accept=".txt,.csv" onChange={readFile} /></label>
              </div>
            )}
            {running && (
              <div className="space-y-2 text-xs text-slate-600">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span aria-live="polite">{progress.label}</span>
                  <span className="flex items-center gap-3">
                    <strong className="text-sm text-slate-900">{reached.current.percent}%</strong>
                    <button type="button" className="ui-button ui-button-secondary" disabled={job.status === "cancelling"} onClick={() => writingApi.cancel(projectId, job.id).then(load).catch((e) => setError(e.message))}>
                      <StopCircle className="h-4 w-4" /> Cancel
                    </button>
                  </span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={reached.current.percent}>
                  <div className={`h-full rounded-full bg-brand-500 transition-all duration-700 ${job.status === "queued" ? "w-full animate-pulse opacity-40" : ""}`} style={job.status === "queued" ? undefined : { width: `${Math.max(2, reached.current.percent)}%` }} />
                </div>
              </div>
            )}
            {job?.status === "failed" && <div className="app-alert app-alert-error">The last scan failed: {job.error}</div>}
            {error && <div className="app-alert app-alert-error">{error}</div>}
            {message && <div className="app-alert app-alert-info">{message}</div>}
            {totals?.failed > 0 && <p className="text-xs text-slate-500">{totals.failed} pages could not be read. See the Pages tab.</p>}
          </section>

          <section className={`${CARD} space-y-4`}>
            <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
              {[["Findings", totals?.issues, previous?.issues], ["Pages analyzed", totals?.analyzed, previous?.analyzed], ["Pages with findings", totals?.withIssues, previous?.withIssues]].map(([label, value, before]) => (
                <div key={label}>
                  <div className="font-display text-3xl font-black text-slate-900">{totals ? count(value) : "—"}</div>
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{label} {totals && change(value, before) && <span className="normal-case">({change(value, before)} since the scan before)</span>}</div>
                </div>
              ))}
            </div>
            <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
              {Object.keys(CATEGORY_LABELS).map((key) => <div key={key} className={TONES[key].dot} style={{ width: `${((totals?.categories[key] || 0) / Math.max(1, totals?.issues || 0)) * 100}%` }} />)}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
              {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                <button key={key} type="button" onClick={() => show(key)} aria-pressed={category === key} title={`Show only ${label.toLowerCase()} findings`}
                  className={`rounded-xl border bg-white px-3 py-2 text-left transition hover:border-brand-500 ${category === key ? "border-brand-500 ring-2 ring-brand-500/30" : "border-slate-200"}`}>
                  <span className="flex items-center gap-1.5 text-[11px] text-slate-500"><span className={`h-2 w-2 rounded-full ${TONES[key].dot}`} />{label}</span>
                  <span className="font-display text-lg font-black text-slate-900">{totals ? count(totals.categories[key]) : "—"}</span>
                  {totals && <span className="ml-1.5 text-[10px] text-slate-400">{change(totals.categories[key], previous?.categories?.[key])}</span>}
                </button>
              ))}
            </div>
          </section>

          <div className="grid gap-4 lg:grid-cols-3">
            <section className={`${CARD} lg:col-span-2`}>
              <h2 className={`mb-3 ${HEADING}`}>Most problematic pages</h2>
              {!overview?.worst?.length && <p className="text-xs text-slate-500">Run a scan to see them.</p>}
              <ul className="space-y-2 text-xs">
                {overview?.worst?.map((p) => (
                  <li key={p.id} className="flex items-center gap-3">
                    <span className="w-12 flex-shrink-0 rounded-md bg-rose-50 py-0.5 text-center text-[11px] font-bold text-rose-700">{p.total}</span>
                    <Link url={p.url} className="flex-1" />
                    <span className="hidden h-1.5 w-32 flex-shrink-0 overflow-hidden rounded-full bg-slate-100 sm:block"><span className="block h-full bg-rose-400" style={{ width: `${(p.total / overview.worst[0].total) * 100}%` }} /></span>
                  </li>
                ))}
              </ul>
            </section>
            <section className={CARD}>
              <h2 className={`mb-3 ${HEADING}`}>Scan history</h2>
              {!history.length && <p className="text-xs text-slate-500">No finished scan yet.</p>}
              <ul className="max-h-48 space-y-2 overflow-y-auto text-xs text-slate-600">
                {history.map((h) => (
                  <li key={h.id}>
                    <div className="flex justify-between gap-2"><span>{when(h.completedAt)}</span><strong className="text-slate-800">{count(h.summary.issues)}</strong></div>
                    <div className="mt-0.5 h-1 rounded-full bg-slate-100"><div className="h-1 rounded-full bg-brand-500" style={{ width: `${(h.summary.issues / busiest) * 100}%` }} /></div>
                    <div className="text-[10px] text-slate-400">{count(h.summary.analyzed)} pages</div>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </>
      )}

      <section className={`${CARD} space-y-4`}>
        <div className="flex flex-wrap gap-1 border-b border-slate-200">
          {TABS.filter(([key]) => projectId || key === "text").map(([key, label]) => (
            <button key={key} type="button" onClick={() => setTab(key)} className={`-mb-px rounded-none border-0 border-b-2 bg-white px-4 py-2 text-sm font-bold shadow-none ${tab === key || !projectId ? "border-brand-500 text-brand-600" : "border-transparent text-slate-500 hover:text-slate-800"}`}>{label}</button>
          ))}
        </div>
        {(tab === "text" || !projectId) ? (
          <div className="space-y-3">
            <textarea className={`${INPUT} h-48 w-full py-2`} aria-label="Text to check" placeholder="Paste text to check." value={draft} onChange={(e) => setDraft(e.target.value)} />
            <TextChecker projectId={projectId} getText={() => draft} onApply={(issue, replacement) => {
              if (draft.slice(issue.offset, issue.offset + issue.original.length) !== issue.original) return false;
              setDraft(draft.slice(0, issue.offset) + replacement + draft.slice(issue.offset + issue.original.length));
              return true;
            }} />
          </div>
        ) : tab === "issues" ? <Issues key={projectId} projectId={projectId} version={version} onChanged={changed} category={category} onCategory={setCategory} />
          : tab === "pages" ? <Pages key={projectId} projectId={projectId} version={version} onChanged={changed} />
            : <Dictionary key={projectId} projectId={projectId} version={version} onChanged={changed} />}
      </section>
    </div>
  );
}
