// Crawl Optimization audit, shared by the page (browser) and the scheduled run (server).

export const CRAWL_CHECKS = [
  { id: "shortlinks", name: "Shortlinks Tags", pattern: /<link[^>]*rel=["']shortlink["'][^>]*>/gi, priority: "HIGH", category: "metadata", desc: "Shortlinks add unnecessary code and potential redirect chains" },
  { id: "rest_api_tag", name: "REST API Tag", pattern: /<link[^>]*rel=["']https:\/\/api\.w\.org\/["'][^>]*>/gi, priority: "MEDIUM", category: "metadata", desc: "Exposes WordPress REST API endpoint in HTML" },
  { id: "rsd_wlw", name: "RSD / WLW Link Tags", pattern: /<link[^>]*rel=["'](EditURI|wlwmanifest)["'][^>]*>/gi, priority: "LOW", category: "metadata", desc: "Legacy blog editing protocol links" },
  { id: "oembed", name: "oEmbed Links", pattern: /<link[^>]*(type=["']application\/(json|xml)\+oembed["']|title=["']oEmbed)[^>]*>/gi, priority: "HIGH", category: "metadata", desc: "oEmbed discovery links for embedding content" },
  { id: "generator", name: "Generator Meta Tag", pattern: /<meta[^>]*name=["']generator["'][^>]*>/gi, priority: "MEDIUM", category: "metadata", desc: "Reveals CMS/platform version information" },
  { id: "pingback", name: "Pingback Link", pattern: /<link[^>]*rel=["']pingback["'][^>]*>/gi, priority: "LOW", category: "metadata", desc: "Pingback URL for trackbacks" },
  { id: "rss_feed", name: "RSS Feed Links", pattern: /<link[^>]*type=["']application\/rss\+xml["'][^>]*>/gi, priority: "MEDIUM", category: "feeds", desc: "RSS feed auto-discovery links in page head" },
  { id: "comments_feed", name: "Comments Feed Links", pattern: /comments\/feed|Comments Feed/gi, priority: "MEDIUM", category: "feeds", desc: "Comments RSS feed links" },
  { id: "emoji_scripts", name: "WordPress Emoji Scripts", pattern: /wp-emoji-release\.min\.js|window\._wpemojiSettings|twemoji/gi, priority: "HIGH", category: "scripts", desc: "WordPress emoji scripts" },
  { id: "wp_embed", name: "WP Embed Script", pattern: /wp-embed\.min\.js/gi, priority: "MEDIUM", category: "scripts", desc: "WordPress embed functionality script" },
  { id: "search_url_format", name: "Search URL Uses /search/ Format", pattern: /href=["'][^"']*\/search\/[a-zA-Z0-9]/gi, priority: "MEDIUM", category: "redirects", desc: "Search URLs should usually canonicalize to a single format" },
  { id: "external_ga", name: "External Google Analytics", pattern: /googletagmanager\.com\/gtag|google-analytics\.com\/analytics/gi, priority: "LOW", category: "redirects", desc: "Consider self-hosting analytics to reduce DNS lookups" },
];

export const SECTION_TITLES = {
  metadata: "Unnecessary Metadata",
  feeds: "Feed Links",
  scripts: "Scripts & Styles",
  redirects: "Redirect Optimizations",
  technical: "Indexability & Crawlability",
};

export function issueCheck(name, desc, priority, passed, detail = "") {
  return { name, desc, priority, status: passed ? "clean" : "found", detail };
}

export function regexCheck(definition, html) {
  const matches = Array.from(String(html || "").matchAll(new RegExp(definition.pattern.source, definition.pattern.flags)));
  return issueCheck(
    definition.name,
    definition.desc,
    definition.priority,
    matches.length === 0,
    matches.length ? `${matches.length} occurrence(s) found` : ""
  );
}

export function buildCrawlAudit(target, crawlData, html) {
  const audit = crawlData.audit || {};
  const regexSections = CRAWL_CHECKS.reduce((acc, item) => {
    if (!acc[item.category]) acc[item.category] = [];
    acc[item.category].push(regexCheck(item, html));
    return acc;
  }, {});

  const sections = [
    ...Object.entries(regexSections).map(([id, checks]) => ({ id, title: SECTION_TITLES[id], checks })),
    {
      id: "technical",
      title: SECTION_TITLES.technical,
      checks: [
        issueCheck("HTTP Status OK", "Page should return a crawlable 2xx status", "HIGH", crawlData.status >= 200 && crawlData.status < 300, `HTTP ${crawlData.status || 0}`),
        issueCheck("No Meta Refresh Redirect", "Meta refresh redirects waste crawl signals", "HIGH", !audit.metaRefreshRedirect, audit.metaRefreshRedirect ? "Meta refresh found" : ""),
        issueCheck("Robots Indexable", "Robots meta should not block indexing", "HIGH", !audit.noindex, audit.robotsMeta || "Noindex detected"),
        issueCheck("Canonical URL Set", "Canonical consolidates duplicate URLs", "MEDIUM", Boolean(audit.canonicalUrl), audit.canonicalUrl || "Missing canonical"),
        issueCheck("Sitemap Links Discovered", "Sitemaps help search engines discover URLs", "MEDIUM", (crawlData.sitemaps?.length || 0) > 0 || /sitemap\.xml/i.test(html), `${crawlData.sitemaps?.length || 0} sitemap(s)`),
        issueCheck("Internal Links Found", "Pages need crawlable internal links", "MEDIUM", (audit.linksCount || 0) > 0, `${audit.linksCount || 0} link(s)`),
        issueCheck("No Mixed Content", "HTTP resources on HTTPS pages reduce quality", "HIGH", (audit.mixedContentCount || 0) === 0, `${audit.mixedContentCount || 0} mixed resources`),
        issueCheck("Images Have Alt Text", "Missing alt text weakens image SEO", "LOW", (audit.missingImageAltCount || 0) === 0, `${audit.missingImageAltCount || 0} missing alt`),
        issueCheck("Reasonable HTML Size", "Huge HTML can slow crawling", "LOW", Number(crawlData.sizeKb || 0) < 500, `${crawlData.sizeKb || 0} KB`),
      ],
    },
  ];

  const all = sections.flatMap((section) => section.checks);
  return {
    url: crawlData.finalUrl || target,
    pageSourceSize: `${Math.round((html.length / 1024) * 10) / 10} KB`,
    totalChecks: all.length,
    clean: all.filter((item) => item.status === "clean").length,
    highPriority: all.filter((item) => item.status !== "clean" && item.priority === "HIGH").length,
    medium: all.filter((item) => item.status !== "clean" && item.priority === "MEDIUM").length,
    low: all.filter((item) => item.status !== "clean" && item.priority === "LOW").length,
    sections,
  };
}
