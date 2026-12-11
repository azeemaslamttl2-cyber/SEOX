import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ChevronRight,
  ChevronDown,
  ExternalLink,
  HelpCircle,
  Search,
  Download,
  AlertCircle,
} from "lucide-react";
import { useAuditData } from "../../hooks/useAuditData.js";
import JiraIssuePanel from "../../components/auditor/JiraIssuePanel.jsx";
import { buildAuditorFinding } from "../../lib/jiraFindings.js";
import { getIssueGuidance } from "../../lib/issueGuidance.js";
import { downloadTableCsv } from "../../lib/auditorExport.js";
import { AdvancedFilterForm, AdvancedFilterToggle, ColumnsMenu, HiddenColumns, LostNotice, ResultTabs, useAdvancedFilter } from "../../components/auditor/TableControls.jsx";
import { matchesRules } from "../../lib/auditorAdvancedFilter.js";
import { usePagedList } from "../../hooks/usePagedList.js";
import Pager from "../../components/Pager.jsx";

// Fields and headers of the affected-URL table.
const FIELDS = [
  { key: "url", label: "URL" },
  { key: "title", label: "Title" },
  { key: "status", label: "HTTP status code" },
  { key: "indexable", label: "Is indexable page" },
];
const TABLE_HEADERS = [
  "PR", "URL", "Organic traffic", "HTTP status code", "Is indexable page", "Is noindex", "Patch noindex",
  "Is nofollow", "Patch nofollow", "Meta robots", "Robots HTTP headers",
];
const fieldValue = (row, field) => {
  if (field === "title") return pageLabelForRow(row);
  if (field === "indexable") return row.indexable === undefined ? "" : row.indexable ? "Yes" : "No";
  return row[field];
};

const AFFECTED_COLUMNS = [
  ["URL", (u) => u.url],
  ["Title", (u) => pageLabelForRow(u)],
  ["HTTP status code", (u) => u.status],
  ["Is indexable page", (u) => (u.indexable === undefined ? "" : u.indexable ? "Yes" : "No")],
];

export default function AuditorIssueDetail() {
  const { slug } = useParams();
  const [search, setSearch] = useState("");
  const [resultTab, setResultTab] = useState("all");
  const advanced = useAdvancedFilter(FIELDS[0].key);
  const [hiddenColumns, setHiddenColumns] = useState([]);
  const auditData = useAuditData();
  const data = useMemo(
    () => buildIssueDetail(auditData, slug),
    [auditData, slug]
  );
  // The search box (URL or title), then the advanced rules on top.
  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? data.urls.filter((u) => `${u.url} ${pageLabelForRow(u)}`.toLowerCase().includes(q)) : data.urls;
  }, [data.urls, search]);
  const urls = searched.filter((u) => matchesRules(u, advanced.applied.rules, advanced.applied.logic, fieldValue));
  const previewCount = advanced.open ? searched.filter((u) => matchesRules(u, advanced.rules, advanced.logic, fieldValue)).length : 0;
  const filtered = urls.length !== data.urls.length;
  // Search, advanced filters and the export all work on the whole list; only the display is paged.
  const { rows: pageUrls, pagerProps } = usePagedList(urls, { resetKey: `${data.slug}|${search}|${JSON.stringify(advanced.applied)}` });
  const titleIssue = isTitleIssue(data.slug);
  const missingAltIssue = data.slug === "missing-alt-text";

  // The Jira panel takes a self-describing finding rather than reading the
  // crawl context, so the same component works on the Speed and WordPress
  // Security pages too. The first affected URL is the one a single Jira issue
  // is scoped to; `total` carries the real count into the description.
  const jiraFinding = useMemo(
    () => (data.urls.length ? buildAuditorFinding(data, data.urls[0]) : null),
    [data]
  );

  return (
    <div className="space-y-4">
      {/* Breadcrumb header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm">
          <Link
            to="/auditor/issues"
            className="font-semibold text-white/60 transition hover:text-white"
          >
            Issues
          </Link>
          <ChevronRight className="h-4 w-4 text-white/30" />
          <span className="flex items-center gap-2 font-display text-lg font-bold tracking-tight text-white">
            <AlertCircle className="h-4 w-4 text-amber-400" />
            {data.title}
          </span>
          <WhyFixTooltip data={data} />
          <span className="ml-2 text-xs text-white/40">· /{slug}</span>
        </div>

      </div>

      {/* Filter tabs */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/10 bg-ink-800/60 p-1.5 backdrop-blur">
        <div className="ml-auto flex items-center gap-2 px-2">
          <div className="hidden h-8 items-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-xs sm:flex">
            <Search className="h-3.5 w-3.5 text-white/40" />
            <input
              type="text"
              placeholder="Word or phrase"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search URL or title"
              className="w-32 bg-transparent text-white placeholder:text-white/30 focus:outline-none"
            />
          </div>
          <AdvancedFilterToggle filter={advanced} />
        </div>
      </div>

      {advanced.open && (
        <AdvancedFilterForm filter={advanced} fields={FIELDS} resultCount={previewCount} onApply={() => setResultTab("all")} />
      )}

      {/* Crawl history */}
      <details className="overflow-hidden rounded-2xl border border-white/10 bg-ink-800/60 backdrop-blur">
        <summary className="flex cursor-pointer items-center justify-between px-4 py-3 text-sm font-semibold text-white">
          <span className="flex items-center gap-1">
            Crawl history
            <HelpCircle className="h-3.5 w-3.5 text-white/30" />
          </span>
          <span className="flex items-center gap-1 text-xs font-medium text-white/50">
            Show chart
            <ChevronDown className="h-3.5 w-3.5 transition-transform [details[open]_&]:rotate-180" />
          </span>
        </summary>
        <div className="border-t border-white/10 px-4 py-5">
          <div className="flex items-end gap-1" style={{ height: 80 }}>
            {data.history.map((v, i) => (
              <div
                key={i}
                className="flex-1 rounded-sm bg-gradient-to-t from-brand-500/40 to-amber-400/80"
                style={{ height: `${(v / data.historyMax) * 100}%` }}
              />
            ))}
          </div>
        </div>
      </details>

      {/* Jira. Renders nothing at all unless Jira is connected and mapped for
          this project, so the page is unchanged for everyone else. */}
      <JiraIssuePanel finding={jiraFinding} />

      {/* Results filter + table */}
      <div className="rounded-2xl border border-white/10 bg-ink-800/60 backdrop-blur">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-3 py-2.5">
          <ResultTabs view={resultTab} onView={setResultTab} count={filtered ? urls.length : data.total} />
          <div className="flex items-center gap-2 text-xs">
            {!titleIssue && !missingAltIssue && (
              <ColumnsMenu columns={TABLE_HEADERS} keep={1} hidden={hiddenColumns} onChange={setHiddenColumns} />
            )}
            <button type="button" onClick={() => downloadTableCsv(`${data.slug || "issue"}-urls`, AFFECTED_COLUMNS, urls)} disabled={resultTab !== "all" || !urls.length} className="flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-white/80 hover:bg-white/[0.08]">
              <Download className="h-3.5 w-3.5" /> Export
            </button>
          </div>
        </div>

        {resultTab !== "all" ? (
          <LostNotice />
        ) : missingAltIssue ? (
          <MissingAltResults data={{ ...data, urls: pageUrls }} />
        ) : titleIssue ? (
          <TitleIssueResults data={{ ...data, urls: pageUrls }} />
        ) : (
        <div className="overflow-x-auto">
          <HiddenColumns table="id-results" hidden={hiddenColumns} />
          <table className="id-results w-full min-w-[1100px] text-sm">
            <thead>
              <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-white/40">
                <th className="px-3 py-3 font-medium">
                  <span className="flex items-center gap-1">PR <ChevronDown className="h-3 w-3" /></span>
                </th>
                <th className="px-3 py-3 font-medium">URL</th>
                <th className="px-3 py-3 text-right font-medium">Organic traffic</th>
                <th className="px-3 py-3 text-center font-medium">HTTP status code</th>
                <th className="px-3 py-3 text-center font-medium">Is indexable page</th>
                <th className="px-3 py-3 text-center font-medium">Is noindex</th>
                <th className="px-3 py-3 font-medium">Patch it</th>
                <th className="px-3 py-3 text-center font-medium">Is nofollow</th>
                <th className="px-3 py-3 font-medium">Patch it</th>
                <th className="px-3 py-3 font-medium">Meta robots</th>
                <th className="px-3 py-3 font-medium">Robots HTTP headers</th>
                <th className="w-8 py-3" />
              </tr>
            </thead>
            <tbody>
              {pageUrls.map((u, i) => (
                <tr
                  key={i}
                  className="group border-b border-white/[0.05] transition-colors hover:bg-white/[0.025]"
                >
                  <td className="px-3 py-3">
                    <PRBadge value={u.pr} />
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex items-start gap-2">
                      <span className="type-badge is-html mt-0.5 id-type-badge">
                        HTML
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-white">
                          {pageLabelForRow(u)}
                        </p>
                        <FullUrlLink url={u.url} />
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-white/60">{u.traffic}</td>
                  <td className="px-3 py-3 text-center">
                    <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-400">
                      {u.status}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-center text-white/70">
                    {u.indexable ? "Yes" : "No"}
                  </td>
                  <td className="px-3 py-3 text-center font-medium text-white">
                    {u.noindex ? "Yes" : "No"}
                  </td>
                  <td className="px-3 py-3">
                    <PatchInput placeholder="Change noindex" />
                  </td>
                  <td className="px-3 py-3 text-center text-white/70">
                    {u.nofollow ? "Yes" : "No"}
                  </td>
                  <td className="px-3 py-3">
                    <PatchInput placeholder="Change nofollow" />
                  </td>
                  <td className="px-3 py-3">
                    <ul className="space-y-0.5 text-xs text-white/70">
                      {u.robots.map((r) => (
                        <li key={r}>» {r}</li>
                      ))}
                    </ul>
                  </td>
                  <td className="px-3 py-3 text-xs text-white/60">{u.headers || "—"}</td>
                  <td className="py-3 text-right">
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}

        {resultTab === "all" && (
          <Pager {...pagerProps} className="border-t border-white/10 px-4 py-3">
            {filtered && <span>filtered from {data.total.toLocaleString()} affected URLs</span>}
          </Pager>
        )}
      </div>
    </div>
  );
}

function MissingAltResults({ data }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1100px] text-sm">
        <thead>
          <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-white/40">
            <th className="px-3 py-3 font-medium">
              <span className="flex items-center gap-1">
                PR <ChevronDown className="h-3 w-3" />
              </span>
            </th>
            <th className="px-3 py-3 font-medium">URL</th>
            <th className="px-3 py-3 text-right font-medium">Organic traffic</th>
            <th className="px-3 py-3 text-center font-medium">HTTP status code</th>
            <th className="px-3 py-3 font-medium">Linked images without alt attribute</th>
            <th className="px-3 py-3 text-center font-medium">
              No. of linked images without alt attribute
            </th>
            <th className="w-8 py-3" />
          </tr>
        </thead>
        <tbody>
          {data.urls.map((u, i) => {
            const images = Array.isArray(u.linkedImagesWithoutAltAttribute)
              ? u.linkedImagesWithoutAltAttribute
              : [];
            return (
              <tr
                key={i}
                className="group border-b border-white/[0.05] transition-colors hover:bg-white/[0.025]"
              >
                <td className="px-3 py-3">
                  <PRBadge value={u.pr} />
                </td>
                <td className="px-3 py-3">
                  <div className="flex items-start gap-2">
                    <span className="type-badge is-html mt-0.5 id-type-badge">
                      HTML
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white">
                        {pageLabelForRow(u)}
                      </p>
                      <FullUrlLink url={u.url} />
                    </div>
                  </div>
                </td>
                <td className="px-3 py-3 text-right tabular-nums text-white/60">
                  {u.traffic || 0}
                </td>
                <td className="px-3 py-3 text-center">
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-400">
                    {u.status}
                  </span>
                </td>
                <td className="px-3 py-3">
                  {images.length ? (
                    <ul className="max-w-[460px] space-y-1 text-xs">
                      {images.slice(0, 3).map((imageUrl) => (
                        <li key={imageUrl}>
                          <a
                            href={imageUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-start gap-1 text-brand-300 hover:underline"
                          >
                            <span className="break-all">{imageUrl}</span>
                            <ExternalLink className="mt-0.5 h-3 w-3 flex-shrink-0" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-white/35">No image URL captured</span>
                  )}
                </td>
                <td className="px-3 py-3 text-center tabular-nums text-brand-300">
                  {u.missingAltImageCount || images.length || 1}
                </td>
                <td className="py-3 text-right">
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TitleIssueResults({ data }) {
  const missingIssue = data.slug?.includes("title-tag-missing");

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[980px] text-sm">
        <thead>
          <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-white/40">
            <th className="px-3 py-3 font-medium">
              <span className="flex items-center gap-1">
                PR <ChevronDown className="h-3 w-3" />
              </span>
            </th>
            <th className="px-3 py-3 font-medium">URL</th>
            <th className="px-3 py-3 text-right font-medium">Organic traffic</th>
            <th className="px-3 py-3 text-center font-medium">HTTP status code</th>
            <th className="px-3 py-3 font-medium">Title tag</th>
            <th className="px-3 py-3 text-center font-medium">Title length</th>
            <th className="px-3 py-3 text-center font-medium">Is indexable page</th>
            <th className="px-3 py-3 font-medium">Patch it</th>
            <th className="w-8 py-3" />
          </tr>
        </thead>
        <tbody>
          {data.urls.map((u, i) => {
            const titleText = String(
              u.titleTag ?? u.pageTitle ?? (missingIssue ? "" : u.title) ?? ""
            ).trim();
            const titleLength =
              typeof u.titleLength === "number" ? u.titleLength : titleText.length;
            const status = u.titleTagStatus || (titleText ? "Present" : "Missing");
            return (
              <tr
                key={i}
                className="group border-b border-white/[0.05] transition-colors hover:bg-white/[0.025]"
              >
                <td className="px-3 py-3">
                  <PRBadge value={u.pr} />
                </td>
                <td className="px-3 py-3">
                  <div className="flex items-start gap-2">
                    <span className="type-badge is-html mt-0.5 id-type-badge">
                      HTML
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white">
                        {pageLabelForRow(u)}
                      </p>
                      <FullUrlLink url={u.url} />
                    </div>
                  </div>
                </td>
                <td className="px-3 py-3 text-right tabular-nums text-white/60">
                  {u.traffic}
                </td>
                <td className="px-3 py-3 text-center">
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-400">
                    {u.status}
                  </span>
                </td>
                <td className="px-3 py-3">
                  {titleText ? (
                    <span className="block max-w-[360px] truncate text-white/80">
                      {titleText}
                    </span>
                  ) : (
                    <span
                      className={`inline-flex rounded-md px-2 py-0.5 text-xs font-semibold ${
                        status === "Empty"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {status}
                    </span>
                  )}
                </td>
                <td className="px-3 py-3 text-center tabular-nums text-white/70">
                  {titleLength}
                </td>
                <td className="px-3 py-3 text-center text-white/70">
                  {u.indexable ? "Yes" : "No"}
                </td>
                <td className="px-3 py-3">
                  <PatchInput
                    placeholder={missingIssue ? "Add title tag" : "Rewrite title"}
                  />
                </td>
                <td className="py-3 text-right">
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function FullUrlLink({ url, icon = "external" }) {
  const Icon = icon === "search" ? Search : ExternalLink;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="flex items-start gap-1 text-xs leading-snug text-brand-300 hover:underline"
    >
      <span className="break-all">{url}</span>
      <Icon className="mt-0.5 h-3 w-3 flex-shrink-0" />
    </a>
  );
}

function WhyFixTooltip({ data }) {
  const guidance = getIssueGuidance(data);

  return (
    <span className="group relative ml-1 inline-flex">
      <button
        type="button"
        className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-white/45 transition hover:bg-white/[0.04] hover:text-white/80 focus:outline-none focus:ring-1 focus:ring-brand-400/50"
        aria-label={`Why and how to fix: ${data.title}`}
      >
        <HelpCircle className="h-3.5 w-3.5" /> Why and how to fix
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-0 top-full z-30 mt-2 w-[340px] rounded-lg border border-white/10 bg-ink-950/95 p-3 text-left text-xs leading-relaxed text-white/70 opacity-0 shadow-2xl shadow-black/40 backdrop-blur transition group-hover:opacity-100 group-focus-within:opacity-100"
      >
        <span className="block text-[11px] font-semibold uppercase tracking-wide text-brand-200">
          Why it matters
        </span>
        <span className="mt-1 block">{guidance.why}</span>
        <span className="mt-3 block text-[11px] font-semibold uppercase tracking-wide text-brand-200">
          How to fix
        </span>
        <span className="mt-1 block">{guidance.how}</span>
      </span>
    </span>
  );
}


function buildIssueDetail(auditData, slug) {
  const issue = findIssueBySlug(auditData, slug) || auditData.issueDetail;
  const total = Math.max(
    0,
    Object.prototype.hasOwnProperty.call(issue, "crawled")
      ? issue.crawled
      : auditData.issueDetail.urls.length
  );
  const urls = Array.isArray(issue.urls) && issue.urls.length > 0
    ? issue.urls
    : [];
  const history = normalizeHistory(issue.spark, total);

  return {
    ...auditData.issueDetail,
    slug: slug || issue.slug,
    title: issue.title || auditData.issueDetail.title,
    severity: issue.severity || auditData.issueDetail.severity,
    description: issue.description || auditData.issueDetail.description,
    fixable: Boolean(issue.fixable),
    total,
    urls,
    history,
    historyMax: Math.max(...history, 1),
  };
}

function isTitleIssue(slug = "") {
  return slug.includes("title");
}

function findIssueBySlug(auditData, slug) {
  const rows = [
    ...auditData.whatsNew,
    ...auditData.topIssues,
    ...auditData.issueCategories.flatMap((category) =>
      category.subgroups
        ? category.subgroups.flatMap((group) => group.items)
        : category.items
    ),
  ];
  return rows.find((row) => row.slug === slug);
}

function normalizeHistory(spark, total) {
  if (Array.isArray(spark) && spark.length > 0) return spark;
  return total > 0 ? [total] : [0];
}

function pageLabelForRow(row) {
  const rawTitle = String(row.pageTitle || row.title || "").trim();
  if (rawTitle && !/^title tag missing or empty/i.test(rawTitle)) return rawTitle;
  try {
    const url = new URL(row.url);
    const path = url.pathname.replace(/^\/|\/$/g, "");
    if (!path) return url.hostname;
    return path
      .split("/")
      .filter(Boolean)
      .slice(-2)
      .join(" / ")
      .replace(/[-_]+/g, " ");
  } catch {
    return rawTitle || "Untitled page";
  }
}

function PRBadge({ value }) {
  // Tone by PR value, like Ahrefs DR
  const tone = value >= 40 ? "is-high" : value >= 20 ? "is-mid" : "is-low";
  return <span className={`pr-badge ${tone}`}>{value}</span>;
}

function PatchInput({ placeholder }) {
  return (
    <input
      type="text"
      placeholder={placeholder}
      className="w-32 rounded-md border border-dashed border-brand-500/30 bg-transparent px-2 py-1 text-xs text-white placeholder:text-brand-400/50 transition focus:border-brand-500/60 focus:outline-none"
    />
  );
}
