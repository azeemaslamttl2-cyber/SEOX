import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml, safeUrl } from './studioSanitizeHtml.js';

test('keeps allowed formatting', () => {
  assert.equal(sanitizeHtml('<h2>Hi</h2><p>a <strong>b</strong></p>'), '<h2>Hi</h2><p>a <strong>b</strong></p>');
});
test('drops script with its content', () => {
  const out = sanitizeHtml('<p>x</p><script>alert(1)</script><p>y</p>');
  assert.equal(out, '<p>x</p><p>y</p>');
});
test('removes event handlers and unknown attributes', () => {
  const out = sanitizeHtml('<img src="https://a.com/i.png" onerror="alert(1)" alt="a"><p onclick="x()" style="color:red" class="c">t</p>');
  assert.ok(!/onerror|onclick|style|class/i.test(out));
  assert.ok(out.includes('src="https://a.com/i.png"'));
});
test('blocks javascript:, data:, vbscript: and obfuscated URLs', () => {
  for (const u of ['javascript:alert(1)', ' JaVa\tScript:alert(1)', 'java&#115;cript:alert(1)', 'jav&#x61;script&colon;alert(1)', 'data:text/html;base64,AAAA', 'vbscript:x', '//evil.com/x']) {
    const out = sanitizeHtml(`<a href="${u}">x</a>`);
    assert.ok(!/href=/.test(out), `${u} -> ${out}`);
  }
  assert.equal(safeUrl('javascript:alert(1)'), null);
});
test('img with non-http src loses src', () => {
  assert.ok(!/src=/.test(sanitizeHtml('<img src="data:image/png;base64,AAA">')));
  assert.ok(!/src=/.test(sanitizeHtml('<img src="/rel.png">')));
});
test('links get rel and target; query ampersands stay escaped once', () => {
  const out = sanitizeHtml('<a href="https://a.com/x?a=1&amp;b=2" title="t">go</a>');
  assert.ok(out.includes('rel="noopener noreferrer nofollow"') && out.includes('target="_blank"'));
  assert.ok(out.includes('href="https://a.com/x?a=1&amp;b=2"'));
});
test('mailto and relative links are allowed', () => {
  assert.ok(sanitizeHtml('<a href="mailto:a@b.com">m</a>').includes('mailto:a@b.com'));
  assert.ok(sanitizeHtml('<a href="/blog/x">m</a>').includes('href="/blog/x"'));
  assert.ok(sanitizeHtml('<a href="#top">m</a>').includes('href="#top"'));
});
test('drops iframe, style, svg, form and comments; unknown tags unwrap', () => {
  const out = sanitizeHtml('<iframe src="x">a</iframe><style>p{}</style><svg onload=1><script>1</script></svg><!-- c --><marquee>keep</marquee><form><input></form>');
  assert.equal(out, 'keep');
});
test('attribute payloads stay inert', () => {
  const out = sanitizeHtml('<a href="https://a.com" title="x" onmouseover="alert(1)">a</a><p title=">"><img src=x onerror=alert(1)>');
  assert.ok(!/onmouseover|onerror/.test(out));
});
test('stray < is escaped and tags are balanced', () => {
  assert.equal(sanitizeHtml('a < b <p>open'), 'a &lt; b <p>open</p>');
  assert.equal(sanitizeHtml('</div>x'), 'x');
});
test('nullish input', () => { assert.equal(sanitizeHtml(null), ''); });
