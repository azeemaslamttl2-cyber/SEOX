// Fetches one page for the Entity Schema module and reads what it states. Nothing is guessed: a value the page does not
// declare stays empty. Scripts are never run (jsdom parses the markup only).
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { JSDOM, VirtualConsole } from 'jsdom';
import { parsePublicHttpUrl } from './url-security.js';
import { isAllowedByRobots, parseRobots, SEOX_UA } from './sync-crawl-fetch.js';

export const MAX_PAGE_BYTES = 3_000_000;
export const MAX_TEXT_CHARS = 60_000;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

const fail = (message, status = 422) => Object.assign(new Error(message), { status });

function isPrivateAddress(address) {
  let value = String(address || '').toLowerCase();
  if (value.startsWith('::ffff:')) value = value.slice(7);
  if (isIP(value) === 4) {
    const [a, b] = value.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19));
  }
  return value === '::' || value === '::1' || /^(f[cd]|fe[89ab]|ff|64:ff9b|2002:)/.test(value);
}

/** The URL, if it is a public web address whose host does not resolve into a private network. */
export async function assertPublicAddress(value, lookup = (host) => dnsLookup(host, { all: true })) {
  const url = parsePublicHttpUrl(value);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = isIP(host) ? [{ address: host }] : await lookup(host);
  } catch {
    throw fail(`Could not find the website ${host}. Check the address.`);
  }
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw fail('That address points into a private network, so it cannot be fetched.', 400);
  }
  return url;
}

async function readCapped(response, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) throw fail('The page is too large to analyse.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const charset = /charset=["']?([\w-]+)/i.exec(response.headers.get('content-type') || '')?.[1] || 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

/** { finalUrl, html }. Every redirect hop is checked again. deps (tests): fetchImpl, lookup, maxBytes. */
export async function fetchEntityPage(value, deps = {}) {
  const { fetchImpl = fetch, lookup, maxBytes = MAX_PAGE_BYTES } = deps;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const headers = { 'User-Agent': SEOX_UA, Accept: 'text/html,application/xhtml+xml' };
  const get = async (start) => {
    let url = await assertPublicAddress(start, lookup);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      let response;
      try {
        response = await fetchImpl(url.toString(), { headers, signal, redirect: 'manual' });
      } catch {
        throw fail(`Could not reach ${url.hostname}. The website may be down or blocking requests.`, 502);
      }
      const location = response.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) return { response, url };
      url = await assertPublicAddress(new URL(location, url).toString(), lookup);
    }
    throw fail('The page redirects too many times.');
  };

  const first = await assertPublicAddress(value, lookup);
  const robots = await get(new URL('/robots.txt', first).toString()).catch((error) => {
    if (error.status === 400) throw error;
    return null;
  });
  if (robots?.response.ok) {
    const rules = parseRobots((await readCapped(robots.response, 500_000).catch(() => '')) || '', SEOX_UA);
    if (!isAllowedByRobots(`${first.pathname}${first.search}`, rules)) {
      throw fail("This website's robots.txt does not allow the page to be fetched. Paste its text in the Text tab instead.", 403);
    }
  }

  const { response, url } = await get(first.toString());
  if (!response.ok) throw fail(`The website answered HTTP ${response.status} for this page.`, 502);
  const type = (response.headers.get('content-type') || '').toLowerCase();
  if (type && !/html|xml|text\/plain/.test(type)) throw fail(`That address is not a web page (${type.split(';')[0]}).`);
  return { finalUrl: url.toString(), html: await readCapped(response, maxBytes) };
}

const squash = (value, max = 2000) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function absolute(value, base) {
  const raw = squash(value);
  if (!raw) return '';
  try {
    const url = new URL(raw, base);
    return /^https?:$/.test(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

function jsonLdNodes(blocks) {
  const nodes = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 8 || nodes.length > 500) return;
    if (!Array.isArray(node) && node['@type']) nodes.push(node);
    for (const child of Object.values(node)) walk(child, depth + 1);
  };
  walk(blocks, 0);
  return nodes;
}

export const typesOf = (node) => [].concat(node?.['@type'] || []).filter((type) => typeof type === 'string');
const first = (value) => (Array.isArray(value) ? value[0] : value);
const date = (value) => /^\d{4}-\d{2}-\d{2}/.exec(squash(value))?.[0] || '';

export function parseEntityPage(html, pageUrl) {
  const { document } = new JSDOM(html, { virtualConsole: new VirtualConsole() }).window;
  const meta = (name) => squash(document.querySelector(`meta[name="${name}" i], meta[property="${name}" i]`)?.getAttribute('content'));

  const jsonLd = [];
  for (const script of document.querySelectorAll('script[type="application/ld+json" i]')) {
    try {
      jsonLd.push(JSON.parse(script.textContent));
    } catch {
      // a malformed block only loses itself
    }
  }
  const nodes = jsonLdNodes(jsonLd);
  const byId = new Map(nodes.filter((node) => node['@id']).map((node) => [node['@id'], node]));
  const ref = (value) => {
    const node = first(value);
    return node && typeof node === 'object' && node['@id'] && !node['@type'] ? byId.get(node['@id']) || node : node;
  };
  const ofType = (pattern) => nodes.filter((node) => typesOf(node).some((type) => pattern.test(type)));
  const article = ofType(/Article|BlogPosting|NewsArticle/)[0] || ofType(/WebPage/)[0] || {};
  const organization = ref(article.publisher) || ofType(/Organization|LocalBusiness|Corporation|Store/)[0] || {};
  const author = ref(article.author);
  const authorName = squash(typeof author === 'string' ? author : author?.name, 200) || meta('author');
  const logo = ref(organization.logo);

  const base = absolute(document.querySelector('base[href]')?.getAttribute('href'), pageUrl) || pageUrl;
  const canonicalUrl = absolute(document.querySelector('link[rel="canonical" i]')?.getAttribute('href'), base);
  const title = squash(document.querySelector('title')?.textContent, 500);
  const description = meta('description') || meta('og:description');

  // every link and image on the page, header and footer included (logos and social links usually live there)
  const pageLinks = [...new Map([...document.querySelectorAll('a[href]')].map((el) => {
    const url = absolute(el.getAttribute('href'), base);
    return [url, { url, label: squash(el.textContent || el.getAttribute('aria-label'), 80) }];
  }).filter(([url]) => url)).values()].slice(0, 200);
  const pageImages = [...new Map([...document.querySelectorAll('img')].map((el) => {
    const src = absolute(el.getAttribute('data-src') || el.getAttribute('src'), base);
    return [src, { src, alt: squash(el.getAttribute('alt'), 120) }];
  }).filter(([src]) => src)).values()].slice(0, 80);

  // main content: the article/main element when there is one, without menus, headers, footers, forms and scripts
  const root = document.querySelector('main') || document.querySelector('article') || document.body;
  const content = root ? root.cloneNode(true) : document.createElement('div');
  content.querySelectorAll('script,style,noscript,svg,nav,header,footer,aside,form,iframe,template,[aria-hidden="true"],[hidden]').forEach((el) => el.remove());

  const headings = [...content.querySelectorAll('h1,h2,h3,h4,h5,h6')].slice(0, 120)
    .map((el) => ({ tag: el.tagName.toLowerCase(), text: squash(el.textContent, 300) })).filter((h) => h.text);
  const images = [...content.querySelectorAll('img[src]')].slice(0, 60)
    .map((el) => ({ src: absolute(el.getAttribute('src'), base), alt: squash(el.getAttribute('alt'), 300) })).filter((image) => image.src);
  const host = new URL(pageUrl).hostname.replace(/^www\./, '');
  const links = { internal: 0, external: 0 };
  for (const el of content.querySelectorAll('a[href]')) {
    const href = absolute(el.getAttribute('href'), base);
    if (href) links[new URL(href).hostname.replace(/^www\./, '') === host ? 'internal' : 'external'] += 1;
  }

  // one line per block, so sentences from neighbouring elements do not run together
  content.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,tr,div,section,br,blockquote').forEach((el) => el.after(document.createTextNode('\n')));
  const text = String(content.textContent || '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\n ]*/g, '\n').trim().slice(0, MAX_TEXT_CHARS);

  const form = {
    entityArticle: text,
    articleUrl: canonicalUrl || pageUrl,
    articleDescription: description,
    articleImage: absolute(meta('og:image') || meta('twitter:image'), base),
    entityLogoUrl: absolute(typeof logo === 'string' ? logo : logo?.url || logo?.contentUrl, base),
    entityAuthorUrl: absolute(author?.url, base),
    entityDatePublished: date(article.datePublished || meta('article:published_time')),
    entityDateModified: date(article.dateModified || meta('article:modified_time')),
    entityAuthorName: authorName,
    entityAuthorJobTitle: squash(author?.jobTitle, 200),
    entitySocialLinks: [].concat(organization.sameAs || []).map((link) => absolute(link, base)).filter(Boolean).slice(0, 20).join(', '),
  };

  return {
    title,
    metaDescription: description,
    canonicalUrl,
    language: squash(document.documentElement.getAttribute('lang'), 20).toLowerCase(),
    headings,
    images,
    links,
    pageLinks,
    pageImages,
    text,
    jsonLd,
    schemaNodes: nodes,
    schemaTypes: [...new Set(nodes.flatMap(typesOf))].slice(0, 40),
    form,
  };
}
