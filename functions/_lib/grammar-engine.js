// Talks to the LanguageTool server on this machine and turns its answers into the application's findings.
// Never point LANGUAGETOOL_URL at languagetool.org: its public endpoint does not allow automated traffic.

export const CATEGORIES = ['spelling', 'grammar', 'punctuation', 'capitalization', 'repetition', 'style', 'structure'];
export const MAX_CHECK_CHARS = 20_000;
const CHUNK_CHARS = 10_000;

const baseUrl = (env) => String(env?.LANGUAGETOOL_URL || 'http://127.0.0.1:8081').replace(/\/$/, '');
const unavailable = () => Object.assign(new Error('The grammar service is not running. Try again shortly.'), { status: 503 });

async function call(path, { env, body, timeoutMs, fetchImpl = fetch }) {
  const url = baseUrl(env);
  if (/languagetool(plus)?\.(org|com)/i.test(url)) throw new Error('The public LanguageTool service must not be used.');
  let response;
  try {
    response = await fetchImpl(`${url}${path}`, {
      method: body ? 'POST' : 'GET',
      ...(body ? { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw unavailable();
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 200);
    if (response.status >= 500 || response.status === 429) throw unavailable();
    throw Object.assign(new Error(`The grammar service rejected the text: ${detail}`), { status: 400 });
  }
  return response.json();
}

let languageCache = null;
export async function languages({ env, fetchImpl } = {}) {
  if (!languageCache) {
    const list = await call('/v2/languages', { env, fetchImpl, timeoutMs: 10_000 });
    languageCache = list.map((l) => ({ code: l.longCode, name: l.name })).filter((l) => /-/.test(l.code) || !list.some((o) => o.longCode.startsWith(`${l.code}-`)))
      // English first, as most content is English; the rest by name.
      .sort((x, y) => Number(y.code.startsWith('en-')) - Number(x.code.startsWith('en-')) || x.name.localeCompare(y.name));
  }
  return languageCache;
}

/** Checks that a language code looks like one LanguageTool accepts; anything else means "detect it". */
export const cleanLanguage = (value) => (/^[a-z]{2,3}(-[A-Za-z]{2,8}){0,3}$/.test(String(value || '')) ? String(value) : 'auto');

const ARABIC = /[؀-ۿݐ-ݿ]/g;
/** LanguageTool has no Urdu; checking Urdu as another language would only produce nonsense. */
export function unsupportedScript(text, language) {
  if (/^(ar|fa)/.test(language)) return false;
  const letters = (String(text).match(/\p{L}/gu) || []).length;
  return letters > 20 && (String(text).match(ARABIC) || []).length / letters > 0.3;
}

export function categorize(match, original = '') {
  const rule = match.rule || {};
  const id = String(rule.id || '');
  const category = String(rule.category?.id || '');
  const first = String(match.replacements?.[0]?.value || '');
  if (/REPEAT|REPETITION|DUPLICAT/.test(id) || /^REPETITIONS/.test(category) || /^(\p{L}+)\s+\1$/iu.test(original)) return 'repetition';
  // "monday" and "i" are capital-letter mistakes, whichever rule found them.
  if (category === 'CASING' || /UPPERCASE|LOWERCASE|CAPITALI[SZ]/.test(id) || (first && first !== original && first.toLowerCase() === original.toLowerCase())) return 'capitalization';
  // Only the spell checkers report unknown words; other "typo" rules (a/an, its/it's) are grammar.
  if (/MORFOLOGIK|HUNSPELL|SPELLER|SPELLING/.test(id)) return 'spelling';
  if (category === 'PUNCTUATION' || category === 'TYPOGRAPHY' || rule.issueType === 'typographical' || rule.issueType === 'whitespace') return 'punctuation';
  if (/SENTENCE|FRAGMENT|WORD_ORDER|RUN_ON/.test(id)) return 'structure';
  if (['STYLE', 'REDUNDANCY', 'PLAIN_ENGLISH', 'WIKIPEDIA', 'GENDER_NEUTRALITY', 'COLLOQUIALISMS', 'CREATIVE_WRITING'].includes(category) || rule.issueType === 'style') return 'style';
  return 'grammar';
}

export function toIssue(match, text, shift = 0) {
  const offset = match.offset + shift;
  return {
    offset,
    length: match.length,
    original: text.slice(offset, offset + match.length).slice(0, 500),
    replacements: (match.replacements || []).slice(0, 5).map((r) => String(r.value).slice(0, 200)),
    message: String(match.message || '').slice(0, 500),
    category: categorize(match, text.slice(offset, offset + match.length)),
    ruleId: String(match.rule?.id || '').slice(0, 120),
    before: text.slice(Math.max(0, offset - 80), offset),
    after: text.slice(offset + match.length, offset + match.length + 80),
  };
}

/** Pieces of at most CHUNK_CHARS, cut after a line break or a sentence so that no word is split. */
export function splitText(text) {
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK_CHARS);
    if (end < text.length) {
      const window = text.slice(start, end);
      const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '));
      const space = cut > CHUNK_CHARS / 2 ? cut : window.lastIndexOf(' ');
      if (space > 0) end = start + space + 1;
    }
    parts.push({ start, text: text.slice(start, end) });
    start = end;
  }
  return parts;
}

/** Offsets in the result are positions in the given text. */
export async function checkText(text, { language = 'auto', env, fetchImpl, timeoutMs = 60_000 } = {}) {
  const source = String(text || '');
  const requested = cleanLanguage(language);
  if (!source.trim()) return { language: requested, issues: [] };
  if (unsupportedScript(source, requested)) {
    throw Object.assign(new Error('This text is mostly in a script LanguageTool does not support (it has no Urdu).'), { status: 422 });
  }
  let used = requested;
  const issues = [];
  for (const part of splitText(source)) {
    const reply = await call('/v2/check', {
      env, fetchImpl, timeoutMs,
      // "picky" adds the long-sentence and a few more style rules.
      body: { text: part.text, language: used, level: 'picky', ...(used === 'auto' ? { preferredVariants: 'en-US,de-DE,pt-BR,ca-ES' } : {}) },
    });
    // The first piece decides the language of the rest.
    if (used === 'auto') used = reply.language?.detectedLanguage?.code || reply.language?.code || 'auto';
    for (const match of reply.matches || []) issues.push(toIssue(match, source, part.start));
  }
  return { language: used, issues };
}

export async function version({ env, fetchImpl } = {}) {
  const reply = await call('/v2/check', { env, fetchImpl, timeoutMs: 20_000, body: { text: 'ok', language: 'en-US' } });
  return String(reply.software?.version || 'unknown');
}

export const countByCategory = (issues) => Object.fromEntries(CATEGORIES.map((c) => [c, issues.filter((i) => i.category === c).length]));

/** dictionary: [{ kind: 'word' | 'rule', value }] */
export function applyDictionary(issues, dictionary = []) {
  const words = new Set(dictionary.filter((d) => d.kind === 'word').map((d) => d.value.toLowerCase()));
  const rules = new Set(dictionary.filter((d) => d.kind === 'rule').map((d) => d.value));
  return issues.filter((i) => !rules.has(i.ruleId) && !(i.category === 'spelling' && words.has(i.original.toLowerCase())));
}
