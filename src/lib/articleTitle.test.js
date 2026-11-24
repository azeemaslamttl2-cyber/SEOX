import test from 'node:test';
import assert from 'node:assert/strict';
import { articlePlainText, canFinishArticle, deriveTitleFromContent, titleForFinish } from './articleTitle.js';

test('the title comes from the first heading, then the first line, in that order', () => {
  assert.equal(deriveTitleFromContent('<h1>Solar Panel Price in Pakistan (2026)</h1><p>Intro text.</p>'), 'Solar Panel Price in Pakistan (2026)');
  assert.equal(deriveTitleFromContent('<p>Intro.</p><h2>What you pay for</h2>'), 'What you pay for', 'no h1: first h2');
  assert.equal(deriveTitleFromContent('<p>Here is the short answer for 2026. A 585-watt panel costs a lot.</p>'), 'Here is the short answer for 2026');
  assert.equal(deriveTitleFromContent('Just pasted plain text. More text follows.'), 'Just pasted plain text');
  assert.equal(deriveTitleFromContent(''), '');
  assert.equal(deriveTitleFromContent(null), '');
});

test('markup, entities and trailing punctuation are cleaned; long titles are cut at a word', () => {
  assert.equal(deriveTitleFromContent('<h1> Best <em>Solar</em> &amp; Battery Deals. </h1>'), 'Best Solar & Battery Deals');
  const long = deriveTitleFromContent(`<h1>${'solar panel installation guide '.repeat(10)}</h1>`);
  assert.ok(long.length <= 120 && long.length > 70 && !long.endsWith(' '));
  assert.ok(long.split(' ').every((word) => ['solar', 'panel', 'installation', 'guide'].includes(word)), 'no word is cut in half');
});

test('an article is only "empty" when no visible text is left after stripping markup', () => {
  assert.equal(articlePlainText('<p><br></p><div> </div>'), '');
  assert.equal(articlePlainText('<p>Hello</p>'), 'Hello.');
});

test('finish uses: the typed title, else one derived from the pasted article, else the keyword (only with content)', () => {
  assert.equal(titleForFinish({ articleTitle: '  My title ', content: '<p>x</p>', mainKeyword: 'kw' }), 'My title');
  assert.equal(titleForFinish({ articleTitle: '', content: '<h1>From heading</h1><p>Body text here.</p>', mainKeyword: 'kw' }), 'From heading');
  assert.equal(titleForFinish({ articleTitle: '', content: '<p>   </p>', mainKeyword: 'solar panels' }), '', 'no article text: the keyword alone is not an article');
  assert.equal(titleForFinish({ articleTitle: '', content: '', mainKeyword: 'solar panels' }), '');
  assert.equal(titleForFinish({ articleTitle: 'Only a title', content: '', mainKeyword: '' }), 'Only a title', 'a typed title is honoured even with no body (previous behaviour)');
});

test('canFinishArticle: a pasted article with no title can be finished; an empty one cannot', () => {
  assert.equal(canFinishArticle({ articleTitle: '', content: '<p>Pasted article text. More.</p>', mainKeyword: '' }), true);
  assert.equal(canFinishArticle({ articleTitle: '', content: '', mainKeyword: 'kw' }), false);
  assert.equal(canFinishArticle({ articleTitle: 'T', content: '', mainKeyword: '' }), true);
  assert.equal(canFinishArticle(), false);
});
