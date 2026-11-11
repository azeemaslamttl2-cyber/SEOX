// Case/whitespace-normalised EXACT matching of tool keywords against loaded Search Console rows.
// Pure and local: no network calls. GSC metrics stay GSC metrics; this only says "also in Search Console".
export function normalizeKeyword(value) {
  return String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// items: strings or { keyword }. Returns Map<normalizedKeyword, gscRow> for matched items only.
export function matchGscKeywords(items, gscRows) {
  const matches = new Map();
  if (!Array.isArray(items) || !Array.isArray(gscRows) || !gscRows.length) return matches;
  const byKeyword = new Map();
  for (const row of gscRows) {
    const key = normalizeKeyword(row?.keyword);
    if (key && !byKeyword.has(key)) byKeyword.set(key, row);
  }
  for (const item of items) {
    const key = normalizeKeyword(typeof item === 'string' ? item : item?.keyword);
    if (key && byKeyword.has(key)) matches.set(key, byKeyword.get(key));
  }
  return matches;
}
