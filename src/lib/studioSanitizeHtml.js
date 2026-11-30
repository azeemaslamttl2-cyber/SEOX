// Client-side allow-list HTML sanitiser (defence in depth on top of the server's sanitiser).
// String tokenizer, no DOM: works in the browser and in node tests. Anything not explicitly allowed is dropped.

const ALLOWED = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'a', 'strong', 'em', 'b', 'i', 'u', 'br', 'hr', 'blockquote', 'code', 'pre', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'div', 'section', 'figure', 'figcaption', 'sup', 'sub', 'dl', 'dt', 'dd', 'img']);
const VOID = new Set(['br', 'hr', 'img']);
// Element AND its content are removed.
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'textarea', 'svg', 'math', 'title', 'head', 'select', 'button', 'form', 'frameset', 'applet']);
const ATTRS = { a: ['href', 'title'], img: ['src', 'alt', 'title', 'width', 'height'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] };

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff) || 32))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff) || 32))
    .replace(/&(colon|tab|newline|nbsp);?/gi, (_, n) => ({ colon: ':', tab: ' ', newline: ' ', nbsp: ' ' }[n.toLowerCase()]))
    .replace(/&amp;/gi, '&');
}

/** Returns a safe URL string or null. Allows http(s), mailto (links only), and relative / fragment URLs. */
export function safeUrl(raw, { allowMailto = false } = {}) {
  if (raw == null) return null;
  // eslint-disable-next-line no-control-regex
  const v = decodeEntities(raw).replace(new RegExp("[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+", "g"), "");
  if (!v) return null;
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(v);
  if (m) {
    const scheme = m[1].toLowerCase();
    if (scheme === 'http' || scheme === 'https') return v;
    if (scheme === 'mailto' && allowMailto) return v;
    return null;
  }
  if (v.startsWith('//') || v.startsWith('\\\\')) return null;
  return v;
}

function parseAttrs(src) {
  const out = {};
  const re = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1].toLowerCase();
    if (!(name in out)) out[name] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

function buildOpen(tag, attrs) {
  const allowed = ATTRS[tag] || [];
  let out = `<${tag}`;
  for (const name of allowed) {
    if (attrs[name] == null) continue;
    let value = attrs[name];
    if (name === 'href') { value = safeUrl(value, { allowMailto: true }); if (!value) continue; }
    else if (name === 'src') { value = safeUrl(value); if (!value || !/^https?:/i.test(value)) continue; }
    else if (['colspan', 'rowspan', 'width', 'height'].includes(name)) { if (!/^\d{1,4}$/.test(String(value).trim())) continue; value = String(value).trim(); }
    out += ` ${name}="${esc(name === 'href' || name === 'src' ? value : decodeEntities(value))}"`;
  }
  if (tag === 'a') out += ' rel="noopener noreferrer nofollow" target="_blank"';
  if (tag === 'img') out += ' loading="lazy" referrerpolicy="no-referrer"';
  return `${out}>`;
}

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/y;

export function sanitizeHtml(input) {
  const html = String(input ?? '');
  let out = '';
  const stack = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { out += html.slice(i); break; }
    out += html.slice(i, lt);
    if (html.startsWith('<!--', lt)) { const end = html.indexOf('-->', lt + 4); i = end === -1 ? html.length : end + 3; continue; }
    TAG_RE.lastIndex = lt;
    const m = TAG_RE.exec(html);
    if (!m) {
      if (/^<[!?]/.test(html.slice(lt, lt + 2))) { const end = html.indexOf('>', lt); i = end === -1 ? html.length : end + 1; } else { out += '&lt;'; i = lt + 1; }
      continue;
    }
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    i = lt + m[0].length;
    if (DROP_WITH_CONTENT.has(tag) && !closing) {
      if (m[0].endsWith('/>')) continue;
      const hit = new RegExp(`</${tag}\\s*>`, 'i').exec(html.slice(i));
      i = hit ? i + hit.index + hit[0].length : html.length;
      continue;
    }
    if (!ALLOWED.has(tag)) continue;
    if (closing) {
      const at = stack.lastIndexOf(tag);
      if (at === -1) continue;
      while (stack.length > at) out += `</${stack.pop()}>`;
      continue;
    }
    out += buildOpen(tag, parseAttrs(m[3]));
    if (!VOID.has(tag)) stack.push(tag);
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}
