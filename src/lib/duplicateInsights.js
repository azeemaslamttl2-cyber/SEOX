// Everything the Duplicate Checker can say from a saved scan, without crawling again.
// Each page keeps at most 20 of its repeated sentences, so sentence and pair lists are drawn from those.

export const SENTENCE_CAP = 20;
export const THIN_WORDS = 300;

const num = (value) => Number(value) || 0;
const words = (text) => (String(text || "").match(/\S+/g) || []).length;
const total = (list, key) => list.reduce((sum, item) => sum + num(item[key]), 0);
const wordsOf = (page) => num(page.wordCount || page.words);

export const BANDS = [
  { label: "No repeated text", min: 0, max: 0 },
  { label: "1–10%", min: 1, max: 10 },
  { label: "11–25%", min: 11, max: 25 },
  { label: "26–50%", min: 26, max: 50 },
  { label: "Over 50%", min: 51, max: Infinity },
];

export function sectionOf(url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return parts.length > 1 ? `/${parts[0]}/` : parts.length ? "Top-level pages" : "Home page";
  } catch {
    return "Other";
  }
}

export function duplicateInsights(pages) {
  const list = (Array.isArray(pages) ? pages : []).filter((p) => p?.url);
  const sentences = new Map();
  const pairs = new Map();
  for (const page of list) {
    for (const match of page.matches || []) {
      const key = String(match.text || "").toLowerCase();
      if (!key) continue;
      const entry = sentences.get(key) || { text: match.text, words: words(match.text), urls: new Set() };
      entry.urls.add(page.url);
      for (const other of match.matchPages || []) entry.urls.add(other.url);
      sentences.set(key, entry);
    }
  }

  // A sentence on half the site is template text. It would make every page look paired with every other.
  const templateAt = Math.max(4, Math.ceil(list.length / 2));
  for (const page of list) {
    const mine = new Map();
    for (const match of page.matches || []) {
      const entry = sentences.get(String(match.text || "").toLowerCase());
      if (!entry || entry.urls.size >= templateAt) continue;
      for (const other of match.matchPages || []) {
        if (other.url === page.url) continue;
        const shared = mine.get(other.url) || { sentences: 0, words: 0, example: match.text };
        shared.sentences += 1;
        shared.words += words(match.text);
        mine.set(other.url, shared);
      }
    }
    for (const [url, shared] of mine) {
      const [a, b] = [page.url, url].sort();
      const key = `${a} ${b}`;
      // Both pages describe the same pair; keep the fuller description.
      if (!pairs.has(key) || pairs.get(key).words < shared.words) pairs.set(key, { a, b, ...shared });
    }
  }

  const repeated = [...sentences.values()]
    .map((s) => ({ text: s.text, words: s.words, pages: s.urls.size, urls: [...s.urls], template: s.urls.size >= templateAt }))
    .sort((x, y) => y.pages * y.words - x.pages * x.words);

  const group = (keyOf) => {
    const groups = new Map();
    for (const page of list) {
      const key = keyOf(page);
      if (!key) continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(page);
    }
    return [...groups];
  };

  return {
    totals: {
      words: list.reduce((sum, p) => sum + wordsOf(p), 0),
      unique: total(list, "uniqueWords"),
      duplicate: total(list, "duplicateWords"),
      common: total(list, "commonWords"),
      averageWords: list.length ? Math.round(list.reduce((sum, p) => sum + wordsOf(p), 0) / list.length) : 0,
      averageSizeKb: list.length ? Math.round(total(list, "sizeKb") / list.length) : 0,
      averageMatch: list.length ? Math.round(total(list, "matchPercent") / list.length) : 0,
      highOverlap: list.filter((p) => num(p.matchPercent) > 25).length,
      thin: list.filter((p) => wordsOf(p) < THIN_WORDS).length,
      sentences: repeated.length,
      templateSentences: repeated.filter((s) => s.template).length,
      pairs: pairs.size,
    },
    bands: BANDS.map((band) => ({ ...band, pages: list.filter((p) => num(p.matchPercent) >= band.min && num(p.matchPercent) <= band.max).length })),
    sentences: repeated,
    pairs: [...pairs.values()].sort((x, y) => y.words - x.words),
    sections: group((p) => sectionOf(p.url))
      .map(([name, items]) => ({
        name,
        pages: items.length,
        words: items.reduce((sum, p) => sum + wordsOf(p), 0),
        averageMatch: Math.round(total(items, "matchPercent") / items.length),
        highest: Math.max(...items.map((p) => num(p.matchPercent))),
      }))
      .sort((x, y) => y.averageMatch - x.averageMatch || y.pages - x.pages),
    duplicateTitles: group((p) => String(p.title || "").trim().toLowerCase())
      .filter(([, items]) => items.length > 1)
      .map(([, items]) => ({ title: items[0].title, urls: items.map((p) => p.url) }))
      .sort((x, y) => y.urls.length - x.urls.length),
  };
}

/** What to look at first, stated only from the numbers above. */
export function duplicateActions(insights) {
  const { totals, duplicateTitles, pairs } = insights;
  const actions = [];
  const some = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  if (totals.highOverlap) actions.push(`${some(totals.highOverlap, "page has", "pages have")} more than a quarter of the text repeated. Start there and give each page its own content.`);
  if (duplicateTitles.length) actions.push(`${some(duplicateTitles.length, "page title is", "page titles are")} used by more than one page. Write a different title for each.`);
  if (pairs[0]?.words >= 100) actions.push("Some page pairs share long passages. Check whether they target the same search and could be merged or given a canonical tag.");
  if (totals.templateSentences) actions.push(`${some(totals.templateSentences, "sentence appears", "sentences appear")} on at least half of the pages. This is normally template text (header, footer, calls to action) and needs no change unless it crowds out the main content.`);
  if (totals.thin) actions.push(`${some(totals.thin, "page has", "pages have")} fewer than ${THIN_WORDS} words. Check that each still answers what its visitor came for.`);
  if (!actions.length) actions.push("Nothing in this crawl needs attention for repeated text.");
  return actions;
}

export function duplicateCsvRows(pages, insights) {
  return [
    ["URL", "Title", "Section", "Words", "Unique words", "Duplicate words", "Common words", "Match words", "Match %", "Match pages", "Page size KB"],
    ...pages.map((p) => [p.url, p.title, sectionOf(p.url), wordsOf(p), num(p.uniqueWords), num(p.duplicateWords), num(p.commonWords), num(p.matchWords), num(p.matchPercent), num(p.matchPages), num(p.sizeKb)]),
    [],
    ["Repeated sentence", "Pages", "Words", "Template text", "Found on"],
    ...insights.sentences.map((s) => [s.text, s.pages, s.words, s.template ? "yes" : "no", s.urls.join(" ")]),
    [],
    ["Page A", "Page B", "Shared sentences", "Shared words"],
    ...insights.pairs.map((p) => [p.a, p.b, p.sentences, p.words]),
  ];
}
