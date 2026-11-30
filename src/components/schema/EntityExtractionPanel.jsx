import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import Pager from "../Pager.jsx";
import { useClientPagination } from "../../hooks/useClientPagination.js";

const GROUPS = ["All", "Organizations", "People", "Locations", "Products", "Services", "Brands", "Technologies", "Other"];
const when = (value) => (value ? new Date(value).toLocaleString() : "–");
const hostOf = (value) => {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** Shown under the URL box: progress, errors and the warning for a page that is not the selected website. */
export function EntityExtractNotes({ entity }) {
  const host = hostOf(entity.current?.sourceUrl);
  const ai = entity.current?.pageData?.ai;
  const foreign = host && entity.projectDomain && host !== entity.projectDomain && !host.endsWith(`.${entity.projectDomain}`);
  return (
    <div className="mt-3 space-y-2" aria-live="polite">
      {!entity.projectId && <div className="app-alert app-alert-error">Select a website in the top bar first.</div>}
      {entity.busy && (
        <p className="schema-hint flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Reading the page and finding entities. This can take up to a minute.</p>
      )}
      {entity.error && <div className="app-alert app-alert-error">{entity.error}</div>}
      {foreign && !entity.busy && (
        <div className="schema-note" role="note">
          <p className="text-sm">
            <strong>Competitor page:</strong> these details are from {host}, not {entity.projectDomain}. Use them as research, and don’t publish their name, logo, author or social links as yours.
          </p>
          {ai?.status === "ok" && (
            <p className="mt-1 text-sm">{ai.provider} was also asked and filled {ai.added} empty field{ai.added === 1 ? "" : "s"}. Only what is really on the page was accepted.</p>
          )}
          {!ai && <p className="mt-1 text-sm">Click Re-extract to ask your AI provider too.</p>}
        </div>
      )}
      {!entity.busy && ai?.status === "error" && (
        <div className="app-alert app-alert-error" role="alert">
          AI API error: {ai.message} The details shown come from spaCy, NLTK and BERT only.
        </div>
      )}
    </div>
  );
}

function Entities({ entities, extractionId }) {
  const [group, setGroup] = useState("All");
  const rows = useMemo(() => (group === "All" ? entities : entities.filter((e) => e.group === group)), [entities, group]);
  const { pageRows, pagerProps } = useClientPagination(rows, `${extractionId}|${group}`);
  return (
    <div className="schema-card">
      <h3 className="schema-card-title mb-3">Extracted Entities</h3>
      <div className="mb-3 flex flex-wrap gap-2">
        {GROUPS.map((name) => (
          <button key={name} type="button" className={`ui-button ${group === name ? "ui-button-primary" : "ui-button-secondary"}`} onClick={() => setGroup(name)}>
            {name} ({name === "All" ? entities.length : entities.filter((e) => e.group === name).length})
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase text-white/50">
              <th className="py-2 pr-3">Entity</th><th className="py-2 pr-3">Type</th><th className="py-2 pr-3">Mentions</th><th className="py-2 pr-3">Confidence</th><th className="py-2">Source</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((item) => (
              <tr key={item.normalized} className="border-t border-white/10 align-top">
                <td className="py-2 pr-3">
                  <div className="font-semibold text-white">{item.name}</div>
                  {item.context && <div className="text-xs text-white/50">{item.context}</div>}
                </td>
                <td className="py-2 pr-3">{item.type}</td>
                <td className="py-2 pr-3">{item.mentions}</td>
                <td className="py-2 pr-3">{item.confidence === null ? "–" : `${Math.round(item.confidence * 100)}%`}</td>
                <td className="py-2">{item.sources.join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="schema-hint">No entities of this kind were found.</p>}
      <Pager {...pagerProps} label="Entities" className="mt-3" />
      <p className="schema-hint mt-2">Confidence is shown only where a model gives a score (BERT). “Page schema” means the page declares it itself; “Rule” means a word pattern matched.</p>
    </div>
  );
}

function Overview({ current }) {
  const mentions = current.entities.reduce((sum, e) => sum + e.mentions, 0);
  const rows = [
    ["Source", current.sourceUrl || "Pasted text"],
    ["Page title", current.pageTitle || "–"],
    ["Extracted", when(current.updatedAt)],
    ["Status", current.status],
    ["Entities", `${current.entities.length} unique, ${mentions} mentions`],
    ["Schema types on the page", current.pageData?.schemaTypes?.join(", ") || "None"],
    ["Processed by", current.engine],
  ];
  return (
    <div className="schema-card">
      <h3 className="schema-card-title mb-3">Extraction Overview</h3>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {rows.map(([name, value]) => (
          <div key={name} className="min-w-0">
            <dt className="text-xs text-white/50">{name}</dt>
            <dd className="break-words text-white">{value}</dd>
          </div>
        ))}
      </dl>
      {current.pageData?.modelReadChars < current.pageData?.textChars && (
        <p className="schema-hint mt-2">The BERT model read the first {current.pageData.modelReadChars.toLocaleString()} of {current.pageData.textChars.toLocaleString()} characters; spaCy read the rest.</p>
      )}
    </div>
  );
}

function History({ entity }) {
  const { items, total, page, pageSize } = entity.list;
  const confirmRemove = (item) => {
    if (window.confirm(`Delete the saved extraction for ${item.sourceUrl || item.pageTitle}? This cannot be undone.`)) entity.remove(item.id);
  };
  return (
    <div className="schema-card">
      <h3 className="schema-card-title mb-3">Previous Extractions{entity.projectDomain ? ` · ${entity.projectDomain}` : ""}</h3>
      {!total && <p className="schema-hint">{entity.loading ? "Loading…" : "Nothing has been extracted for this website yet."}</p>}
      {total > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase text-white/50">
                <th className="py-2 pr-3">Source</th><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Entities</th><th className="py-2 pr-3">Status</th><th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-t border-white/10 align-top">
                  <td className="break-all py-2 pr-3 text-white">{item.sourceUrl || item.pageTitle}</td>
                  <td className="py-2 pr-3">{when(item.updatedAt)}</td>
                  <td className="py-2 pr-3">{item.entityCount}</td>
                  <td className="py-2 pr-3">{item.status}</td>
                  <td className="py-2">
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="ui-button ui-button-secondary" disabled={entity.busy || entity.current?.id === item.id} onClick={() => entity.view(item.id)}>
                        {entity.current?.id === item.id ? "Showing" : "View Results"}
                      </button>
                      {item.sourceUrl && (
                        <button type="button" className="ui-button ui-button-secondary" disabled={entity.busy} onClick={() => entity.extract({ url: item.sourceUrl })}>Re-extract</button>
                      )}
                      {entity.canDelete && (
                        <button type="button" className="ui-button ui-button-secondary" disabled={entity.busy} onClick={() => confirmRemove(item)}>Delete</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={page} pageSize={pageSize} total={total} onPage={entity.setPage} onPageSize={entity.setPageSize} disabled={entity.loading} label="Previous extractions" className="mt-3" />
    </div>
  );
}

export default function EntityExtractionPanel({ entity }) {
  return (
    <div className="mt-6 space-y-6">
      {entity.current && (
        <>
          <Overview current={entity.current} />
          <Entities entities={entity.current.entities} extractionId={entity.current.id} />
        </>
      )}
      <History entity={entity} />
    </div>
  );
}
