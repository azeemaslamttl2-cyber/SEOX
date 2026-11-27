// EEAT audit, shared by the page (browser) and the scheduled run (server).

export function normalizeAuditUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Enter a domain or URL to analyze.");
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const parsed = new URL(withProtocol);
  parsed.hash = "";
  return parsed.toString();
}

export function stripTags(value) {
  return String(value || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseAttributes(value = "") {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const match of value.matchAll(attrRe)) {
    attrs[match[1].toLowerCase()] = match[2] || match[3] || match[4] || "";
  }
  return attrs;
}

export function parseAnchors(html, baseUrl) {
  const anchors = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;

  for (const match of String(html || "").matchAll(re)) {
    const attrs = parseAttributes(match[1] || "");
    const rawHref = attrs.href || "";
    let href = rawHref;
    try {
      href = href ? new URL(href, baseUrl).toString() : "";
    } catch {
      href = rawHref;
    }
    anchors.push({
      href,
      rawHref,
      rel: String(attrs.rel || "").toLowerCase(),
      target: String(attrs.target || "").toLowerCase(),
      text: stripTags(match[2] || ""),
    });
  }

  return anchors;
}

export function collectCrawlLinks(crawlData) {
  return Array.isArray(crawlData?.links)
    ? crawlData.links.map((item) =>
      typeof item === "string"
        ? { href: item, rawHref: item, text: item, rel: "", target: "" }
        : {
          href: item.url || "",
          rawHref: item.href || item.url || "",
          text: item.anchor || item.url || "",
          rel: item.rel || "",
          target: item.target || "",
        }
    )
    : [];
}

export function collectResources(crawlData) {
  return Array.isArray(crawlData?.resources)
    ? crawlData.resources.map((item) => (typeof item === "string" ? { url: item } : item))
    : [];
}

export function textIncludesAny(value, terms) {
  const haystack = String(value || "").toLowerCase();
  return terms.some((term) => haystack.includes(term));
}

export function findLink(links, terms) {
  return links.find((link) => textIncludesAny(`${link.href} ${link.text}`, terms));
}

export function countLinks(links, terms) {
  return links.filter((link) => textIncludesAny(`${link.href} ${link.text}`, terms)).length;
}

export function collectSchemaTypes(value, output = new Set()) {
  if (!value) return output;
  if (Array.isArray(value)) {
    value.forEach((item) => collectSchemaTypes(item, output));
    return output;
  }
  if (typeof value !== "object") return output;

  const type = value["@type"];
  if (Array.isArray(type)) type.forEach((item) => output.add(String(item).toLowerCase()));
  else if (type) output.add(String(type).toLowerCase());

  Object.values(value).forEach((item) => collectSchemaTypes(item, output));
  return output;
}

export function getSchemaTypes(html) {
  const types = new Set();
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

  for (const match of String(html || "").matchAll(re)) {
    const attrs = parseAttributes(match[1] || "");
    if (!String(attrs.type || "").toLowerCase().includes("ld+json")) continue;
    try {
      collectSchemaTypes(JSON.parse((match[2] || "").trim()), types);
    } catch {
      // Keep the JSON-LD presence signal even if one block is malformed.
    }
  }

  return Array.from(types);
}

export function check(name, desc, passed, passBadge, failBadge = "Not found") {
  return {
    name,
    desc,
    status: passed ? "pass" : "fail",
    badge: passed ? passBadge : failBadge,
  };
}

export function section(id, title, checks) {
  const passed = checks.filter((item) => item.status === "pass").length;
  const total = checks.length;
  return {
    id,
    title,
    passed,
    total,
    percent: total ? Math.round((passed / total) * 100) : 0,
    checks,
  };
}

export function ratingFromScore(score) {
  if (score >= 90) return "Excellent";
  if (score >= 75) return "Good";
  if (score >= 55) return "Needs Work";
  return "Poor";
}

export function sameHostname(left, right) {
  try {
    return (
      new URL(left).hostname.replace(/^www\./, "") ===
      new URL(right).hostname.replace(/^www\./, "")
    );
  } catch {
    return false;
  }
}

export function isPlaceholderHref(link) {
  const rawHref = String(link.rawHref ?? link.href ?? "").trim().toLowerCase();
  return (
    !rawHref ||
    rawHref === "#" ||
    rawHref === "/#" ||
    rawHref.startsWith("javascript:void(0") ||
    rawHref === "javascript:;"
  );
}

export function buildEeatResult(targetUrl, crawlData, robotsData, html) {
  const audit = crawlData.audit || {};
  const finalUrl = crawlData.finalUrl || crawlData.url || targetUrl;
  const parsedUrl = new URL(finalUrl);
  const crawlLinks = collectCrawlLinks(crawlData);
  const htmlLinks = parseAnchors(html, finalUrl);
  const links = htmlLinks.length ? htmlLinks : crawlLinks;
  const resources = collectResources(crawlData);
  const bodyText = stripTags(html);
  const bodyLower = bodyText.toLowerCase();
  const htmlLower = String(html || "").toLowerCase();
  const schemaTypes = getSchemaTypes(html);
  const schemaSet = new Set(schemaTypes);
  const year = new Date().getFullYear();
  const previousYear = year - 1;
  const externalLinks = links.filter((link) => {
    try {
      const linkUrl = new URL(link.href);
      return linkUrl.hostname.replace(/^www\./, "") !== parsedUrl.hostname.replace(/^www\./, "");
    } catch {
      return false;
    }
  });
  const targetBlankLinks = externalLinks.filter((link) => link.target === "_blank");
  const nofollowExternalLinks = externalLinks.filter((link) => /\bnofollow\b/.test(link.rel));
  const emptyLinks = links.filter(isPlaceholderHref);
  const socialPlatforms = ["twitter", "x.com", "facebook", "linkedin", "youtube", "instagram", "pinterest", "tiktok"];
  const socialCount = countLinks(links, socialPlatforms);
  const hasHtml = Boolean(html);

  const sections = [
    section("authority", "Authority & Technical", [
      check("SSL Certificate (HTTPS)", "Website uses a secure HTTPS connection", parsedUrl.protocol === "https:", "HTTPS enabled", "Not using HTTPS"),
      check("HTTP Status OK", "Homepage returns a crawlable 2xx status", crawlData.status >= 200 && crawlData.status < 300, `HTTP ${crawlData.status}`, `HTTP ${crawlData.status || 0}`),
      check("Canonical Tag Set", "Canonical URL is defined for the page", Boolean(audit.canonicalUrl), "Canonical URL set"),
      check("Descriptive Title", "Title tag is present and more useful than just Home", audit.titleLength >= 10 && !/^home$/i.test(audit.titleText || ""), `${audit.titleLength || 0} characters`, audit.titleText ? "Title is too short/generic" : "Title missing"),
      check("H1 Present", "Homepage has a clear H1 heading", audit.h1Count >= 1, `${audit.h1Count} H1 tag(s)`, "No H1 found"),
      check("Meta Description", "Meta description is present", audit.metaDescriptionCount > 0, `${audit.metaDescriptionLength || 0} characters`),
      check("Sitemap Discoverable", "XML sitemap is linked or declared in robots.txt", (robotsData?.sitemaps?.length || 0) > 0 || Boolean(findLink(links, ["sitemap"])), `${robotsData?.sitemaps?.length || countLinks(links, ["sitemap"])} sitemap signal(s)`),
      check("Robots Indexable", "Homepage is not blocked by robots meta or X-Robots-Tag", !audit.noindex && !/noindex/i.test(crawlData.xRobotsTag || ""), "Indexable", audit.robotsMeta || crawlData.xRobotsTag || "Noindex detected"),
      check("Open Graph Tags", "Social sharing metadata is present", !audit.ogMissingAll, `${Object.keys(audit.ogTags || {}).length} OG tag(s)`),
      check("Substantial Visible Content", "Homepage has enough visible text to demonstrate context", (audit.wordCount || bodyText.split(/\s+/).filter(Boolean).length) >= 250, `${audit.wordCount || bodyText.split(/\s+/).filter(Boolean).length} words`, "Thin homepage content"),
    ]),
    section("schema", "Schema Markup", [
      check("JSON-LD Present", "Structured data is included with JSON-LD", schemaTypes.length > 0 || /application\/ld\+json/i.test(html), `${Math.max(schemaTypes.length, 1)} JSON-LD signal(s)`),
      check("Organization Schema", "Organization or WebSite schema exists", schemaSet.has("organization") || schemaSet.has("website") || htmlLower.includes("schema.org/organization"), "Organization/WebSite schema found"),
      check("BreadcrumbList Schema", "Breadcrumb structured data exists", schemaSet.has("breadcrumblist") || htmlLower.includes("breadcrumblist"), "Breadcrumb schema found"),
      check("LocalBusiness Schema", "Local business structured data exists where relevant", schemaSet.has("localbusiness") || htmlLower.includes("localbusiness"), "LocalBusiness schema found"),
    ]),
    section("eeat-pages", "EEAT Pages", [
      check("Privacy Policy Page", "Link to a privacy policy is visible", Boolean(findLink(links, ["privacy"])), "Privacy link found"),
      check("Terms of Service Page", "Link to terms or conditions is visible", Boolean(findLink(links, ["terms", "conditions"])), "Terms link found"),
      check("About Us Page", "Link to an about page is visible", Boolean(findLink(links, ["about"])), "About link found"),
      check("Contact Us Page", "Link to a contact page is visible", Boolean(findLink(links, ["contact"])), "Contact link found"),
      check("Authors/Team Page", "Author, team, staff, or expert pages are visible", Boolean(findLink(links, ["author", "team", "staff", "expert"])), "Author/team signal found"),
      check("Editorial Guidelines", "Editorial policy or review process is linked", Boolean(findLink(links, ["editorial", "review policy", "fact-check", "fact check"])), "Editorial signal found"),
      check("HTML Sitemap", "Human-readable sitemap is linked", Boolean(findLink(links, ["sitemap"])), "Sitemap link found"),
    ]),
    section("footer", "Footer EEAT", [
      check("Copyright Notice", "Copyright or legal ownership is visible", /copyright|©|&copy;/i.test(html), "Copyright notice found"),
      check("Copyright Current Year", "Copyright year is current or recent", new RegExp(`(${year}|${previousYear})`).test(html), "Current/recent year found"),
      check("Physical Address", "Address or location information is visible", textIncludesAny(bodyLower, ["address", "street", "suite", "floor", "city", "location"]), "Address/location signal found"),
      check("Contact Email", "Email address is visible", /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(html), "Email found"),
      check("Phone Number", "Phone number is visible", /(?:\+?\d[\d\s().-]{7,}\d)/.test(bodyText), "Phone number found"),
      check("Social Links", "Social media profiles are linked", socialCount > 0, `${socialCount} social link(s)`),
      check("Footer Menu Links", "Footer includes trust or utility links", countLinks(links, ["about", "contact", "privacy", "terms", "sitemap", "support"]) >= 2, `${countLinks(links, ["about", "contact", "privacy", "terms", "sitemap", "support"])} essential link(s)`),
      check("Short Website Description", "Homepage has enough descriptive copy", (audit.metaDescriptionLength || 0) >= 50 || (audit.wordCount || 0) >= 250, "Description/content found"),
      check("Parent Company Listed", "Company or brand entity is mentioned", textIncludesAny(bodyLower, ["company", "llc", "ltd", "inc", "agency", "group", "studio"]), "Company/entity signal found"),
      check("DMCA or Legal Signal", "DMCA, legal, or policy signal is visible", textIncludesAny(bodyLower, ["dmca", "legal", "policy"]), "Legal/policy signal found"),
    ]),
    section("social", "Social Presence", [
      check("Twitter/X Link", "Twitter/X profile is linked", Boolean(findLink(links, ["twitter", "x.com"])), "Twitter/X link found"),
      check("Facebook Link", "Facebook page is linked", Boolean(findLink(links, ["facebook"])), "Facebook link found"),
      check("LinkedIn Link", "LinkedIn profile is linked", Boolean(findLink(links, ["linkedin"])), "LinkedIn link found"),
      check("YouTube Link", "YouTube channel is linked", Boolean(findLink(links, ["youtube", "youtu.be"])), "YouTube link found"),
      check("Instagram Link", "Instagram profile is linked", Boolean(findLink(links, ["instagram"])), "Instagram link found"),
      check("Pinterest Link", "Pinterest profile is linked", Boolean(findLink(links, ["pinterest"])), "Pinterest link found"),
      check("TikTok Link", "TikTok profile is linked", Boolean(findLink(links, ["tiktok"])), "TikTok link found"),
      check("RSS Feed", "RSS or Atom feed is available", resources.some((item) => /rss|atom|feed/i.test(`${item.url} ${item.type || ""}`)) || Boolean(findLink(links, ["rss", "feed"])), "RSS/feed signal found"),
    ]),
    section("ux", "UX Elements", [
      check("Search Functionality", "Search form or search link is present", /type=["']search["']|role=["']search["']|\/search|\?s=/.test(htmlLower), "Search signal found"),
      check("Back to Top Button", "Back-to-top or top anchor exists", /back-to-top|scroll-top|href=["']#top["']|id=["']top["']/.test(htmlLower), "Back-to-top signal found"),
      check("External Links New Tab", "External links open in a new tab where appropriate", externalLinks.length === 0 || targetBlankLinks.length / externalLinks.length >= 0.5, `${targetBlankLinks.length}/${externalLinks.length} external links use _blank`),
      check("Images Have Alt Text", "Images include alt attributes", (audit.missingImageAltCount || 0) === 0, `${audit.imageCount || 0}/${audit.imageCount || 0} have alt text`, `${audit.missingImageAltCount || 0} missing alt`),
      check("No Mixed Content", "HTTPS pages do not load HTTP resources", (audit.mixedContentCount || 0) === 0, "No mixed content", `${audit.mixedContentCount || 0} mixed resources`),
    ]),
    section("about", "About Us Signals", [
      check("About Page Linked", "About page is visible from homepage", Boolean(findLink(links, ["about"])), "About link found"),
      check("Who We Are Signal", "Page copy explains who the business is", textIncludesAny(bodyLower, ["who we are", "about us", "our story"]), "Identity/story signal found"),
      check("What We Do Signal", "Page copy explains services or expertise", textIncludesAny(bodyLower, ["what we do", "services", "solutions", "expertise"]), "Services/expertise signal found"),
      check("Trust Statement", "Trust, quality, or credibility language is visible", textIncludesAny(bodyLower, ["trusted", "certified", "award", "experience", "expert", "verified"]), "Trust language found"),
      check("Team or Author Signal", "Team, author, expert, or staff signal is visible", textIncludesAny(bodyLower, ["team", "author", "expert", "staff", "founder"]), "Team/author signal found"),
      check("Testimonials or Reviews", "Social proof is visible", textIncludesAny(bodyLower, ["testimonial", "review", "case study", "client", "rating"]), "Social proof found"),
      check("Contact Path", "Users can find a contact path", Boolean(findLink(links, ["contact", "support", "help"])), "Contact/support link found"),
      check("Partner or Featured Signal", "Partners, clients, or featured mentions are visible", textIncludesAny(bodyLower, ["partner", "featured", "as seen", "clients"]), "Partner/featured signal found"),
      check("Substantial Copy", "Page has enough visible text for trust evaluation", (audit.wordCount || 0) >= 250, `${audit.wordCount || 0} words`, "Thin page content"),
    ]),
    section("homepage", "Homepage Checks", [
      check("Homepage Loads", "Homepage can be crawled", crawlData.status >= 200 && crawlData.status < 300, `HTTP ${crawlData.status}`, `HTTP ${crawlData.status || 0}`),
      check("Homepage Not Noindexed", "Homepage is indexable", !audit.noindex, "Homepage is indexable", audit.robotsMeta || "Noindex detected"),
      check('Homepage Title Not "Home"', "Title tag is descriptive", audit.titleText && !/^home$/i.test(audit.titleText), `Title: ${audit.titleText || ""}`.slice(0, 80), "Title is missing/generic"),
      check("Homepage Content Visible", "Homepage has visible copy", (audit.wordCount || 0) >= 150, `${audit.wordCount || 0} words`, "Low visible word count"),
      check("No Homepage Meta Refresh", "Homepage does not use meta refresh redirects", !audit.metaRefreshRedirect, "No meta refresh", "Meta refresh found"),
    ]),
    section("onsite", "EEAT On Site Check", [
      check("No Empty # Links", 'No placeholder href="#" links are present', emptyLinks.length === 0, "No empty links", `${emptyLinks.length} empty link(s)`),
      check("No Staging URLs", "Navigation does not point to staging/dev URLs", !textIncludesAny(htmlLower, ["staging.", "dev.", "localhost", "127.0.0.1"]), "No staging URLs found"),
      check("Links Look Like Links", "Homepage contains meaningful crawlable links", links.length >= 3, `${links.length} link(s)`),
      check("No Content as Background Images", "Images are available as crawlable image resources", (audit.imageCount || 0) > 0 || !/background-image/.test(htmlLower), `${audit.imageCount || 0} image tag(s)`),
      check("External Links Not All Nofollow", "Not every external link is nofollow", externalLinks.length === 0 || nofollowExternalLinks.length < externalLinks.length, `${nofollowExternalLinks.length}/${externalLinks.length} external nofollow`),
      check("Menu/Footer Links Not Nofollow", "Internal navigation links are not all nofollow", links.filter((link) => /\bnofollow\b/.test(link.rel)).length < Math.max(links.length, 1), "Navigation followable"),
      check("Robots Sitemap Not Broken", "Robots sitemap URL is discoverable", (robotsData?.sitemaps?.length || 0) > 0, `${robotsData?.sitemaps?.length || 0} sitemap(s)`),
      check("No Meta Refresh Redirect", "Avoid meta refresh redirects", !audit.metaRefreshRedirect, "No meta refresh"),
      check("Canonical Matches Site", "Canonical points to this domain", !audit.canonicalUrl || sameHostname(audit.canonicalUrl, finalUrl), "Canonical host matches"),
      check("Open Graph URL Set", "OG URL is present", Boolean(audit.ogTags?.["og:url"]), "OG URL found"),
      check("Twitter Card Set", "Twitter card metadata is present", Boolean(audit.twitterTags?.["twitter:card"]), "Twitter card found"),
      check("No HTTP Images on HTTPS", "Images do not downgrade to HTTP", (audit.httpImageCount || 0) === 0, "No HTTP images", `${audit.httpImageCount || 0} HTTP image(s)`),
      check("Crawlable Internal Links", "Homepage exposes internal links for discovery", links.some((link) => {
        try {
          return new URL(link.href).hostname.replace(/^www\./, "") === parsedUrl.hostname.replace(/^www\./, "");
        } catch {
          return false;
        }
      }), "Internal links found"),
      check("HTML Was Parsed", "Analyzer could inspect the homepage HTML", hasHtml, "HTML parsed", "HTML unavailable"),
    ]),
  ];

  const allChecks = sections.flatMap((item) => item.checks);
  const passedChecks = allChecks.filter((item) => item.status === "pass").length;
  const totalAutomated = allChecks.length;
  const score = totalAutomated ? Math.round((passedChecks / totalAutomated) * 100) : 0;

  return {
    url: finalUrl,
    score,
    rating: ratingFromScore(score),
    passedChecks,
    failedChecks: totalAutomated - passedChecks,
    totalAutomated,
    manualCompleted: 0,
    manualTotal: 47,
    cachedAgo: "Just now",
    sections,
  };
}

/** Fetches a site and audits it. `fetchCrawlTarget` and `fetchPageHtml` (-> HTML string) come from the caller. */
export async function runEeatAudit(projectUrl, { fetchCrawlTarget, fetchPageHtml }) {
  let target = normalizeAuditUrl(projectUrl);
  let crawlData = await fetchCrawlTarget(target);

  if (crawlData.redirectedTo && crawlData.status >= 300 && crawlData.status < 400) {
    target = crawlData.redirectedTo;
    crawlData = await fetchCrawlTarget(target);
  }

  const finalUrl = crawlData.finalUrl || crawlData.url || target;
  const robotsUrl = new URL("/robots.txt", new URL(finalUrl).origin).toString();
  const [robotsData, html] = await Promise.all([
    fetchCrawlTarget(robotsUrl).catch(() => null),
    fetchPageHtml(finalUrl),
  ]);
  return { status: crawlData.status, html, result: buildEeatResult(finalUrl, crawlData, robotsData, html) };
}
