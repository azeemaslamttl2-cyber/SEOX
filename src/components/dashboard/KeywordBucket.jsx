import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { FolderOpen, Hash, Loader2, RefreshCw } from "lucide-react";
import { GSC_BUCKET_KINDS, buildGscBucketList } from "../../lib/keywordBucketLists.js";

const ENDPOINT = "/api/keywords/bucket";
const MAX_GSC_ROWS = 500;
const TABS = [
  { id: "ai", label: "AI Keywords" },
  ...Object.entries(GSC_BUCKET_KINDS).map(([id, c]) => ({ id, label: c.label })),
  { id: "saved", label: "Saved" },
];

const formatVolume = (value) => (Number(value) > 0 ? Number(value).toLocaleString() : "--");
const formatCpc = (value) => (Number(value) > 0 ? `$${Number(value).toFixed(2)}` : "--");

const COMPETITION_STYLE = {
  LOW: "bg-emerald-500/10 text-emerald-300",
  MEDIUM: "bg-amber-500/10 text-amber-300",
  HIGH: "bg-red-500/10 text-red-300",
};

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success === false) throw new Error(data.error || data.message || "Keyword bucket request failed.");
  return data;
}

/**
 * Dashboard Keyword Bucket: keywords generated with DeepSeek for the selected project's website,
 * saved in MySQL per project. Loads the saved set on open, generates once automatically when the
 * project has none, and can be regenerated manually.
 */
export default function KeywordBucket({ project }) {
  const projectId = String(project?.id || project?.project_id || "");
  const domain = String(project?.domain || project?.url || "");
  const [bucket, setBucket] = useState(null);
  const [status, setStatus] = useState("loading"); // loading | generating | ready | empty | error
  const [error, setError] = useState("");
  const [tab, setTab] = useState("ai");
  const [savedList, setSavedList] = useState([]); // keywords added from AI Keyword Recommendations
  const currentProject = useRef("");
  const bucketRef = useRef(null); // a failed regenerate keeps the previous list
  currentProject.current = projectId;
  bucketRef.current = bucket;

  const generate = useCallback(async () => {
    const forProject = projectId;
    setStatus("generating");
    setError("");
    try {
      const data = await readJson(
        await fetch(ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project_id: forProject, domain }),
        })
      );
      if (currentProject.current !== forProject) return;
      setBucket(data);
      setStatus("ready");
    } catch (err) {
      if (currentProject.current !== forProject) return;
      setError(err?.message || "Could not generate keywords.");
      setStatus(bucketRef.current ? "ready" : "error");
    }
  }, [projectId, domain]);

  useEffect(() => {
    if (!projectId) {
      setBucket(null);
      setStatus("empty");
      return undefined;
    }
    let cancelled = false;
    setBucket(null);
    setError("");
    setStatus("loading");
    (async () => {
      try {
        const data = await readJson(await fetch(`${ENDPOINT}?project_id=${encodeURIComponent(projectId)}`));
        if (cancelled) return;
        if (data.found) {
          setBucket(data);
          setStatus("ready");
        } else if (domain) {
          generate(); // nothing saved for this project yet: fill it automatically, once
        } else {
          setStatus("empty");
        }
      } catch (err) {
        if (cancelled) return;
        setError(err?.message || "Could not load saved keywords.");
        setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
    // generate is intentionally excluded: it changes with domain, and a domain edit must not re-trigger loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    setSavedList([]);
    if (!projectId) return undefined;
    let cancelled = false;
    fetch(`/api/keywords/ai-research?view=saved&project_id=${encodeURIComponent(projectId)}`)
      .then((response) => response.json())
      .then((data) => {
        if (!cancelled && Array.isArray(data?.keywords)) setSavedList(data.keywords);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const removeSaved = async (keyword) => {
    const forProject = projectId;
    try {
      const response = await fetch("/api/keywords/ai-research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "removeKeyword", project_id: forProject, keyword }),
      });
      if (response.ok && currentProject.current === forProject) setSavedList((list) => list.filter((item) => item.keyword !== keyword));
    } catch {
      // The row simply stays; the user can try again.
    }
  };

  const keywords = bucket?.keywords || [];
  const busy = status === "loading" || status === "generating";

  // New / Low Hanging / Lost come from the Search Console snapshots those pages save on the project.
  const projectData = project?.project_data || project?.projectData;
  const gscLists = useMemo(
    () => Object.fromEntries(Object.keys(GSC_BUCKET_KINDS).map((kind) => [kind, buildGscBucketList(projectData, kind)])),
    [projectData]
  );
  const isAi = tab === "ai";
  const isSaved = tab === "saved";
  const gscConfig = GSC_BUCKET_KINDS[tab];
  const gscList = gscLists[tab];
  const isLost = tab === "lost";
  const countFor = (id) => (id === "ai" ? keywords.length : id === "saved" ? savedList.length : gscLists[id]?.rows.length || 0);
  const shownRows = gscList ? gscList.rows.slice(0, MAX_GSC_ROWS) : [];

  return (
    <div className="mt-6 overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
      <div className="flex flex-wrap items-center gap-3 border-b border-white/10 px-6 py-4">
        <Hash className="h-5 w-5 text-brand-400" />
        <h3 className="font-display text-sm font-bold">Keyword Bucket</h3>
        <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-bold text-white/50">{countFor(tab)}</span>
        {isAi && bucket?.generated_at && (
          <span className="text-[11px] text-white/35">
            Generated {new Date(bucket.generated_at).toLocaleString()}
            {bucket.saved === false ? " · not saved" : ""} · estimates by DeepSeek
          </span>
        )}
        {!isAi && !isSaved && gscList?.hasData && gscList.fetchedAt && (
          <span className="text-[11px] text-white/35">Search Console · updated {new Date(gscList.fetchedAt).toLocaleString()}</span>
        )}
        {isAi && (
          <button
            type="button"
            onClick={generate}
            disabled={busy || !domain}
            className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-brand-500/30 bg-brand-500/10 px-3.5 py-1.5 text-xs font-semibold text-brand-300 transition-all hover:bg-brand-500/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {status === "generating" ? "Generating..." : "Regenerate"}
          </button>
        )}
      </div>

      <div role="tablist" aria-label="Keyword bucket" className="kb-tabs">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className="kb-btn-tab"
          >
            {item.label} <span className="kb-tab-count">{countFor(item.id)}</span>
          </button>
        ))}
      </div>

      {isAi && error && (
        <div className="border-b border-white/10 bg-red-500/[0.06] px-6 py-2.5 text-xs text-red-300">
          {error}{" "}
          {/not configured/i.test(error) && (
            <Link to="/settings" className="font-semibold underline">
              Open Settings
            </Link>
          )}
        </div>
      )}

      {isAi && keywords.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[#171a2b] text-[10px] uppercase tracking-wider text-white/40">
              <tr>
                <th className="px-6 py-2 font-semibold">Keyword</th>
                <th className="px-3 py-2 text-right font-semibold">Est. volume</th>
                <th className="px-3 py-2 text-right font-semibold">Est. CPC</th>
                <th className="px-6 py-2 text-right font-semibold">Competition</th>
              </tr>
            </thead>
            <tbody>
              {keywords.map((item) => (
                <tr key={item.keyword} className="border-t border-white/5">
                  <td className="px-6 py-2 text-white/80">{item.keyword}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-white/60">{formatVolume(item.search_volume)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-white/60">{formatCpc(item.cpc)}</td>
                  <td className="px-6 py-2 text-right">
                    {item.competition ? (
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${COMPETITION_STYLE[item.competition] || "bg-white/5 text-white/50"}`}>
                        {item.competition}
                      </span>
                    ) : (
                      <span className="text-white/30">--</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {isAi && keywords.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03]">
            {busy ? <Loader2 className="h-7 w-7 animate-spin text-white/30" /> : <FolderOpen className="h-7 w-7 text-white/20" />}
          </div>
          <p className="mt-4 text-sm font-medium text-white/50">
            {status === "loading"
              ? "Loading keywords..."
              : status === "generating"
                ? "Generating keywords for this project with DeepSeek..."
                : domain
                  ? "No keywords yet"
                  : "Select a project with a website to generate keywords"}
          </p>
        </div>
      )}

      {!isAi && !isSaved && shownRows.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[#171a2b] text-[10px] uppercase tracking-wider text-white/40">
              <tr>
                <th className="px-6 py-2 font-semibold">Keyword</th>
                <th className="px-3 py-2 text-right font-semibold">{isLost ? "Prev. clicks" : "Clicks"}</th>
                <th className="px-3 py-2 text-right font-semibold">{isLost ? "Prev. impressions" : "Impressions"}</th>
                <th className="px-6 py-2 text-right font-semibold">{isLost ? "Prev. position" : "Position"}</th>
              </tr>
            </thead>
            <tbody>
              {shownRows.map((row) => {
                const position = isLost ? row.prevPosition : row.position;
                return (
                  <tr key={row.keyword} className="border-t border-white/5">
                    <td className="px-6 py-2 text-white/80">{row.keyword}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-white/60">{(isLost ? row.prevClicks : row.clicks).toLocaleString()}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-white/60">{(isLost ? row.prevImpressions : row.impressions).toLocaleString()}</td>
                    <td className="px-6 py-2 text-right tabular-nums text-white/60">{position ? position.toFixed(1) : "--"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {gscList.rows.length > MAX_GSC_ROWS && (
            <p className="border-t border-white/5 px-6 py-2 text-[11px] text-white/40">
              Showing the top {MAX_GSC_ROWS} of {gscList.rows.length.toLocaleString()}.{" "}
              <Link to={gscConfig.path} className="font-semibold underline">View all</Link>
            </p>
          )}
        </div>
      )}

      {!isAi && !isSaved && shownRows.length === 0 && (
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03]">
            <FolderOpen className="h-7 w-7 text-white/20" />
          </div>
          <p className="mt-4 text-sm font-medium text-white/50">
            {gscList?.hasData ? gscConfig.empty : `No ${gscConfig.label} data saved for this project yet`}
          </p>
          {!gscList?.hasData && (
            <>
              <p className="mt-1 max-w-sm text-xs text-white/35">
                Open {gscConfig.label} once to load the Search Console data for this project. It is saved and shown here afterwards.
              </p>
              <Link
                to={gscConfig.path}
                className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-brand-500/30 bg-brand-500/10 px-4 py-2 text-xs font-semibold text-brand-300 transition-all hover:bg-brand-500/20"
              >
                Open {gscConfig.label}
              </Link>
            </>
          )}
        </div>
      )}

      {isSaved && savedList.length > 0 && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[#171a2b] text-[10px] uppercase tracking-wider text-white/40">
              <tr>
                <th className="px-6 py-2 font-semibold">Keyword</th>
                <th className="px-3 py-2 font-semibold">Intent</th>
                <th className="px-3 py-2 font-semibold">Priority</th>
                <th className="px-3 py-2 font-semibold">Seed</th>
                <th className="px-6 py-2 text-right font-semibold"><span className="sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {savedList.map((item) => (
                <tr key={item.keyword} className="border-t border-white/5">
                  <td className="px-6 py-2 text-white/80">{item.keyword}</td>
                  <td className="px-3 py-2 text-white/60">{item.intent || "--"}</td>
                  <td className="px-3 py-2 text-white/60">{item.priority || "--"}</td>
                  <td className="px-3 py-2 text-white/40">{item.seed || "--"}</td>
                  <td className="px-6 py-2 text-right">
                    <button type="button" onClick={() => removeSaved(item.keyword)} className="ui-button ui-button-tertiary" aria-label={`Remove ${item.keyword}`}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {isSaved && savedList.length === 0 && (
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03]">
            <FolderOpen className="h-7 w-7 text-white/20" />
          </div>
          <p className="mt-4 text-sm font-medium text-white/50">No saved keywords for this project yet</p>
          <p className="mt-1 max-w-sm text-xs text-white/35">Use Add to Keyword List in the AI Keyword Recommendations on the Keyword Research page.</p>
          <Link
            to="/keywords/research"
            className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-brand-500/30 bg-brand-500/10 px-4 py-2 text-xs font-semibold text-brand-300 transition-all hover:bg-brand-500/20"
          >
            Open Keyword Research
          </Link>
        </div>
      )}
    </div>
  );
}
