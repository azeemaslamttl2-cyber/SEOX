import { useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { getSessionToken } from "../../lib/authSession.js";
import { useTechSeoToolResult } from "../../hooks/useTechSeoToolResult.js";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../Pager.jsx";
import {
  COUNTRIES, MAX_COMPETITORS, collectCompetitors, defaultCountry, keywordCoverage, measureTerms, serpErrorMessage,
} from "../../lib/semanticCompetitors.js";

const EMPTY = { rows: [] };
const CONCURRENCY = 2;
const field = "rounded-lg border border-white/10 bg-ink-900 px-3 py-2 text-[13px] text-white/80 outline-none focus:border-brand-500/60";
const th = "pb-2 pr-3 text-[10px] font-bold uppercase tracking-wider text-white/40";

async function searchGoogle(keyword, country) {
  const response = await fetch("/api/proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${getSessionToken()}` },
    body: JSON.stringify({ service: "dataforseo", action: "serp_organic", keyword, location_name: country, language_code: "en", depth: 10 }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(serpErrorMessage(response.status, payload));
  return payload.results || [];
}

async function askAi(projectId, keyword, country) {
  const response = await fetch("/api/semantic-competitors", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${getSessionToken()}` },
    body: JSON.stringify({ projectId, keyword, country }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `AI request failed (HTTP ${response.status})`);
  return payload;
}

/** `measurePage(url)` runs the same analysis as the audit and returns { seoScore, semanticScore, text }. */
export default function SemanticCompetitors({ project, projectUrl, audit, measurePage, active }) {
  const { result: saved, saveResult, persistenceError, savedStatus } = useTechSeoToolResult({ toolKey: "semanticCompetitors", project, projectUrl, emptyResult: EMPTY });
  const [keyword, setKeyword] = useState("");
  const [country, setCountry] = useState("United States");
  const [progress, setProgress] = useState("");
  const [failure, setFailure] = useState(null);
  const autoRanRef = useRef(false);

  useEffect(() => {
    setKeyword(audit.targetKeyword || "");
    setCountry(defaultCountry(projectUrl));
  }, [projectUrl, audit.targetKeyword]);

  const hasAudit = Boolean(audit.url && audit.relevantKeywords?.length);
  const busy = Boolean(progress);

  async function compare(search, searchCountry) {
    setFailure(null);
    try {
      if (!search) throw new Error("Enter the keyword to search for.");
      setProgress("Finding competitors…");
      const found = await collectCompetitors({
        ownUrl: audit.url,
        searchGoogle: () => searchGoogle(search, searchCountry),
        askAi: () => askAi(project?.id, search, searchCountry),
      });
      const { competitors, ownPosition } = found;

      const terms = [...new Set([search, ...audit.relevantKeywords.map((k) => k.keyword)].map((t) => t.toLowerCase()).filter(Boolean))];
      const measure = async (url) => {
        const page = await measurePage(url);
        return { seoScore: page.seoScore, semanticScore: page.semanticScore, ...measureTerms(page.text, terms) };
      };

      // Your page is measured the same way at the same moment, so the comparison is like for like.
      setProgress("Measuring your page…");
      const own = { url: audit.url, position: ownPosition, ...(await measure(audit.url)) };

      const rows = new Array(competitors.length);
      let next = 0;
      let done = 0;
      setProgress(`Measuring competitor pages… 0 of ${competitors.length}`);
      await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        while (next < competitors.length) {
          const index = next++;
          const competitor = competitors[index];
          try {
            rows[index] = { ...competitor, ...(await measure(competitor.url)) };
          } catch (err) {
            rows[index] = { ...competitor, error: String(err?.message || "Could not fetch this page").slice(0, 160) };
          }
          setProgress(`Measuring competitor pages… ${++done} of ${competitors.length}`);
        }
      }));

      if (rows.every((row) => row.error)) {
        throw Object.assign(new Error("None of the competitor pages could be fetched."), { reasons: rows.map((row) => [row.url, row.error]) });
      }
      await saveResult({
        source: found.source, provider: found.provider || "", googleError: found.googleError || "",
        keyword: search, country: searchCountry, checkedAt: new Date().toISOString(), terms, own, rows,
      });
    } catch (err) {
      setFailure({ message: err?.message || "Could not compare competitors.", reasons: err?.reasons || [] });
    } finally {
      setProgress("");
    }
  }

  // Collect automatically the first time the tab is opened for a website with nothing saved. Not on a failed lookup:
  // "nothing saved" is unknown then, and a repeat search costs money.
  useEffect(() => {
    if (!active || !hasAudit || savedStatus !== "empty" || autoRanRef.current) return;
    autoRanRef.current = true;
    compare(audit.targetKeyword || audit.relevantKeywords[0].keyword, defaultCountry(projectUrl));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, hasAudit, savedStatus]);

  const data = saved?.rows?.length ? saved : null;
  const maxMatches = data ? Math.max(1, data.own.matches, ...data.rows.map((r) => r.matches || 0)) : 1;
  const table = data
    ? [{ ...data.own, isOwn: true }, ...data.rows].sort((a, b) => (a.position ?? 999) - (b.position ?? 999) || (a.isOwn ? -1 : b.isOwn ? 1 : 0))
    : [];
  const coverage = data ? keywordCoverage(data.terms, data.own.perTerm, data.rows) : [];
  const { rows: tableRows, pagerProps: tablePager } = usePagedList(table, { resetKey: String(table.length) });
  const { rows: coverageRows, pagerProps: coveragePager } = usePagedList(coverage, { resetKey: String(coverage.length) });

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-4 py-3 text-[12px] leading-relaxed text-white/60">
        <strong className="text-white/80">Where this data comes from:</strong> competitors are collected automatically. First choice is a live
        Google search of the top {MAX_COMPETITORS} through DataForSEO. If that is unavailable, your active AI provider suggests competitor websites
        (suggestions, not Google rankings). Either way, words, keyword counts and scores are measured by fetching each page. Nothing is estimated.
      </div>

      {!hasAudit && <p className="text-sm text-white/45">Run Analyze first, then compare competitors.</p>}

      {hasAudit && (
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${field} min-w-[160px] flex-1`} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="Keyword" aria-label="Keyword" />
          <select className={field} value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country">
            {COUNTRIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button type="button" className="ui-button ui-button-primary" disabled={busy} onClick={() => compare(keyword.trim(), country)}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> {data ? "Refresh" : "Get competitor data"}
          </button>
        </div>
      )}

      {busy && <p className="flex items-center gap-2 text-sm text-white/60" role="status"><Loader2 className="h-4 w-4 animate-spin" /> {progress}</p>}
      {persistenceError && <p className="app-alert app-alert-error">{persistenceError}</p>}

      {failure && !busy && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[13px] text-white/80" role="alert">
          <div className="font-bold">Why the result is not showing: {failure.message}</div>
          <ul className="mt-2 space-y-1 text-[12px] text-white/65">
            {failure.reasons.map(([source, why]) => (
              <li key={source}><span className="font-semibold">{source}:</span> {why}</li>
            ))}
          </ul>
          {data && <p className="mt-2 text-[12px] text-white/50">The last successful comparison is still shown below.</p>}
        </div>
      )}

      {data?.source === "ai" && !busy && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-[12px] text-white/70">
          <strong>These are AI suggestions, not Google rankings.</strong> Google search was not available: {data.googleError}
        </div>
      )}

      {data && (
        <>
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-white/50">
              Relevant words &amp; score {data.source === "google" ? "per position in Google" : "per competitor page"}
            </h4>
            <p className="mb-3 mt-1 text-[11px] text-white/40">
              {data.source === "google" ? `Source: Google (${data.country}) via DataForSEO` : data.source === "ai" ? `Source: competitors suggested by ${data.provider} AI for ${data.country}` : "Source: URLs entered by hand"}
              {`, keyword "${data.keyword}"`}
              {` · pages fetched ${new Date(data.checkedAt).toLocaleString()}`}
              {data.source === "google" && data.own.position == null ? " · your site is not in the top 10" : ""}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-[12px]">
                <thead>
                  <tr className="border-b border-white/[0.08] text-left">
                    <th className={th}>Position</th>
                    <th className={th}>Page</th>
                    <th className={`${th} text-right`}>Total words</th>
                    <th className={`${th} w-[220px]`}>Relevant words</th>
                    <th className={`${th} text-right`}>SEO</th>
                    <th className={`${th} text-right`}>Semantic</th>
                  </tr>
                </thead>
                <tbody>
                  {tableRows.map((row) => (
                    <tr key={row.url} className={`border-b border-white/[0.04] ${row.isOwn ? "bg-blue-500/10" : "hover:bg-white/[0.02]"}`}>
                      <td className="py-2.5 pr-3 font-semibold text-white/70">{row.position ?? "—"}</td>
                      <td className="max-w-[320px] py-2.5 pr-3">
                        <a href={row.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-white/80 hover:underline" title={row.url}>
                          <span className="truncate">{row.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                        {row.isOwn && <span className="text-[10px] font-bold uppercase text-blue-400">Your page</span>}
                      </td>
                      {row.error ? (
                        <td colSpan={4} className="py-2.5 text-white/40">Could not measure: {row.error}</td>
                      ) : (
                        <>
                          <td className="py-2.5 pr-3 text-right tabular-nums text-white/70">{row.words.toLocaleString()}</td>
                          <td className="py-2.5 pr-3">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                                <div className="h-full rounded-full" style={{ width: `${(row.matches / maxMatches) * 100}%`, backgroundColor: "#2a78d6" }} />
                              </div>
                              <span className="w-10 text-right tabular-nums text-white/80">{row.matches}</span>
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 text-right font-semibold tabular-nums text-white/80">{row.seoScore}</td>
                          <td className="py-2.5 text-right font-semibold tabular-nums text-white/80">{row.semanticScore}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pager {...tablePager} className="mt-2" />
            </div>
          </div>

          <div>
            <h4 className="mb-3 text-xs font-bold uppercase tracking-wider text-white/50">Relevancy of every keyword</h4>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-[12px]">
                <thead>
                  <tr className="border-b border-white/[0.08] text-left">
                    <th className={th}>Keyword</th>
                    <th className={`${th} text-right`}>Your page</th>
                    <th className={`${th} text-right`}>Competitor average</th>
                    <th className={`${th} text-right`}>Competitors using it</th>
                  </tr>
                </thead>
                <tbody>
                  {coverageRows.map((row) => (
                    <tr key={row.term} className="border-b border-white/[0.04] hover:bg-white/[0.02]">
                      <td className="py-2 pr-3 font-semibold text-white/80">{row.term}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-white/70">{row.yours}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-white/70">{row.average}</td>
                      <td className="py-2 text-right tabular-nums text-white/70">{row.of ? `${row.usedBy} of ${row.of}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Pager {...coveragePager} className="mt-2" />
            </div>
            <p className="mt-2 text-[11px] text-white/40">Numbers are how many times each keyword appears in a page's visible text. "Relevant words" above is their total.</p>
          </div>
        </>
      )}
    </div>
  );
}
