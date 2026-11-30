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

const MIN_TERM_LETTERS = 3;

function stemOf(domain) {
  const host = String(domain ?? '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '');
  return host.split('.')[0] || '';
}

const letterCount = (s) => (String(s).match(/[\p{L}\p{N}]/gu) || []).length;

/**
 * Brand terms used for is_branded. Keeps: the full project name (phrase), the domain stem with its
 * joined / spaced variants, and user brand variations. Drops single-token pieces of a multi-word
 * project name (e.g. 'shoes' from 'Acme Shoes') and anything shorter than 3 letters.
 * context: output of kw-context buildContext ({ name, domain, brandTerms }).
 */
export function buildBrandTerms({ context, brandVariations = [] } = {}) {
  const out = new Set();
  const add = (t) => {
    const n = normalizeKeyword(t);
    if (n && letterCount(n) >= MIN_TERM_LETTERS) out.add(n);
  };
  const stem = stemOf(context?.domain);
  if (stem) {
    add(stem);
    if (stem.includes('-')) {
      add(stem.replace(/-+/g, ''));
      add(stem.split('-').filter(Boolean).join(' '));
    }
  }
  if (context?.name) add(context.name); // full phrase; single-token pieces of a multi-word name are never added
  for (const v of brandVariations || []) add(v);
  return [...out];
}

/**
 * Mandatory resolution: callers must pass `context` or an explicit `brandTerms` array (even `[]`),
 * otherwise this throws so is_branded can never be silently reset by an omitted argument.
 */
export function resolveBrandTerms({ context, brandTerms, brandVariations = [] } = {}) {
  if (Array.isArray(brandTerms)) {
    const out = new Set();
    for (const t of [...brandTerms, ...(brandVariations || [])]) {
      const n = normalizeKeyword(t);
      if (n && letterCount(n) >= MIN_TERM_LETTERS) out.add(n);
    }
    return [...out];
  }
  if (context && typeof context === 'object') return buildBrandTerms({ context, brandVariations });
  throw new Error('brand terms required: pass context or an explicit brandTerms array');
}
