// Question, preposition and comparison suggestions inside the Content Writer (the same Google autocomplete queries as the
// Ubersuggest page). Google often ignores the added word and returns the plain suggestions, so each keyword is shown
// once, under the group it really fits.
import { AUTOCOMPLETE_REGIONS, UBERSUGGEST_CATEGORIES, fetchAutocompleteBatch, uniqueKeywords } from './keywordTools.js';

const words = (text) => String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim().toLowerCase();

export const regionForCountry = (country) => AUTOCOMPLETE_REGIONS.find((r) => r.name === country) || AUTOCOMPLETE_REGIONS[0];

/** results: { questions: { who: [] }, prepositions: {}, comparisons: {} } -> [{ label, groups: [{ name, keywords }] }] */
export function groupSuggestions(results, seed) {
  if (!results) return [];
  const all = uniqueKeywords(Object.keys(UBERSUGGEST_CATEGORIES)
    .flatMap((category) => Object.values(results[category] || {}).flat())
    .map(clean)).filter((k) => k !== clean(seed));
  const seedWords = new Set(words(seed));
  const left = new Set(all);

  const take = (fits) => {
    const found = [...left].filter(fits);
    found.forEach((k) => left.delete(k));
    return found;
  };
  const sections = Object.entries(UBERSUGGEST_CATEGORIES).map(([category, config]) => ({
    label: config.label,
    groups: config.modifiers
      .map((name) => ({
        name,
        // A question starts with its word; the others add their word to the keyword.
        keywords: take(category === 'questions'
          ? (k) => k.startsWith(`${name} `)
          : (k) => !seedWords.has(name) && words(k).includes(name)),
      }))
      .filter((group) => group.keywords.length),
  }));
  if (left.size) sections.push({ label: 'More suggestions', groups: [{ name: 'related', keywords: [...left] }] });
  return sections.filter((section) => section.groups.length);
}

export const allKeywords = (sections) => sections.flatMap((s) => s.groups.flatMap((g) => g.keywords));

export async function fetchQuestionSuggestions(keyword, country, { onProgress, fetchBatch = fetchAutocompleteBatch } = {}) {
  const region = regionForCountry(country);
  const tasks = [];
  for (const [category, config] of Object.entries(UBERSUGGEST_CATEGORIES)) {
    for (const modifier of config.modifiers) {
      for (const asked of [modifier, ...(config.subModifiers?.[modifier] || [])]) {
        tasks.push({ key: `${category}:${modifier}`, query: config.buildQuery(keyword.trim(), asked), region });
      }
    }
  }
  const fetched = await fetchBatch(tasks, { batchSize: 4, onProgress });
  return Object.fromEntries(Object.entries(UBERSUGGEST_CATEGORIES).map(([category, config]) => [
    category,
    Object.fromEntries(config.modifiers.map((m) => [m, uniqueKeywords(fetched[`${category}:${m}`] || [])])),
  ]));
}

/** The project's last Ubersuggest search, when it was for this keyword. */
export async function savedSuggestionsFor(projectId, keyword) {
  if (!projectId) return null;
  try {
    const response = await fetch(`/api/keywords/ubersuggest-search?project_id=${encodeURIComponent(projectId)}`);
    const body = await response.json();
    return response.ok && body.found && clean(body.keyword) === clean(keyword) ? body.data || null : null;
  } catch {
    return null;
  }
}
