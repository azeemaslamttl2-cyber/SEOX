/**
 * Pure brand-term matching for GSC queries. No I/O.
 * Word-boundary / token-sequence aware: 'tower' matches "tower login" but not "towering inferno".
 * A multi-word brand ("acme tools") also matches its compact form ("acmetools") as a whole token.
 */
import { normalizeKeyword } from './kw-relevance.js';

const TOKEN_RE = /[\p{L}\p{M}\p{N}]+/gu;
const tokens = (s) => normalizeKeyword(s).match(TOKEN_RE) || [];

export function isBrandedQuery(query, brandTerms = []) {
  const q = tokens(query);
  if (!q.length || !Array.isArray(brandTerms)) return false;
  for (const raw of brandTerms) {
    const t = tokens(raw);
    if (!t.length) continue;
    if (t.length === 1 && t[0].length < 2) continue;
    // contiguous token sequence (word boundaries are implicit in tokenisation)
    for (let i = 0; i + t.length <= q.length; i++) {
      let ok = true;
      for (let j = 0; j < t.length; j++) if (q[i + j] !== t[j]) { ok = false; break; }
      if (ok) return true;
    }
    // compact form of a multi-word brand as a single token
    if (t.length > 1) {
      const compact = t.join('');
      if (q.includes(compact)) return true;
    }
  }
  return false;
}
