// The Auditor "Other" report: what the crawl and Search Console actually show. Pure.
// A check is null when the data it needs is missing, so it can be shown as unknown rather than zero.

// Same page whatever the protocol, "www." or trailing slash.
const pageKey = (url) => String(url || "").trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();

const isNoindex = (row) => Boolean(row.audit?.noindex) || /\bnoindex\b/i.test(`${row.robotsMeta || row.audit?.robotsMeta || ""} ${row.xRobotsTag || ""}`);

const hasDoubleSlash = (url) => /\/\//.test(String(url || "").replace(/^https?:\/\//i, "").replace(/[?#].*$/, ""));

/**
 * latestUrls: crawl rows. gscPages: [{ url, clicks, prevClicks, impressions, position, prevPosition }]
 * or null when Search Console data is not available.
 */
export function buildOtherReport(latestUrls, gscPages) {
  const crawl = latestUrls || [];
  const traffic = gscPages ? new Map() : null;
  for (const page of gscPages || []) traffic.set(pageKey(page.url), page);

  const withClicks = (matches) => {
    if (!traffic || !crawl.length) return null;
    return crawl
      .filter(matches)
      .map((row) => ({ url: row.url, status: row.status, clicks: traffic.get(pageKey(row.url))?.clicks || 0 }))
      .filter((row) => row.clicks > 0)
      .sort((a, b) => b.clicks - a.clicks);
  };

  return {
    trafficDropped: gscPages
      ? gscPages.filter((p) => p.prevClicks > p.clicks).sort((a, b) => (b.prevClicks - b.clicks) - (a.prevClicks - a.clicks))
      : null,
    // Average position 1-10 before; now worse than 10, or not shown at all.
    droppedTop10: gscPages
      ? gscPages.filter((p) => p.prevPosition > 0 && p.prevPosition <= 10 && (!p.impressions || p.position > 10)).sort((a, b) => b.prevClicks - a.prevClicks)
      : null,
    noindexWithTraffic: withClicks((row) => row.status >= 200 && row.status < 300 && isNoindex(row)),
    errorsWithTraffic: withClicks((row) => row.status >= 400 && row.status < 500),
    redirectsWithTraffic: withClicks((row) => row.status >= 300 && row.status < 400),
    doubleSlash: crawl.length ? crawl.filter((row) => hasDoubleSlash(row.url)).map((row) => ({ url: row.url, status: row.status })) : null,
  };
}
