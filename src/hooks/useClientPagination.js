import { useCallback, useEffect, useMemo, useState } from "react";
import { DEFAULT_PAGE_SIZE } from "../lib/pagination.js";

/** Pages an in-memory list. Spread `pagerProps` into <Pager>; a new `resetKey` goes back to page 1. */
export function useClientPagination(rows, resetKey) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  useEffect(() => { setPage(1); }, [resetKey]);
  const safePage = Math.min(page, totalPages);
  const offset = (safePage - 1) * pageSize;
  const pageRows = useMemo(() => rows.slice(offset, offset + pageSize), [rows, offset, pageSize]);
  const onPageSize = useCallback((size) => { setPageSize(size); setPage(1); }, []);
  return {
    pageRows, offset, setPage,
    pagerProps: { page: safePage, pageSize, total: rows.length, onPage: setPage, onPageSize },
  };
}
