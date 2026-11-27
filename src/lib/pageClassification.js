// Page type detection for the On-Page Analyzer registry. Order of trust:
//   1. what the CMS declares on the page (WordPress body classes)
//   2. structured data / og:type
//   3. the URL itself

// Query parameters that select content. A URL carrying one is never the homepage.
const CONTENT_PARAMS = ["p", "page_id", "attachment_id", "cat", "tag", "s", "post_type", "product", "paged", "page"];

function fromBodyClasses(classes, isRoot) {
  const has = (c) => classes.includes(c);
  const starts = (p) => classes.some((c) => c.startsWith(p));
  if (has("home") && isRoot) return "homepage";
  if (has("single-product")) return "product";
  if (has("single-post")) return "blog";
  if (has("single-attachment")) return "other";
  if (has("single")) return "custom";
  if (has("tax-product_tag") || has("tag") || has("tax-post_tag")) return "tag";
  if (has("category") || has("post-type-archive-product") || starts("tax-")) return "category";
  if (starts("post-type-archive-")) return "custom";
  if (has("author") || has("date") || has("search") || has("error404")) return "other";
  if (has("page") || has("blog")) return "page";
  return "";
}

function fromMetadata({ schemaTypes = [], ogType = "" }) {
  const has = (...names) => schemaTypes.some((s) => names.includes(s));
  if (has("CollectionPage", "ProductCollection")) return "category";
  if (has("Product", "ProductGroup") || /^product/i.test(ogType)) return "product";
  if (has("BlogPosting", "NewsArticle", "Article", "TechArticle")) return "blog";
  if (ogType.toLowerCase() === "article") return "blog";
  return "";
}

function fromUrl(url) {
  const path = url.pathname.toLowerCase();
  if (url.searchParams.has("page_id")) return "page";
  if (url.searchParams.has("cat")) return "category";
  if (url.searchParams.has("tag")) return "tag";
  if (url.searchParams.has("product")) return "product";
  if (/\/(?:tag|tags)(?:\/|$)/.test(path)) return "tag";
  if (/\/(?:categor(?:y|ies)|product-category|collections?|topics?|catalog)(?:\/|$)/.test(path) && !/\/products\/[^/]/.test(path)) return "category";
  if (/\/(?:blog|blogs|news|articles?|posts?|insights|resources|guides?)(?:\/|$)|\/20\d{2}\/\d{1,2}\//.test(path)) return "blog";
  if (/\/(?:products?|shop|store|item|items|p)\/[^/]/.test(path)) return "product";
  if (/\/(?:services?|solutions?|what-we-do|offerings?)(?:\/|$)/.test(path)) return "service";
  if (/\/(?:lp|landing|campaign|promo|offers?)(?:\/|$)/.test(path)) return "landing";
  if (/^\/pages\/[^/]/.test(path)) return "page";
  return "other";
}

/** signals: { bodyClasses?: string[], ogType?: string, schemaTypes?: string[] } */
export function classifyPageType(rawUrl, signals = null) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return "other";
  }
  const rootPath = url.pathname === "/" || /^\/[a-z]{2}(?:-[a-z]{2})?\/?$/i.test(url.pathname);
  const isRoot = rootPath && !CONTENT_PARAMS.some((key) => url.searchParams.has(key));

  const cms = fromBodyClasses(signals?.bodyClasses || [], isRoot);
  if (cms) return cms;
  if (isRoot) return "homepage";
  return fromMetadata(signals || {}) || fromUrl(url);
}

export const hasPageSignals = (signals) =>
  Boolean(signals && (signals.bodyClasses?.length || signals.schemaTypes?.length || signals.ogType));
