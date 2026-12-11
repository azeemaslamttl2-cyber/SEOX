// From HTML to the text that is compared: main content only, as paragraph-sized blocks, with the blocks that repeat
// across most of the site removed. Also the labels and advice shown for a similarity score.
import { createHash } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';

export const MAX_CHARS = 30_000;
export const THIN_WORDS = 200;
const MIN_SITE_PAGES = 5;
const BOILERPLATE_SHARE = 0.5;
const MIN_REMAINING_WORDS = 20;

const ALWAYS_REMOVE = 'script, style, noscript, template, svg, iframe, nav, footer, aside, form, [role="navigation"], [role="banner"], [role="contentinfo"], [role="complementary"], [role="dialog"], [hidden], [aria-hidden="true"]';
const NOISE_NAME = /(^|[-_ ])(cookie|consent|breadcrumbs?|sidebar|newsletter|popup|modal|share|related-posts|comments?)([-_ ]|$)/i;
const BLOCKS = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TD', 'TH', 'BLOCKQUOTE', 'DD', 'DT', 'PRE', 'FIGCAPTION', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'BODY']);

export const wordCount = (text) => (String(text || '').match(/\S+/g) || []).length;
export const sha = (value) => createHash('sha256').update(String(value)).digest('hex');
const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();

export function extractMain(html, url) {
  const dom = new JSDOM(String(html || ''), { url, virtualConsole: new VirtualConsole() });
  const { document, NodeFilter } = dom.window;
  try {
    const title = squash(document.querySelector('title')?.textContent).slice(0, 500);
    let canonical = '';
    try { canonical = new URL(document.querySelector('link[rel="canonical" i]')?.getAttribute('href'), url).href.slice(0, 2048); } catch { /* none */ }
    if (!document.querySelector('link[rel="canonical" i]')) canonical = '';
    const noindex = /noindex/i.test(document.querySelector('meta[name="robots" i]')?.getAttribute('content') || '');
    const body = document.body;
    if (!body) return { title, canonical, noindex, blocks: [] };

    body.querySelectorAll(ALWAYS_REMOVE).forEach((n) => n.remove());
    // A page-level <header> is the site masthead; one inside the article holds its heading.
    body.querySelectorAll('header').forEach((n) => { if (!n.closest('main, article') && !n.querySelector('h1')) n.remove(); });
    body.querySelectorAll('[class], [id]').forEach((n) => {
      if (n.matches('main, article') || n.querySelector('h1, main, article')) return;
      if (NOISE_NAME.test(`${n.getAttribute('class') || ''} ${n.id || ''}`)) n.remove();
    });

    const long = (el) => el && squash(el.textContent).length >= 200;
    const main = document.querySelector('main, [role="main"]');
    const articles = document.querySelectorAll('article');
    const root = long(main) ? main : articles.length === 1 && long(articles[0]) ? articles[0] : body;

    const blocks = [];
    let owner = null;
    let current = '';
    let size = 0;
    const flush = () => {
      const text = squash(current);
      if (text && size < MAX_CHARS) { blocks.push(text.slice(0, MAX_CHARS - size)); size += text.length; }
      current = '';
    };
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && size < MAX_CHARS; node = walker.nextNode()) {
      let el = node.parentElement;
      while (el && el !== root && !BLOCKS.has(el.tagName)) el = el.parentElement;
      if (el !== owner) { flush(); owner = el; }
      current += node.textContent;
    }
    flush();
    return { title, canonical, noindex, blocks };
  } finally {
    dom.window.close();
  }
}

/** Rendered text has no markup left, so sentences stand in for blocks. */
export const blocksFromText = (text) => String(text || '').slice(0, MAX_CHARS).split(/(?<=[.!?۔。])\s+/).map(squash).filter(Boolean);

const blockKey = (block) => block.toLowerCase();

/**
 * documents: [{ id, blocks }]. Returns each page's comparison text and the repeated sections of the site.
 * A page that would be left almost empty keeps its full text: that happens when whole pages are copies of each other.
 */
export function prepareDocuments(documents) {
  const seen = new Map();
  for (const doc of documents) {
    for (const [key, block] of new Map(doc.blocks.map((b) => [blockKey(b), b]))) {
      const entry = seen.get(key) || { text: block, pages: [] };
      entry.pages.push(doc.id);
      seen.set(key, entry);
    }
  }
  const limit = documents.length * BOILERPLATE_SHARE;
  const boilerplate = new Set(documents.length >= MIN_SITE_PAGES
    ? [...seen].filter(([, e]) => e.pages.length > limit && e.pages.length >= 4).map(([key]) => key)
    : []);

  const prepared = documents.map((doc) => {
    const total = wordCount(doc.blocks.join(' '));
    let text = doc.blocks.filter((b) => !boilerplate.has(blockKey(b))).join('\n');
    let kept = wordCount(text);
    if (kept < MIN_REMAINING_WORDS) { text = doc.blocks.join('\n'); kept = total; }
    return { id: doc.id, text, words: total, comparedWords: kept, boilerplatePercent: total ? Math.round(((total - kept) / total) * 100) : 0 };
  });

  const repeated = [...seen.entries()]
    .filter(([, e]) => e.pages.length >= 2 && wordCount(e.text) >= 12)
    .map(([key, e]) => ({ text: e.text.slice(0, 300), pages: e.pages.length, words: wordCount(e.text), pageIds: e.pages.slice(0, 5), boilerplate: boilerplate.has(key) }))
    .sort((a, b) => b.pages * b.words - a.pages * a.words);

  const intros = new Map();
  for (const doc of prepared) {
    const first = doc.text.split('\n').find((b) => wordCount(b) >= 12);
    if (!first) continue;
    const entry = intros.get(blockKey(first)) || { text: first.slice(0, 300), pageIds: [], pages: 0 };
    entry.pages += 1;
    if (entry.pageIds.length < 5) entry.pageIds.push(doc.id);
    intros.set(blockKey(first), entry);
  }

  return {
    documents: prepared,
    repeatedSections: repeated.slice(0, 20),
    repeatedIntros: [...intros.values()].filter((e) => e.pages >= 2).sort((a, b) => b.pages - a.pages).slice(0, 10),
  };
}

// Application thresholds for reading a score. They are not Google standards.
export const BANDS = [
  [0.9, 'Very high similarity'],
  [0.75, 'High similarity'],
  [0.5, 'Moderate similarity'],
  [0.25, 'Low similarity'],
  [0, 'Very low similarity'],
];
export const classify = (score) => BANDS.find(([min]) => score >= min)[1];

const sameUrl = (a, b) => Boolean(a) && Boolean(b) && a.replace(/\/$/, '') === b.replace(/\/$/, '');

export function recommend({ score, identical, source, matched }) {
  if (sameUrl(source.canonical, matched.url) || sameUrl(matched.canonical, source.url)) {
    return 'One page already names the other as canonical. Check that this is intended.';
  }
  if (source.noindex || matched.noindex) return 'One of the pages is set to noindex. Check that the right one stays indexable.';
  if (identical) return 'Same main text. Decide which URL is primary, then review a canonical tag or a redirect for the other.';
  if (score >= 0.9) return 'Almost the same text. Review whether the pages can be merged or need clearly different content.';
  if (score >= 0.75) return 'Much shared text. Check that each page serves a different search intent and add content of its own.';
  return 'Some shared text. Review the shared sections; no change may be needed.';
}
