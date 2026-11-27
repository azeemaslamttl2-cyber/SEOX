import { ChevronLeft, ChevronRight } from "lucide-react";
import { PAGE_SIZE_OPTIONS, pageItems, pageRange } from "../lib/pagination.js";

/** Rows-per-page choice, "Showing 1–10 of 125 records" and numbered page buttons. */
export default function Pager({ page, pageSize, total, onPage, onPageSize }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const [first, last] = pageRange(page, pageSize, total);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-white/50">
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">
          Records per page
          <select
            className="rounded-lg border border-white/10 bg-ink-900 px-2.5 py-2 text-xs text-white/80 outline-none focus:border-brand-500/60"
            value={pageSize}
            onChange={(e) => onPageSize(Number(e.target.value))}
          >
            {PAGE_SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <span aria-live="polite">
          Showing {first.toLocaleString("en-US")}–{last.toLocaleString("en-US")} of {total.toLocaleString("en-US")} record{total === 1 ? "" : "s"}
        </span>
      </div>
      <nav className="flex flex-wrap items-center gap-1" aria-label="Pagination">
        <button type="button" className="ui-button ui-button-secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="h-4 w-4" /> Previous
        </button>
        {pageItems(page, totalPages).map((item) =>
          typeof item === "number" ? (
            <button
              key={item}
              type="button"
              className={`ui-button ${item === page ? "ui-button-primary" : "ui-button-secondary"}`}
              aria-current={item === page ? "page" : undefined}
              onClick={() => onPage(item)}
            >
              {item}
            </button>
          ) : (
            <span key={item} className="px-1">…</span>
          )
        )}
        <button type="button" className="ui-button ui-button-secondary" disabled={page >= totalPages} onClick={() => onPage(page + 1)}>
          Next <ChevronRight className="h-4 w-4" />
        </button>
      </nav>
    </div>
  );
}
