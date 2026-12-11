// WordPress short links (/?p=123) answer with a 301 to the real page. They are crawled, but they are not pages anyone
// audits, so Page Explorer and the Overview's URL distribution both leave them out. One definition keeps the numbers equal.
export function isShortLinkRedirect(row) {
  if (Number(row?.status || 0) !== 301) return false;
  try {
    return new URL(row.url || "").searchParams.has("p");
  } catch {
    return false;
  }
}
