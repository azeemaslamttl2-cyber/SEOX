import { createContentEndpoint } from '../../_lib/content-endpoint.js';
import { generateUniqueNgramPhrases } from '../../../src/lib/uniqueNgramsService.js';

/** POST /api/content/unique-ngrams - same generator as /content/unique-ngrams. */
export const onRequest = createContentEndpoint({
  errorMessage: 'Unable to generate unique n-grams.',
  needsDeepSeek: true,
  message: (result) =>
    result.ai.applied
      ? 'Unique n-grams generated successfully.'
      : 'Unique n-grams unavailable: the AI provider did not return a result. No placeholder results are shown.',
  run: async (body, { apiKey, notConfigured }) => {
    const result = await generateUniqueNgramPhrases({
      topic: body?.topic,
      apiKey: apiKey || undefined,
    });
    if (!apiKey && !result.ai.applied) result.ai.reason = notConfigured;
    return result;
  },
});

export default onRequest;
