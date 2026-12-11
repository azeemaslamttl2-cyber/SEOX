import { useEffect, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Card } from "../gtmetrix/ui.jsx";
import { useSelectedProjectDomain } from "../../hooks/useSelectedProjectDomain.js";
import { mozData, projectIdOf, show, when } from "../../lib/mozApi.js";
import { FetchButton, MozError, MozTable, SourceLine, Tile, inputClass, useMozQuery } from "./MozShared.jsx";

const TABS = [["overview", "Overview"], ["backlinks", "Backlinks"], ["domains", "Linking domains"], ["anchors", "Anchor text"], ["competitors", "Competitors"], ["ai", "AI analysis"]];
const DA_NOTE = "Domain Authority, Page Authority and Spam Score are Moz's predictive scores. They are not Google ranking factors.";

const link = (url) => (url ? <a className="underline" href={`https://${url.replace(/^https?:\/\//, "")}`} target="_blank" rel="noreferrer nofollow">{url}</a> : <span className="text-white/35">Not available</span>);
const select = (label, value, onChange, options) => (
  <label className="text-xs text-white/55">{label}
    <select className={`${inputClass} mt-1`} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  </label>
);

function Overview({ site, projectId }) {
  const metrics = useMozQuery("site-metrics", projectId, site && { query: site });
  const brand = useMozQuery("brand-authority", projectId, site && { query: site });
  const history = useMozQuery("history", projectId, site && { query: site, metrics: ["domain_authority"] });
  const [snapshots, setSnapshots] = useState([]);
  useEffect(() => {
    if (projectId) mozData.snapshots(projectId).then((r) => setSnapshots(r.snapshots)).catch(() => setSnapshots([]));
  }, [projectId, metrics.result?.fetchedAt, brand.result?.fetchedAt]);
  const m = metrics.result?.data?.metrics;
  return (
    <div className="space-y-4">
      <Card title="Website authority" subtitle={DA_NOTE} action={<FetchButton loading={metrics.loading || brand.loading} onClick={() => { metrics.fetchNow(); brand.fetchNow(); }}>Get Moz metrics (2 rows)</FetchButton>}>
        <div className="space-y-3">
          <MozError error={metrics.error || brand.error} />
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Tile label="Domain Authority" value={show(m?.domainAuthority)} />
            <Tile label="Page Authority" value={show(m?.pageAuthority)} />
            <Tile label="Brand Authority" value={show(brand.result?.data?.brandAuthority)} />
            <Tile label="Spam Score" value={show(m?.spamScore, "%")} />
            <Tile label="Linking root domains" value={show(m?.linkingDomains)} />
            <Tile label="Inbound links" value={show(m?.inboundLinks)} />
          </div>
          <SourceLine result={metrics.result} onRefresh={metrics.refresh} loading={metrics.loading} />
        </div>
      </Card>
      <Card title="Domain Authority history (from Moz)" action={<FetchButton loading={history.loading} onClick={history.fetchNow}>Get monthly history</FetchButton>}>
        <div className="space-y-3">
          <MozError error={history.error} />
          {history.result && (
            <MozTable fileName={`moz-history-${site}.csv`} columns={[{ key: "date", label: "Date" }, { key: "metric", label: "Metric" }, { key: "value", label: "Value" }]}
              rows={(history.result.data.series || []).flatMap((s) => s.points.map((p) => ({ date: p.date, metric: s.metric, value: p.value })))} />
          )}
          <SourceLine result={history.result} />
        </div>
      </Card>
      <Card title="Snapshots saved by iSmart" subtitle="One value per day on which you fetched metrics. Days without a fetch are not filled in.">
        <MozTable fileName="moz-snapshots.csv" empty="No snapshots yet." columns={[{ key: "date", label: "Date" }, { key: "target", label: "Website" }, { key: "metric", label: "Metric" }, { key: "value", label: "Value" }]} rows={[...snapshots].reverse()} />
      </Card>
    </div>
  );
}

/** A list that Moz pages with a token: "Next page" fetches the following block. */
function PagedList({ action, projectId, input, title, subtitle, columns, fileName, controls }) {
  const [token, setToken] = useState(null);
  const base = JSON.stringify(input);
  useEffect(() => { setToken(null); }, [base]);
  const q = useMozQuery(action, projectId, input && { ...input, ...(token ? { token } : {}) });
  const next = q.result?.data?.next?.token;
  // Asking for the next page is a request in itself.
  useEffect(() => { if (token) q.fetchNow(); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card title={title} subtitle={subtitle} action={<FetchButton loading={q.loading} disabled={!input} onClick={q.fetchNow}>Get results (up to {input?.limit || 25} rows)</FetchButton>}>
      <div className="space-y-3">
        {controls}
        <MozError error={q.error} />
        {q.result && <MozTable columns={columns} rows={q.result.data.rows} fileName={fileName} />}
        {!q.result && !q.loading && !q.error && <p className="py-6 text-center text-sm text-white/45">Nothing fetched yet.</p>}
        <div className="flex gap-2">
          {token && <button type="button" className="ui-button ui-button-secondary" onClick={() => setToken(null)}>First page</button>}
          {next && <button type="button" className="ui-button ui-button-secondary" onClick={() => setToken(next)}>Next page from Moz</button>}
        </div>
        <SourceLine result={q.result} onRefresh={q.refresh} loading={q.loading} />
      </div>
    </Card>
  );
}

function Backlinks({ site, projectId }) {
  const [filter, setFilter] = useState("external");
  const [sort, setSort] = useState("source_page_authority");
  return (
    <PagedList action="backlinks" projectId={projectId} title="Backlinks" fileName={`moz-backlinks-${site}.csv`}
      input={site && { query: site, filters: [filter], sort, limit: 25 }}
      controls={
        <div className="grid gap-3 sm:grid-cols-2">
          {select("Show", filter, setFilter, [["external", "All external links"], ["follow", "Follow only"], ["nofollow", "Nofollow only"], ["gained_last_60_days", "New (last 60 days)"], ["lost_last_60_days", "Lost (last 60 days)"]])}
          {select("Moz sorts by", sort, setSort, [["source_page_authority", "Page Authority"], ["source_domain_authority", "Domain Authority"], ["source_spam_score", "Spam Score"]])}
        </div>
      }
      columns={[
        { key: "sourcePage", label: "Source page", render: (r) => link(r.sourcePage) },
        { key: "anchorText", label: "Anchor text" },
        { key: "targetPage", label: "Target page" },
        { key: "domainAuthority", label: "DA" },
        { key: "pageAuthority", label: "PA" },
        { key: "spamScore", label: "Spam %" },
        { key: "nofollow", label: "Link type", render: (r) => (r.nofollow === null ? "Not available" : r.nofollow ? "Nofollow" : "Follow") },
        { key: "firstSeen", label: "First seen" },
        { key: "lastSeen", label: "Last seen" },
        { key: "lostOn", label: "Lost on" },
      ]}
    />
  );
}

function Competitors({ site, projectId, competitors, setCompetitors }) {
  const list = competitors.split(/[\n,]+/).map((v) => v.trim()).filter(Boolean);
  const compare = useMozQuery("competitors", projectId, site && list.length ? { targets: [site, ...list] } : null);
  const rows = (compare.result?.data?.results || []).map((r) => ({ target: r.target, ...r.metrics }));
  const intersectTargets = list.slice(0, 5);
  return (
    <div className="space-y-4">
      <Card title="Compare with competitors" subtitle={DA_NOTE} action={<FetchButton loading={compare.loading} disabled={!list.length} onClick={compare.fetchNow}>Compare ({list.length ? list.length + 1 : 0} rows)</FetchButton>}>
        <div className="space-y-3">
          <textarea className={inputClass} rows={3} value={competitors} onChange={(e) => setCompetitors(e.target.value)} placeholder="Competitor websites, one per line" aria-label="Competitor websites" />
          <MozError error={compare.error} />
          {compare.result && (
            <MozTable fileName={`moz-competitors-${site}.csv`} rows={rows} columns={[{ key: "target", label: "Website" }, { key: "domainAuthority", label: "DA" }, { key: "pageAuthority", label: "PA" }, { key: "spamScore", label: "Spam %" }, { key: "linkingDomains", label: "Linking domains" }, { key: "inboundLinks", label: "Inbound links" }]} />
          )}
          {compare.result?.data?.errors?.map((e) => <div key={e.target} className="app-alert app-alert-warning">{e.target}: {e.message}</div>)}
          <SourceLine result={compare.result} onRefresh={compare.refresh} loading={compare.loading} />
        </div>
      </Card>
      <PagedList action="link-intersect" projectId={projectId} title="Link intersect" fileName={`moz-link-intersect-${site}.csv`}
        subtitle={`Websites that link to your competitors but not to you. Compares up to 5 competitors; each result costs ${intersectTargets.length + 1} rows.`}
        input={site && intersectTargets.length ? { competitors: intersectTargets, exclude: site, limit: 10 } : null}
        columns={[
          { key: "domain", label: "Linking website", render: (r) => link(r.domain) },
          { key: "domainAuthority", label: "DA" },
          { key: "spamScore", label: "Spam %" },
          { key: "matches", label: "Links to", render: (r) => r.matches.map((i) => intersectTargets[i]).filter(Boolean).join(", ") || "Not available" },
        ]}
      />
    </div>
  );
}

const ANALYSIS = [["health", "Authority and link health"], ["backlinks", "Backlink analysis"], ["competitors", "Competitor gap"], ["plan", "90-day improvement plan"], ["summary", "Monthly summary"]];

function AiAnalysis({ site, projectId, competitors }) {
  const [kind, setKind] = useState("health");
  const [state, setState] = useState({ loading: false, error: "", reply: null });
  useEffect(() => { setState({ loading: false, error: "", reply: null }); }, [projectId, site]);
  const run = async () => {
    setState({ loading: true, error: "", reply: null });
    try {
      const reply = await mozData.analyze(projectId, kind, { site, competitors: competitors.split(/[\n,]+/).map((v) => v.trim()).filter(Boolean) });
      setState({ loading: false, error: "", reply });
    } catch (e) {
      setState({ loading: false, error: e.message, reply: null });
    }
  };
  return (
    <Card title="AI analysis" subtitle="Uses the AI provider selected in Settings, and only data already saved here. It spends no Moz rows. Review it before acting; nothing is removed or disavowed automatically.">
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          {select("Analysis", kind, setKind, ANALYSIS)}
          <button type="button" className="ui-button ui-button-primary" disabled={state.loading || !projectId} onClick={run}>
            {state.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} Analyse
          </button>
        </div>
        {!projectId && <p className="text-xs text-white/45">Select a project in the top bar first.</p>}
        <MozError error={state.error} />
        {state.reply && (
          <>
            <div className="whitespace-pre-wrap text-sm leading-relaxed">{state.reply.text}</div>
            <p className="text-xs text-white/45">
              AI-generated by {state.reply.provider} on {when(state.reply.generatedAt)}. Based on: {state.reply.sources.map((s) => `${s.source}${s.fetchedAt ? ` (${when(s.fetchedAt)}${s.stale ? ", out of date" : ""})` : ""}`).join("; ")}.
            </p>
          </>
        )}
      </div>
    </Card>
  );
}

/** Moz data for the selected project's website. Nothing is requested from Moz until a button is pressed. */
export default function MozWorkspace() {
  const { project, projectDomain } = useSelectedProjectDomain();
  const projectId = projectIdOf(project);
  const [typed, setTyped] = useState(projectDomain);
  const [site, setSite] = useState(projectDomain);
  const [tab, setTab] = useState("overview");
  const [competitors, setCompetitors] = useState("");
  useEffect(() => { setTyped(projectDomain); setSite(projectDomain); setCompetitors(""); }, [projectDomain]);

  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setSite(typed.trim()); }}>
        <label className="min-w-[260px] flex-1 text-xs text-white/55">Website
          <input className={`${inputClass} mt-1`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="example.com" />
        </label>
        <button type="submit" className="ui-button ui-button-secondary">Use this website</button>
      </form>
      <div className="admin-tabs">
        {TABS.map(([id, label]) => <button key={id} type="button" className={`admin-tab ${tab === id ? "active" : ""}`} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      {tab === "overview" && <Overview site={site} projectId={projectId} />}
      {tab === "backlinks" && <Backlinks site={site} projectId={projectId} />}
      {tab === "domains" && (
        <PagedList action="linking-domains" projectId={projectId} title="Linking root domains" fileName={`moz-linking-domains-${site}.csv`} input={site ? { query: site, limit: 25 } : null}
          columns={[{ key: "domain", label: "Domain", render: (r) => link(r.domain) }, { key: "domainAuthority", label: "DA" }, { key: "spamScore", label: "Spam %" }, { key: "targetedPages", label: "Pages linked to" }, { key: "nofollowPages", label: "Nofollow" }, { key: "deletedPages", label: "Deleted" }]} />
      )}
      {tab === "anchors" && (
        <PagedList action="anchor-text" projectId={projectId} title="Anchor text" fileName={`moz-anchor-text-${site}.csv`} input={site ? { query: site, limit: 25 } : null}
          columns={[{ key: "text", label: "Anchor text" }, { key: "linkingDomains", label: "Linking domains" }, { key: "links", label: "Linking pages" }]} />
      )}
      {tab === "competitors" && <Competitors site={site} projectId={projectId} competitors={competitors} setCompetitors={setCompetitors} />}
      {tab === "ai" && <AiAnalysis site={site} projectId={projectId} competitors={competitors} />}
    </div>
  );
}
