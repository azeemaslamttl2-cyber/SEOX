// What keyword difficulty reads from one competitor page. Parsed with jsdom, which runs no scripts by default.
import { JSDOM, VirtualConsole } from 'jsdom';
import { readability } from '../../src/lib/kdScore.js';

const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const MAX_HTML = 1_500_000;
const MAX_TEXT = 60_000;

export function parsePageForKd(html, url) {
  const dom = new JSDOM(String(html || '').slice(0, MAX_HTML), { virtualConsole: new VirtualConsole() });
  try {
    const doc = dom.window.document;
    const title = clean(doc.querySelector('title')?.textContent);
    const metaDescription = clean(doc.querySelector('meta[name="description" i]')?.getAttribute('content'));
    const h1 = clean(doc.querySelector('h1')?.textContent);
    doc.querySelectorAll('script, style, noscript, template, svg, nav, header, footer, aside').forEach((node) => node.remove());
    const root = doc.querySelector('main') || doc.querySelector('article') || doc.body || doc.documentElement;
    const all = (selector) => [...root.querySelectorAll(selector)];
    // One line per block so words and sentences do not run together.
    const blocks = all('h1, h2, h3, h4, h5, h6, p, li, td, th, blockquote').map((node) => clean(node.textContent)).filter(Boolean);
    const text = clean(blocks.length ? blocks.map((b) => (/[.!?]$/.test(b) ? b : `${b}.`)).join(' ') : root.textContent).slice(0, MAX_TEXT);
    return {
      url,
      title,
      h1: h1 || clean(root.querySelector('h1')?.textContent),
      metaDescription,
      firstParagraph: all('p').map((p) => clean(p.textContent)).find(Boolean) || '',
      subheadings: all('h2, h3').map((node) => clean(node.textContent)).filter(Boolean).slice(0, 80),
      words: (text.match(/[\p{L}\p{N}]+/gu) || []).length,
      lists: all('ul, ol').length,
      tables: all('table').length,
      images: all('img').length,
      text,
      readability: readability(text),
    };
  } finally {
    dom.window.close();
  }
}
