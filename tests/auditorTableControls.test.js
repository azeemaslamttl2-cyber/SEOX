import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const buttonsOf = (src) => src.split(/<button\b/).slice(1).map((b) => b.slice(0, b.indexOf('</button>')));

test('no button without a click action is left on the auditor tables', () => {
  for (const file of ['pages/auditor/LinkExplorer.jsx', 'pages/auditor/InternalLinks.jsx', 'pages/auditor/AuditorIssueDetail.jsx', 'components/auditor/TableControls.jsx']) {
    for (const button of buttonsOf(read(file))) {
      // the "Why and how to fix" button opens its tooltip on hover and focus
      if (button.includes('Why and how to fix')) continue;
      assert.match(button, /onClick=\{/, `${file}: ${button.replace(/\s+/g, ' ').slice(0, 130)}`);
    }
  }
});

test('the three pages use the shared advanced filter, result tabs and no dead toolbar items', () => {
  for (const file of ['LinkExplorer', 'InternalLinks', 'AuditorIssueDetail']) {
    const src = read(`pages/auditor/${file}.jsx`);
    assert.match(src, /useAdvancedFilter\(/, file);
    assert.match(src, /<ResultTabs /, file);
    assert.match(src, /matchesRules\(/, file);
    assert.doesNotMatch(src, /Patches: Show all|Changes: Don|Highlight new/, file);
  }
});

test('the Semantic Audit link tab is called Internal Links', () => {
  const src = read('pages/techseo/SemanticAudit.jsx');
  assert.match(src, /id: "links", label: "Internal Links"/);
});
