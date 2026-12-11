// The Ubersuggest page's "View" popup: keyword facts, intent and relevance, SEO metrics, opportunity and data sources.
// Every metric comes from the shared Ubersuggest KD entry; a metric that was not returned stays "Not Available".
import { Fragment } from "react";
import { X } from "lucide-react";
import { UBERSUGGEST_CATEGORIES } from "../../lib/keywordTools.js";
import { effectiveRelevance, isOutdatedYear } from "../../lib/ubersuggestAnalysis.js";
import { INTENT_LABELS } from "../../lib/ubersuggestView.js";
import { categorySummary, dataConfidence, failureCause, freshness, intentSummary, kdBand, metricState, opportunity, relevanceLabel } from "../../lib/keywordDetails.js";

const STATUS_TEXT = { done: "Succeeded", loading: "In progress", pending: "Waiting", failed: "Failed", unavailable: "Provider unavailable", quota: "Quota reached" };
const STATE_STYLE = { Live: "text-emerald-600", Cached: "text-sky-600", "Last saved result": "text-amber-600", "Fetching...": "text-white/50", "Retrieval Failed": "text-red-500", "Not Available": "text-white/40", "Not Retrieved": "text-white/40" };

function Section({ title, children }) {
  return (
    <section className="space-y-2 border-t border-white/[0.08] pt-3 first:border-t-0 first:pt-0">
      <h4 className="text-[11px] font-bold uppercase tracking-wide text-white/40">{title}</h4>
      {children}
    </section>
  );
}

function Facts({ rows }) {
  return (
    <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5 text-[12px] text-white/60">
      {rows.filter(([, value]) => value !== null && value !== undefined && value !== "").map(([label, value]) => (
        <Fragment key={label}><dt className="text-white/40">{label}</dt><dd className="min-w-0 break-words">{value}</dd></Fragment>
      ))}
    </dl>
  );
}

function MetricCard({ label, value, state, note, provider }) {
  const has = value != null;
  return (
    <div className="rounded-lg border border-white/[0.1] p-2.5">
      <div className="text-[10px] font-semibold uppercase text-white/40">{label}</div>
      <div className={has ? "mt-0.5 text-lg font-bold text-white/80" : "mt-0.5 text-sm font-semibold text-white/40"}>{has ? value : state === "Live" || state === "Cached" ? "Not Available" : state}</div>
      {has && <div className={`text-[10px] font-semibold ${STATE_STYLE[state] || "text-white/40"}`}>{state}{provider ? ` · ${provider}` : ""}</div>}
      {note && <div className="mt-1 text-[10px] leading-snug text-white/45">{note}</div>}
    </div>
  );
}

export default function KeywordDetail({ row, kd, country, onClose, onFetchKd, onRefreshKd }) {
  const status = effectiveRelevance(row);
  const outdated = isOutdatedYear(row.detected_year);
  const cats = categorySummary(row.categories, (key) => UBERSUGGEST_CATEGORIES[key]?.label || key);
  const intent = intentSummary(row.classifications, cats.all);
  const label = (key) => INTENT_LABELS[key] || key;
  const kdValue = kd?.externalKd ?? null;
  const fresh = freshness(kd?.retrievedAt);
  const cause = kd && ["failed", "unavailable", "quota"].includes(kd.status) ? failureCause(kd) : null;
  const confidence = dataConfidence(kd);
  const opp = opportunity({ relevance: status, entry: kd, primaryIntent: intent.primary });
  const provider = kd?.provider || "Ubersuggest";
  const metricCountry = kd?.country || country;
  const dataKind = !kd ? "Not retrieved" : kd.status === "loading" || kd.status === "pending" ? "Fetching" : kdValue == null ? "Unavailable" : kd.cached ? "Cached data (saved in the database)" : "Live data";
  const canAsk = kd && ["done", "failed", "unavailable", "quota"].includes(kd.status);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose} role="presentation">
      <div className="kw-results max-h-[90vh] w-full max-w-2xl space-y-3 overflow-y-auto bg-white p-5" role="dialog" aria-label="Keyword details" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-bold text-white/80">{row.keyword}</h3>
          <button type="button" aria-label="Close" onClick={onClose}><X className="h-4 w-4" /></button>
        </div>

        <Section title="Keyword information">
          <Facts rows={[
            ["Seed keyword", row.seed_keyword || null],
            ["Country", metricCountry],
            ["Language", kd?.language ? (kd.language === "en" ? "English" : kd.language) : null],
            ["Source", row.source],
            ["Keyword type", cats.all.length ? `${cats.primary}${cats.all.length > 1 ? ` (also ${cats.all.slice(1).join(", ")})` : ""}` : null],
            ["Year modifier", row.detected_year ? `${row.detected_year}${outdated ? " (outdated)" : ""}` : null],
          ]} />
          {cats.modifiers.length > 0 && (
            <details className="text-[11px] text-white/45"><summary className="cursor-pointer">Appears under ({cats.modifiers.length} modifiers)</summary><div className="mt-1">{cats.modifiers.join(", ")}</div></details>
          )}
        </Section>

        <Section title="Search intent & relevance">
          <Facts rows={[
            ["Primary intent", label(intent.primary)],
            ["Secondary intent", intent.secondary.map(label).join(", ")],
            ["Also", intent.descriptors.map(label).join(", ")],
            ["Relevance", `${relevanceLabel(status)} (score ${row.relevance_score})${row.user_override ? `; set manually to ${row.user_override}` : ""}`],
            ["Why", `${intent.explanation} Relevance is rule-based against the seed keyword${row.seed_keyword ? ` "${row.seed_keyword}"` : ""}.`],
          ]} />
        </Section>

        <Section title="SEO metrics">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <MetricCard label="Keyword difficulty" value={kdValue} state={metricState(kd, kdValue)} provider={provider} note={kdValue != null ? `${kdBand(kdValue)} (scale 0-100)` : null} />
            <MetricCard label="Search volume / month" value={kd?.searchVolume != null ? kd.searchVolume.toLocaleString() : null} state={metricState(kd, kd?.searchVolume)} provider={provider} note={kd?.searchVolume != null ? metricCountry : null} />
            <MetricCard label="CPC (USD)" value={kd?.cpc != null ? `$${kd.cpc}` : null} state={metricState(kd, kd?.cpc)} provider={provider} />
            <MetricCard label="Paid competition" value={kd?.paidDifficulty ?? null} state={metricState(kd, kd?.paidDifficulty)} provider={provider} note="Paid advertising difficulty, not organic SEO competition." />
            <MetricCard label="SEO competition" value={null} state={kd ? "Not Available" : "Not Retrieved"} note="Organic difficulty is the KD card; Ubersuggest returns no separate score." />
            <MetricCard label="SERP competition" value={null} state="Not Retrieved" note="Needs live SERP data, which this page does not request." />
          </div>
          <div className="rounded-lg bg-white/[0.04] p-2 text-[11px] text-white/60"><strong>Data confidence: {confidence.level}.</strong> {confidence.reason}</div>
          {cause && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/5 p-2 text-[11px] text-red-500">
              <strong>{cause.kind}.</strong> {cause.text}
              {kdValue != null && <div className="mt-1 text-white/50">The last successful result is kept and shown above.</div>}
            </div>
          )}
        </Section>

        <Section title="Keyword opportunity">
          <div className="text-[12px] text-white/70"><strong>{opp.level}.</strong> <span className="text-white/55">{opp.reason}</span></div>
        </Section>

        <Section title="Data sources & freshness">
          <Facts rows={[
            ["Metrics provider", `${provider} (official MCP)`],
            ["Data type", dataKind],
            ["Country", metricCountry],
            ["Retrieved", kd?.retrievedAt ? `${new Date(kd.retrievedAt).toLocaleString()}${fresh ? ` (${fresh.label}${fresh.stale ? ", stale" : ""})` : ""}` : null],
            ["Request status", kd ? STATUS_TEXT[kd.status] : "Not requested"],
            ["Keyword list", `${row.source} (suggestions are not Ubersuggest metrics)`],
            ["Classification", "Rule-based analysis in AI Smart SEO"],
          ]} />
          <div className="flex gap-2">
            {!kd && <button type="button" className="ui-button ub-mini-button" onClick={onFetchKd}>Get KD from Ubersuggest</button>}
            {canAsk && <button type="button" className="ui-button ub-mini-button" onClick={onRefreshKd}>Refresh from Ubersuggest</button>}
          </div>
        </Section>
      </div>
    </div>
  );
}
