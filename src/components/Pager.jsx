import { useEffect } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PAGE_SIZE_OPTIONS, needsPager, pageItems, pageRange } from "../lib/pagination.js";

/**
 * The app's one pagination bar: rows-per-page choice, "Showing 1–10 of 125 records" and numbered page buttons.
 * Renders nothing when there are 10 records or fewer (everything is already on screen). `children` are extra notes shown next to the record count.
 */
export default function Pager({ page, pageSize, total, onPage, onPageSize, disabled = false, label = "Pagination", className = "", children }) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  // A list can shrink under the current page (a sync, a delete, a filter): step back to its last page.
  useEffect(() => {
    if (!disabled && total > 0 && page > totalPages) onPage(totalPages);
  }, [disabled, total, page, totalPages, onPage]);
  if (!needsPager(total)) return null;
  const [first, last] = pageRange(page, pageSize, total);
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 text-xs text-white/50 ${className}`}>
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
        {children}
      </div>
      <nav className="flex flex-wrap items-center gap-1" aria-label={label}>
        <button type="button" className="ui-button ui-button-secondary" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="h-4 w-4" /> Previous
        </button>
        {pageItems(page, totalPages).map((item) =>
          typeof item === "number" ? (
            <button
              key={item}
              type="button"
              className={`ui-button ${item === page ? "ui-button-primary" : "ui-button-secondary"}`}
              aria-current={item === page ? "page" : undefined}
              disabled={disabled}
              onClick={() => onPage(item)}
            >
              {item}
            </button>
          ) : (
            <span key={item} className="px-1">…</span>
          )
        )}
        <button type="button" className="ui-button ui-button-secondary" disabled={disabled || page >= totalPages} onClick={() => onPage(page + 1)}>
          Next <ChevronRight className="h-4 w-4" />
        </button>
      </nav>
    </div>
  );
}
