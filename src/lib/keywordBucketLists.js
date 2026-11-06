import { buildKeywordRows } from "./keywordTools.js";

// The New / Low Hanging / Lost Keywords pages each save their Search Console snapshot on the project
// (project_data[<key>] = { currentRows, previousRows, selectedSite, fetchedAt, ... }). The Dashboard
// Keyword Bucket derives its three GSC tabs from those same snapshots, with the same rules the pages
// use (buildKeywordRows), so the bucket and the pages always agree.

export const GSC_BUCKET_KINDS = {
  new: {
    label: "New Keywords",
    keys: ["new-keywords", "newKeywords"],
    path: "/keywords/new",
    pick: (row) => row.isNew,
    sort: (a, b) => b.impressions - a.impressions || b.clicks - a.clicks,
    empty: "No new keywords in the latest Search Console period.",
  },
  "low-hanging": {
    label: "Low Hanging",
    keys: ["low-hanging-keywords", "lowHangingKeywords"],
    path: "/keywords/low-hanging",
    pick: (row) => row.isLowHanging,
    sort: (a, b) => b.impressions - a.impressions || a.position - b.position,
    empty: "No low-hanging opportunities in the latest Search Console period.",
  },
  lost: {
    label: "Lost Keywords",
    keys: ["lost-keywords", "lostKeywords"],
    path: "/keywords/lost",
    pick: (row) => row.isLost,
    sort: (a, b) => b.prevImpressions - a.prevImpressions || b.prevClicks - a.prevClicks,
    empty: "No lost keywords in the latest Search Console period.",
  },
};

function readSnapshot(projectData, keys) {
  if (!projectData || typeof projectData !== "object") return null;
  for (const key of keys) {
    const value = projectData[key];
    if (value && typeof value === "object") return value;
  }
  return null;
}

/** { rows, fetchedAt, hasData } for one kind. hasData is false until the page has saved a snapshot. */
export function buildGscBucketList(projectData, kind) {
  const config = GSC_BUCKET_KINDS[kind];
  const snapshot = config ? readSnapshot(projectData, config.keys) : null;
  const current = Array.isArray(snapshot?.currentRows) ? snapshot.currentRows : null;
  const previous = Array.isArray(snapshot?.previousRows) ? snapshot.previousRows : null;
  if (!snapshot || (!current && !previous)) return { rows: [], fetchedAt: "", hasData: false };

  const rows = buildKeywordRows(current || [], previous || [], snapshot.selectedSite || "")
    .filter(config.pick)
    .sort(config.sort);
  return { rows, fetchedAt: snapshot.fetchedAt || "", hasData: true };
}
