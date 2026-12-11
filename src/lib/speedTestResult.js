import { speedMetricStatus } from "./speedMetrics.js";
import { parsePsiFieldData } from "./cruxMetrics.js";

const CDN_PATTERNS = [
  "cloudflare",
  "cloudfront",
  "fastly",
  "akamai",
  "bunnycdn",
  "jsdelivr",
  "unpkg",
  "stackpath",
  "bootstrapcdn",
  "googleapis.com",
  "gstatic.com",
];

export function normalizeSpeedUrl(domain, path = "") {
  const raw = String(domain || "").trim();
  const base = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(base);
  const cleanPath = String(path || "").trim();
  if (cleanPath) url.pathname = cleanPath.startsWith("/") ? cleanPath : `/${cleanPath}`;
  url.hash = "";
  return url.toString();
}

function metricValue(lhr, key, fallback = "--") {
  return lhr?.audits?.[key]?.displayValue || fallback;
}

const CWV_AUDITS = [
  ["LCP", "largest-contentful-paint", "Largest Contentful Paint"],
  ["FCP", "first-contentful-paint", "First Contentful Paint"],
  ["CLS", "cumulative-layout-shift", "Cumulative Layout Shift"],
  ["TBT", "total-blocking-time", "Total Blocking Time"],
  ["SI", "speed-index", "Speed Index"],
  ["TTFB", "server-response-time", "Server Response Time"],
];

function coreWebVital(lhr, [metric, key, full], fallback) {
  const audit = lhr?.audits?.[key];
  const entry = { metric, value: metricValue(lhr, key, fallback), full };
  if (Number.isFinite(audit?.numericValue)) entry.numericValue = audit.numericValue;
  if (metric === "TTFB" && !audit?.displayValue) entry.source = "crawl";
  const status = speedMetricStatus(entry);
  return { ...entry, status, good: status ? status === "good" : null };
}

// The Lighthouse performance score (0-100) exactly as PageSpeed returned it, or null when it returned none.
// No score is ever derived from load time and mobile is never copied into desktop.
export function scoreFromCategory(data) {
  const raw = data?.lighthouseResult?.categories?.performance?.score;
  return Number.isFinite(raw) ? Math.round(raw * 100) : null;
}

// `score` is omitted (not 0, not null) when PageSpeed gave none, so stored JSON has no score key and
// "has a real score" checks (Number.isFinite) stay false.
function scoreBlock(label, score) {
  return Number.isFinite(score) ? { score, label } : { label, available: false, reason: "PageSpeed returned no performance score for this device" };
}

function sectionFromChecks(id, title, checks) {
  return {
    id,
    title,
    passed: checks.filter((item) => item.status === "pass").length,
    total: checks.length,
    checks,
  };
}

function speedCheck(name, desc, passed, affected = 0) {
  return { name, desc, status: passed ? "pass" : "fail", tutorial: false, affected };
}

function getAuditScore(lhr, key) {
  return lhr?.audits?.[key]?.score;
}

function resourceUrl(item) {
  return typeof item === "string" ? item : item?.url || "";
}

export function collectCdnHits(resources = []) {
  return resources
    .map(resourceUrl)
    .filter(Boolean)
    .filter((url) => CDN_PATTERNS.some((pattern) => url.toLowerCase().includes(pattern)));
}

export function categorizeResources(resources = []) {
  const buckets = { css: [], javascript: [], images: [], fonts: [], videos: [], html: [], other: [] };
  for (const item of resources.slice(0, 250)) {
    const resource = typeof item === "string" ? { url: item } : { ...item };
    if (!resource.url) continue;
    const type = String(resource.type || "").toLowerCase();
    const url = resource.url.toLowerCase();
    const bucket = type.includes("css") || /\.css(?:[?#]|$)/.test(url) ? "css"
      : type.includes("javascript") || type.includes("script") || /\.m?js(?:[?#]|$)/.test(url) ? "javascript"
      : type.includes("image") || /\.(?:jpe?g|png|gif|webp|avif|svg|ico)(?:[?#]|$)/.test(url) ? "images"
      : type.includes("font") || /\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/.test(url) ? "fonts"
      : type.includes("video") || /\.(?:mp4|webm|mov)(?:[?#]|$)/.test(url) ? "videos"
      : type.includes("html") ? "html" : "other";
    buckets[bucket].push(resource);
  }
  buckets.resources = resources.slice(0, 250);
  return buckets;
}

function resourceBucket(item) {
  const type = String(item?.resourceType || item?.type || "").toLowerCase();
  const url = resourceUrl(item).toLowerCase();
  return type.includes("css") || /\.css(?:[?#]|$)/.test(url) ? "css"
    : type.includes("javascript") || type.includes("script") || /\.m?js(?:[?#]|$)/.test(url) ? "javascript"
    : type.includes("image") || /\.(?:jpe?g|png|gif|webp|avif|svg|ico)(?:[?#]|$)/.test(url) ? "images"
    : type.includes("font") || /\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/.test(url) ? "fonts"
    : type.includes("video") || /\.(?:mp4|webm|mov)(?:[?#]|$)/.test(url) ? "videos"
    : type.includes("html") || type.includes("document") ? "html" : "other";
}

const RESOURCE_AUDITS = {
  "unused-css-rules": { problem: "unused_css", bucket: "css", description: "A significant amount of CSS is unused on this page." },
  "unused-javascript": { problem: "unused_javascript", bucket: "javascript", description: "A significant amount of JavaScript is unused during the page load." },
  "render-blocking-resources": { problem: "render_blocking_resource", description: "This resource delays the initial rendering of the page." },
  "uses-responsive-images": { problem: "improperly_sized_image", bucket: "images", description: "The image is larger than its displayed dimensions and should be resized." },
  "modern-image-formats": { problem: "outdated_image_format", bucket: "images", description: "The image could be served in a more efficient modern format." },
  "efficient-animated-content": { problem: "inefficient_animated_image", bucket: "images", description: "This animated image is inefficient and should use a more suitable format." },
  "legacy-javascript": { problem: "legacy_javascript", bucket: "javascript", description: "This JavaScript includes legacy syntax that increases download and processing cost." },
  "uses-long-cache-ttl": { problem: "short_cache_ttl", description: "This resource has a cache lifetime that is shorter than recommended." },
  "uses-text-compression": { problem: "uncompressed_resource", description: "This resource is not transferred with efficient text compression." },
};

function itemDetails(item) {
  return Object.fromEntries(
    Object.entries(item || {}).filter(([key, value]) =>
      key !== "url" && key !== "node" && key !== "location" && key !== "source" &&
      ["string", "number", "boolean"].includes(typeof value)
    )
  );
}

export function findProblemResources(lighthouseResults = []) {
  const records = new Map();

  for (const lhr of lighthouseResults) {
    for (const [auditId, audit] of Object.entries(lhr?.audits || {})) {
      const config = RESOURCE_AUDITS[auditId] || {
        problem: `performance_${auditId.replace(/[^a-z0-9]+/gi, "_")}`,
        description: audit?.title || "A performance problem was detected for this resource.",
      };
      if (!audit || audit.score !== 0 || !Array.isArray(audit.details?.items)) continue;

      for (const item of audit.details.items) {
        const url = resourceUrl(item);
        if (!url) continue;
        const bucket = config.bucket || resourceBucket(item);
        const key = url;
        const details = itemDetails(item);
        const record = records.get(key) || {
          resource_url: url,
          resource_type: bucket === "css" ? "css"
            : bucket === "javascript" ? "javascript"
            : bucket === "images" ? "image"
            : bucket === "fonts" ? "font"
            : bucket === "videos" ? "video"
            : bucket === "html" ? "html"
            : String(item.resourceType || item.type || "other").toLowerCase(),
          problems: [],
          details: {},
          recommended_actions: [],
          bucket,
        };
        if (!record.problems.some((problem) => problem.type === config.problem)) {
          record.problems.push({
            type: config.problem,
            description: config.description || audit.title || "A performance problem was detected for this resource.",
            details,
          });
        }
        Object.assign(record.details, details);
        const recommendation = audit.title || "Optimize this resource based on the reported metrics.";
        if (!record.recommended_actions.includes(recommendation)) record.recommended_actions.push(recommendation);
        records.set(key, record);
      }
    }
  }

  const buckets = { css: [], javascript: [], images: [], fonts: [], videos: [], html: [], other: [] };
  const publicRecords = [];
  for (const record of records.values()) {
    const { bucket, ...publicRecord } = record;
    if (publicRecord.recommended_actions.length === 1) {
      publicRecord.recommended_action = publicRecord.recommended_actions[0];
    }
    delete publicRecord.recommended_actions;
    buckets[bucket].push(publicRecord);
    publicRecords.push(publicRecord);
  }
  return { ...buckets, all: publicRecords };
}

// Alt-text problems come from the HTML crawl, not Lighthouse, so merge them in separately.
function addMissingAltResources(problems, urls = []) {
  const description = "This image has no alt attribute or its alt text is empty.";
  for (const url of [...new Set((urls || []).filter(Boolean))]) {
    const existing = problems.all.find((item) => item.resource_url === url);
    if (existing) {
      if (!existing.problems.some((problem) => problem.type === "missing_alt_text")) {
        existing.problems.push({ type: "missing_alt_text", description, details: {} });
      }
      continue;
    }
    const record = {
      resource_url: url,
      resource_type: "image",
      problems: [{ type: "missing_alt_text", description, details: {} }],
      details: {},
      recommended_action: "Add a descriptive alt attribute to this image.",
    };
    problems.images.push(record);
    problems.all.push(record);
  }
  return problems;
}

function problemSummary(problems) {
  const counts = Object.fromEntries(Object.entries(problems).filter(([bucket]) => bucket !== "all").map(([bucket, items]) => [
    bucket,
    new Set(items.map((item) => item.resource_url)).size,
  ]));
  return {
    total_problematic_resources: problems.all.length,
    ...counts,
  };
}

export function buildSpeedResult(targetUrl, mobileData, desktopData, crawlData, resourceData = {}, options = {}) {
  const mobileLhr = mobileData?.lighthouseResult || {};
  const desktopLhr = desktopData?.lighthouseResult || {};
  const audits = desktopLhr.audits || mobileLhr.audits || {};
  const audit = crawlData?.audit || {};
  const resources = Array.isArray(crawlData?.resources) ? crawlData.resources : [];
  const problems = addMissingAltResources(findProblemResources([mobileLhr, desktopLhr]), audit.missingImageAltUrls);
  const cdnHits = collectCdnHits(resources);
  const mobileScore = scoreFromCategory(mobileData);
  const desktopScore = scoreFromCategory(desktopData);

  // Real-user (field) data that PageSpeed Insights surfaces from CrUX. Kept apart from the lab values above: it is a
  // separate measurement and is only recorded when Google returned it.
  const psiField = {};
  for (const [device, data] of [["mobile", mobileData], ["desktop", desktopData]]) {
    const page = data?.loadingExperience?.metrics ? parsePsiFieldData(data.loadingExperience) : null;
    const origin = data?.originLoadingExperience?.metrics ? parsePsiFieldData(data.originLoadingExperience) : null;
    if (page && Object.keys(page.metrics).length) psiField[device] = { level: page.isOriginFallback ? "origin" : "url", metrics: page.metrics, source: "PageSpeed Insights field data (CrUX)" };
    else if (origin && Object.keys(origin.metrics).length) psiField[device] = { level: "origin", metrics: origin.metrics, source: "PageSpeed Insights field data (CrUX)" };
  }

  const cwv = CWV_AUDITS.map((item) =>
    coreWebVital(mobileLhr, item, item[0] === "TTFB" ? `${crawlData?.loadTime || 0} ms` : undefined)
  );

  const sections = [
    sectionFromChecks("cache", "Caching & Compression", [
      speedCheck("Enable Text Compression", audits["uses-text-compression"]?.title || "Text compression enabled", getAuditScore(mobileLhr, "uses-text-compression") !== 0),
      speedCheck("Efficient Cache Policy", audits["uses-long-cache-ttl"]?.title || "Static assets use cache policy", getAuditScore(mobileLhr, "uses-long-cache-ttl") !== 0),
    ]),
    sectionFromChecks("css", "CSS Optimization", [
      speedCheck("Remove Unused CSS", audits["unused-css-rules"]?.title || "Unused CSS check", getAuditScore(mobileLhr, "unused-css-rules") !== 0),
      speedCheck("Avoid Render Blocking", audits["render-blocking-resources"]?.title || "Render-blocking resources check", getAuditScore(mobileLhr, "render-blocking-resources") !== 0),
    ]),
    sectionFromChecks("js", "JavaScript Optimization", [
      speedCheck("Remove Unused JavaScript", audits["unused-javascript"]?.title || "Unused JavaScript check", getAuditScore(mobileLhr, "unused-javascript") !== 0),
      speedCheck("Minimize Main Thread Work", audits["mainthread-work-breakdown"]?.title || "Main-thread work check", getAuditScore(mobileLhr, "mainthread-work-breakdown") !== 0),
      speedCheck("Avoid Legacy JavaScript", audits["legacy-javascript"]?.title || "Legacy JavaScript check", getAuditScore(mobileLhr, "legacy-javascript") !== 0),
    ]),
    sectionFromChecks("html", "HTML Optimization", [
      speedCheck("Has Valid Doctype", "Valid doctype present", true),
      speedCheck("DOM Size Healthy", audits["dom-size"]?.title || "DOM size check", getAuditScore(mobileLhr, "dom-size") !== 0),
      speedCheck("Meta Viewport Present", "Page exposes viewport metadata", !audit.noindex),
    ]),
    sectionFromChecks("images", "Image Optimization", [
      speedCheck("Images Have Alt Text", "Images should have descriptive alt attributes", (audit.missingImageAltCount || 0) === 0, audit.missingImageAltCount || 0),
      speedCheck("Properly Size Images", audits["uses-responsive-images"]?.title || "Responsive image sizing", getAuditScore(mobileLhr, "uses-responsive-images") !== 0),
      speedCheck("Serve Next-Gen Formats", audits["modern-image-formats"]?.title || "Modern image formats", getAuditScore(mobileLhr, "modern-image-formats") !== 0),
    ]),
    sectionFromChecks("network", "Network & CDN", [
      speedCheck("Minimize Redirects", audits.redirects?.title || "Avoid redirect chains", getAuditScore(mobileLhr, "redirects") !== 0),
      speedCheck("No Mixed Content", "HTTPS pages should not load HTTP resources", (audit.mixedContentCount || 0) === 0, audit.mixedContentCount || 0),
      speedCheck("CDN or Edge Resources Detected", "Static assets should be served through fast edge infrastructure when possible", cdnHits.length > 0, cdnHits.length),
      speedCheck("Resource Count Reasonable", "Too many page resources can slow crawling and rendering", resources.length <= 120, resources.length),
    ]),
  ];

  const result = {
    url: targetUrl,
    analyzedAt: new Date().toISOString(),
    mobile: scoreBlock("Mobile Score", mobileScore),
    desktop: scoreBlock("Desktop Score", desktopScore),
    cwv,
    ...(Object.keys(psiField).length ? { psiField } : {}),
    sections,
    opportunities: Object.values(audits)
      .filter((item) => item?.details?.overallSavingsMs || item?.details?.overallSavingsBytes)
      .slice(0, 5)
      .map((item) => ({ name: item.title, savings: item.displayValue || "Potential improvement" })),
    resourceSummary: {
      totalResources: resources.length,
      cdnResources: cdnHits.length,
      cdnExamples: cdnHits.slice(0, 5),
    },
    resourceDetails: resourceData && Object.keys(resourceData).length ? resourceData : problems,
    problems,
    problematic_resources: problems.all,
    missing_alt_images: [...new Set((audit.missingImageAltUrls || []).filter(Boolean))],
    problem_summary: problemSummary(problems),
  };

  if (options.includeRaw) {
    result.resources = resources;
    result.crawl = crawlData;
    result.pagespeed = { mobile: mobileData, desktop: desktopData };
  }

  return result;
}