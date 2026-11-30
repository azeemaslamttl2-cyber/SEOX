import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicAddress, fetchEntityPage, parseEntityPage } from './entity-page.js';

const HTML = `<!doctype html><html lang="en"><head>
<title>Solar Panel Installation | Rival Energy</title>
<meta name="description" content="Rival Energy installs solar panels in Lahore.">
<link rel="canonical" href="/services/solar">
<meta property="og:image" content="/img/hero.jpg">
<meta property="article:published_time" content="2026-03-05T10:00:00+05:00">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[
 {"@type":"Organization","name":"Rival Energy","logo":{"@type":"ImageObject","url":"/logo.png"},"sameAs":["https://facebook.com/rival","https://x.com/rival"]},
 {"@type":"Article","dateModified":"2026-04-01","author":{"@type":"Person","name":"Sara Khan","url":"/team/sara","jobTitle":"Engineer"}}]}</script>
<script type="application/ld+json">{ broken </script>
</head><body>
<nav><a href="/">Home menu words</a></nav>
<main><h1>Solar Panel Installation</h1><h2>Why solar</h2><h5>Fine print</h5>
<p>Rival Energy offers solar panel installation in Lahore.</p><ul><li>Hybrid inverter</li></ul>
<img src="a.jpg" alt="Rooftop panels"><a href="/contact">Contact</a><a href="https://other.test/x">Partner</a>
<script>alert('x')</script></main>
<footer>Footer words</footer></body></html>`;

test('reads what the page states and drops menus, footer and scripts', () => {
  const page = parseEntityPage(HTML, 'https://rival.test/services/solar?ref=1');
  assert.equal(page.title, 'Solar Panel Installation | Rival Energy');
  assert.equal(page.canonicalUrl, 'https://rival.test/services/solar');
  assert.match(page.text, /offers solar panel installation in Lahore\./);
  assert.match(page.text, /Hybrid inverter/);
  assert.doesNotMatch(page.text, /menu words|Footer words|alert/);
  assert.deepEqual(page.headings.map((h) => h.tag), ['h1', 'h2', 'h5']);
  assert.deepEqual(page.images, [{ src: 'https://rival.test/services/a.jpg', alt: 'Rooftop panels' }]);
  assert.deepEqual(page.links, { internal: 1, external: 1 });
  assert.equal(page.jsonLd.length, 1, 'the broken block is skipped');
});

test('fills only the form fields the page really states', () => {
  const { form } = parseEntityPage(HTML, 'https://rival.test/services/solar');
  assert.equal(form.articleUrl, 'https://rival.test/services/solar');
  assert.equal(form.articleDescription, 'Rival Energy installs solar panels in Lahore.');
  assert.equal(form.articleImage, 'https://rival.test/img/hero.jpg');
  assert.equal(form.entityLogoUrl, 'https://rival.test/logo.png');
  assert.equal(form.entityDatePublished, '2026-03-05');
  assert.equal(form.entityDateModified, '2026-04-01');
  assert.equal(form.entityAuthorName, 'Sara Khan');
  assert.equal(form.entityAuthorJobTitle, 'Engineer');
  assert.equal(form.entityAuthorUrl, 'https://rival.test/team/sara');
  assert.equal(form.entitySocialLinks, 'https://facebook.com/rival, https://x.com/rival');
  const bare = parseEntityPage('<html><body><p>Hello world</p></body></html>', 'https://a.test/').form;
  for (const key of ['articleDescription', 'articleImage', 'entityLogoUrl', 'entityAuthorName', 'entitySocialLinks', 'entityDatePublished']) {
    assert.equal(bare[key], '', key);
  }
});

test('private and internal addresses are refused, also after a redirect or through DNS', async () => {
  const resolve = (map) => async (host) => map[host] || [{ address: '93.184.216.34' }];
  await assert.rejects(assertPublicAddress('http://127.0.0.1/'), /not allowed|private|blocked/i);
  await assert.rejects(assertPublicAddress('ftp://a.test/'), /http/i);
  for (const address of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '192.168.1.2', '172.20.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1']) {
    await assert.rejects(assertPublicAddress('https://sneaky.test/', resolve({ 'sneaky.test': [{ address }] })), /private/i, address);
  }
  await assert.rejects(fetchEntityPage('https://a.test/', {
    lookup: resolve({ 'inside.test': [{ address: '10.1.1.1' }] }),
    fetchImpl: async (url) => (url.endsWith('/robots.txt')
      ? new Response('', { status: 404 })
      : new Response('', { status: 302, headers: { location: 'https://inside.test/secret' } })),
  }), /private/i);
});

test('fetches a page, and refuses robots-blocked, non-HTML, oversized and failing ones', async () => {
  const lookup = async () => [{ address: '93.184.216.34' }];
  const serve = (page, robots = '') => async (url) => (url.endsWith('/robots.txt') ? new Response(robots) : page());
  const html = () => new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const ok = await fetchEntityPage('https://rival.test/services/solar', { lookup, fetchImpl: serve(html) });
  assert.equal(ok.finalUrl, 'https://rival.test/services/solar');
  assert.match(ok.html, /Rival Energy/);
  await assert.rejects(fetchEntityPage('https://rival.test/services/solar', { lookup, fetchImpl: serve(html, 'User-agent: *\nDisallow: /services') }), /robots\.txt/);
  await assert.rejects(fetchEntityPage('https://rival.test/f.pdf', { lookup, fetchImpl: serve(() => new Response('x', { headers: { 'content-type': 'application/pdf' } })) }), /not a web page/i);
  await assert.rejects(fetchEntityPage('https://rival.test/big', { lookup, maxBytes: 100, fetchImpl: serve(html) }), /too large/i);
  await assert.rejects(fetchEntityPage('https://rival.test/no', { lookup, fetchImpl: serve(() => new Response('', { status: 403 })) }), /HTTP 403/);
});
