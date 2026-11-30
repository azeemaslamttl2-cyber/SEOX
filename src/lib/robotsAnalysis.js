// The one robots.txt analysis. The Robots.txt Analyzer page and the dashboard card both use it, so their numbers agree.
import { fetchCrawlTarget } from "./siteCrawler.js";

const PROXY_PATH = "/api/proxy";

export function robotsUrlFor(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Enter a domain or URL to analyze.");
  const base = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return new URL("/robots.txt", new URL(base).origin).toString();
}

function hasPattern(text, pattern) {
  return pattern.test(text);
}

function getApiUrls(path) {
  if (
    import.meta.env?.DEV &&
    typeof window !== "undefined" &&
    ["localhost", "127.0.0.1"].includes(window.location.hostname) &&
    window.location.port === "5173"
  ) {
    return [path, `http://127.0.0.1:8788${path}`];
  }

  return [path];
}

async function fetchRobotsText(robotsUrl) {
  const path = `${PROXY_PATH}?url=${encodeURIComponent(robotsUrl)}`;
  let lastError = null;

  for (const endpoint of getApiUrls(path)) {
    try {
      const response = await fetch(endpoint, {
        headers: {
          Accept: "text/plain,*/*",
          "Cache-Control": "no-cache",
        },
      });
      const text = await response.text();
      if (response.ok) return text;
      if (response.status === 404) return "";
      lastError = new Error(text || `robots.txt fetch failed (${response.status})`);
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) throw lastError;
  return "";
}

function extractSitemaps(robotsContent) {
  return Array.from(robotsContent.matchAll(/^sitemap:\s*(.+)$/gim), (match) => match[1].trim()).filter(Boolean);
}

function getRuleGroups(robotsContent) {
  const groups = [];
  let current = { agents: [], allows: [], disallows: [] };

  for (const rawLine of String(robotsContent || "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    if (!line) continue;

    const [, key = "", value = ""] = line.match(/^([^:]+):\s*(.*)$/) || [];
    const normalizedKey = key.toLowerCase();
    const normalizedValue = value.trim();

    if (normalizedKey === "user-agent") {
      if (current.agents.length && (current.allows.length || current.disallows.length)) {
        groups.push(current);
        current = { agents: [], allows: [], disallows: [] };
      }
      current.agents.push(normalizedValue.toLowerCase());
    } else if (normalizedKey === "allow") {
      current.allows.push(normalizedValue);
    } else if (normalizedKey === "disallow") {
      current.disallows.push(normalizedValue);
    }
  }

  if (current.agents.length || current.allows.length || current.disallows.length) groups.push(current);
  return groups;
}

function groupForBot(groups, bot) {
  const lowered = bot.toLowerCase();
  return groups.find((group) => group.agents.includes(lowered)) || groups.find((group) => group.agents.includes("*"));
}

function isBotBlocked(robotsContent, bot) {
  const group = groupForBot(getRuleGroups(robotsContent), bot);
  if (!group) return false;
  return group.disallows.some((rule) => rule.trim() === "/") && !group.allows.some((rule) => rule.trim() === "/");
}

function blocksAllCrawling(robotsContent) {
  return isBotBlocked(robotsContent, "*");
}

function check(name, desc, passed, passBadge = "Found", failBadge = "Not Found") {
  return {
    name,
    desc,
    status: passed ? "pass" : "notfound",
    badge: passed ? passBadge : failBadge,
  };
}

export function buildRobotsResult(input, crawlResult, isWooCommerce) {
  const content = crawlResult.rawText || crawlResult.text || "";
  const robotsContent = content || "# robots.txt not found or not readable";
  const sitemaps = [...new Set([...(crawlResult.sitemaps || []), ...extractSitemaps(robotsContent)])];
  const isAccessible = crawlResult.status >= 200 && crawlResult.status < 300 && Boolean(content.trim());
  const allBlocked = blocksAllCrawling(robotsContent);
  const rules = [
    check("Robots.txt Accessible", "robots.txt should return a successful response", isAccessible, `HTTP ${crawlResult.status}`, `HTTP ${crawlResult.status || 0}`),
    check("Sitemap Declared", "XML sitemap URL is declared in robots.txt", sitemaps.length > 0, `${sitemaps.length} sitemap(s)`),
    check("All Crawling Not Blocked", "The default crawler group should not block the entire site", !allBlocked, "Not blocked", "Blocked"),
    check("Googlebot Allowed", "Googlebot can crawl the site", !isBotBlocked(robotsContent, "googlebot"), "Allowed", "Blocked"),
    check("Search URLs Blocked", "Blocks internal search results from indexing", hasPattern(robotsContent, /disallow:\s*(\/search|\/\?s=|\*s=|\*\?s=)/im)),
    check("WordPress Admin Protected", "Prevents crawling of WordPress admin endpoints", hasPattern(robotsContent, /disallow:\s*\/wp-admin/im)),
    check("WordPress JSON API Blocked", "Prevents crawling of WordPress REST API endpoints", hasPattern(robotsContent, /disallow:\s*\/wp-json/im)),
    check("REST Route Blocked", "Blocks REST route parameter access", hasPattern(robotsContent, /disallow:\s*\/?\?rest_route=/im)),
    check("URL Parameters Blocked", "Prevents crawling of common parameterized URLs", hasPattern(robotsContent, /disallow:\s*(\*?\?.*|.*\*)/im)),
    check("Ahrefs Crawler Blocked", "Blocks Ahrefs SEO crawler", hasPattern(robotsContent, /user-agent:\s*ahrefsbot/im)),
    check("Semrush Crawler Blocked", "Blocks Semrush crawler", hasPattern(robotsContent, /user-agent:\s*semrushbot/im)),
    check("Moz Crawler Blocked", "Blocks Moz SEO crawler", hasPattern(robotsContent, /user-agent:\s*(rogerbot|dotbot)/im)),
    check("Majestic Crawler Blocked", "Blocks Majestic SEO crawler", hasPattern(robotsContent, /user-agent:\s*(mj12bot|majestic)/im)),
    check("Wayback Machine Blocked", "Blocks Archive.org crawler if that is part of your policy", hasPattern(robotsContent, /user-agent:\s*(ia_archiver|archive\.org_bot)/im)),
    check("Bad Bots Blocked", "Blocks known scrapers or aggressive crawlers", hasPattern(robotsContent, /(dotbot|mj12bot|megaindex|barkrowler|bytespider|petalbot)/im)),
    ...(isWooCommerce
      ? [
          check("Cart Blocked", "WooCommerce cart should not be crawled", hasPattern(robotsContent, /disallow:\s*\/cart/im)),
          check("Checkout Blocked", "WooCommerce checkout should not be crawled", hasPattern(robotsContent, /disallow:\s*\/checkout/im)),
          check("My Account Blocked", "WooCommerce account pages should not be crawled", hasPattern(robotsContent, /disallow:\s*\/my-account/im)),
          check("Add-to-cart Parameters Blocked", "WooCommerce cart parameters should not be crawled", hasPattern(robotsContent, /add-to-cart|orderby|filter/im)),
        ]
      : []),
  ];

  return {
    url: robotsUrlFor(input),
    robotsContent,
    sitemaps,
    totalChecks: rules.length,
    passed: rules.filter((item) => item.status === "pass").length,
    notFound: rules.filter((item) => item.status !== "pass").length,
    checks: rules,
  };
}

/** Fetches the site's robots.txt and runs every check. Throws when it cannot be fetched. */
export async function analyzeRobots(input, { isWooCommerce = false } = {}) {
  const robotsUrl = robotsUrlFor(input);
  const result = await fetchCrawlTarget(robotsUrl);
  const rawText = await fetchRobotsText(robotsUrl);
  return buildRobotsResult(input, { ...result, rawText }, isWooCommerce);
}
