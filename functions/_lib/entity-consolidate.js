// Merges what the page declares (JSON-LD), what the models found (BERT, spaCy) and a few word rules into one list:
// one entry per name, one type, with the engines and a sentence from the page behind it.
import { typesOf } from './entity-page.js';

// A type the page itself declares beats a model's guess, which beats a word rule.
const DECLARED = [
  [/^(Organization|LocalBusiness|Corporation|Store|EducationalOrganization|NGO)$/, 'Organization'],
  [/^Person$/, 'Person'],
  [/^Brand$/, 'Brand'],
  [/^(Product|ProductModel)$/, 'Product'],
  [/^Service$/, 'Service'],
  [/^(Place|City|Country|AdministrativeArea|State)$/, 'Location'],
];

// Words the models cannot recognise. A noun phrase is only taken when its LAST word says what it is.
const RULES = [
  ['Service', /(services?|installation|maintenance|consulting|consultancy|repair|training|design|development|marketing|audit)$/],
  ['Technology', /(inverters?|batter(y|ies)|panels?|software|platform|sensors?|technolog(y|ies)|systems?|photovoltaics?|algorithm|api)$/],
];
const VAGUE = new Set(['a', 'an', 'the', 'our', 'your', 'their', 'its', 'this', 'that', 'these', 'those', 'all', 'more', 'other', 'any', 'we', 'you', 'my', 'his', 'her', 'some', 'such', 'each', 'every',
  // praise and filler in front of a term: "excellent services" names no service
  'excellent', 'successful', 'best', 'quality', 'great', 'top', 'professional', 'reliable', 'innovative', 'new', 'various', 'many', 'different', 'optional', 'complete', 'free']);

export const GROUPS = { Organization: 'Organizations', Person: 'People', Location: 'Locations', Product: 'Products', Service: 'Services', Brand: 'Brands', Technology: 'Technologies' };
const MAX_ENTITIES = 150;

const keyOf = (name) => String(name).toLowerCase().replace(/[’']s\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function sentenceWith(text, name) {
  const at = text.toLowerCase().indexOf(name.toLowerCase());
  if (at < 0) return '';
  const before = text.slice(0, at);
  const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '));
  const rest = text.slice(at);
  const stop = /[.!?](\s|$)|\n/.exec(rest);
  const sentence = text.slice(start < 0 ? 0 : start + 1, stop ? at + stop.index + 1 : text.length).trim();
  return sentence.length > 300 ? `${sentence.slice(0, 297)}…` : sentence;
}

export function consolidateEntities({ nlp, schemaNodes = [], text = '', aiEntities = [] }) {
  const table = new Map();
  const add = (name, type, rank, { sources, mentions = 0, confidence = null }) => {
    const label = String(name || '').replace(/\s+/g, ' ').trim().replace(/^[.,;:!?"'()]+|[.,;:!?"'()]+$/g, '').slice(0, 200);
    const key = keyOf(label);
    if (key.length < 2) return;
    let entry = table.get(key);
    if (!entry) {
      entry = { name: label, type, rank, mentions: 0, confidence: null, sources: [] };
      table.set(key, entry);
    } else if (rank > entry.rank || (entry.type === 'Named Entity' && type !== 'Named Entity')) {
      Object.assign(entry, { name: label, type, rank });
    }
    entry.mentions += mentions;
    if (confidence !== null) entry.confidence = Math.max(entry.confidence ?? 0, confidence);
    for (const source of sources) if (!entry.sources.includes(source)) entry.sources.push(source);
  };

  for (const node of schemaNodes) {
    const match = DECLARED.find(([pattern]) => typesOf(node).some((type) => pattern.test(type)));
    if (match && typeof node.name === 'string') add(node.name, match[1], 3, { sources: ['Page schema'] });
  }
  for (const item of nlp?.entities || []) {
    add(item.entity, item.type || 'Named Entity', 2, {
      sources: item.engines?.length ? item.engines : ['NLP'],
      mentions: Number(item.mentions) || 1,
      confidence: typeof item.modelScore === 'number' ? item.modelScore : null,
    });
  }
  // AI answers (competitor pages): better than a model's type guess, weaker than what the page declares.
  for (const item of aiEntities) add(item.name, item.type, 2.5, { sources: ['AI'] });
  for (const { phrase, count } of nlp?.nounPhrases || []) {
    const words = String(phrase || '').toLowerCase().split(/\s+/).filter(Boolean);
    while (words.length && VAGUE.has(words[0])) words.shift();
    if (words.length < 2 || words.length > 5) continue;
    const clean = words.join(' ');
    const rule = RULES.find(([, pattern]) => pattern.test(clean));
    if (rule) add(clean, rule[0], 1, { sources: ['Rule'], mentions: Number(count) || 1 });
  }

  const order = ['Page schema', 'BERT', 'spaCy', 'NLP', 'AI', 'Rule'];
  return [...table.values()]
    .map(({ rank, ...entry }) => ({
      ...entry,
      normalized: keyOf(entry.name),
      group: GROUPS[entry.type] || 'Other',
      mentions: Math.max(1, entry.mentions),
      sources: entry.sources.sort((a, b) => order.indexOf(a) - order.indexOf(b)),
      context: sentenceWith(text, entry.name),
    }))
    .sort((a, b) => b.mentions - a.mentions || a.name.localeCompare(b.name))
    .slice(0, MAX_ENTITIES);
}
