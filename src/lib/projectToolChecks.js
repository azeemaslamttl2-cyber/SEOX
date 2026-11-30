import {
  analyzeDuplicatePages,
  discoverInternalPages,
  fetchDuplicatePages,
  fetchPageHtml,
  fetchText,
  formatNumber,
  normalizeToolUrl,
  stripHtml,
  wordCount,
} from "./techSeoTools.js";
import { fetchCrawlTarget } from "./siteCrawler.js";
import { fetchProjectGscPerformance } from "./gscPerformance.js";
import { loadToolResult, loadToolResults, saveToolResult } from "./projectsApi.js";
import { analyzeRobots } from "./robotsAnalysis.js";
import { getSessionToken } from "./authSession.js";

const STORAGE_PREFIX = "seox.projectToolChecks.";
const CHECK_VERSION = 2; // 2: W3C validation added to the automatic checks
const CHECK_TTL_MS = 1000 * 60 * 60 * 12;

export const PROJECT_TOOL_DEFS = [
  { key: "speed", label: "Speed Optimization", href: "/tech-seo/speed", group: "Technical SEO" },
  { key: "eeat", label: "E-E-A-T Audit", href: "/tech-seo/eeat", group: "Technical SEO" },
  { key: "semantic", label: "Semantic Audit", href: "/tech-seo/semantic", group: "Technical SEO" },
  { key: "w3c", label: "W3C Validation", href: "/tech-seo/w3c", group: "Technical SEO" },
  { key: "crawlOptimization", label: "Crawl Optimization", href: "/tech-seo/crawl", group: "Technical SEO" },
  { key: "robots", label: "Robots.txt Analyzer", href: "/tech-seo/robots", group: "Technical SEO" },
  { key: "duplicate", label: "Duplicate Checker", href: "/tech-seo/duplicate", group: "Content & Links" },
  { key: "gsc", label: "GSC Audit", href: "/tech-seo/gsc-audit", group: "Search Console" },
  { key: "backlinks", label: "Backlinks Audit", href: "/tech-seo/backlinks", group: "Content & Links" },
  { key: "plagiarism", label: "Plagiarism Checker", href: "/tech-seo/plagiarism", group: "Content & Links" },
];

const CRAWL_PATTERNS = [
  { name: "Shortlinks Tags", pattern: /<link[^>]*rel=["']shortlink["'][^>]*>/gi, priority: "HIGH" },
  { name: "REST API Tag", pattern: /<link[^>]*rel=["']https:\/\/api\.w\.org\/["'][^>]*>/gi, priority: "MEDIUM" },
  { name: "RSD / WLW Link Tags", pattern: /<link[^>]*rel=["'](EditURI|wlwmanifest)["'][^>]*>/gi, priority: "LOW" },
  { name: "oEmbed Links", pattern: /<link[^>]*(type=["']application\/(json|xml)\+oembed["']|title=["']oEmbed)[^>]*>/gi, priority: "HIGH" },
  { name: "Generator Meta Tag", pattern: /<meta[^>]*name=["']generator["'][^>]*>/gi, priority: "MEDIUM" },
  { name: "WordPress Emoji Scripts", pattern: /wp-emoji-release\.min\.js|window\._wpemojiSettings|twemoji/gi, priority: "HIGH" },
  { name: "WP Embed Script", pattern: /wp-embed\.min\.js/gi, priority: "MEDIUM" },
];

function nowIso() {
  return new Date().toISOString();
}

function normalizeProjectUrl(project) {
  const raw = String(project?.fullUrl || project?.url || project?.domain || "").trim();
  if (!raw) return "";
  return normalizeToolUrl(raw);
}

function projectId(project) {
  return project?.id || hostFromUrl(normalizeProjectUrl(project)) || "";
}

function hostFromUrl(rawUrl) {
  if (!rawUrl) return "";
  if (String(rawUrl).startsWith("sc-domain:")) return String(rawUrl).replace("sc-domain:", "").replace(/^www\./i, "").toLowerCase();
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return String(rawUrl).replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/)[0].toLowerCase();
  }
}

function storageKey(project) {
  const id = typeof project === "string" ? project : projectId(project);
  return id ? `${STORAGE_PREFIX}${id}` : "";
}

function baseTool(def, status = "queued") {
  return {
    key: def.key,
    label: def.label,
    href: def.href,
    group: def.group,
    status,
    score: null,
    summary: status === "queued" ? "Waiting to run" : "",
    detail: "",
    updatedAt: null,
  };
}

function skippedTool(key, summary, detail = "") {
  const def = PROJECT_TOOL_DEFS.find((item) => item.key === key);
  return {
    ...baseTool(def, "skipped"),
    summary,
    detail,
    updatedAt: nowIso(),
  };
}

export function createEmptyProjectToolChecks(project) {
  const projectUrl = normalizeProjectUrl(project);
  return {
    version: CHECK_VERSION,
    projectId: projectId(project),
    projectUrl,
    status: projectUrl ? "idle" : "blocked",
    startedAt: null,
    updatedAt: null,
    completedAt: null,
    metrics: {
      clicks: 0,
      impressions: 0,
      ctr: 0,
      position: 0,
    },
    tools: Object.fromEntries(PROJECT_TOOL_DEFS.map((def) => [def.key, baseTool(def, projectUrl ? "queued" : "skipped")])),
  };
}

export function loadProjectToolChecks(project) {
  const key = storageKey(project);
  if (!key) return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version !== CHECK_VERSION) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveProjectToolChecks(project, data) {
  const key = storageKey(project);
  if (!key || !data) return;
  try {
    sessionStorage.setItem(key, JSON.stringify(data));
  } catch {
    // sessionStorage quota or private mode should not break the dashboard.
  }
}

export function shouldRunProjectToolChecks(project, data) {
  if (!project || !normalizeProjectUrl(project)) return false;
  if (!data?.completedAt) return true;
  if (data.projectUrl !== normalizeProjectUrl(project)) return true;
  return Date.now() - new Date(data.completedAt).getTime() > CHECK_TTL_MS;
}

function parseHtml(html) {
  if (typeof DOMParser === "undefined") return null;
  return new DOMParser().parseFromString(String(html || ""), "text/html");
}

function countMatches(html, pattern) {
  return Array.from(String(html || "").matchAll(new RegExp(pattern.source, pattern.flags))).length;
}

function pct(part, total) {
  return total ? Math.round((part / total) * 100) : 0;
}

function scoreFromChecks(checks) {
  return pct(checks.filter((item) => item.pass).length, checks.length);
}

function toolResult(score, summary, detail = "", extra = {}) {
  return {
    status: "complete",
    score: Math.max(0, Math.min(100, Math.round(score || 0))),
    summary,
    detail,
    updatedAt: nowIso(),
    ...extra,
  };
}

function errorTool(error) {
  return {
    status: "error",
    score: null,
    summary: "Could not run this check",
    detail: error?.message || "The tool check failed.",
    updatedAt: nowIso(),
  };
}

async function homepageSnapshot(projectUrl) {
  const [crawl, page] = await Promise.allSettled([
    fetchCrawlTarget(projectUrl),
    fetchPageHtml(projectUrl),
  ]);
  const crawlData = crawl.status === "fulfilled" ? crawl.value : null;
  const pageData = page.status === "fulfilled" ? page.value : null;
  if (!crawlData && !pageData) {
    throw new Error(crawl.reason?.message || page.reason?.message || "Could not fetch homepage.");
  }
  const html = pageData?.html || crawlData?.html || "";
  const finalUrl = pageData?.finalUrl || crawlData?.finalUrl || crawlData?.url || projectUrl;
  const text = stripHtml(html || crawlData?.contentText || "");
  return { crawlData, pageData, html, finalUrl, text, doc: parseHtml(html) };
}

function runEeat(snapshot) {
  const { crawlData, doc, finalUrl, html, text } = snapshot;
  const links = Array.from(doc?.querySelectorAll("a[href]") || []).map((node) => `${node.getAttribute("href")} ${node.textContent || ""}`.toLowerCase());
  const images = Array.from(doc?.querySelectorAll("img") || []);
  const imagesWithAlt = images.filter((img) => String(img.getAttribute("alt") || "").trim()).length;
  const htmlLower = String(html || "").toLowerCase();
  const title = doc?.querySelector("title")?.textContent?.trim() || crawlData?.audit?.titleText || "";
  const description = doc?.querySelector('meta[name="description"]')?.getAttribute("content") || crawlData?.audit?.metaDescriptionText || "";
  const checks = [
    { pass: /^https:/i.test(finalUrl), label: "HTTPS" },
    { pass: title.length >= 10, label: "Descriptive title" },
    { pass: description.length >= 40, label: "Meta description" },
    { pass: Boolean(doc?.querySelector("h1") || crawlData?.audit?.h1Text), label: "H1" },
    { pass: wordCount(text) >= 250, label: "Substantial content" },
    { pass: /schema\.org|application\/ld\+json/i.test(html), label: "Structured data" },
    { pass: links.some((link) => link.includes("about")), label: "About signal" },
    { pass: links.some((link) => link.includes("contact") || link.includes("mailto:") || link.includes("tel:")), label: "Contact signal" },
    { pass: links.some((link) => link.includes("privacy")), label: "Privacy policy" },
    { pass: /(facebook|linkedin|twitter|instagram|youtube)\.com/i.test(htmlLower), label: "Social profiles" },
    { pass: !images.length || pct(imagesWithAlt, images.length) >= 80, label: "Image alt coverage" },
  ];
  const failed = checks.filter((item) => !item.pass).map((item) => item.label);
  const score = scoreFromChecks(checks);
  return toolResult(score, `${checks.length - failed.length}/${checks.length} trust signals passed`, failed.length ? `Needs: ${failed.slice(0, 4).join(", ")}` : "Core E-E-A-T signals were found.");
}

function runSemantic(snapshot) {
  const { doc, html, text } = snapshot;
  const words = wordCount(text);
  const headings = Array.from(doc?.querySelectorAll("h1,h2,h3") || []);
  const semanticTags = Array.from(doc?.querySelectorAll("main,article,section,header,footer,nav,aside") || []);
  const links = Array.from(doc?.querySelectorAll("a[href]") || []);
  const language = doc?.documentElement?.getAttribute("lang") || "";
  const images = Array.from(doc?.querySelectorAll("img") || []);
  const imagesWithAlt = images.filter((img) => String(img.getAttribute("alt") || "").trim()).length;
  const checks = [
    { pass: words >= 300, label: "Enough page text" },
    { pass: Boolean(doc?.querySelector("h1")), label: "H1 present" },
    { pass: headings.length >= 3, label: "Heading structure" },
    { pass: semanticTags.length >= 3, label: "Semantic HTML" },
    { pass: links.length >= 3, label: "Contextual links" },
    { pass: Boolean(language), label: "Language set" },
    { pass: /application\/ld\+json|schema\.org/i.test(html), label: "Entity/schema signals" },
    { pass: !images.length || pct(imagesWithAlt, images.length) >= 80, label: "Image context" },
  ];
  const failed = checks.filter((item) => !item.pass).map((item) => item.label);
  const score = scoreFromChecks(checks);
  return toolResult(score, `${formatNumber(words)} words, ${headings.length} headings`, failed.length ? `Needs: ${failed.slice(0, 4).join(", ")}` : "Semantic structure looks healthy.");
}

/**
 * The dashboard's Robots card when the project has no card yet: the saved analysis if there is one, otherwise the same
 * analysis the Robots.txt Analyzer page runs, saved so that page shows it too. Never writes when the saved copy could
 * not be read. deps are for tests.
 */
export async function checkRobots(project, projectUrl, userId, deps = {}) {
  const { load = loadToolResult, save = saveToolResult, analyze = analyzeRobots } = deps;
  const target = userId && project?.id ? { projectId: project.id, toolKey: "robots" } : null;
  let nothingSaved = false;
  if (target) {
    try {
      const stored = await load(userId, target);
      const card = cardFromModuleResult("robots", stored);
      if (card) return card;
      nothingSaved = !stored;
    } catch {
      // unknown whether something is saved: show a fresh analysis, but do not store it
    }
  }
  const syncedAt = new Date().toISOString();
  const result = { ...(await analyze(projectUrl)), syncedAt };
  if (nothingSaved) await save(userId, { ...target, projectUrl, result }).catch(() => {});
  return cardFromModuleResult("robots", result, syncedAt);
}

function runCrawlOptimization(snapshot) {
  const { crawlData, html } = snapshot;
  const audit = crawlData?.audit || {};
  const checks = CRAWL_PATTERNS.map((item) => ({
    pass: countMatches(html, item.pattern) === 0,
    label: item.name,
    priority: item.priority,
  }));
  checks.push({ pass: !audit.noindex, label: "Robots indexable", priority: "HIGH" });
  checks.push({ pass: !audit.metaRefreshRedirect, label: "No meta refresh", priority: "HIGH" });
  checks.push({ pass: Boolean(audit.canonicalUrl || /rel=["']canonical["']/i.test(html)), label: "Canonical present", priority: "MEDIUM" });
  const found = checks.filter((item) => !item.pass);
  const score = scoreFromChecks(checks);
  return toolResult(score, `${checks.length - found.length}/${checks.length} crawl checks clean`, found.length ? `Found: ${found.slice(0, 4).map((item) => item.label).join(", ")}` : "No obvious crawl bloat detected.");
}

// The Speed Optimization page saves its result per project (tool key "speed"). The dashboard card
// shows that same result so the two never disagree; only when nothing is saved does it try a live
// PageSpeed call. It never invents a score from crawler timing: without real data it is "skipped".
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const loadSavedSpeed = (project, userId) => loadToolResult(userId, { projectId: projectId(project), toolKey: "speed" }).catch(() => null);
const hasSavedSpeed = (saved) => Number.isFinite(saved?.mobile?.score) && !saved?.error;

async function runSpeed(project, projectUrl, userId, { wait = sleep } = {}) {
  let saved = await loadSavedSpeed(project, userId);
  if (!hasSavedSpeed(saved)) {
    // The server runs the real PageSpeed test right after the project is added; give it a moment before testing live.
    for (let i = 0; i < 3 && !hasSavedSpeed(saved); i += 1) {
      await wait(8000);
      saved = await loadSavedSpeed(project, userId);
    }
  }
  const savedMobile = saved?.mobile?.score;
  if (hasSavedSpeed(saved)) {
    const savedDesktop = saved?.desktop?.score;
    const lcp = saved?.metrics?.find?.((item) => item?.metric === "LCP")?.value;
    return toolResult(
      savedMobile,
      Number.isFinite(savedDesktop) ? `Mobile ${savedMobile} · Desktop ${savedDesktop}` : `Mobile ${savedMobile}`,
      lcp ? `LCP ${lcp}. From the latest Speed Optimization test.` : "From the latest Speed Optimization test."
    );
  }

  let lighthouse = null;
  try {
    const response = await fetch(`/api/pagespeed?url=${encodeURIComponent(projectUrl)}&strategy=mobile&category=performance,best-practices`);
    if (response.ok) lighthouse = await response.json();
  } catch {
    lighthouse = null;
  }
  const lighthouseScore = lighthouse?.lighthouseResult?.categories?.performance?.score;
  if (!Number.isFinite(lighthouseScore)) {
    return skippedTool("speed", "Speed test pending", "The PageSpeed test has not produced a result yet (it is retried automatically). You can also open Speed Optimization and run it now.");
  }
  const lcp = lighthouse?.lighthouseResult?.audits?.["largest-contentful-paint"]?.displayValue;
  return toolResult(lighthouseScore * 100, lcp ? `LCP ${lcp}` : "PageSpeed mobile score", "Live PageSpeed result (mobile).");
}

/** 100 for a clean page; each error costs 3 points (max 60), each warning 1 point (max 20). */
export function w3cScore(errors, warnings) {
  return Math.max(10, Math.round(100 - Math.min(60, (Number(errors) || 0) * 3) - Math.min(20, Number(warnings) || 0)));
}

function w3cTool(report) {
  const errors = Number(report?.totalErrors ?? report?.errors ?? 0) || 0;
  const warnings = Number(report?.totalWarnings ?? report?.warnings ?? 0) || 0;
  return toolResult(
    w3cScore(errors, warnings),
    errors || warnings ? `${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}` : "No HTML validation issues",
    "W3C Nu Html Checker result for the homepage."
  );
}

async function runW3c(project, projectUrl, userId) {
  const saved = await loadToolResult(userId, { projectId: projectId(project), toolKey: "w3c-validation" }).catch(() => null);
  if (saved?.status) return w3cTool(saved);
  const url = new URL("/api/tech-seo/w3c/validate", window.location.origin);
  url.searchParams.set("url", projectUrl);
  if (project?.id) url.searchParams.set("projectId", project.id);
  const response = await fetch(url.toString(), { headers: { Accept: "application/json", Authorization: `Bearer ${getSessionToken()}` } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload?.success === false || !payload?.data?.status) {
    return skippedTool("w3c", "W3C validation pending", payload?.error || payload?.message || "The W3C validator did not respond; it is retried automatically.");
  }
  return w3cTool(payload.data);
}

async function runDuplicate(projectUrl) {
  const pagesToScan = await discoverInternalPages(projectUrl, 6);
  const { pages, skipped } = await fetchDuplicatePages(pagesToScan);
  if (pages.length < 2) {
    return toolResult(100, `${pages.length} crawlable page found`, skipped.length ? `${skipped.length} page(s) skipped.` : "Not enough pages for duplicate comparison.");
  }
  const analyzed = analyzeDuplicatePages(pages);
  return toolResult(analyzed.summary.uniquePercent, `${analyzed.summary.uniquePercent}% unique content`, `${analyzed.summary.pagesScanned} pages scanned, ${analyzed.summary.pagesWithDups} with repeated text.`, {
    summaryData: analyzed.summary,
  });
}

async function runGsc(projectUrl, userId) {
  const result = await fetchProjectGscPerformance(projectUrl, { userId });
  if (result.status !== "complete") {
    return skippedTool("gsc", result.summary || "Connect GSC", result.detail || "Search Console data is not available.");
  }
  return toolResult(100, `${formatNumber(result.metrics.clicks)} clicks from GSC`, `${formatNumber(result.metrics.impressions)} impressions in the last ${result.range.days} days.`, {
    siteUrl: result.siteUrl,
    metrics: result.metrics,
    previousMetrics: result.previousMetrics,
    deltas: result.deltas,
  });
}

export async function runProjectToolChecks(project, { userId, onUpdate } = {}) {
  const projectUrl = normalizeProjectUrl(project);
  let state = createEmptyProjectToolChecks(project);
  state.status = "running";
  state.startedAt = nowIso();
  state.updatedAt = state.startedAt;

  const publish = () => {
    state = { ...state, tools: { ...state.tools }, metrics: { ...state.metrics } };
    saveProjectToolChecks(project, state);
    onUpdate?.(state);
  };

  const setTool = (key, update) => {
    state.tools[key] = { ...state.tools[key], ...update };
    if (key === "gsc" && update.metrics) state.metrics = update.metrics;
    state.updatedAt = nowIso();
    publish();
  };

  // The module pages (E-E-A-T, Semantic, Robots, Crawl, Duplicate, ...) save their own full result per project. When one
  // exists, the dashboard shows exactly that result instead of a second, lighter estimate, so both always agree.
  let moduleCards = {};
  try {
    moduleCards = await loadModuleCards(userId, project);
  } catch {
    moduleCards = {};
  }

  const runTool = async (key, runner) => {
    if (moduleCards[key]) {
      setTool(key, moduleCards[key]);
      return;
    }
    setTool(key, { status: "running", summary: "Running check", detail: "", updatedAt: nowIso() });
    try {
      const result = await runner();
      setTool(key, result);
    } catch (error) {
      setTool(key, errorTool(error));
    }
  };

  publish();

  let snapshot = null;
  const getSnapshot = async () => {
    if (!snapshot) snapshot = await homepageSnapshot(projectUrl);
    return snapshot;
  };

  // These eight ran strictly one after another, so the total wait was the sum
  // of eight external calls. They split into two independent tracks:
  //
  //   snapshot track - eeat, semantic, crawlOptimization and speed all consume
  //                    the same homepage snapshot. getSnapshot() memoises it, so
  //                    these stay sequential to keep fetching it exactly once
  //                    and to preserve their existing completion order.
  //   independent    - robots, duplicate, gsc and bing share nothing, so they
  //                    run concurrently with the track above.
  //
  // Every tool still publishes through the same setTool/publish path, so the
  // progressive UI updates are unchanged.
  const snapshotTrack = (async () => {
    await runTool("eeat", async () => runEeat(await getSnapshot()));
    await runTool("semantic", async () => runSemantic(await getSnapshot()));
    await runTool("crawlOptimization", async () => runCrawlOptimization(await getSnapshot()));
  })();

  await Promise.allSettled([
    snapshotTrack,
    runTool("robots", () => checkRobots(project, projectUrl, userId)),
    runTool("duplicate", () => runDuplicate(projectUrl)),
    runTool("gsc", () => runGsc(projectUrl, userId)),
    runTool("speed", () => runSpeed(project, projectUrl, userId)),
    runTool("w3c", () => runW3c(project, projectUrl, userId)),
  ]);

  setTool("backlinks", skippedTool("backlinks", "Upload backlink export", "Backlinks Audit needs an Ahrefs, Semrush, CSV, or TSV export."));
  setTool("plagiarism", skippedTool("plagiarism", "Credentials required", "Plagiarism Checker needs DataForSEO credentials or server configuration."));

  state.status = "complete";
  state.completedAt = nowIso();
  state.updatedAt = state.completedAt;
  publish();
  return state;
}

/** The score cards the dashboard shows. Overall is their average, so a tool without a card can never move it. */
export const DASHBOARD_CARD_KEYS = ["speed", "eeat", "semantic", "crawlOptimization", "robots", "gsc", "w3c"];

export function overallDashboardScore(tools = {}) {
  const scores = DASHBOARD_CARD_KEYS
    .map((key) => (tools[key]?.status === "complete" && Number.isFinite(tools[key].score) ? tools[key].score : null))
    .filter((score) => score !== null);
  return scores.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length) : 0;
}

// ---------------------------------------------------------------------------------------------------------------------
// Module result -> dashboard card synchronisation.
//
// Every audit module saves its own result to the database (tool_results). The dashboard card for that audit is derived
// from that same stored result, so the two places can never disagree. Only fields the module really produced are used.
// ---------------------------------------------------------------------------------------------------------------------

/** Dashboard tool key -> the tool key its module page saves under. */
export const MODULE_KEY_FOR_CARD = {
  speed: "speed",
  eeat: "eeat",
  semantic: "semantic",
  w3c: "w3c-validation",
  crawlOptimization: "crawlOptimization",
  robots: "robots",
  duplicate: "duplicate",
  plagiarism: "plagiarism",
};
const CARD_KEY_FOR_MODULE = Object.fromEntries(Object.entries(MODULE_KEY_FOR_CARD).map(([card, mod]) => [mod, card]));
export const cardKeyForModule = (moduleKey) => CARD_KEY_FOR_MODULE[moduleKey] || null;

const finite = Number.isFinite;

/** A card from a stored module result, or null when the result is empty, failed, or lacks the fields the card needs. */
export function cardFromModuleResult(cardKey, result, updatedAt) {
  if (!result || typeof result !== "object") return null;
  if (result.status === "failed" || result.status === "error") return null;
  const stamp = (card) => ({ ...card, updatedAt: updatedAt ? new Date(updatedAt).toISOString() : card.updatedAt, source: "module" });

  switch (cardKey) {
    case "speed": {
      const mobile = result.mobile?.score;
      const desktop = result.desktop?.score;
      if (!(finite(mobile) && mobile > 0) || result.error) return null;
      const lcp = result.metrics?.find?.((item) => item?.metric === "LCP")?.value;
      return stamp(toolResult(mobile, finite(desktop) && desktop > 0 ? `Mobile ${mobile} · Desktop ${desktop}` : `Mobile ${mobile}`, lcp ? `LCP ${lcp}. From the latest Speed Optimization test.` : "From the latest Speed Optimization test."));
    }
    case "eeat": {
      if (!finite(result.score) || !finite(result.totalAutomated) || !result.totalAutomated) return null;
      const failed = (result.sections || []).flatMap((s) => s?.checks || []).filter((c) => c?.status === "fail").map((c) => c.name).filter(Boolean);
      return stamp(toolResult(result.score, `${result.passedChecks}/${result.totalAutomated} trust signals passed`, failed.length ? `Needs: ${failed.slice(0, 4).join(", ")}` : "Core E-E-A-T signals were found."));
    }
    case "semantic": {
      const score = finite(result.semanticScore) ? result.semanticScore : result.seoScore;
      if (!finite(score)) return null;
      const parts = [finite(result.semanticScore) ? `Semantic ${result.semanticScore}` : "", finite(result.seoScore) ? `SEO ${result.seoScore}` : "", finite(result.performanceScore) ? `Performance ${result.performanceScore}` : ""].filter(Boolean);
      return stamp(toolResult(score, parts.join(" · "), result.summaryAlert || "From the latest Semantic Audit."));
    }
    case "robots": {
      if (!finite(result.totalChecks) || !result.totalChecks) return null;
      const missing = (result.checks || []).filter((c) => c?.status && c.status !== "pass").map((c) => c.name || c.title || c.label).filter(Boolean);
      return stamp(toolResult(pct(result.passed, result.totalChecks), `${result.passed}/${result.totalChecks} robots.txt checks passed`, missing.length ? `Needs: ${missing.slice(0, 4).join(", ")}` : "robots.txt looks healthy."));
    }
    case "crawlOptimization": {
      if (!finite(result.totalChecks) || !result.totalChecks) return null;
      const issues = (result.highPriority || 0) + (result.medium || 0) + (result.low || 0);
      return stamp(toolResult(pct(result.clean, result.totalChecks), `${result.clean}/${result.totalChecks} crawl checks clean`, issues ? `${result.highPriority || 0} high, ${result.medium || 0} medium, ${result.low || 0} low priority items.` : "No obvious crawl bloat detected."));
    }
    case "w3c": {
      if (!result.status || result.status === "idle") return null;
      return stamp(w3cTool(result));
    }
    case "duplicate": {
      if (result.status !== "completed" || !finite(result.summary?.uniquePercent)) return null;
      const sum = result.summary;
      return stamp(toolResult(sum.uniquePercent, `${sum.uniquePercent}% unique content`, `${sum.pagesScanned} pages scanned, ${sum.pagesWithDups} with repeated text.`, { summaryData: sum }));
    }
    case "plagiarism": {
      if (!String(result.status || "").startsWith("completed") || !finite(result.uniqueScore)) return null;
      return stamp(toolResult(result.uniqueScore, `${result.uniqueScore}% unique on the web`, `${result.phrasesWithMatches || 0} of ${result.totalPhrases || 0} checked phrases matched other sites.`));
    }
    default:
      return null;
  }
}

/** All dashboard cards that can be built from the project's saved module results, in one request. */
export async function loadModuleCards(userId, project) {
  const id = projectId(project);
  if (!userId || !id || !project?.id) return {};
  const stored = await loadToolResults(userId, { projectId: project.id, keys: Object.values(MODULE_KEY_FOR_CARD) });
  const cards = {};
  for (const [cardKey, moduleKey] of Object.entries(MODULE_KEY_FOR_CARD)) {
    const entry = stored[moduleKey];
    const card = entry ? cardFromModuleResult(cardKey, entry.result, entry.updatedAt) : null;
    if (card) cards[cardKey] = card;
  }
  return cards;
}

/** Puts module-derived cards over a checks record. Returns the same object when nothing changed. */
export function applyModuleCards(checks, cards) {
  if (!checks || !cards) return checks;
  let changed = false;
  const tools = { ...checks.tools };
  for (const [key, card] of Object.entries(cards)) {
    const current = tools[key];
    if (current && current.source === "module" && current.updatedAt === card.updatedAt && current.score === card.score && current.summary === card.summary) continue;
    tools[key] = card;
    changed = true;
  }
  if (!changed) return checks;
  return { ...checks, tools, updatedAt: nowIso() };
}

/** Right after a module saved its result: refresh that one card in this tab's dashboard cache. */
export function syncModuleResultToDashboardCache(project, moduleKey, result, savedAtIso) {
  const cardKey = cardKeyForModule(moduleKey);
  if (!cardKey || !project) return null;
  const card = cardFromModuleResult(cardKey, result, savedAtIso);
  if (!card) return null;
  const cached = loadProjectToolChecks(project);
  if (cached) saveProjectToolChecks(project, { ...cached, tools: { ...cached.tools, [cardKey]: card }, updatedAt: nowIso() });
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("seox:audit-synced", { detail: { projectId: projectId(project), cardKey } }));
  } catch {
    // an event is only a nudge for a mounted dashboard
  }
  return card;
}
