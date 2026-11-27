import test from 'node:test';
import assert from 'node:assert/strict';
import { DUPLICATE_RULES, WOO_RULES, buildRobotsTxt, recommendedSitemap } from '../src/lib/robotsGenerator.js';

const all = (rules) => Object.fromEntries(rules.map((r) => [r.key, true]));
const lines = (text) => text.split('\n').filter((l) => l && !l.startsWith('#'));

test('every blocking option writes real paths, never words from its description', () => {
  const out = lines(buildRobotsTxt({ dup: all(DUPLICATE_RULES), woo: all(WOO_RULES) }));
  assert.equal(out[0], 'User-agent: *');
  assert.deepEqual(out.slice(1).map((l) => l.replace('Disallow: ', '')), [
    '/wp-json/', '/?rest_route=',
    '/search/', '/?s=',
    '/*?s=', '/*?p=', '/*&preview=',
    '/feed/', '/*/feed/', '/comments/feed',
    '/trackback/', '/*/trackback/', '/wp-comments',
    '/cart/', '/checkout/', '/my-account/', '/login/',
    '/*?orderby=', '/*?filter=', '/*?add-to-cart=',
  ]);
});

test('rules always sit under one User-agent: * group, with or without WordPress defaults', () => {
  for (const wp of ['none', 'basic', 'advanced']) {
    const out = buildRobotsTxt({ wp, dup: { search: true } });
    assert.equal(out.match(/^User-agent: \*$/gm).length, 1, wp);
    assert.ok(out.indexOf('User-agent: *') < out.indexOf('Disallow: /search/'), wp);
  }
  assert.doesNotMatch(buildRobotsTxt({}), /User-agent/);
});

test('crawlers are written with the names they actually answer to', () => {
  const out = buildRobotsTxt({
    bots: { 'Google Images': 'disallow', 'Google AdsBot': 'allow', Facebook: 'allow', Instagram: 'disallow', Twitter: 'off' },
  });
  assert.match(out, /User-agent: Googlebot-Image\nDisallow: \//);
  assert.match(out, /User-agent: AdsBot-Google\nAllow: \//);
  // Facebook and Instagram share one crawler: written once, and blocking wins.
  assert.equal(out.match(/facebookexternalhit/g).length, 1);
  assert.match(out, /User-agent: facebookexternalhit\nDisallow: \//);
  assert.doesNotMatch(out, /Twitterbot/);
});

test('sitemap lines and the recommended sitemap address', () => {
  assert.match(buildRobotsTxt({ sitemap: ' https://a.pk/s.xml ', newsSitemap: 'https://a.pk/n.xml' }), /\n\nSitemap: https:\/\/a\.pk\/s\.xml\nSitemap: https:\/\/a\.pk\/n\.xml$/);
  assert.equal(recommendedSitemap('https://zerocarbon.com.pk'), 'https://zerocarbon.com.pk/sitemap_index.xml');
  assert.equal(recommendedSitemap(''), '');
});
