// Period totals from Search Console daily rows ({ clicks, impressions, position }), one definition for every view.
// CTR is clicks / impressions and position is weighted by impressions, as Search Console does it.
export function periodTotals(rows) {
  let clicks = 0;
  let impressions = 0;
  let weighted = 0;
  for (const row of rows || []) {
    const shown = Number(row?.impressions) || 0;
    clicks += Number(row?.clicks) || 0;
    impressions += shown;
    weighted += (Number(row?.position) || 0) * shown;
  }
  return {
    clicks,
    impressions,
    ctr: impressions ? (clicks / impressions) * 100 : 0,
    position: impressions ? weighted / impressions : 0,
  };
}
