import { useCallback, useEffect, useMemo, useState } from "react";
import { DEFAULT_PAGE_SIZE, slicePage } from "../lib/pagination.js";

/**
 * Client-side pagination for a list that is already in memory (10 per page by default; the Pager offers 10/25/50/100).
 * `items` should be the list AFTER search, filters and sorting, so those keep working across the whole list and the
 * counts follow them. Pass `resetKey` (a string of whatever should send the list back to page 1: search text, filter
 * choices, project) and the page resets when it changes. Each call keeps its own page, so tables never share state.
 *
 *   const { rows, pagerProps } = usePagedList(filtered, { resetKey: `${query}|${filter}` });
 *   ... rows.map(...) ...  <Pager {...pagerProps} />
 */
export function usePagedList(items, { resetKey = "", initialPageSize = DEFAULT_PAGE_SIZE } = {}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  useEffect(() => { setPage(1); }, [resetKey]);
  const slice = useMemo(() => slicePage(items, page, pageSize), [items, page, pageSize]);
  const onPageSize = useCallback((size) => { setPageSize(size); setPage(1); }, []);
  return {
    rows: slice.rows,
    page: slice.page,
    total: slice.total,
    pagerProps: { page: slice.page, pageSize: slice.pageSize, total: slice.total, onPage: setPage, onPageSize },
  };
}
