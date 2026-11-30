export function csvEscape(value) {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function downloadTextFile(filename, content, type = "text/csv;charset=utf-8") {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function rowsToCsv(headers, rows) {
  return [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => headers.map((header) => csvEscape(row[header])).join(",")),
  ].join("\n");
}

// ---------- "Export all issues" ----------

const ISSUE_HEADERS = ["Category", "Group", "Issue", "Severity", "Affected URLs", "URL", "HTTP status", "Page title", "Indexable"];
// Crawled titles and URLs are someone else's text: a spreadsheet must not run them as formulas.
const asText = (value) => (typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

/** One row per detected issue and affected URL, from the audit's issue categories. */
export function issueExportRows(categories) {
  const seen = new Set();
  const rows = [];
  for (const category of categories || []) {
    const groups = category.subgroups || [{ label: "", items: category.items }];
    for (const group of groups) {
      for (const issue of group.items || []) {
        const key = issue.slug || issue.title;
        if (!(issue.crawled > 0) || seen.has(key)) continue;
        seen.add(key);
        for (const page of issue.urls?.length ? issue.urls : [{}]) {
          rows.push({
            Category: category.title || "",
            Group: group.label || "",
            Issue: issue.title || "",
            Severity: issue.severity || "",
            "Affected URLs": issue.crawled,
            URL: page.url || "",
            "HTTP status": page.status ?? "",
            "Page title": page.title || "",
            Indexable: page.indexable === undefined ? "" : page.indexable ? "Yes" : "No",
          });
        }
      }
    }
  }
  return rows;
}

/** The CSV text (with a BOM so Excel reads it as UTF-8), or "" when there is nothing to export. */
export function issuesCsv(categories) {
  const rows = issueExportRows(categories);
  if (!rows.length) return "";
  const safe = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, asText(value)])));
  return `\uFEFF${rowsToCsv(ISSUE_HEADERS, safe)}`;
}

/** Downloads every detected issue of the project as <site>-site-audit-issues.csv. */
export function downloadAllIssues(categories, siteName) {
  const csv = issuesCsv(categories);
  if (csv) downloadTextFile(`${slugForFilename(siteName || "site")}-site-audit-issues.csv`, csv);
}

export function slugForFilename(value = "export") {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "export";
}
