// Localization report figures. Shared by the report page and functions/_lib/localization-history.js, so a saved crawl is
// counted exactly like the current one.
import { htmlRows } from "./auditor/reports/liveReportData.js";

const hasHreflangKey = (row) => Array.isArray(row.hreflangs) || Array.isArray(row.audit?.hreflangs);
const hasHtmlLangKey = (row) => "htmlLang" in row || "htmlLang" in (row.audit || {});
const isFetched = (row) => Number(row.status) >= 200 && Number(row.status) < 300;

/** Figures for a list of HTML page rows (crawl rows, or the compact rows kept for a saved crawl). */
export function summarizeLocalization(pages) {
  const hasHreflangSignal = pages.some(hasHreflangKey);
  const hasHtmlLangSignal = pages.some(hasHtmlLangKey);
  const hreflangsByPage = pages.map((row) => row.hreflangs || row.audit?.hreflangs || []);
  const pagesWithHreflang = hasHreflangSignal ? hreflangsByPage.filter((items) => items.length > 0).length : 0;
  const htmlLangFound = hasHtmlLangSignal ? pages.filter((row) => row.htmlLang || row.audit?.htmlLang).length : 0;
  return {
    totalPages: pages.length,
    hasHreflangSignal,
    hasHtmlLangSignal,
    pagesWithHreflang,
    pagesMissingHreflang: hasHreflangSignal ? Math.max(0, pages.length - pagesWithHreflang) : 0,
    uniqueHreflangs: new Set(hreflangsByPage.flat().map((item) => item.lang || item.hreflang || item).filter(Boolean)).size,
    htmlLangFound,
    htmlLangMissing: hasHtmlLangSignal ? Math.max(0, pages.length - htmlLangFound) : 0,
  };
}

/** "complete", "partial" (some fetched pages carry no language data) or "none". */
export function localizationDataStatus(pages) {
  if (!pages.some((row) => hasHreflangKey(row) || hasHtmlLangKey(row))) return "none";
  const fetched = pages.filter(isFetched);
  return fetched.every((row) => hasHreflangKey(row) && hasHtmlLangKey(row)) ? "complete" : "partial";
}

/** The HTML pages of a crawl, cut down to what the report reads. Absent fields stay absent. */
export function compactLocalizationPages(latestUrls) {
  return htmlRows(latestUrls || []).map((row) => {
    const page = { url: String(row.url || ""), status: Number(row.status) || 0 };
    if (hasHtmlLangKey(row)) page.htmlLang = String(row.htmlLang || row.audit?.htmlLang || "");
    if (hasHreflangKey(row)) {
      page.hreflangs = (row.hreflangs || row.audit?.hreflangs).map((item) => (typeof item === "string" ? item : { lang: item.lang || item.hreflang || "", url: item.url || "" }));
    }
    return page;
  });
}
