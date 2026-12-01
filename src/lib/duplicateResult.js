// Shape helpers for the saved Duplicate Checker result. Shared by the browser and functions/api/projects.js.

/**
 * `analyzeDuplicatePages` spreads each crawled page into its row, including the page's HTML and visible text. Nothing
 * reads those after the analysis, and they were over 90% of the saved result (20 MB for 200 pages).
 */
export function compactDuplicateResult(result) {
  if (!result || !Array.isArray(result.duplicatePages)) return result;
  return {
    ...result,
    duplicatePages: result.duplicatePages.map((page) => {
      if (!page || typeof page !== "object") return page;
      const { rawHtml: _rawHtml, text: _text, ...row } = page;
      return row;
    }),
  };
}

/** Identifies one saved state: a new scan or a newly recorded failure changes it. */
export function duplicateSignature(result) {
  return [result?.syncedAt, result?.scannedAt, result?.lastFailure?.at].filter(Boolean).join("|");
}
