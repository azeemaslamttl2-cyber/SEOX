// Crawl progress while the total is still unknown. `scheduled` (discovered, not yet crawled) grows as links are
// found, so crawled / (crawled + scheduled) stalls or dips even though URLs are being crawled. A plain "never go
// backwards" clamp then freezes the bar. Instead: take the larger of the raw share and the previous value, and when
// crawling made headway but the raw share did not, move forward by the share of the currently known work that was
// just finished, applied to the distance left. It never reaches 100 (the crawl ending does that).

export function nextCrawlProgress(prev, { crawled = 0, scheduled = 0, limit = Infinity, runKey = "" }) {
  const base = prev && prev.key === runKey ? prev : { key: runKey, pct: 0, crawled: 0 };
  const total = Math.min(limit, crawled + scheduled);
  const raw = total > 0 ? Math.min(99, Math.round((crawled / total) * 100)) : 0;
  const delta = Math.max(0, crawled - base.crawled);
  let pct = Math.max(base.pct, raw);
  if (delta > 0 && raw <= base.pct && total > 0) {
    pct = Math.min(99, base.pct + (100 - base.pct) * (delta / total));
  }
  return { key: runKey, pct, crawled: Math.max(base.crawled, crawled), total };
}
