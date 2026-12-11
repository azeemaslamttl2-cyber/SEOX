// Content Writer step 1: Keyword Difficulty Analysis. Calculated on the server (no AI); results are saved per article.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, BarChart3, History, Loader2, RefreshCw, Table2, Upload } from "lucide-react";
import { KD_COUNTRIES, defaultCountry, fetchKd, fetchKdHistory, isHomeUrl, parseBacklinkCsv, rankingUrls, startKd, waitForKd } from "../../lib/writerKd.js";

const FACTORS = [
  ["domain", "Domain strength"], ["backlinks", "Backlink strength"], ["content", "Competitor content quality"],
  ["topical", "Topical coverage"], ["onPage", "Competitor on-page SEO"], ["serp", "SERP competition"],
];
const INPUT = "w-full px-3 py-2 border border-white/10 rounded-xl text-sm focus:ring-2 focus:ring-brand-500/20 focus:border-brand-500 outline-none";
const when = (iso) => (iso ? new Date(iso).toLocaleString() : "");
const show = (value) => (value === null || value === undefined ? "Not available" : value);

function Tile({ label, value, note }) {
  const missing = value === null || value === undefined;
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="text-xs text-white/50">{label}</div>
      <div className={`mt-1 font-semibold text-white ${missing ? "text-sm text-white/40" : "text-xl"}`}>{show(value)}</div>
      {note && <div className="mt-1 text-xs text-white/50">{note}</div>}
    </div>
  );
}

export default function KdPanel({ projectId, projectDomain, articleId, ensureArticleId, keyword, competitors, value, onChange }) {
  const kd = value || {};
  const country = kd.country || defaultCountry(projectDomain);
  const otherProject = Boolean(kd.projectId && projectId && kd.projectId !== projectId);
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState(null);
  const [viewed, setViewed] = useState(null);
  const [breakdown, setBreakdown] = useState(false);
  const [csvNote, setCsvNote] = useState("");
  const [updateDifficulty, setUpdateDifficulty] = useState(false);
  const abortRef = useRef(null);
  // An article id created by Analyze itself: its arrival must not cancel the analysis just started.
  const ownIdRef = useRef(null);

  const follow = useCallback(async (ids, signal) => {
    setBusy(true);
    try {
      const finished = await waitForKd(() => fetchKd(ids), { signal });
      if (finished && !signal.aborted) setRun(finished);
    } catch (err) {
      if (!signal.aborted) setError(err.message);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  // The saved analysis of this article; nothing is recalculated by opening it.
  useEffect(() => {
    // No cleanup here: React would run it for the previous render and cancel the analysis that was just started.
    // A real change of article or project aborts below; leaving the page aborts in the effect after this one.
    if (ownIdRef.current && ownIdRef.current === articleId) {
      ownIdRef.current = null;
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRun(null); setViewed(null); setHistory(null); setError(""); setBusy(false); setCsvNote("");
    if (projectId && articleId && !otherProject) {
      fetchKd({ projectId, articleId }).then((latest) => {
        if (controller.signal.aborted) return;
        setRun(latest || null);
        if (latest?.status === "running") follow({ projectId, articleId }, controller.signal);
      }).catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    }
  }, [projectId, articleId, otherProject, follow]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const patch = (changes) => onChange({ ...kd, ...changes });

  const analyze = async () => {
    setError("");
    if (!projectId) return setError("Select a website in the top bar first: the analysis is saved per project.");
    if (!keyword.trim()) return setError("Enter the main keyword first.");
    const id = ensureArticleId();
    if (id !== articleId) ownIdRef.current = id;
    patch({ projectId, country });
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;
    setBusy(true); setViewed(null); setHistory(null);
    try {
      await startKd({
        projectId, articleId: id, keyword, country,
        competitorUrls: rankingUrls(competitors, kd.ranking),
        external: kd.external, backlinks: kd.backlinks, updateDifficulty,
      });
      await follow({ projectId, articleId: id }, controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) { setError(err.message); setBusy(false); }
    }
    return undefined;
  };

  const toggleHistory = async () => {
    if (history) { setHistory(null); setViewed(null); return; }
    try { setHistory(await fetchKdHistory({ projectId, articleId })); } catch (err) { setError(err.message); }
  };
  const openPast = async (id) => {
    try { setViewed(await fetchKd({ projectId, articleId }, id)); } catch (err) { setError(err.message); }
  };

  const readCsv = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 1_000_000) { setCsvNote("The file is larger than 1 MB."); return; }
    const parsed = parseBacklinkCsv(await file.text());
    if (parsed.error) { setCsvNote(parsed.error); return; }
    patch({ backlinks: parsed.entries });
    setCsvNote(parsed.skipped ? `${parsed.skipped} row(s) skipped.` : "");
  };

  const shown = viewed || run;
  const result = shown?.status === "done" ? shown.result : null;
  const scores = result?.scores;
  const factor = (id) => result?.factors?.[id]?.score ?? null;
  const urls = (competitors || []).map((u) => u.trim()).filter(Boolean);
  const counted = new Set(rankingUrls(competitors, kd.ranking));
  const csvCount = Object.keys(kd.backlinks || {}).length;

  return (
    <div className="ctool-card">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <h3 className="text-lg font-semibold text-white flex items-center gap-2">
          <BarChart3 className="w-5 h-5 text-brand-500" />
          Keyword Difficulty Analysis
        </h3>
        <div className="flex gap-2 flex-wrap">
          <button type="button" className="ui-button ui-button-primary" onClick={analyze} disabled={busy || otherProject}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            {busy ? "Analyzing..." : run ? "Refresh Analysis" : "Analyze KD"}
          </button>
          <button type="button" className="ui-button ui-button-secondary" onClick={toggleHistory} disabled={!run || otherProject}>
            <History className="w-4 h-4" /> View KD History
          </button>
          <button type="button" className="ui-button ui-button-secondary" onClick={() => setBreakdown((v) => !v)} disabled={!result}>
            <Table2 className="w-4 h-4" /> View Scoring Breakdown
          </button>
        </div>
      </div>

      {otherProject ? (
        <div className="app-alert app-alert-error" role="alert">
          <span>This article belongs to another website. Select that website in the top bar to analyze it.</span>
        </div>
      ) : (
        <>
          <p className="text-sm text-white/50 mb-4">
            Calculated from competitor pages and SEO data, without AI. When DataForSEO has balance, live Google results
            and its figures are used; otherwise the URLs ticked below.
          </p>

          <div className="grid gap-3 md:grid-cols-3">
            <label className="text-xs text-white/50">Country
              <select className={`${INPUT} mt-1`} value={country} onChange={(e) => patch({ country: e.target.value })}>
                {KD_COUNTRIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </label>
            <label className="text-xs text-white/50">External KD (optional, 0-100)
              <input type="number" min="0" max="100" className={`${INPUT} mt-1`} value={kd.external?.value ?? ""}
                onChange={(e) => patch({ external: { ...kd.external, value: e.target.value } })} placeholder="From your SEO tool" />
            </label>
            <label className="text-xs text-white/50">Tool it came from
              <input type="text" maxLength={60} className={`${INPUT} mt-1`} value={kd.external?.tool ?? ""}
                onChange={(e) => patch({ external: { ...kd.external, tool: e.target.value } })} placeholder="Ubersuggest, Ahrefs..." />
            </label>
          </div>

          <label className="mt-3 flex items-start gap-2 text-xs text-white/60">
            <input type="checkbox" className="mt-0.5" checked={updateDifficulty} onChange={(e) => setUpdateDifficulty(e.target.checked)} />
            <span>Ask Ubersuggest for an updated difficulty report on the next analysis. This uses your Ubersuggest monthly keyword-metrics quota and can take about 30 seconds.</span>
          </label>

          <div className="mt-4">
            <div className="text-sm font-medium text-white mb-1">Pages that rank for this keyword</div>
            <p className="text-xs text-white/50 mb-2">
              Tick only pages you have seen ranking on Google. Auto-found competitors are AI suggestions and may not rank,
              so home pages are not counted unless you tick them. At least 3 are needed.
            </p>
            {urls.length === 0 && <p className="text-xs text-white/40">Add competitor URLs above.</p>}
            {urls.map((url) => (
              <label key={url} className="flex items-center gap-2 text-xs text-white/70 py-0.5">
                <input type="checkbox" checked={counted.has(url)} onChange={(e) => patch({ ranking: { ...kd.ranking, [url]: e.target.checked } })} />
                <span className="truncate">{url}</span>
                {isHomeUrl(url) && <span className="text-white/40 shrink-0">home page</span>}
              </label>
            ))}
          </div>

          <div className="mt-3 flex items-center gap-2 flex-wrap text-xs text-white/50">
            <label className="ui-button ui-button-secondary cursor-pointer">
              <Upload className="w-4 h-4" /> Upload backlink CSV
              <input type="file" accept=".csv,text/csv" className="hidden" onChange={readCsv} />
            </label>
            <span>{csvCount ? `${csvCount} row(s) loaded` : "Optional: url or domain, referring domains"}</span>
            {csvCount > 0 && <button type="button" className="ui-button ui-button-secondary" onClick={() => patch({ backlinks: {} })}>Remove</button>}
            {csvNote && <span className="text-amber-500">{csvNote}</span>}
          </div>

          {error && <div className="app-alert app-alert-error mt-4" role="alert"><AlertCircle className="w-4 h-4" /><span>{error}</span></div>}
          {busy && <div className="app-alert app-alert-info mt-4" role="status"><span>Collecting SEO data, analyzing competitors and calculating difficulty. This can take a few minutes.</span></div>}
          {!busy && shown?.status === "failed" && <div className="app-alert app-alert-error mt-4" role="alert"><span>The analysis failed: {shown.error}</span></div>}

          {history && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-xs text-white/70">
                <thead><tr className="text-left text-white/50"><th className="py-1">Analyzed</th><th>Keyword</th><th>Country</th><th>KD</th><th /></tr></thead>
                <tbody>
                  {history.map((item) => (
                    <tr key={item.id} className="border-t border-white/10">
                      <td className="py-1">{when(item.createdAt)}</td><td>{item.keyword}</td><td>{item.country}</td>
                      <td>{item.status === "done" ? show(item.overall) : item.status}</td>
                      <td className="text-right">{item.status === "done" && <button type="button" className="ui-button ui-button-secondary" onClick={() => openPast(item.id)}>View</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {result && (
            <div className="mt-4 space-y-4">
              {viewed && <div className="app-alert app-alert-info justify-between"><span>Showing the analysis from {when(viewed.createdAt)}.</span><button type="button" className="ui-button ui-button-secondary" onClick={() => setViewed(null)}>Show latest</button></div>}
              {!viewed && keyword.trim() && result.keyword.toLowerCase() !== keyword.replace(/\s+/g, " ").trim().toLowerCase() && (
                <div className="app-alert app-alert-info"><span>The keyword has changed since this analysis. Refresh it.</span></div>
              )}
              {result.message && <div className="app-alert app-alert-error" role="alert"><span>{result.message}</span></div>}
              {result.ubersuggest && result.ubersuggest.status !== "ok" && (
                <div className={`app-alert ${result.ubersuggest.status === "not_connected" ? "app-alert-info" : "app-alert-error"}`} role="status">
                  <span>
                    {result.ubersuggest.message}
                    {result.ubersuggest.retained ? " The last successful Ubersuggest values are shown." : ""}{" "}
                    {["not_connected", "reauth_required"].includes(result.ubersuggest.status) && <Link to="/settings?tab=ubersuggest" className="font-semibold underline">Open Ubersuggest settings</Link>}
                  </span>
                </div>
              )}

              <div className="text-sm text-white/70">
                Keyword: <strong className="text-white">{result.keyword}</strong> · {result.country} · Last updated {when(shown.finishedAt)}
              </div>

              <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
                <Tile label="AI Smart SEO KD (overall)" value={scores.overall} note={scores.overall === null ? null : `${scores.band}${scores.provisional ? " · provisional" : ""}`} />
                <Tile label="External KD" value={result.externalKd?.value ?? null} note={result.externalKd ? `${result.externalKd.source}${result.externalKd.retrievedAt ? ` · ${when(result.externalKd.retrievedAt)}` : ""}${result.externalKd.retained ? " · last successful result" : ""}` : null} />
                <Tile label="Confidence" value={scores.overall === null ? null : scores.confidence} note={`${scores.coverage}% of the weighting measured`} />
                <Tile label="Content difficulty" value={scores.contentDifficulty} />
                <Tile label="Competitor difficulty" value={scores.competitorDifficulty} />
                <Tile label="SERP competition" value={scores.serpCompetition} />
                <Tile label="Domain strength" value={factor("domain")} />
                <Tile label="Backlink strength" value={factor("backlinks")} />
                <Tile label="Competitor content quality" value={factor("content")} />
                <Tile label="Topical coverage" value={factor("topical")} />
                <Tile label="Competitor on-page SEO" value={factor("onPage")} />
                <Tile label="Search volume" value={result.volume} />
                <Tile label="CPC (USD)" value={result.cpc} />
                <Tile label="Paid difficulty" value={result.ubersuggest?.data?.paidDifficulty ?? null} note={result.ubersuggest?.data?.paidDifficulty != null ? "Ubersuggest" : null} />
                <Tile label="Data provider" value={result.ubersuggest?.data ? "Ubersuggest" : null} note={result.ubersuggest?.data ? `Updated ${when(result.ubersuggest.data.retrievedAt)}${result.ubersuggest.cached ? " · reused (under 6 hours old)" : ""}${result.ubersuggest.data.difficultyUpdated ? " · difficulty report updated" : ""}` : null} />
              </div>

              {result.gsc && (
                <div className="text-xs text-white/50">
                  Search Console, last {result.gsc.windowDays} days (context only): {result.gsc.clicks} clicks, {result.gsc.impressions} impressions, position {result.gsc.position}.
                </div>
              )}

              <div>
                <div className="text-sm font-medium text-white mb-1">Why this score</div>
                <ul className="list-disc pl-5 text-xs text-white/70 space-y-1">
                  {result.explanation.map((line) => <li key={line}>{line}</li>)}
                </ul>
              </div>

              {breakdown && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-white/70">
                    <thead><tr className="text-left text-white/50"><th className="py-1">Factor</th><th>Score</th><th>Agreed weight</th><th>Counted as</th><th>Source or reason</th></tr></thead>
                    <tbody>
                      {FACTORS.map(([id, label]) => (
                        <tr key={id} className="border-t border-white/10">
                          <td className="py-1">{label}</td><td>{show(factor(id))}</td><td>{result.weights?.[id]}%</td>
                          <td>{scores.weights?.[id] ? `${scores.weights[id]}%` : "-"}</td>
                          <td>{result.factors[id].source || result.factors[id].reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="text-xs text-white/40 mt-1">Calculation version {result.version}</div>
                </div>
              )}

              <div>
                <div className="text-sm font-medium text-white mb-1">
                  Competitors ({result.competitorListSource === "serp" ? "live Google results" : "URLs you ticked"})
                </div>
                <ul className="text-xs text-white/70 space-y-0.5">
                  {result.competitors.map((c) => (
                    <li key={c.url} className="break-all">{c.url} — {c.readable ? `${c.words} words` : `not read: ${c.error}`}</li>
                  ))}
                </ul>
              </div>

              {result.supporting.length > 0 && (
                <div>
                  <div className="text-sm font-medium text-white mb-1">Supporting keywords</div>
                  <div className="flex flex-wrap gap-1.5">
                    {result.supporting.map((item) => (
                      <span key={item.keyword} className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1 text-xs text-white/70" title={item.source}>
                        {item.keyword} <span className="text-white/40">{item.source}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {result.entities.length > 0 && (
                <div>
                  <div className="text-sm font-medium text-white mb-1">Relevant entities</div>
                  <div className="flex flex-wrap gap-1.5">
                    {result.entities.map((item) => (
                      <span key={item.entity} className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1 text-xs text-white/70">{item.entity}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
