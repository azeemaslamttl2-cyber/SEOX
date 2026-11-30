// Security observations derived from the HAR file GTmetrix records for every test. Pure: no network, no DB.
//
// What this is: checks of the response headers, request URLs and cookies the test browser actually saw while loading the
// page (security headers on the main document, insecure sub-requests, cookie flags, version disclosure). What it is NOT: a
// vulnerability, certificate, malware or software-version scan. GTmetrix's own Lighthouse run is performance-only and
// returns no security audits, so nothing here is claimed to come from GTmetrix's audits.
//
// Caveat worth stating in the UI: a CDN or proxy in front of the site may add, remove or rewrite headers, so these describe
// what the browser received in this test.

const MAX_LIST = 10;

const lower = (v) => String(v ?? '').toLowerCase();
const clip = (v, n = 300) => String(v ?? '').slice(0, n);

function headerMap(headers) {
  const map = new Map();
  for (const h of Array.isArray(headers) ? headers : []) {
    const name = lower(h?.name).trim();
    if (!name) continue;
    map.set(name, [...(map.get(name) || []), String(h?.value ?? '')]);
  }
  return map;
}
const first = (map, name) => (map.get(name) || [])[0];

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** The main document entry: the first successful HTML document (the very first entry may be a redirect). */
function mainEntry(entries) {
  const ok = (e) => { const s = Number(e?.response?.status); return s >= 200 && s < 300; };
  return entries.find((e) => ok(e) && (lower(e?._resourceType) === 'document' || lower(e?.response?.content?.mimeType).includes('html')))
    || entries.find(ok) || entries[0];
}

const chk = (id, label, status, detail, fix, evidence) => ({
  id, label, status, // pass | warn | fail | info
  severity: status === 'fail' ? 'high' : status === 'warn' ? 'medium' : status === 'info' ? 'info' : 'pass',
  detail: clip(detail, 400), ...(fix ? { fix: clip(fix, 400) } : {}), ...(evidence ? { evidence } : {}),
});

function parseSetCookie(value) {
  const parts = String(value).split(';').map((p) => p.trim());
  const [pair, ...flags] = parts;
  const name = pair.split('=')[0] || '';
  const f = flags.map((x) => x.toLowerCase());
  return { name: clip(name, 80), secure: f.includes('secure'), httpOnly: f.includes('httponly'), sameSite: (f.find((x) => x.startsWith('samesite=')) || '').split('=')[1] || null };
}

export function normalizeSecurity(har) {
  const entries = Array.isArray(har?.log?.entries) ? har.log.entries : [];
  if (!entries.length) return null;

  const main = mainEntry(entries);
  const finalUrl = clip(main?.request?.url, 2000);
  const isHttps = /^https:/i.test(finalUrl);
  const h = headerMap(main?.response?.headers);
  const checks = [];

  // 1. HTTPS
  const firstUrl = String(entries[0]?.request?.url || '');
  const upgraded = /^http:/i.test(firstUrl) && isHttps;
  checks.push(isHttps
    ? chk('https', 'Page served over HTTPS', 'pass', upgraded ? 'The page was requested over HTTP and redirected to HTTPS.' : 'The main document was loaded over HTTPS.')
    : chk('https', 'Page served over HTTPS', 'fail', 'The main document was loaded over plain HTTP, so traffic can be read or altered in transit.', 'Install a TLS certificate and redirect all HTTP traffic to HTTPS.', { url: finalUrl }));

  // 2. insecure sub-requests (mixed content)
  const insecure = isHttps ? entries.filter((e) => /^http:/i.test(String(e?.request?.url || ''))) : [];
  checks.push(!isHttps
    ? chk('mixed-content', 'No insecure requests on the page', 'info', 'Not applicable: the page itself is not served over HTTPS.')
    : insecure.length
      ? chk('mixed-content', 'No insecure requests on the page', 'fail', `${insecure.length} resource${insecure.length > 1 ? 's were' : ' was'} requested over plain HTTP from an HTTPS page (mixed content).`, 'Load every resource over HTTPS (update the URLs, or use protocol-relative/HTTPS links).', { urls: insecure.slice(0, MAX_LIST).map((e) => clip(e.request.url, 300)), total: insecure.length })
      : chk('mixed-content', 'No insecure requests on the page', 'pass', `All ${entries.length} requests used HTTPS.`));

  // 3. HSTS
  const hsts = first(h, 'strict-transport-security');
  if (!isHttps) checks.push(chk('hsts', 'HTTP Strict Transport Security (HSTS)', 'info', 'Not applicable: the page is not served over HTTPS.'));
  else if (!hsts) checks.push(chk('hsts', 'HTTP Strict Transport Security (HSTS)', 'warn', 'No Strict-Transport-Security header: browsers are not told to always use HTTPS for this site.', 'Send Strict-Transport-Security with max-age of at least 31536000 (one year) once HTTPS works everywhere.'));
  else {
    const age = Number((/max-age=(\d+)/i.exec(hsts) || [])[1]);
    checks.push(Number.isFinite(age) && age >= 15552000
      ? chk('hsts', 'HTTP Strict Transport Security (HSTS)', 'pass', `Present (max-age ${age} s${/includesubdomains/i.test(hsts) ? ', includeSubDomains' : ''}).`, undefined, { header: clip(hsts) })
      : chk('hsts', 'HTTP Strict Transport Security (HSTS)', 'warn', `Present but max-age is ${Number.isFinite(age) ? `short (${age} s)` : 'missing'}; a value of at least 6 months is recommended.`, 'Raise max-age to 31536000 (one year).', { header: clip(hsts) }));
  }

  // 4. CSP
  const csp = first(h, 'content-security-policy');
  if (!csp) checks.push(chk('csp', 'Content Security Policy (CSP)', 'warn', 'No Content-Security-Policy header: nothing restricts which scripts and resources the page may load, which limits protection against cross-site scripting.', 'Add a Content-Security-Policy, starting in report-only mode to avoid breaking the site.'));
  else if (/unsafe-inline|unsafe-eval/i.test(csp)) checks.push(chk('csp', 'Content Security Policy (CSP)', 'warn', 'A policy is set but allows \'unsafe-inline\' or \'unsafe-eval\', which weakens its protection against injected scripts.', 'Remove unsafe-inline/unsafe-eval, using nonces or hashes for required inline scripts.', { header: clip(csp, 400) }));
  else checks.push(chk('csp', 'Content Security Policy (CSP)', 'pass', 'A Content-Security-Policy is set without unsafe-inline / unsafe-eval.', undefined, { header: clip(csp, 400) }));

  // 5. nosniff
  const xcto = first(h, 'x-content-type-options');
  checks.push(xcto && /nosniff/i.test(xcto)
    ? chk('nosniff', 'MIME sniffing protection (X-Content-Type-Options)', 'pass', 'X-Content-Type-Options: nosniff is set.')
    : chk('nosniff', 'MIME sniffing protection (X-Content-Type-Options)', 'warn', xcto ? `Set to "${clip(xcto, 40)}" instead of nosniff.` : 'Header is missing: browsers may guess content types, which can turn uploaded files into executable content.', 'Send X-Content-Type-Options: nosniff.', xcto ? { header: clip(xcto) } : undefined));

  // 6. clickjacking
  const xfo = first(h, 'x-frame-options');
  const frameAncestors = csp && /frame-ancestors/i.test(csp);
  checks.push(xfo || frameAncestors
    ? chk('clickjacking', 'Clickjacking protection', 'pass', xfo ? `X-Frame-Options: ${clip(xfo, 40)}.` : 'CSP frame-ancestors is set.')
    : chk('clickjacking', 'Clickjacking protection', 'warn', 'Neither X-Frame-Options nor a CSP frame-ancestors directive is set, so other sites can embed this page in a frame.', 'Send X-Frame-Options: SAMEORIGIN or a CSP frame-ancestors directive.'));

  // 7. referrer policy
  const rp = first(h, 'referrer-policy');
  checks.push(!rp
    ? chk('referrer-policy', 'Referrer-Policy', 'warn', 'No Referrer-Policy header: full page URLs may be sent to other sites when users follow links.', 'Send Referrer-Policy: strict-origin-when-cross-origin (or stricter).')
    : /unsafe-url|^\s*no-referrer-when-downgrade\s*$/i.test(rp)
      ? chk('referrer-policy', 'Referrer-Policy', 'warn', `"${clip(rp, 60)}" can leak full URLs to other sites.`, 'Use strict-origin-when-cross-origin or stricter.', { header: clip(rp) })
      : chk('referrer-policy', 'Referrer-Policy', 'pass', `Set to ${clip(rp, 60)}.`));

  // 8. optional hardening headers (informational, never counted as a problem)
  const optional = [['permissions-policy', 'Permissions-Policy'], ['cross-origin-opener-policy', 'Cross-Origin-Opener-Policy'], ['cross-origin-resource-policy', 'Cross-Origin-Resource-Policy']];
  const missingOptional = optional.filter(([k]) => !first(h, k)).map(([, n]) => n);
  checks.push(chk('optional-headers', 'Additional hardening headers', 'info',
    missingOptional.length ? `Not set: ${missingOptional.join(', ')}. These are optional extra hardening headers.` : 'Permissions-Policy, Cross-Origin-Opener-Policy and Cross-Origin-Resource-Policy are all set.'));

  // 9. version disclosure
  const server = first(h, 'server');
  const powered = first(h, 'x-powered-by');
  const discloses = (server && /\d+\.\d+/.test(server)) || Boolean(powered);
  checks.push(discloses
    ? chk('disclosure', 'Server software disclosure', 'warn', `The response reveals software details${server && /\d+\.\d+/.test(server) ? ` (Server: ${clip(server, 60)})` : ''}${powered ? ` (X-Powered-By: ${clip(powered, 60)})` : ''}, which helps attackers target known vulnerabilities.`, 'Hide version numbers (e.g. ServerTokens Prod, server_tokens off) and remove X-Powered-By.', { server: server ? clip(server, 80) : null, poweredBy: powered ? clip(powered, 80) : null })
    : chk('disclosure', 'Server software disclosure', 'pass', server ? `Server header shows no version (${clip(server, 40)}).` : 'No Server or X-Powered-By version details are exposed.'));

  // 10. cookies (all responses)
  const cookies = [];
  for (const e of entries) for (const v of headerMap(e?.response?.headers).get('set-cookie') || []) cookies.push(parseSetCookie(v));
  const insecureCookies = isHttps ? cookies.filter((c) => !c.secure) : [];
  checks.push(!cookies.length
    ? chk('cookies', 'Cookies marked Secure', 'info', 'No cookies were set during this page load.')
    : insecureCookies.length
      ? chk('cookies', 'Cookies marked Secure', 'warn', `${insecureCookies.length} of ${cookies.length} cookie${cookies.length > 1 ? 's' : ''} set without the Secure flag, so the browser may send ${insecureCookies.length > 1 ? 'them' : 'it'} over unencrypted connections.`, 'Add the Secure flag (and HttpOnly / SameSite where appropriate) to cookies.', { cookies: insecureCookies.slice(0, MAX_LIST).map((c) => c.name), total: cookies.length })
      : chk('cookies', 'Cookies marked Secure', 'pass', `All ${cookies.length} cookie${cookies.length > 1 ? 's' : ''} set during the load use the Secure flag.`));

  // 11. transport + third parties (context only)
  const protocols = [...new Set(entries.map((e) => String(e?.response?.httpVersion || '').trim()).filter(Boolean))];
  const mainHost = hostOf(finalUrl);
  const root = (host) => host.split('.').slice(-2).join('.');
  const thirdParty = [...new Set(entries.map((e) => hostOf(e?.request?.url)).filter((x) => x && root(x) !== root(mainHost)))];
  checks.push(chk('third-parties', 'Third-party hosts', 'info', thirdParty.length ? `${thirdParty.length} other host${thirdParty.length > 1 ? 's were' : ' was'} contacted. Each third-party script is code you do not control.` : 'No third-party hosts were contacted.', undefined, thirdParty.length ? { hosts: thirdParty.slice(0, 15) } : undefined));

  const counts = { pass: 0, warn: 0, fail: 0, info: 0 };
  for (const c of checks) counts[c.status] += 1;

  const inspected = ['strict-transport-security', 'content-security-policy', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy', 'cross-origin-resource-policy', 'server', 'x-powered-by'];
  return {
    source: 'har',
    pageUrl: finalUrl,
    requests: entries.length,
    counts,
    checks,
    headers: inspected.map((name) => ({ name, value: first(h, name) === undefined ? null : clip(first(h, name), 300) })),
    cookies: cookies.slice(0, 30),
    protocols,
    thirdPartyHosts: thirdParty.slice(0, 30),
    note: 'Observed from the response headers, request URLs and cookies the test browser recorded in one page load. This is not a vulnerability, certificate or malware scan, and a CDN or proxy may change the headers.',
  };
}

/** Failing and warning checks as recommendation rows (same shape as the Lighthouse ones), so they appear in the recommendations list. */
export function securityRecommendations(security) {
  if (!security?.checks) return [];
  return security.checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => ({
    auditId: `security-${c.id}`.slice(0, 120),
    title: c.label,
    description: [c.detail, c.fix ? `How to fix: ${c.fix}` : ''].filter(Boolean).join(' '),
    category: 'security',
    severity: c.severity, // high | medium
    score: null,
    displayValue: c.status === 'fail' ? 'Failed' : 'Needs attention',
    resourceUrl: c.evidence?.urls?.[0] || security.pageUrl || null,
    savingsMs: null,
    savingsBytes: null,
    evidence: { displayValue: c.status === 'fail' ? 'Failed' : 'Needs attention', items: (c.evidence?.urls || c.evidence?.cookies?.map((name) => ({ label: name })) || []).slice(0, 8).map((x) => (typeof x === 'string' ? { url: x } : x)) },
  }));
}
