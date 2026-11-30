import { requireAuthenticatedUser } from "../_lib/request-auth.js";
import { fetchPublicHttpUrl, parsePublicHttpUrl } from "../_lib/url-security.js";

// Shared Node-style handler used by the Cloudflare Pages Function wrapper.
const TEXT_TYPES = [
  "text/",
  "application/json",
  "application/javascript",
  "application/xml",
  "application/xhtml+xml",
  "application/rss+xml",
  "application/atom+xml",
  "image/svg+xml",
];

/** Fetches one page and parses it for the audits; redirects are reported, not followed. */
export async function crawlPage(targetRaw) {
  const target = parsePublicHttpUrl(targetRaw);

  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  const response = await fetchPublicHttpUrl(target.toString(), {
    maxRedirects: 0,
    signal: controller.signal,
    headers: {
      "user-agent":
        "SEOXBot/1.0 (+https://seox.local/crawler; compatible; site-audit)",
      accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
    },
  }).finally(() => clearTimeout(timeout));

  const contentType = response.headers.get("content-type") || "unknown";
  const location = response.headers.get("location");
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = isTextContent(contentType)
    ? bytes.toString("utf8").slice(0, 2_000_000)
    : "";
  const finalUrl = response.url || target.toString();
  const parsed = parseCrawlText(text, contentType, finalUrl);
  if (location) {
    parsed.links = [
      ...new Set(
        [
          ...(parsed.links || []),
          resolveUrl(location, finalUrl),
        ].filter(Boolean)
      ),
    ];
  }

  return {
    url: target.toString(),
    finalUrl,
    status: response.status,
    contentType,
    redirectedTo: location ? resolveUrl(location, finalUrl) : null,
    xRobotsTag: response.headers.get("x-robots-tag") || "",
    sizeKb: Math.round((bytes.length / 1024) * 10) / 10,
    loadTime: Date.now() - started,
    ...parsed,
  };
}

export default async function handler(req, res) {
  try {
    await requireAuthenticatedUser(req);

    const targetRaw = req.query?.url;
    const targetParam = Array.isArray(targetRaw) ? targetRaw[0] : targetRaw;
    if (!targetParam) {
      sendJson(res, 400, { error: "Missing url parameter" });
      return;
    }

    sendJson(res, 200, await crawlPage(targetParam));
  } catch (error) {
    const status = error?.name === "AbortError" ? 504 : error?.status || 500;
    sendJson(res, status, {
      error:
        error?.name === "AbortError"
          ? "Crawl request timed out"
          : error?.message || "Crawl request failed",
    });
  }
}

function isTextContent(contentType = "") {
  const lowered = contentType.toLowerCase();
  return TEXT_TYPES.some((type) => lowered.includes(type));
}

export function parseCrawlText(text, contentType, baseUrl) {
  const lowered = contentType.toLowerCase();
  if (!text) return { links: [], resources: [], sitemaps: [], disallow: [] };
  if (lowered.includes("xml")) {
    return {
      links: extractSitemapLocs(text, baseUrl),
      resources: [],
      sitemaps: [],
      disallow: [],
    };
  }
  if (baseUrl.endsWith("/robots.txt") || lowered.includes("text/plain")) {
    const robots = parseRobots(text, baseUrl);
    return {
      links: [],
      resources: [],
      sitemaps: robots.sitemaps,
      disallow: robots.disallow,
    };
  }
  return parseHtml(text, baseUrl);
}

const MAX_PARSE_CHARS = 1_000_000;
const MAX_ELEMENTS = 5000;
const MAX_SRCSET_CANDIDATES = 2000;

function parseHtml(fullHtml, baseUrl) {
  const truncatedForParse = fullHtml.length > MAX_PARSE_CHARS;
  const html = truncatedForParse ? fullHtml.slice(0, MAX_PARSE_CHARS) : fullHtml;
  const links = new Set();
  const linkDetails = [];
  const resources = new Map();
  const contentSnapshot = extractContentSnapshot(html);

  for (const attrs of matchElements(html, "a")) {
    const url = resolveUrl(attrs.href, baseUrl);
    if (!url) continue;
    links.add(url);
    linkDetails.push({
      url,
      anchor: stripTags(attrs.text || "") || attrs.title || attrs["aria-label"] || "",
      nofollow: String(attrs.rel || "").toLowerCase().split(/\s+/).includes("nofollow"),
      type: "Href link",
    });
  }
  for (const attrs of matchTagBlocks(html, "link").map(parseAttributes)) {
    addResource(resources, attrs.href, baseUrl, resourceTypeFromLink(attrs), "");
  }
  for (const attrs of matchTagBlocks(html, "script").map(parseAttributes)) {
    addResource(resources, attrs.src, baseUrl, "JavaScript", "");
  }
  for (const attrs of matchTagBlocks(html, "img").map(parseAttributes)) {
    addResource(resources, attrs.src, baseUrl, "Image", attrs.alt ? "Content" : "");
  }
  for (const srcset of matchAttributes(html, "source", "srcset")) {
    for (const src of parseSrcSet(srcset)) addResource(resources, src, baseUrl, "Image", "Content");
  }
  for (const srcset of matchAttributes(html, "img", "srcset")) {
    for (const src of parseSrcSet(srcset)) addResource(resources, src, baseUrl, "Image", "Content");
  }

  const resourceDetails = Array.from(resources.values());
  const linkUrls = Array.from(links);
  const resourceUrls = resourceDetails.map((item) => item.url);

  return {
    links: linkDetails.length ? linkDetails : linkUrls,
    resources: resourceDetails,
    sitemaps: [],
    disallow: [],
    contentText: contentSnapshot.text,
    headings: contentSnapshot.headings,
    ...(truncatedForParse ? { truncatedForParse: true } : {}),
    audit: extractHtmlAudit(html, baseUrl, {
      links: linkUrls,
      resources: resourceUrls,
      wordCount: contentSnapshot.wordCount,
    }),
  };
}

function extractHtmlAudit(html, baseUrl, discovered) {
  const titleTags = matchTags(html, "title").map((tag) => stripTags(tag));
  const h1Tags = matchTags(html, "h1").map((tag) => stripTags(tag));
  const metaTags = matchTagBlocks(html, "meta").map(parseAttributes);
  const linkTags = matchTagBlocks(html, "link").map(parseAttributes);
  const imgTags = matchTagBlocks(html, "img").map(parseAttributes);
  const canonical = linkTags.find((attrs) =>
    String(attrs.rel || "").toLowerCase().split(/\s+/).includes("canonical")
  );
  const htmlTag = matchTagBlocks(html, "html")[0];
  const htmlLang = htmlTag ? String(parseAttributes(htmlTag).lang || "").trim() : "";
  const hreflangs = linkTags
    .filter((attrs) =>
      String(attrs.rel || "").toLowerCase().split(/\s+/).includes("alternate") &&
      String(attrs.hreflang || "").trim() &&
      attrs.href
    )
    .map((attrs) => ({
      lang: String(attrs.hreflang).trim(),
      url: resolveUrl(attrs.href, baseUrl),
    }))
    .filter((item) => item.url);
  const robotsMeta = metaTags
    .filter((attrs) => String(attrs.name || "").toLowerCase() === "robots")
    .map((attrs) => String(attrs.content || "").toLowerCase())
    .join(", ");
  const descriptions = metaTags.filter((attrs) =>
    ["description", "og:description", "twitter:description"].includes(
      String(attrs.name || attrs.property || "").toLowerCase()
    )
  );
  const metaDescriptions = metaTags.filter(
    (attrs) => String(attrs.name || "").toLowerCase() === "description"
  );
  const ogTags = Object.fromEntries(
    metaTags
      .filter((attrs) =>
        String(attrs.property || attrs.name || "").toLowerCase().startsWith("og:")
      )
      .map((attrs) => [
        String(attrs.property || attrs.name).toLowerCase(),
        attrs.content || "",
      ])
  );
  const twitterTags = Object.fromEntries(
    metaTags
      .filter((attrs) =>
        String(attrs.name || attrs.property || "")
          .toLowerCase()
          .startsWith("twitter:")
      )
      .map((attrs) => [
        String(attrs.name || attrs.property).toLowerCase(),
        attrs.content || "",
      ])
  );
  const isHttps = baseUrl.startsWith("https:");
  const allDiscovered = [...discovered.links, ...discovered.resources];
  const httpUrls = allDiscovered.filter(
    (url) => url.startsWith("http://") && !isIgnoredMixedContentUrl(url)
  );
  const imageHttpUrls = imgTags
    .map((attrs) => attrs.src)
    .map((src) => (src ? resolveUrl(src, baseUrl) : ""))
    .filter((src) => src && src.startsWith("http://") && !isIgnoredMixedContentUrl(src));
  const missingImageAltUrls = imgTags
    .filter((attrs) => !String(attrs.alt || "").trim())
    .map((attrs) => resolveUrl(attrs.src, baseUrl))
    .filter(Boolean);
  const metaRefresh = matchTagBlocks(html, "meta").find((tag) =>
    /http-equiv\s*=\s*["']?refresh/i.test(tag)
  );

  const bodyTag = matchTagBlocks(html, "body")[0];
  const pageSignals = {
    bodyClasses: String(bodyTag ? parseAttributes(bodyTag).class || "" : "").split(/\s+/).filter(Boolean).slice(0, 60),
    ogType: String(ogTags["og:type"] || "").slice(0, 60),
    schemaTypes: extractSchemaTypes(html),
  };

  return {
    pageSignals,
    titleCount: titleTags.length,
    titleText: titleTags[0] || "",
    titleLength: (titleTags[0] || "").length,
    h1Count: h1Tags.length,
    h1Text: h1Tags[0] || "",
    metaDescriptionCount: metaDescriptions.length,
    metaDescriptionText: metaDescriptions[0]?.content || "",
    metaDescriptionLength: (metaDescriptions[0]?.content || "").length,
    anyDescriptionCount: descriptions.length,
    canonicalUrl: canonical?.href ? resolveUrl(canonical.href, baseUrl) : "",
    htmlLang,
    hreflangs,
    robotsMeta,
    noindex:/\bnoindex\b/i.test(robotsMeta),
    nofollow: /\bnofollow\b/i.test(robotsMeta),
    ogTags,
    twitterTags,
    ogMissingCount: countMissing(ogTags, [
      "og:title",
      "og:type",
      "og:image",
      "og:url",
      "og:description",
    ]),
    twitterMissingCount: countMissing(twitterTags, [
      "twitter:card",
      "twitter:title",
      "twitter:description",
      "twitter:image",
    ]),
    ogMissingAll: Object.keys(ogTags).length === 0,
    twitterMissingAll: Object.keys(twitterTags).length === 0,
    imageCount: imgTags.length,
    missingImageAltCount: missingImageAltUrls.length,
    missingImageAltUrls,
    mixedContentCount: isHttps ? httpUrls.length : 0,
    httpImageCount: isHttps ? imageHttpUrls.length : 0,
    metaRefreshRedirect: Boolean(metaRefresh),
    linksCount: discovered.links.length,
    wordCount: discovered.wordCount || stripTags(html).split(/\s+/).filter(Boolean).length,
  };
}

// @type values declared in JSON-LD blocks (nested and @graph included).
function extractSchemaTypes(html) {
  const types = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 6 || types.size >= 30) return;
    if (!Array.isArray(node)) {
      for (const type of [].concat(node["@type"] || [])) if (typeof type === "string") types.add(type);
    }
    for (const value of Object.values(node)) walk(value, depth + 1);
  };
  for (const block of matchElements(html, "script")) {
    if (!/ld\+json/i.test(block.type || "")) continue;
    try {
      walk(JSON.parse(block.text), 0);
    } catch {
      // a malformed block only loses its own types
    }
  }
  return Array.from(types);
}

function extractContentSnapshot(html) {
  let withoutNoise = String(html || "");
  for (const tag of ["script", "style", "noscript", "svg"]) {
    withoutNoise = removeBlocks(withoutNoise, tag);
  }
  const body = findBodyInner(withoutNoise) || withoutNoise;
  const headings = ["h1", "h2", "h3", "h4"]
    .flatMap((tag) =>
      matchTags(body, tag).map((value) => ({
        tag,
        text: stripTags(value),
      }))
    )
    .filter((item) => item.text)
    .slice(0, 120);
  const text = stripTags(body);

  return {
    text: text.slice(0, 50000),
    headings,
    wordCount: text.split(/\s+/).filter(Boolean).length,
  };
}

function isIgnoredMixedContentUrl(value) {
  const lowered = String(value || "").toLowerCase();
  if (lowered.startsWith("http://www.w3.org/2000/svg")) return true;
  try {
    const url = new URL(value);
    return url.username.includes("@") || /@[^/]*$/.test(url.hostname);
  } catch {
    return /https?:\/\/[^/\s]*@/i.test(lowered);
  }
}

function matchAttributes(html, tag, attr) {
  const matches = [];
  const attrRe = new RegExp(`${attr}\\s*=\\s*(["'])(.*?)\\1`, "i");
  for (const block of matchTagBlocks(html, tag)) {
    const attrMatch = block.match(attrRe);
    if (attrMatch?.[2]) matches.push(decodeHtml(attrMatch[2].trim()));
  }
  return matches;
}

// ---- linear-time tag scanning (no regex backtracking on hostile input) ----

const lowerAscii = (c) => (c >= 65 && c <= 90 ? c + 32 : c);
const isWordCode = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

function matchesAt(s, pos, lit) {
  if (pos + lit.length > s.length) return false;
  for (let k = 0; k < lit.length; k += 1) {
    if (lowerAscii(s.charCodeAt(pos + k)) !== lit.charCodeAt(k)) return false;
  }
  return true;
}

// Finds "<tag" followed by a word boundary, at or after `from`.
function findOpenTag(s, tag, from) {
  const n = tag.length;
  let p = from;
  for (;;) {
    p = s.indexOf("<", p);
    if (p === -1) return -1;
    if (matchesAt(s, p + 1, tag) && !(p + 1 + n < s.length && isWordCode(s.charCodeAt(p + 1 + n)))) return p;
    p += 1;
  }
}

// "<tag\b[^>]*>" -> { start, nameEnd, gt } or null (no '>' left means no later match either).
function findStartTag(s, tag, from) {
  const p = findOpenTag(s, tag, from);
  if (p === -1) return null;
  const nameEnd = p + 1 + tag.length;
  const gt = s.indexOf(">", nameEnd);
  return gt === -1 ? null : { start: p, nameEnd, gt };
}

// "</tag>" at or after `from`, or -1.
function findCloser(s, tag, from) {
  const n = tag.length;
  let p = from;
  for (;;) {
    p = s.indexOf("</", p);
    if (p === -1) return -1;
    if (matchesAt(s, p + 2, tag) && s.charCodeAt(p + 2 + n) === 62) return p;
    p += 2;
  }
}

// Equivalent of /<tag\b[^>]*>[\s\S]*?<\/tag>/gi, calling cb(start, closerStart, end).
// A start tag with no closer means no later start can match either, so stop.
function eachElement(html, tag, cb) {
  let i = 0;
  for (;;) {
    const st = findStartTag(html, tag, i);
    if (!st) return;
    const c = findCloser(html, tag, st.gt + 1);
    if (c === -1) return;
    const end = c + 3 + tag.length;
    if (cb(st, c, end) === true) return;
    i = end;
  }
}

function matchElements(html, tag) {
  const matches = [];
  eachElement(html, tag, (st, c) => {
    matches.push({
      ...parseAttributes(html.slice(st.nameEnd, st.gt)),
      text: html.slice(st.gt + 1, c) || "",
    });
    return matches.length >= MAX_ELEMENTS;
  });
  return matches;
}

function matchTags(html, tag) {
  const out = [];
  eachElement(html, tag, (st, c, end) => { out.push(html.slice(st.start, end)); return out.length >= MAX_ELEMENTS; });
  return out;
}

function matchTagBlocks(html, tag) {
  const out = [];
  let i = 0;
  for (;;) {
    const st = findStartTag(html, tag, i);
    if (!st || out.length >= MAX_ELEMENTS) return out;
    out.push(html.slice(st.start, st.gt + 1));
    i = st.gt + 1;
  }
}

// Equivalent of html.replace(/<tag\b[\s\S]*?<\/tag>/gi, " ").
function removeBlocks(html, tag) {
  let out = "";
  let i = 0;
  for (;;) {
    const p = findOpenTag(html, tag, i);
    if (p === -1) break;
    const c = findCloser(html, tag, p + 1 + tag.length);
    if (c === -1) break;
    out += html.slice(i, p) + " ";
    i = c + 3 + tag.length;
  }
  return out + html.slice(i);
}

function findBodyInner(html) {
  const st = findStartTag(html, "body", 0);
  if (!st) return "";
  const c = findCloser(html, "body", st.gt + 1);
  return c === -1 ? "" : html.slice(st.gt + 1, c);
}

const isSpaceCode = (c) =>
  c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
const isNameStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 58;
const isNameChar = (c) => isNameStart(c) || (c >= 48 && c <= 57) || c === 45 || c === 46;
const isBareValueStop = (c) => isSpaceCode(c) || c === 34 || c === 39 || c === 61 || c === 60 || c === 62 || c === 96;

// Equivalent of matching /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
function parseAttributes(tag) {
  const attrs = {};
  const s = String(tag);
  const len = s.length;
  let noDq = false;
  let noSq = false;
  let i = 0;
  while (i < len) {
    if (!isNameStart(s.charCodeAt(i))) { i += 1; continue; }
    let e = i + 1;
    while (e < len && isNameChar(s.charCodeAt(e))) e += 1;
    let j = e;
    while (j < len && isSpaceCode(s.charCodeAt(j))) j += 1;
    if (s.charCodeAt(j) !== 61) { i = e; continue; }
    j += 1;
    while (j < len && isSpaceCode(s.charCodeAt(j))) j += 1;
    const q = s.charCodeAt(j);
    let value = null;
    let next = j;
    if (q === 34 || q === 39) {
      const known = q === 34 ? noDq : noSq;
      const close = known ? -1 : s.indexOf(q === 34 ? '"' : "'", j + 1);
      if (close === -1) {
        if (q === 34) noDq = true; else noSq = true;
      } else {
        value = s.slice(j + 1, close);
        next = close + 1;
      }
    } else if (j < len && !isBareValueStop(q)) {
      let k = j + 1;
      while (k < len && !isBareValueStop(s.charCodeAt(k))) k += 1;
      value = s.slice(j, k);
      next = k;
    }
    if (value === null) { i = e; continue; }
    attrs[s.slice(i, e).toLowerCase()] = decodeHtml(value || "");
    i = next;
  }
  return attrs;
}

// Equivalent of value.replace(/<[^>]+>/g, " ") without quadratic retries on unclosed "<".
function stripTags(value) {
  const s = String(value);
  let out = "";
  let i = 0;
  for (;;) {
    const p = s.indexOf("<", i);
    if (p === -1) break;
    const gt = s.indexOf(">", p + 1);
    if (gt === -1) break;
    if (gt === p + 1) {
      out += s.slice(i, p + 1);
      i = p + 1;
      continue;
    }
    out += s.slice(i, p) + " ";
    i = gt + 1;
  }
  out += s.slice(i);
  return decodeHtml(out.replace(/\s+/g, " ").trim());
}

function countMissing(source, keys) {
  return keys.filter((key) => !String(source[key] || "").trim()).length;
}

function parseSrcSet(srcset) {
  return String(srcset)
    .split(",", MAX_SRCSET_CANDIDATES)
    .map((part) => part.trim().split(/\s+/)[0])
    .filter(Boolean);
}

function addResource(map, value, baseUrl, type, imageType = "") {
  const url = resolveUrl(value, baseUrl);
  if (!url || map.has(url)) return;
  map.set(url, {
    url,
    type: type || resourceTypeFromUrl(url),
    imageType,
  });
}

function resourceTypeFromLink(attrs) {
  const rel = String(attrs.rel || "").toLowerCase();
  const asType = String(attrs.as || "").toLowerCase();
  const href = attrs.href || "";
  if (rel.includes("stylesheet") || asType === "style" || /\.css(?:[?#]|$)/i.test(href)) return "CSS";
  if (asType === "script" || /\.m?js(?:[?#]|$)/i.test(href)) return "JavaScript";
  if (asType === "image" || /\.(png|jpe?g|webp|gif|svg|ico|avif)(?:[?#]|$)/i.test(href)) return "Image";
  return "Resource";
}

function resourceTypeFromUrl(value) {
  if (/\.css(?:[?#]|$)/i.test(value)) return "CSS";
  if (/\.m?js(?:[?#]|$)/i.test(value)) return "JavaScript";
  if (/\.(png|jpe?g|webp|gif|svg|ico|avif)(?:[?#]|$)/i.test(value)) return "Image";
  return "Resource";
}

/**
 * Linear scan for <loc>...</loc> values (case-insensitive tag, CDATA, entities).
 * No regex: hostile sitemaps must not be able to trigger catastrophic backtracking.
 */
export function scanSitemapLocs(xml, { maxLocs = 5000, maxLen = 2048 } = {}) {
  const s = String(xml || "");
  const out = [];
  let i = 0;
  while (out.length < maxLocs) {
    const p = s.indexOf("<", i);
    if (p === -1) break;
    const after = s.charCodeAt(p + 4);
    const isLoc = matchesAt(s, p + 1, "loc") && (after === 62 || isSpaceCode(after) || after === 47);
    if (!isLoc) { i = p + 1; continue; }
    const gt = s.indexOf(">", p + 4);
    if (gt === -1) break;
    let q = gt + 1;
    while (q < s.length && isSpaceCode(s.charCodeAt(q))) q += 1;
    let text;
    let end;
    if (s.startsWith("<![CDATA[", q)) {
      const cd = s.indexOf("]]>", q + 9);
      if (cd === -1) break;
      text = s.slice(q + 9, cd);
      end = cd + 3;
    } else {
      end = s.indexOf("<", q);
      if (end === -1) break;
      text = s.slice(q, end);
    }
    i = end;
    if (text.length <= maxLen) {
      const decoded = decodeHtml(text).replace(/&apos;/g, "'").trim();
      if (decoded) out.push(decoded);
    }
  }
  return out;
}

function extractSitemapLocs(xml, baseUrl) {
  const urls = new Set();
  for (const loc of scanSitemapLocs(xml, { maxLocs: 50000 })) {
    addResolved(urls, loc, baseUrl);
  }
  return Array.from(urls);
}

function parseRobots(text, baseUrl) {
  const sitemaps = new Set();
  const disallow = new Set();

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    const sitemap = line.match(/^sitemap:\s*(.+)$/i);
    if (sitemap) addResolved(sitemaps, sitemap[1].trim(), baseUrl);

    const blocked = line.match(/^disallow:\s*(.+)$/i);
    if (blocked && blocked[1].trim()) disallow.add(blocked[1].trim());
  }

  return { sitemaps: Array.from(sitemaps), disallow: Array.from(disallow) };
}

function addResolved(set, value, baseUrl) {
  if (!value || /^(mailto:|tel:|javascript:|data:|blob:)/i.test(value)) return;
  const resolved = resolveUrl(value, baseUrl);
  if (resolved) set.add(resolved);
}

function resolveUrl(value, baseUrl) {
  if (!value || /^(mailto:|tel:|javascript:|data:|blob:)/i.test(value)) return "";
  try {
    const url = new URL(value, baseUrl);
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

function decodeHtml(value) {
  return String(value)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function sendJson(res, status, payload) {
  res.status(status).setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}
