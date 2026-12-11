export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
export const DEFAULT_PAGE_SIZE = 10;

/** The pagination bar is shown only when the list is longer than the smallest page size (10). 0 to 10 records: no controls. */
export const needsPager = (total) => Number(total) > Math.min(...PAGE_SIZE_OPTIONS);

/** Page buttons to show: always 7 slots at most, e.g. [1, 'gap-start', 17, 18, 19, 'gap-end', 37]. */
export function pageItems(page, totalPages) {
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (totalPages <= 7) return range(1, Math.max(1, totalPages));
  if (page <= 4) return [...range(1, 5), "gap-end", totalPages];
  if (page >= totalPages - 3) return [1, "gap-start", ...range(totalPages - 4, totalPages)];
  return [1, "gap-start", page - 1, page, page + 1, "gap-end", totalPages];
}

/** First and last record number on this page, 1-based. */
export function pageRange(page, pageSize, total) {
  if (!total) return [0, 0];
  return [(page - 1) * pageSize + 1, Math.min(page * pageSize, total)];
}

/** The records of one page of an already loaded list. A page past the end gives the last page, never an empty one. */
export function slicePage(items, page, pageSize) {
  const list = Array.isArray(items) ? items : [];
  const size = Math.max(1, Number(pageSize) || DEFAULT_PAGE_SIZE);
  const last = Math.max(1, Math.ceil(list.length / size));
  const current = Math.min(Math.max(1, Number(page) || 1), last);
  return { rows: list.slice((current - 1) * size, current * size), page: current, pageSize: size, total: list.length, totalPages: last };
}
