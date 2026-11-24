// The Content Writer's quick content score, factored out so a pasted / hand-written article is scored exactly like a
// generated one.
//
// Generation has always set the score to 60 + 2 points for each of the first 20 auto-suggest keywords the text actually
// contains, capped at 95. It is a keyword-usage heuristic (Studio articles keep the Studio engine's own score instead).

export const SCORE_BASE = 60;
export const SCORE_PER_KEYWORD = 2;
export const SCORE_MAX = 95;
export const SCORE_KEYWORDS_CONSIDERED = 20;
export const MIN_WORDS_TO_SCORE = 50;

/** Number of words in already-plain text. */
export const wordCount = (text) => String(text ?? '').split(/\s+/).filter(Boolean).length;

/** 0 for text too short to judge, otherwise 60 + 2 per keyword found (first 20 keywords), capped at 95. */
export function localKeywordScore(text, keywords) {
  const body = String(text ?? '').toLowerCase();
  if (wordCount(body) < MIN_WORDS_TO_SCORE) return 0;
  const used = (keywords || [])
    .slice(0, SCORE_KEYWORDS_CONSIDERED)
    .filter((keyword) => keyword && body.includes(String(keyword).toLowerCase())).length;
  return Math.min(SCORE_MAX, SCORE_BASE + used * SCORE_PER_KEYWORD);
}
