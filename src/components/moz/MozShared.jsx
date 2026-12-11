import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Download, Loader2, RefreshCw } from "lucide-react";
import ProvenanceBadge from "../ProvenanceBadge.jsx";
import Pager from "../Pager.jsx";
import { usePagedList } from "../../hooks/usePagedList.js";
import { mozData, toCsv, when } from "../../lib/mozApi.js";
import { downloadTextFile } from "../../lib/techSeoTools.js";

export const inputClass = "w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm outline-none focus:border-brand-500/60";

/**
 * One Moz request on screen. Opening it shows what is already saved (spends nothing); `fetchNow` asks Moz when needed.
 * A late answer for a previous website or project is ignored.
 */
export function useMozQuery(action, projectId, input) {
  const key = JSON.stringify([action, projectId, input]);
  const [state, setState] = useState({ key, result: null, loading: false, error: "", code: "" });
  // Only the newest request may write: an earlier, slower answer must not replace a later one.
  const seq = useRef(0);

  const call = useCallback(async (options) => {
    if (!input) return;
    const mine = ++seq.current;
    setState((s) => ({ key, result: s.key === key ? s.result : null, loading: true, error: "", code: "" }));
    try {
      const result = await mozData.run(action, { projectId, input, ...options });
      if (seq.current === mine) setState({ key, result, loading: false, error: "", code: "" });
    } catch (e) {
      // Looking at saved results must not shout about a missing token; asking for new ones must.
      if (seq.current === mine) setState((s) => ({ ...s, loading: false, error: options.cacheOnly ? "" : e.message, code: e.code }));
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { call({ cacheOnly: true }); }, [call]);

  const current = state.key === key ? state : { result: null, loading: false, error: "", code: "" };
  return { ...current, fetchNow: () => call({}), refresh: () => call({ refresh: true }) };
}

export function MozError({ error }) {
  if (!error) return null;
  return (
    <div className="app-alert app-alert-error">
      <span>{error} <Link to="/settings/general?tab=moz" className="font-semibold underline">Moz settings</Link></span>
    </div>
  );
}

/** Where the numbers came from and how old they are. Every Moz result carries this line. */
export function SourceLine({ result, onRefresh, loading }) {
  if (!result) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-white/45">
        <ProvenanceBadge status={result.stale ? "STALE" : "VERIFIED_API"} label={result.stale ? "Moz API · out of date" : "Moz API"} />
        <span>Last updated {when(result.fetchedAt)}</span>
        <span>· {result.cached ? "saved copy, no rows used" : `${result.rowsUsed} Moz rows used`}</span>
        {onRefresh && (
          <button type="button" className="ui-button ui-button-secondary" disabled={loading} onClick={onRefresh}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh from Moz
          </button>
        )}
        <a href="https://moz.com" target="_blank" rel="noreferrer" className="underline">Data from Moz</a>
      </div>
      {result.warning && <div className="app-alert app-alert-warning">{result.warning}</div>}
    </div>
  );
}

export function FetchButton({ onClick, loading, disabled, children }) {
  return (
    <button type="button" className="ui-button ui-button-primary" onClick={onClick} disabled={loading || disabled}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" />} {children}
    </button>
  );
}

export function Tile({ label, value, hint }) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-3">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-white/40">{label}</div>
      <div className={`mt-1 font-bold ${value === "Not available" ? "text-sm text-white/35" : "text-xl"}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[10px] text-white/35">{hint}</div>}
    </div>
  );
}

/** Search, sort, page and export for any Moz list. columns: { key, label, render? } */
export function MozTable({ columns, rows, fileName, empty = "Moz returned no results." }) {
  const [text, setText] = useState("");
  const [sort, setSort] = useState({ key: "", direction: -1 });
  const needle = text.trim().toLowerCase();
  let shown = needle ? rows.filter((r) => columns.some((c) => String(r[c.key] ?? "").toLowerCase().includes(needle))) : rows;
  if (sort.key) {
    shown = [...shown].sort((a, b) => {
      const x = a[sort.key], y = b[sort.key];
      // Missing values go last either way round.
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (typeof x === "number" ? x - y : String(x).localeCompare(String(y))) * sort.direction;
    });
  }
  const { rows: page, pagerProps } = usePagedList(shown, { resetKey: `${needle}|${sort.key}|${sort.direction}|${rows.length}` });
  if (!rows.length) return <p className="py-6 text-center text-sm text-white/45">{empty}</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${inputClass} max-w-xs`} value={text} onChange={(e) => setText(e.target.value)} placeholder="Search these results" aria-label="Search these results" />
        <button type="button" className="ui-button ui-button-secondary" onClick={() => downloadTextFile(fileName, toCsv(columns, shown), "text/csv;charset=utf-8")}>
          <Download className="h-3.5 w-3.5" /> Export CSV
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-white/10 text-[11px] uppercase tracking-wide text-white/40">
              {columns.map((c) => (
                <th key={c.key} className="px-2 py-2">
                  <button type="button" onClick={() => setSort((s) => ({ key: c.key, direction: s.key === c.key ? -s.direction : -1 }))}>
                    {c.label}{sort.key === c.key ? (sort.direction < 0 ? " ↓" : " ↑") : ""}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {page.map((row, i) => (
              <tr key={i} className="border-b border-white/[0.05] align-top">
                {columns.map((c) => (
                  <td key={c.key} className="max-w-[320px] break-words px-2 py-2">
                    {c.render ? c.render(row) : row[c.key] === null || row[c.key] === undefined ? <span className="text-white/35">Not available</span> : String(row[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager {...pagerProps} />
    </div>
  );
}
