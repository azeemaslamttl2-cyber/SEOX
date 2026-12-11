import { useCallback, useEffect, useState } from "react";
import { Download, Loader2, Search, Sparkles, StopCircle } from "lucide-react";
import Pager from "../Pager.jsx";
import { csvEscape, downloadTextFile } from "../../lib/techSeoTools.js";
import { EXPORT_HEAD, exportRows, minhashApi, percent } from "../../lib/minhashApi.js";

const CARD = "rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5";
const INPUT = "rounded-lg border border-white/10 bg-ink-900 px-2.5 py-2 text-xs text-white/80 outline-none focus:border-brand-500/60";
const TABS = [["results", "Similar pages"], ["clusters", "Clusters"], ["quality", "Content quality"], ["pages", "Scanned pages"]];
const ACTIVE = new Set(["queued", "running", "cancelling"]);

const tone = (score) => (score >= 0.9 ? "danger" : score >= 0.75 ? "warning" : "neutral");
const Link = ({ url }) => <a href={url} target="_blank" rel="noreferrer" className="break-all underline">{url}</a>;
const date = (value) => (value ? new Date(value).toLocaleDateString() : "—");

function Table({ head, children }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-white/10 uppercase tracking-wide text-white/40">{head.map((h) => <th key={h} className="px-2 py-2">{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Detail({ projectId, id }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [ai, setAi] = useState({ busy: false, text: "", provider: "", error: "" });
  useEffect(() => { minhashApi.detail(projectId, id).then((r) => setData(r.result)).catch((e) => setError(e.message)); }, [projectId, id]);
  const explain = async () => {
    setAi({ busy: true, text: "", provider: "", error: "" });
    try {
      const reply = await minhashApi.explain(projectId, id);
      setAi({ busy: false, text: reply.text, provider: reply.provider, error: "" });
    } catch (e) {
      setAi({ busy: false, text: "", provider: "", error: e.message });
    }
  };
  if (error) return <p className="text-xs text-white/50">{error}</p>;
  if (!data) return <Loader2 className="h-4 w-4 animate-spin" />;
  return (
    <div className="space-y-2 text-xs">
      <p><strong>Page A:</strong> {data.source.title || "No title"} — <Link url={data.source.url} /></p>
      <p><strong>Page B:</strong> {data.matched.title || "No title"} — <Link url={data.matched.url} /></p>
      <p>
        <strong>Text overlap:</strong> {percent(data.score)} of the three-word phrases (exact count). MinHash estimate: {percent(data.estimate)}.
        {" "}Meaning-based similarity is not measured.
      </p>
      <p><strong>Recommended action:</strong> {data.recommendation}</p>
      <p>
        <strong>Search Console:</strong>{" "}
        {!data.searchDataAvailable ? "No data for this website, so a keyword conflict cannot be checked."
          : data.searchConflicts.length ? `Keyword conflict on: ${data.searchConflicts.map((c) => `${c.keyword} (${c.status})`).join(", ")}`
            : "Similar content only. No shared query is flagged as a conflict."}
      </p>
      <div>
        <strong>Longest shared passages</strong>
        {data.overlap?.passages?.length ? (
          <ul className="mt-1 list-disc space-y-1 pl-5">{data.overlap.passages.map((p, i) => <li key={i}>({p.words} words) {p.text}</li>)}</ul>
        ) : <span> — {data.overlap ? "no passage of 8 words or more." : "not available right now."}</span>}
      </div>
      <button type="button" className="ui-button ui-button-secondary" onClick={explain} disabled={ai.busy}>
        {ai.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Explain with AI
      </button>
      {ai.error && <div className="app-alert app-alert-error">{ai.error}</div>}
      {ai.text && (
        <div className="rounded-xl border border-white/[0.08] p-3">
          <p className="mb-2 text-white/45">AI suggestion ({ai.provider}). Review before changing anything on the website.</p>
          <pre className="whitespace-pre-wrap font-sans">{ai.text}</pre>
        </div>
      )}
    </div>
  );
}

function List({ projectId, kind, version, onChanged }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [min, setMin] = useState("0");
  const [q, setQ] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(0);
  const [exporting, setExporting] = useState("");

  const load = useCallback(() => {
    const filters = kind === "results" ? { min, q } : {};
    minhashApi.list(kind, projectId, { page, pageSize, ...filters })
      .then((d) => { setData(d); setError(""); })
      .catch((e) => setError(e.message));
  }, [projectId, kind, page, pageSize, min, q]);
  useEffect(() => { load(); }, [load, version]);

  const exportAs = async (format) => {
    setExporting(format);
    try {
      const rows = exportRows(await minhashApi.all("results", projectId, { min, q }));
      const name = `content-similarity-${new Date().toISOString().slice(0, 10)}`;
      if (format === "csv") {
        downloadTextFile(`${name}.csv`, [EXPORT_HEAD, ...rows].map((r) => r.map(csvEscape).join(",")).join("\n"), "text/csv;charset=utf-8");
      } else {
        const [{ jsPDF }, table] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
        const doc = new jsPDF({ orientation: "landscape", unit: "pt" });
        doc.text("Content similarity report", 40, 36);
        // Source, match, overlap, classification, action.
        (table.autoTable || table.default)(doc, {
          startY: 52,
          head: [[0, 1, 2, 4, 9].map((i) => EXPORT_HEAD[i])],
          body: rows.map((r) => [0, 1, 2, 4, 9].map((i) => r[i])),
          styles: { fontSize: 7, cellPadding: 3, overflow: "linebreak" },
        });
        doc.save(`${name}.pdf`);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setExporting("");
    }
  };

  const toggleExcluded = async (row) => {
    try {
      await (row.excluded ? minhashApi.restore : minhashApi.exclude)(projectId, row.id);
      load();
      onChanged();
    } catch (e) {
      setError(e.message);
    }
  };

  const rows = data?.rows || [];
  return (
    <div className="space-y-3">
      {kind === "results" && (
        <div className="flex flex-wrap items-center gap-2">
          <input className={INPUT} placeholder="Filter by URL" aria-label="Filter by URL" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <select className={INPUT} aria-label="Minimum similarity" value={min} onChange={(e) => { setMin(e.target.value); setPage(1); }}>
            <option value="0">All results</option><option value="0.75">75% and above</option><option value="0.9">90% and above</option>
          </select>
          <span className="flex-1" />
          {["csv", "pdf"].map((f) => (
            <button key={f} type="button" className="ui-button ui-button-secondary" disabled={!data?.total || Boolean(exporting)} onClick={() => exportAs(f)}>
              {exporting === f ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} {f.toUpperCase()}
            </button>
          ))}
        </div>
      )}
      {error && <div className="app-alert app-alert-error">{error}</div>}
      {!data ? <p className="py-6 text-center text-sm text-white/45">Loading…</p> : !rows.length ? (
        <p className="py-6 text-center text-sm text-white/45">{kind === "pages" ? "No pages scanned yet." : "No similar pages found in the latest finished scan."}</p>
      ) : kind === "results" ? (
        <Table head={["Source URL", "Matching URL", "Similarity", "Classification", "Words", "Last scanned", ""]}>
          {rows.map((r) => [
            <tr key={r.id} className="border-b border-white/[0.05] align-top">
              <td className="max-w-[260px] px-2 py-2"><Link url={r.source.url} /></td>
              <td className="max-w-[260px] px-2 py-2"><Link url={r.matched.url} /></td>
              <td className="px-2 py-2 font-bold">{percent(r.score)}</td>
              <td className="px-2 py-2">
                <span className={`app-badge app-badge-${tone(r.score)}`}>{r.identical ? "Identical text" : r.classification}</span>
                {r.searchConflicts.length > 0 && <div className="mt-1"><span className="app-badge app-badge-danger">Keyword conflict</span></div>}
              </td>
              <td className="px-2 py-2">{r.source.words} / {r.matched.words}</td>
              <td className="px-2 py-2">{date(r.source.lastScannedAt)}</td>
              <td className="px-2 py-2"><button type="button" className="ui-button ui-button-secondary" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? 0 : r.id)}>{open === r.id ? "Close" : "Details"}</button></td>
            </tr>,
            open === r.id && <tr key={`${r.id}-detail`}><td colSpan={7} className="bg-white/[0.03] px-3 py-3"><Detail projectId={projectId} id={r.id} /></td></tr>,
          ])}
        </Table>
      ) : kind === "clusters" ? (
        <Table head={["Cluster", "Pages", "Primary URL (most similar to the rest)", "Related URLs", "Average", "Highest", "Lowest", "Created"]}>
          {rows.map((c) => (
            <tr key={c.id} className="border-b border-white/[0.05] align-top">
              <td className="px-2 py-2">#{c.id}</td>
              <td className="px-2 py-2">{c.size}</td>
              <td className="max-w-[260px] px-2 py-2">{c.primary && <Link url={c.primary.url} />}</td>
              <td className="max-w-[300px] px-2 py-2">
                {c.pages.filter((p) => p.id !== c.primaryId).slice(0, 5).map((p) => <div key={p.id}><Link url={p.url} /></div>)}
                {c.size > 6 && <div className="text-white/45">and {c.size - 6} more</div>}
              </td>
              <td className="px-2 py-2">{percent(c.average)}</td>
              <td className="px-2 py-2">{percent(c.highest)}</td>
              <td className="px-2 py-2">{percent(c.lowest)}</td>
              <td className="px-2 py-2">{date(c.createdAt)}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <Table head={["URL", "Words", "Shared template", "Status", "Last scanned", ""]}>
          {rows.map((p) => (
            <tr key={p.id} className={`border-b border-white/[0.05] align-top ${p.excluded ? "opacity-50" : ""}`}>
              <td className="max-w-[420px] px-2 py-2"><Link url={p.url} /></td>
              <td className="px-2 py-2">{p.words}{p.status === "ok" && p.words < 200 && <span className="app-badge app-badge-warning ml-1">Thin</span>}</td>
              <td className="px-2 py-2">{p.boilerplatePercent}%</td>
              <td className="px-2 py-2">{p.excluded ? "Excluded" : p.status}{p.reason && <div className="text-white/45">{p.reason}</div>}</td>
              <td className="px-2 py-2">{date(p.lastScannedAt)}</td>
              <td className="px-2 py-2"><button type="button" className="ui-button ui-button-secondary" onClick={() => toggleExcluded(p)}>{p.excluded ? "Include" : "Exclude"}</button></td>
            </tr>
          ))}
        </Table>
      )}
      <Pager page={page} pageSize={pageSize} total={data?.total || 0} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
    </div>
  );
}

function Quality({ summary }) {
  if (!summary) return <p className="py-6 text-center text-sm text-white/45">Run a scan to see repeated sections.</p>;
  const group = (title, items, empty) => (
    <div>
      <h4 className="font-display text-sm font-bold">{title}</h4>
      {!items?.length ? <p className="mt-1 text-xs text-white/45">{empty}</p> : (
        <ul className="mt-2 space-y-2">
          {items.map((item, i) => (
            <li key={i} className="rounded-xl border border-white/[0.06] p-3 text-xs">
              <p>{item.text}</p>
              <p className="mt-1 text-white/45">On {item.pages} pages{item.boilerplate ? " (treated as template text and not compared)" : ""}: {item.urls.join(", ")}{item.pages > item.urls.length ? "…" : ""}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  return (
    <div className="space-y-4">
      <p className="text-xs text-white/45">
        {summary.thin} thin pages (under 200 words of own text) · {summary.heavyBoilerplate} pages that are mostly template text · {summary.tooShort} too short to compare.
        Repetition is a reason to review a page, not to delete it.
      </p>
      {group("Repeated introductions", summary.repeatedIntros, "No page introductions are repeated.")}
      {group("Repeated sections", summary.repeatedSections, "No long sections are repeated.")}
    </div>
  );
}

export default function SimilarityPanel({ projectId }) {
  const [overview, setOverview] = useState(null);
  const [health, setHealth] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("results");
  const [scope, setScope] = useState("site");
  const [urls, setUrls] = useState("");
  const [maxPages, setMaxPages] = useState(200);
  const [threshold, setThreshold] = useState(50);
  const [shingleSize, setShingleSize] = useState(3);
  const [changes, setChanges] = useState(0);

  const load = useCallback(async () => {
    if (!projectId) return;
    try { setOverview(await minhashApi.overview(projectId)); setError(""); } catch (e) { setError(e.message); }
  }, [projectId]);
  useEffect(() => { setOverview(null); setMessage(""); load(); minhashApi.health().then(setHealth).catch(() => {}); }, [load]);

  const job = overview?.job;
  const running = ACTIVE.has(job?.status);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [load, running]);

  const run = async (kind) => {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const options = { maxPages: Number(maxPages), threshold: Number(threshold) / 100, shingleSize: Number(shingleSize) };
      if (kind === "scan" && scope === "urls") {
        options.urls = urls.split(/[\s,]+/).filter(Boolean);
        if (!options.urls.length) throw new Error("Enter at least one page address.");
      }
      const reply = await minhashApi[kind](projectId, options);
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

  if (!projectId) return <div className="app-alert app-alert-info mt-4">Select a website in the nav to compare its pages.</div>;
  const counts = overview?.counts;
  const done = overview?.lastCompleted;
  const cards = [
    ["Scanned URLs", overview?.totalPages ?? "—"],
    ["Identical pairs", counts?.identicalPairs ?? "—"],
    ["Near-duplicate pairs (75%+)", counts?.nearPairs ?? "—"],
    ["Clusters", overview?.summary?.clusters ?? "—"],
    ["Pages to review", counts?.pagesToReview ?? "—"],
    ["Last scan", done ? date(done.completedAt) : "Never"],
  ];

  return (
    <div className="mt-4 space-y-4">
      {health && !health.ok && (
        <div className="app-alert app-alert-warning">
          {health.service?.ok ? "The scan worker is not running, so new scans will wait." : "The similarity service is not running, so scans cannot finish. Saved results are still shown."}
        </div>
      )}

      <section className={`${CARD} space-y-3`}>
        <div className="flex flex-wrap items-end gap-3 text-xs">
          <label className="flex flex-col gap-1">Scan
            <select className={INPUT} value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="site">Whole website</option><option value="urls">Selected pages</option>
            </select>
          </label>
          {scope === "site" && <label className="flex flex-col gap-1">Max pages<input className={INPUT} type="number" min="2" max="2000" value={maxPages} onChange={(e) => setMaxPages(e.target.value)} /></label>}
          <label className="flex flex-col gap-1">Report from similarity (%)<input className={INPUT} type="number" min="25" max="100" value={threshold} onChange={(e) => setThreshold(e.target.value)} /></label>
          <label className="flex flex-col gap-1">Phrase length (words)<input className={INPUT} type="number" min="1" max="10" value={shingleSize} onChange={(e) => setShingleSize(e.target.value)} /></label>
          <button type="button" className="ui-button ui-button-primary" disabled={busy || running} onClick={() => run("scan")}>
            {busy || running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} {running ? "Scanning…" : "Start scan"}
          </button>
          {overview?.totalPages > 0 && <button type="button" className="ui-button ui-button-secondary" disabled={busy || running} onClick={() => run("recheck")}>Recheck scanned pages</button>}
        </div>
        {scope === "urls" && (
          <div className="space-y-1">
            <textarea className={`${INPUT} min-h-[90px] w-full`} aria-label="Page addresses" placeholder="One page address per line. They are compared with every page already scanned." value={urls} onChange={(e) => setUrls(e.target.value)} />
            <label className="text-xs text-white/45">Or load a list (.txt or .csv): <input type="file" accept=".txt,.csv" onChange={readFile} /></label>
          </div>
        )}
        {running && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs" aria-live="polite">
            <span>{job.status === "queued" ? "Waiting for the scan worker…" : job.status === "cancelling" ? "Stopping…" : job.total && job.processed >= job.total ? `Comparing ${job.total} pages…` : `Reading pages: ${job.processed} of ${job.total || "…"}`}</span>
            <button type="button" className="ui-button ui-button-secondary" disabled={job.status === "cancelling"} onClick={() => minhashApi.cancel(projectId, job.id).then(load).catch((e) => setError(e.message))}>
              <StopCircle className="h-4 w-4" /> Cancel
            </button>
          </div>
        )}
        {job?.status === "failed" && <div className="app-alert app-alert-error">The last scan failed: {job.error}</div>}
        {error && <div className="app-alert app-alert-error">{error}</div>}
        {message && <div className="app-alert app-alert-info">{message}</div>}
        {done?.failed > 0 && <p className="text-xs text-white/45">{done.failed} pages could not be read in the last finished scan. See Scanned pages.</p>}
      </section>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {cards.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-center">
            <div className="font-display text-xl font-black text-white">{value}</div>
            <div className="text-[11px] text-white/45">{label}</div>
          </div>
        ))}
      </div>

      <section className={`${CARD} space-y-3`}>
        <div className="flex flex-wrap gap-1">
          {TABS.map(([key, label]) => (
            <button key={key} type="button" onClick={() => setTab(key)} className={`duplicate-tab rounded-xl border px-4 py-2 text-sm font-bold ${tab === key ? "duplicate-tab-active" : "duplicate-tab-inactive"}`}>{label}</button>
          ))}
        </div>
        <p className="text-xs text-white/45">Similarity is the share of common phrases in the main text. It does not measure meaning, and the bands are this application&apos;s own, not Google standards.</p>
        {tab === "quality"
          ? <Quality summary={overview?.summary} />
          : <List key={`${projectId}-${tab}`} projectId={projectId} kind={tab} version={`${done?.id || 0}-${changes}`} onChanged={() => { setChanges((n) => n + 1); load(); }} />}
      </section>
    </div>
  );
}
