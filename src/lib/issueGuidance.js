// Plain-language why/how-to-fix guidance for an audit issue (shared by the issue list and detail page).
export function getIssueGuidance(data) {
  const title = String(data?.title || "This issue");
  const description = String(data?.description || "").trim();
  const slug = String(data?.slug || "").toLowerCase();
  const combined = `${slug} ${title}`.toLowerCase();
  const defaultWhy =
    description ||
    `${title} can make search engines waste crawl budget, misunderstand the page, or show weaker search snippets.`;
  let how =
    "Review the affected URLs, update the CMS/template rule that creates the issue, publish the change, and run another crawl to confirm the issue count drops.";

  if (combined.includes("canonical")) {
    how =
      "Set each affected page to a single indexable canonical URL, avoid canonicals that point to redirects or errors, and make sure the canonical target is the preferred page.";
  } else if (combined.includes("noindex") || combined.includes("nofollow")) {
    how =
      "Check meta robots and X-Robots-Tag rules, remove accidental noindex/nofollow directives from pages that should rank, then recrawl the affected URLs.";
  } else if (combined.includes("title")) {
    how =
      "Add one clear title tag per page, keep it unique, align it with the page intent, and avoid duplicate, empty, or overly long title templates.";
  } else if (combined.includes("description")) {
    how =
      "Add one useful meta description per page, keep it unique, and rewrite empty, duplicate, too short, or too long descriptions in the page template.";
  } else if (combined.includes("redirect") || combined.includes("3xx")) {
    how =
      "Update internal links, canonicals, and sitemap entries to point directly at the final 200 URL, then remove unnecessary redirect hops.";
  } else if (combined.includes("4xx") || combined.includes("broken")) {
    how =
      "Restore the missing page, redirect it to the best replacement, or remove internal links and sitemap entries that still point to the broken URL.";
  } else if (combined.includes("sitemap")) {
    how =
      "Regenerate the sitemap so it only contains canonical, indexable, 200-status URLs, then resubmit it after deployment.";
  } else if (combined.includes("alt")) {
    how =
      "Add concise, descriptive alt text to linked images that communicate meaning, and leave decorative images empty only when they are truly decorative.";
  } else if (combined.includes("word count") || combined.includes("content")) {
    how =
      "Expand thin pages with useful original copy, consolidate near-duplicates, and make sure the page answers the search intent better than competing pages.";
  }

  return { why: defaultWhy, how };
}
