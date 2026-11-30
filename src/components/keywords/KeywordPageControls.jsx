import { PAGE_SIZE_OPTIONS, pageInfo } from "../../lib/keywordIntelExplorerModel.js";

/** Rows-per-page selector, record range and Previous / Next for a server-paginated keyword list. */
export default function KeywordPageControls({ total, page, pageSize, onPage, onPageSize, disabled = false, label, children }) {
  const info = pageInfo({ total, page, pageSize });
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] px-5 py-3 text-xs text-white/45">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">
          Rows per page
          <select
            value={info.size}
            onChange={(e) => onPageSize(Number(e.target.value))}
            className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-xs text-white/80"
          >
            {PAGE_SIZE_OPTIONS.map((size) => <option key={size} value={size} className="bg-[#171a2b]">{size}</option>)}
          </select>
        </label>
        <span>
          {info.first.toLocaleString("en-US")}-{info.last.toLocaleString("en-US")} of {Number(total).toLocaleString("en-US")}
        </span>
        {children}
      </div>
      <nav className="flex items-center gap-2" aria-label={`${label} pagination`}>
        <button type="button" className="ui-button gke-secondary" disabled={!info.hasPrev || disabled} onClick={() => onPage(info.page - 1)}>Previous</button>
        <span>Page {info.page.toLocaleString("en-US")} of {info.totalPages.toLocaleString("en-US")}</span>
        <button type="button" className="ui-button gke-secondary" disabled={!info.hasNext || disabled} onClick={() => onPage(info.page + 1)}>Next</button>
      </nav>
    </div>
  );
}
