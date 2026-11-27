export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
export const DEFAULT_PAGE_SIZE = 10;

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
