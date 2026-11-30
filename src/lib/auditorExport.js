import { strToU8, zipSync } from "fflate";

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

// A BOM so Excel reads the file as UTF-8.
function spreadsheetCsv(headers, rows) {
  const safe = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, asText(value)])));
  return `\uFEFF${rowsToCsv(headers, safe)}`;
}

/** CSV of any table: columns are [header, row => value] pairs. */
export function tableCsv(columns, rows) {
  return spreadsheetCsv(
    columns.map(([header]) => header),
    rows.map((row) => Object.fromEntries(columns.map(([header, value]) => [header, value(row) ?? ""])))
  );
}

export function downloadTableCsv(name, columns, rows) {
  if (rows.length) downloadTextFile(`${slugForFilename(name)}.csv`, tableCsv(columns, rows));
}

/** The CSV text of every issue and affected URL, or "" when there is nothing to export. */
export function issuesCsv(categories) {
  const rows = issueExportRows(categories);
  return rows.length ? spreadsheetCsv(ISSUE_HEADERS, rows) : "";
}

/**
 * Bulk export "All issues": a ZIP with summary.csv (every tracked issue and its counts), all-issues.csv
 * (every issue and affected URL) and one report per detected issue under issues/.
 */
export function issuesZip(categories) {
  const tracked = (categories || []).flatMap((category) =>
    category.subgroups ? category.subgroups.flatMap((group) => group.items) : category.items || []
  );
  const summary = tracked.map((item) => ({ severity: item.severity, title: item.title, crawled: item.crawled || 0, change: item.change || 0 }));
  const files = { "summary.csv": strToU8(spreadsheetCsv(["severity", "title", "crawled", "change"], summary)) };
  const rows = issueExportRows(categories);
  if (rows.length) {
    files["all-issues.csv"] = strToU8(spreadsheetCsv(ISSUE_HEADERS, rows));
    const byIssue = new Map();
    for (const row of rows) byIssue.set(row.Issue, [...(byIssue.get(row.Issue) || []), row]);
    for (const [title, issueRows] of byIssue) {
      let name = slugForFilename(title);
      for (let n = 2; files[`issues/${name}.csv`]; n += 1) name = `${slugForFilename(title)}-${n}`;
      files[`issues/${name}.csv`] = strToU8(spreadsheetCsv(ISSUE_HEADERS, issueRows));
    }
  }
  return zipSync(files);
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
