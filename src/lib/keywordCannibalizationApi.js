import { intelApi } from './keywordIntelApi.js';
import { rangeToParams } from './keywordIntelUi.js';

// Server-side cannibalization view (GET /api/keywords/intel?view=cannibalization). Auth and error handling
// come from the shared intelApi helper; range normalisation matches the other keyword pages.
export function fetchCannibalization(projectId, { range, from, to, limit, offset, q, status, sort, relevance, signal } = {}) {
  return intelApi('GET', {
    query: { view: 'cannibalization', projectId, ...rangeToParams(range, from, to), limit, offset, q, status, sort, relevance },
    signal
  });
}
