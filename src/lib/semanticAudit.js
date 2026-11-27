// Semantic audit, shared by the page (browser) and the scheduled run (server).
import { extractEntitiesFromText, extractNgramsFromText } from "./contentTools.js";

export const PIE_COLORS = ["#06b6d4", "#8b5cf6", "#f59e0b", "#10b981", "#ef4444", "#3b82f6", "#6b7280"];

export function normalizeAuditUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Enter a page URL or domain to analyze.");
  const withProtocol = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const parsed = new URL(withProtocol);
  parsed.hash = "";
  return parsed.toString();
}

// The server has no DOMParser of its own: it hands one in.
let serverParser = null;
export function useHtmlParser(Parser) {
  serverParser = Parser;
}

export function parseDocument(html) {
  const Parser = serverParser || (typeof DOMParser === "undefined" ? null : DOMParser);
  if (!html || !Parser) return null;
  return new Parser().parseFromString(html, "text/html");
}

export function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

export function stripTags(value) {
  return cleanText(String(value || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "));
}

export function extractVisibleText(doc, html) {
  if (!doc?.body) return stripTags(html);
  const clone = doc.body.cloneNode(true);
  clone
    .querySelectorAll("script,style,noscript,iframe,svg,canvas")
    .forEach((node) => node.remove());
  return cleanText(clone.textContent || "");
}

export function getMetaContent(doc, matchNames) {
  if (!doc) return "";
  const names = Array.isArray(matchNames) ? matchNames : [matchNames];
  const lowered = names.map((name) => String(name).toLowerCase());
  const tag = Array.from(doc.querySelectorAll("meta")).find((meta) => {
    const key = String(meta.getAttribute("name") || meta.getAttribute("property") || meta.getAttribute("http-equiv") || "").toLowerCase();
    return lowered.includes(key);
  });
  return cleanText(tag?.getAttribute("content") || "");
}

export function getCanonical(doc, baseUrl) {
  const href = doc?.querySelector('link[rel~="canonical"]')?.getAttribute("href") || "";
  return resolveUrl(href, baseUrl);
}

export function resolveUrl(value, baseUrl) {
  if (!value) return "";
  try {
    return new URL(value, baseUrl).toString();
  } catch {
    return value;
  }
}

export function wordsFromText(text) {
  return String(text || "").toLowerCase().match(/\b[a-z][a-z0-9-]{2,}\b/g) || [];
}

export function includesTerm(value, term) {
  return String(value || "").toLowerCase().includes(String(term || "").toLowerCase());
}

export function countOccurrences(text, phrase) {
  const words = String(phrase || "").toLowerCase().match(/\b[a-z][a-z0-9-]{2,}\b/g) || [];
  if (!words.length) return 0;
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return (String(text || "").toLowerCase().match(new RegExp(`\\b${escaped}\\b`, "g")) || []).length;
}

export function statusFor(done, warning = false) {
  if (done) return "pass";
  return warning ? "warning" : "fail";
}

export function weightedScore(rows) {
  if (!rows.length) return 0;
  const total = rows.reduce((sum, row) => sum + (row.status === "pass" ? 1 : row.status === "warning" ? 0.5 : 0), 0);
  return Math.round((total / rows.length) * 100);
}

export function scoreStatus(value, passAt, warnAt) {
  if (value >= passAt) return "pass";
  if (value >= warnAt) return "warning";
  return "fail";
}

export function pageHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function getHeadingText(headings, tag) {
  return headings.filter((item) => item.tag === tag).map((item) => item.text).join(" ");
}

export function buildKeywordRows({ plainText, title, metaDescription, headings, finalUrl, imageAlts }) {
  const ngrams = extractNgramsFromText(plainText);
  const wordTotal = Math.max(1, wordsFromText(plainText).length);
  const candidates = [
    ...ngrams.bigrams.slice(0, 8),
    ...ngrams.unigrams.slice(0, 12),
    ...ngrams.trigrams.slice(0, 5),
  ];
  const seen = new Set();
  const h1 = getHeadingText(headings, "h1");
  const h2 = getHeadingText(headings, "h2");
  const h3 = getHeadingText(headings, "h3");
  const altText = imageAlts.join(" ");

  return candidates
    .map((item) => ({
      keyword: item.ngram,
      count: item.count || countOccurrences(plainText, item.ngram),
    }))
    .filter((item) => {
      const key = item.keyword.toLowerCase();
      if (seen.has(key) || item.keyword.length < 3) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => b.count - a.count || a.keyword.localeCompare(b.keyword))
    .slice(0, 12)
    .map((item) => ({
      keyword: item.keyword,
      count: item.count,
      inTitle: includesTerm(title, item.keyword),
      inMeta: includesTerm(metaDescription, item.keyword),
      inH1: includesTerm(h1, item.keyword),
      inH2: includesTerm(h2, item.keyword),
      inH3: includesTerm(h3, item.keyword),
      inUrl: includesTerm(finalUrl, item.keyword.replace(/\s+/g, "-")) || includesTerm(finalUrl, item.keyword),
      inAlt: includesTerm(altText, item.keyword),
      density: `${((item.count / wordTotal) * 100).toFixed(1)}%`,
    }));
}

export function buildKeywordCloud(relevantKeywords) {
  const max = Math.max(1, ...relevantKeywords.map((item) => item.count));
  return relevantKeywords.slice(0, 10).map((item) => ({
    word: item.keyword,
    size: Math.max(1.2, Math.round((1 + (item.count / max) * 4) * 10) / 10),
  }));
}

export function buildKeywordOccurrences(relevantKeywords) {
  const top = relevantKeywords.slice(0, 6);
  const topTotal = top.reduce((sum, item) => sum + item.count, 0);
  const allTotal = Math.max(topTotal, relevantKeywords.reduce((sum, item) => sum + item.count, 0));
  const rows = top.map((item, index) => ({
    term: item.keyword,
    percent: Number(((item.count / Math.max(1, allTotal)) * 100).toFixed(1)),
    color: PIE_COLORS[index % PIE_COLORS.length],
  }));
  const used = rows.reduce((sum, item) => sum + item.percent, 0);
  if (used < 100) rows.push({ term: "other", percent: Number((100 - used).toFixed(1)), color: PIE_COLORS[6] });
  return rows.length ? rows : [{ term: "content", percent: 100, color: PIE_COLORS[0] }];
}

export function parseLinks(doc, crawlData, finalUrl) {
  if (doc) {
    return Array.from(doc.querySelectorAll("a[href]")).slice(0, 100).map((anchor) => {
      const rawHref = anchor.getAttribute("href") || "";
      const link = resolveUrl(rawHref, finalUrl);
      const linkHost = pageHost(link);
      const currentHost = pageHost(finalUrl);
      let category = "Internal";
      if (/^mailto:/i.test(rawHref)) category = "Email";
      else if (/^tel:/i.test(rawHref)) category = "Phone";
      else if (linkHost && currentHost && linkHost !== currentHost) category = "External";
      else if (rawHref.startsWith("#")) category = "Anchor";

      return {
        link,
        httpCode: "Not tested",
        category,
        anchor: cleanText(anchor.textContent) || anchor.getAttribute("aria-label") || anchor.getAttribute("title") || rawHref,
        titleAttr: anchor.getAttribute("title") || "",
        relAttr: anchor.getAttribute("rel") || "follow",
      };
    });
  }

  return (crawlData.links || []).slice(0, 100).map((item) => ({
    link: typeof item === "string" ? item : item.url || "",
    httpCode: "Crawled",
    category: "Discovered",
    anchor: typeof item === "string" ? item : item.anchor || item.url || "",
    titleAttr: "",
    relAttr: typeof item === "object" && item.nofollow ? "nofollow" : "follow",
  }));
}

export function parseImages(doc, finalUrl) {
  if (!doc) return [];
  return Array.from(doc.querySelectorAll("img")).slice(0, 80).map((image) => {
    const width = image.getAttribute("width") || image.naturalWidth || "";
    const height = image.getAttribute("height") || image.naturalHeight || "";
    return {
      source: resolveUrl(image.getAttribute("src") || image.getAttribute("data-src") || "", finalUrl),
      alt: cleanText(image.getAttribute("alt") || ""),
      titleAttr: cleanText(image.getAttribute("title") || ""),
      dimensions: width && height ? `${width}x${height}` : "unknown",
    };
  });
}

export function buildPerformanceRows(crawlData, html, plainText, imageAlts) {
  const loadMs = Math.max(0, Number(crawlData.loadTime || 0));
  const sizeKb = Math.max(0, Number(crawlData.sizeKb || 0));
  const resources = Array.isArray(crawlData.resources) ? crawlData.resources.length : 0;
  const textRatio = html ? (plainText.length / Math.max(1, html.length)) * 100 : 0;
  const missingAlt = imageAlts.filter((item) => !item.alt).length;
  const mixedContent = crawlData.audit?.mixedContentCount || 0;

  return [
    { metric: "Fetch Time", explanation: "Time for PGC to fetch the HTML document.", value: `${(loadMs / 1000).toFixed(2)} seconds`, status: loadMs <= 1500 ? "pass" : loadMs <= 3500 ? "warning" : "fail" },
    { metric: "HTML Size", explanation: "Raw downloaded HTML size. Very heavy HTML can slow rendering and crawling.", value: `${sizeKb.toFixed(1)} KB`, status: sizeKb <= 250 ? "pass" : sizeKb <= 750 ? "warning" : "fail" },
    { metric: "Resource Count", explanation: "Scripts, styles, images, and linked resources discovered in the HTML.", value: `${resources} resources`, status: resources <= 60 ? "pass" : resources <= 140 ? "warning" : "fail" },
    { metric: "Text to Code Ratio", explanation: "Visible text compared with total HTML size.", value: `${textRatio.toFixed(2)}%`, status: textRatio >= 10 ? "pass" : textRatio >= 3 ? "warning" : "fail" },
    { metric: "Image Alt Coverage", explanation: "Images with missing alt text reduce accessibility and image SEO clarity.", value: `${missingAlt} missing`, status: missingAlt === 0 ? "pass" : missingAlt <= 3 ? "warning" : "fail" },
    { metric: "Mixed Content", explanation: "HTTP resources on HTTPS pages can hurt security and browser trust.", value: `${mixedContent} resources`, status: mixedContent === 0 ? "pass" : "fail" },
  ];
}

// `serverEntities` (optional) are spaCy + BERT entities from the server; without them the local extractor is used.
export function buildSemanticResult(targetUrl, crawlData, html, serverEntities = null) {
  const doc = parseDocument(html);
  const finalUrl = crawlData.finalUrl || crawlData.url || targetUrl;
  const audit = crawlData.audit || {};
  const title = cleanText(doc?.querySelector("title")?.textContent || audit.titleText || "");
  const metaDescription = getMetaContent(doc, "description") || audit.metaDescriptionText || "";
  const robots = getMetaContent(doc, "robots") || audit.robotsMeta || "";
  const canonical = getCanonical(doc, finalUrl) || audit.canonicalUrl || "";
  const headings = doc
    ? Array.from(doc.querySelectorAll("h1,h2,h3,h4,h5,h6")).slice(0, 80).map((heading) => ({
        tag: heading.tagName.toLowerCase(),
        text: cleanText(heading.textContent),
      })).filter((item) => item.text)
    : audit.h1Text ? [{ tag: "h1", text: audit.h1Text }] : [];
  const plainText = extractVisibleText(doc, html);
  const wordCount = wordsFromText(plainText).length;
  const imageAlts = parseImages(doc, finalUrl);
  const relevantKeywords = buildKeywordRows({
    plainText,
    title,
    metaDescription,
    headings,
    finalUrl,
    imageAlts: imageAlts.map((item) => item.alt),
  });
  const targetKeyword = relevantKeywords[0]?.keyword || pageHost(finalUrl) || "page topic";
  const entities = (serverEntities?.length ? serverEntities.slice(0, 12) : extractEntitiesFromText(plainText, 12)).map((item) => ({
    entity: item.entity,
    correspondingTerm: item.entity.toLowerCase(),
    englishLogin: item.type,
    confidence: Math.max(5, Math.round(item.salience * 10000) / 100),
    wikidataId: item.type,
    wikiUrl: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(item.entity)}`,
  }));
  const hyperlinks = parseLinks(doc, crawlData, finalUrl);
  const performance = buildPerformanceRows(crawlData, html, plainText, imageAlts);
  const semanticHtmlTags = doc ? ["header", "nav", "main", "article", "section", "aside", "footer"].filter((tag) => doc.querySelector(tag)) : [];
  const textRatio = html ? (plainText.length / Math.max(1, html.length)) * 100 : 0;
  const hasTargetInCoreTags =
    relevantKeywords[0]?.inTitle || relevantKeywords[0]?.inMeta || relevantKeywords[0]?.inH1;

  const seoAnalysis = [
    { criterion: "Language code chosen", value: doc?.documentElement?.getAttribute("lang") || "not filled in", status: statusFor(Boolean(doc?.documentElement?.getAttribute("lang")), true), note: "" },
    { criterion: "Keyword targeting", value: targetKeyword, status: statusFor(Boolean(hasTargetInCoreTags), true), note: hasTargetInCoreTags ? "" : "Primary term was found in body copy but not in title, meta description, or H1." },
    { criterion: "Crawl status", value: `HTTP ${crawlData.status || 0}`, status: statusFor(crawlData.status >= 200 && crawlData.status < 300), note: "" },
    { criterion: "Content of the robots tag", value: robots || "indexable by default", status: statusFor(!/\bnoindex\b/i.test(robots || crawlData.xRobotsTag || "")), note: robots ? "" : "No robots meta tag found; pages are indexable by default unless blocked elsewhere." },
    { criterion: "Words in the URL", value: new URL(finalUrl).pathname.replace(/[/-]+/g, " ").trim() || pageHost(finalUrl), status: "pass", note: "" },
    { criterion: "Meta title tag", value: title, status: title.length >= 20 && title.length <= 65 ? "pass" : title ? "warning" : "fail", note: title ? `${title.length} characters` : "The title tag is missing." },
    { criterion: "Meta description tag", value: metaDescription, status: metaDescription.length >= 70 && metaDescription.length <= 170 ? "pass" : metaDescription ? "warning" : "fail", note: metaDescription ? `${metaDescription.length} characters` : "The meta description tag is missing." },
    { criterion: "Canonical tag", value: canonical || "not filled in", status: statusFor(Boolean(canonical), true), note: "" },
    { criterion: "Main title (H1 tag)", value: getHeadingText(headings, "h1"), status: statusFor(headings.some((item) => item.tag === "h1")), note: headings.some((item) => item.tag === "h1") ? "" : "The H1 tag of the page is missing." },
    { criterion: "Ratio text / code", value: `${textRatio.toFixed(2)}%`, status: scoreStatus(textRatio, 10, 3), note: textRatio < 3 ? "The ratio of text to code on the page is low." : "" },
    { criterion: "Semantic HTML tags", value: semanticHtmlTags.length ? semanticHtmlTags.join(", ") : "not found", status: statusFor(semanticHtmlTags.length >= 3, true), note: "" },
    { criterion: "Open Graph tags", value: Object.keys(audit.ogTags || {}).length ? `${Object.keys(audit.ogTags || {}).length} tags present` : "not found", status: statusFor(!audit.ogMissingAll, true), note: "" },
    { criterion: "Twitter Card tags", value: Object.keys(audit.twitterTags || {}).length ? `${Object.keys(audit.twitterTags || {}).length} tags present` : "not found", status: statusFor(!audit.twitterMissingAll, true), note: "" },
  ];
  const seoScore = weightedScore(seoAnalysis);
  const semanticChecks = [
    wordCount >= 300,
    relevantKeywords.length >= 8,
    entities.length >= 6,
    headings.some((item) => item.tag === "h1"),
    headings.some((item) => item.tag === "h2" || item.tag === "h3"),
    Boolean(hasTargetInCoreTags),
    hyperlinks.length >= 3,
    imageAlts.length === 0 || imageAlts.some((item) => item.alt),
    textRatio >= 3,
    semanticHtmlTags.length >= 2,
  ];
  const semanticScore = Math.round((semanticChecks.filter(Boolean).length / semanticChecks.length) * 100);
  const performanceScore = weightedScore(performance);

  return {
    url: finalUrl,
    targetKeyword,
    targetKeywordInCoreTags: Boolean(hasTargetInCoreTags),
    summaryAlert: hasTargetInCoreTags
      ? `The primary term "${targetKeyword}" is represented in core SEO tags. Keep expanding related entities to improve topical depth.`
      : `The primary term "${targetKeyword}" is not prominent in the title, meta description, or H1. Consider tightening the page focus.`,
    seoScore,
    semanticScore,
    performanceScore,
    cachedAgo: "Just now",
    keywordCloud: buildKeywordCloud(relevantKeywords),
    keywordOccurrences: buildKeywordOccurrences(relevantKeywords),
    seoAnalysis,
    headingHierarchy: headings,
    relevantKeywords,
    entities,
    hyperlinks,
    imageAlts,
    languageEncoding: [
      { criterion: "lang attribute on the html tag", value: doc?.documentElement?.getAttribute("lang") || "not filled in" },
      { criterion: 'meta charset / Content-Type', value: doc?.querySelector("meta[charset]")?.getAttribute("charset") || getMetaContent(doc, "content-type") || "not filled in" },
      { criterion: 'meta http-equiv="Content-Language"', value: getMetaContent(doc, "content-language") || "not filled in" },
      { criterion: 'meta name="language"', value: getMetaContent(doc, "language") || "not filled in" },
      { criterion: "Target country detected", value: pageHost(finalUrl).split(".").pop()?.toUpperCase() || "not detected" },
    ],
    performance,
    plainText: plainText ? plainText.slice(0, 12000) : "No visible text could be extracted from this page.",
  };
}

/** Fetch and analyse one page exactly as the audit does. `text` is its full visible text. */
export async function auditPage(url, { fetchCrawlTarget, fetchPageHtml, fetchEntities }) {
  let target = normalizeAuditUrl(url);
  let crawlData = await fetchCrawlTarget(target);

  if (crawlData.redirectedTo && crawlData.status >= 300 && crawlData.status < 400) {
    target = crawlData.redirectedTo;
    crawlData = await fetchCrawlTarget(target);
  }

  const finalUrl = crawlData.finalUrl || crawlData.url || target;
  const html = await fetchPageHtml(finalUrl);
  const text = extractVisibleText(parseDocument(html), html);
  const serverEntities = await fetchEntities(text, 12);
  return { status: crawlData.status, html, text, result: buildSemanticResult(finalUrl, crawlData, html, serverEntities) };
}
