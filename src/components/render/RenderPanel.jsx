import { useCallback, useEffect, useState } from "react";
import { Loader2, MonitorPlay } from "lucide-react";
import Pager from "../Pager.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import { renderApi } from "../../lib/renderApi.js";

const STATUS = {
  queued: ["Waiting", "neutral"],
  rendering: ["Rendering", "warning"],
  done: ["Rendered", "success"],
  skipped: ["Not needed", "neutral"],
  failed: ["Failed", "danger"],
};

function Compare({ before, after }) {
  const show = (v) => (v === undefined || v === null || v === "" ? "—" : v);
  if (after === undefined) return <span>{show(before)}</span>;
  const changed = String(before ?? "") !== String(after ?? "");
  return (
    <div className="space-y-0.5">
      <div className="text-white/40"><span className="text-[10px] font-bold uppercase">Raw </span>{show(before)}</div>
      <div className={changed ? "font-semibold" : ""}><span className="text-[10px] font-bold uppercase">Rendered </span>{show(after)}</div>
    </div>
  );
}

function Detail({ projectId, row }) {
  const [page, setPage] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { renderApi.page(projectId, row.url).then(setPage).catch((e) => setError(e.message)); }, [projectId, row.url]);
  if (error) return <p className="text-xs text-white/50">{error}</p>;
  if (!page) return <Loader2 className="h-4 w-4 animate-spin" />;
  return (
    <div className="space-y-2 text-xs">
      <div><strong>Description:</strong> <Compare before={row.raw?.description} after={row.rendered?.description} /></div>
      {row.pageErrors?.length > 0 && <p><strong>Script errors:</strong> {row.pageErrors.join(" | ")}</p>}
      {row.failedRequests?.length > 0 && <p className="break-all"><strong>Files that failed to load:</strong> {row.failedRequests.join(" | ")}</p>}
      <p><strong>Rendered text:</strong> {page.text.slice(0, 1500) || "No text"}{page.text.length > 1500 ? "…" : ""}</p>
      <p className="break-all"><strong>Links found ({page.links.length}):</strong> {page.links.slice(0, 20).map((l) => l.url).join(", ")}{page.links.length > 20 ? "…" : ""}</p>
    </div>
  );
}

/** Raw HTML against what a browser shows, for the pages checked after a crawl. `pages` = rows of a browser crawl. */
export default function RenderPanel({ projectId, pages }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState("");

  const load = useCallback(async () => {
    if (!projectId) return;
    try { setData(await renderApi.list(projectId)); setError(""); } catch (e) { setError(e.message); }
  }, [projectId]);
  useEffect(() => { setData(null); setMessage(""); setOpen(""); load(); }, [load]);

  const waiting = (data?.counts.queued || 0) + (data?.counts.rendering || 0);
  useEffect(() => {
    // Poll quickly while there is work, slowly otherwise: a crawl may finish and queue pages while this is open.
    const timer = setInterval(load, waiting ? 5000 : 30000);
    return () => clearInterval(timer);
  }, [load, waiting]);

  const run = async () => {
    setBusy(true);
    setMessage("");
    try {
      const { queued } = await renderApi.queue(projectId, pages?.length ? pages : null);
      setMessage(queued ? `${queued} pages queued for checking.` : "No crawled pages to check yet. Run a crawl first.");
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const rows = data?.rows || [];
  const { rows: pageRows, pagerProps } = usePagedList(rows, { resetKey: projectId });
  if (!projectId) return null;
  const total = Object.values(data?.counts || {}).reduce((a, b) => a + b, 0);

  return (
    <section className="space-y-3 rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-bold">JavaScript rendering (React, Next.js and similar)</h3>
          <p className="mt-0.5 text-xs text-white/45">After a crawl, up to 50 pages are checked. A browser is used only where the raw HTML is missing content. Crawl results above are not changed.</p>
        </div>
        <button type="button" className="ui-button ui-button-secondary" onClick={run} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MonitorPlay className="h-4 w-4" />} Check now
        </button>
      </header>
      {error && <div className="app-alert app-alert-error">{error}</div>}
      {message && <div className="app-alert app-alert-info">{message}</div>}
      {waiting > 0 && data.renderer && !data.renderer.running && <div className="app-alert app-alert-warning">The rendering service is not running, so waiting pages will not move.</div>}
      {total > 0 && (
        <p className="text-xs font-semibold" aria-live="polite">
          {waiting > 0 ? `Checking: ${total - waiting} of ${total} pages done` : `${total} pages checked`}
          {" · "}{data.counts.done} rendered · {data.counts.skipped} not needed · {data.counts.failed} failed
        </p>
      )}
      {!rows.length ? (
        <p className="py-4 text-center text-sm text-white/45">{data ? "Nothing checked yet. It starts when a crawl finishes." : "Loading…"}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 uppercase tracking-wide text-white/40">
                {["Page", "Result", "Title", "H1", "Words", "Links", "Schema"].map((h) => <th key={h} className="px-2 py-2">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {pageRows.map((row) => {
                const [label, tone] = STATUS[row.status] || STATUS.failed;
                return [
                  <tr key={row.url} className="border-b border-white/[0.05] align-top">
                    <td className="max-w-[260px] break-all px-2 py-2">
                      {row.rendered ? <button type="button" className="text-left underline" onClick={() => setOpen(open === row.url ? "" : row.url)}>{row.url}</button> : row.url}
                    </td>
                    <td className="max-w-[200px] px-2 py-2"><span className={`app-badge app-badge-${tone}`}>{label}</span><div className="mt-1 text-white/45">{row.reason}</div></td>
                    <td className="max-w-[220px] px-2 py-2"><Compare before={row.raw?.title} after={row.rendered?.title} /></td>
                    <td className="max-w-[220px] px-2 py-2"><Compare before={row.raw?.h1} after={row.rendered?.h1} /></td>
                    <td className="px-2 py-2"><Compare before={row.raw?.words} after={row.rendered?.words} /></td>
                    <td className="px-2 py-2"><Compare before={row.raw?.linkCount} after={row.rendered?.linkCount} /></td>
                    <td className="max-w-[180px] px-2 py-2"><Compare before={row.raw?.schemaTypes?.join(", ")} after={row.rendered?.schemaTypes?.join(", ")} /></td>
                  </tr>,
                  open === row.url && <tr key={`${row.url}-detail`}><td colSpan={7} className="bg-white/[0.03] px-3 py-3"><Detail projectId={projectId} row={row} /></td></tr>,
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager {...pagerProps} />
    </section>
  );
}
