// Reads a page's HTML (as the server sent it, or after a browser ran it) with the same rules, so the two compare fairly.
// jsdom is used without script execution.
import { JSDOM, VirtualConsole } from 'jsdom';

export const MAX_PAGES_PER_CRAWL = 50;
const MAX_TEXT = 100_000;
const MAX_LINKS = 500;
const clip = (value, n) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, n);

function schemaTypes(document) {
  const types = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    for (const t of [].concat(node['@type'] || [])) if (typeof t === 'string') types.add(t.slice(0, 80));
    Object.values(node).forEach((v) => walk(v, depth + 1));
  };
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { walk(JSON.parse(script.textContent), 0); } catch { /* broken JSON-LD is simply not counted */ }
  }
  return [...types].slice(0, 30);
}

export function extractPage(html, url) {
  const dom = new JSDOM(String(html || ''), { url, virtualConsole: new VirtualConsole() });
  const { document, NodeFilter } = dom.window;
  try {
    const attr = (selector, name) => clip(document.querySelector(selector)?.getAttribute(name), 1000);
    const info = {
      title: clip(document.querySelector('title')?.textContent, 500),
      description: attr('meta[name="description" i]', 'content'),
      canonical: attr('link[rel="canonical" i]', 'href'),
      robots: attr('meta[name="robots" i]', 'content'),
      h1: clip(document.querySelector('h1')?.textContent, 500),
      h1Count: document.querySelectorAll('h1').length,
      schemaTypes: schemaTypes(document),
    };
    const links = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      if (links.size >= MAX_LINKS) break;
      let href;
      try { href = new URL(a.getAttribute('href'), url); } catch { continue; }
      if (href.protocol !== 'http:' && href.protocol !== 'https:') continue;
      href.hash = '';
      if (!links.has(href.href)) {
        links.set(href.href, { url: href.href.slice(0, 2048), text: clip(a.textContent, 200), nofollow: /\bnofollow\b/i.test(a.getAttribute('rel') || '') });
      }
    }
    const parts = [];
    if (document.body) {
      document.body.querySelectorAll('script, style, noscript, template, svg').forEach((n) => n.remove());
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let size = 0;
      for (let node = walker.nextNode(); node && size < MAX_TEXT; node = walker.nextNode()) {
        const piece = node.textContent.replace(/\s+/g, ' ').trim();
        if (piece) { parts.push(piece); size += piece.length + 1; }
      }
    }
    const text = parts.join(' ').slice(0, MAX_TEXT);
    return { ...info, words: text ? text.split(' ').length : 0, linkCount: links.size, text, links: [...links.values()] };
  } finally {
    dom.window.close();
  }
}

const EMPTY_APP = /<div[^>]+id=["'](?:root|app|__next|__nuxt)["'][^>]*>\s*(?:<!--[\s\S]*?-->\s*)*<\/div>/i;

/** Why the raw HTML is not enough, or '' when a browser would add nothing worth its cost. */
export function needsBrowser(info, html) {
  if (EMPTY_APP.test(html)) return 'The app container is empty until JavaScript runs';
  if (info.words < 50) return 'Very little text without JavaScript';
  if (!/<script/i.test(html)) return '';
  if (!info.title) return 'No title without JavaScript';
  if (!info.h1) return 'No H1 heading without JavaScript';
  return '';
}

const hostOf = (value) => {
  try { return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.replace(/^www\./i, '').toLowerCase(); } catch { return ''; }
};

/** The pages of a finished crawl worth checking: this website's working HTML pages, incomplete ones first. */
export function pickCandidates(pages, siteUrl, max = MAX_PAGES_PER_CRAWL) {
  const site = hostOf(siteUrl);
  if (!site) return [];
  const seen = new Map();
  for (const page of Array.isArray(pages) ? pages : []) {
    const url = String(page?.url || '');
    if (url.length > 2048 || !/^https?:\/\//i.test(url) || hostOf(url) !== site) continue;
    const status = Number(page.status ?? 200);
    const type = String(page.contentType || 'text/html');
    if (status !== 200 || !/html/i.test(type) || seen.has(url)) continue;
    seen.set(url, { url, incomplete: !page.title || !page.h1, depth: new URL(url).pathname.split('/').filter(Boolean).length });
  }
  return [...seen.values()]
    .sort((a, b) => Number(b.incomplete) - Number(a.incomplete) || a.depth - b.depth || a.url.length - b.url.length)
    .slice(0, max)
    .map((p) => p.url);
}
