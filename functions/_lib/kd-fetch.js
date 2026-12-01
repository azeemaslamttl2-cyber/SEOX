// Fetches one competitor page for keyword difficulty. The URL comes from a user, so: public addresses only (checked
// after DNS resolution and again on every redirect), web pages only, a size limit, and one deadline that also covers
// reading the body.
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { parsePublicHttpUrl, resolvePublicRedirect } from './url-security.js';

export const MAX_PAGE_BYTES = 2_000_000;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function isPrivateAddress(address) {
  const text = String(address).toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  const ip = mapped ? mapped[1] : text;
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  return ip === '::' || ip === '::1' || ip.startsWith('::ffff:') || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || ip.startsWith('ff');
}

const refused = (message) => Object.assign(new Error(message), { status: 400 });

async function assertPublicHost(url, lookup) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw refused('That address is private and is not allowed.');
}

async function readLimited(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < MAX_PAGE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const part = value.subarray(0, MAX_PAGE_BYTES - size);
      chunks.push(part);
      size += part.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchKdPage(value, { fetchImpl = fetch, lookup = dnsLookup, timeoutMs = TIMEOUT_MS } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  // AbortSignal.timeout alone does not keep the process waiting; this does, and is cleared below.
  const keepAlive = setTimeout(() => {}, timeoutMs + 50);
  try {
    let url = parsePublicHttpUrl(value, 'Competitor URL').toString();
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await assertPublicHost(url, lookup);
      const response = await fetchImpl(url, {
        redirect: 'manual', signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'en-US,en;q=0.8' },
      });
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (location) {
        response.body?.cancel().catch(() => {});
        url = String(resolvePublicRedirect(location, url));
        continue;
      }
      if (!response.ok) throw refused(`Failed to fetch page content (HTTP ${response.status})`);
      if (!/text\/html|application\/xhtml|text\/plain/i.test(response.headers.get('content-type') || 'text/html')) {
        response.body?.cancel().catch(() => {});
        throw refused('The address is not a web page.');
      }
      return await readLimited(response);
    }
    throw refused('Too many redirects.');
  } catch (error) {
    if (signal.aborted) throw refused('The page took too long to load.');
    if (error?.status) throw error;
    throw refused('Failed to fetch page content: the website could not be reached or blocks requests.');
  } finally {
    clearTimeout(keepAlive);
  }
}
