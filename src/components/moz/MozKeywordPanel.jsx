import { useState } from "react";
import { Card } from "../gtmetrix/ui.jsx";
import { show } from "../../lib/mozApi.js";
import { FetchButton, MozError, MozTable, SourceLine, Tile, inputClass, useMozQuery } from "./MozShared.jsx";

const LOCALES = ["en-US", "en-GB", "en-CA", "en-AU"];

/** Moz keyword figures, shown beside (never replacing) the Search Console results above. */
export default function MozKeywordPanel({ projectId, seed = "" }) {
  const [typed, setTyped] = useState("");
  const [keyword, setKeyword] = useState("");
  const [locale, setLocale] = useState("en-US");
  const input = keyword ? { keyword, locale } : null;
  const metrics = useMozQuery("keywords", projectId, input);
  const intent = useMozQuery("keyword-intent", projectId, input);
  const ideas = useMozQuery("keyword-suggestions", projectId, input && { ...input, limit: 25 });
  const m = metrics.result?.data;

  return (
    <Card title="Moz keyword metrics" subtitle="Moz's estimates for any keyword. Metrics and intent cost up to 5 rows; ideas cost up to 25.">
      <div className="space-y-3">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); setKeyword((typed || seed).trim()); }}>
          <input className={`${inputClass} min-w-[220px] flex-1`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={seed || "Keyword"} aria-label="Keyword for Moz" />
          <select className={`${inputClass} !w-auto`} value={locale} onChange={(e) => setLocale(e.target.value)} aria-label="Language and country">
            {LOCALES.map((l) => <option key={l}>{l}</option>)}
          </select>
          <button type="submit" className="ui-button ui-button-secondary">Choose keyword</button>
        </form>

        {keyword && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">“{keyword}”</span>
              <FetchButton loading={metrics.loading || intent.loading} onClick={() => { metrics.fetchNow(); intent.fetchNow(); }}>Get metrics and intent</FetchButton>
              <FetchButton loading={ideas.loading} onClick={ideas.fetchNow}>Get keyword ideas</FetchButton>
            </div>
            <MozError error={metrics.error || intent.error || ideas.error} />
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <Tile label="Monthly volume" value={show(m?.volume)} />
              <Tile label="Difficulty" value={show(m?.difficulty)} />
              <Tile label="Organic CTR" value={show(m?.organicCtr, "%")} />
              <Tile label="Priority" value={show(m?.priority)} />
              <Tile label="Search intent" value={show(intent.result?.data?.primary?.join(", "))} />
            </div>
            <SourceLine result={metrics.result} onRefresh={metrics.refresh} loading={metrics.loading} />
            {ideas.result && (
              <>
                <MozTable fileName={`moz-keyword-ideas-${keyword}.csv`} rows={ideas.result.data.rows} columns={[{ key: "keyword", label: "Suggested keyword" }, { key: "relevance", label: "Relevance" }]} />
                <SourceLine result={ideas.result} />
              </>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
