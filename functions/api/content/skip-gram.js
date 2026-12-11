import { createContentEndpoint } from '../../_lib/content-endpoint.js';
import { generateSkipGramDominantWords } from '../../../src/lib/skipGramService.js';

/** POST /api/content/skip-gram - same skip-gram words as /content/skip-gram. */
export const onRequest = createContentEndpoint({
  errorMessage: 'Unable to generate skip-gram words.',
  needsDeepSeek: true,
  message: (result) =>
    result.ai.applied
      ? 'Skip-gram words generated successfully.'
      : 'Skip-gram words unavailable: the AI provider did not return a result. No placeholder results are shown.',
  run: async (body, { apiKey, notConfigured }) => {
    const result = await generateSkipGramDominantWords({
      word: body?.word,
      apiKey: apiKey || undefined,
    });
    if (!apiKey && !result.ai.applied) result.ai.reason = notConfigured;
    return result;
  },
});

export default onRequest;
