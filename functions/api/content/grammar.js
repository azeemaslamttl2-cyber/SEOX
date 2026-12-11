import { createContentEndpoint } from '../../_lib/content-endpoint.js';
import { generateGrammarRelationships } from '../../../src/lib/grammarService.js';

/** POST /api/content/grammar - same grammar relationships as /content/grammar. */
export const onRequest = createContentEndpoint({
  errorMessage: 'Unable to generate grammar relationships.',
  needsDeepSeek: true,
  message: (result) =>
    result.ai.applied
      ? 'Grammar relationships generated successfully.'
      : 'Grammar relationships unavailable: the AI provider did not return a result. No placeholder results are shown.',
  run: async (body, { apiKey, notConfigured }) => {
    const result = await generateGrammarRelationships({
      topic: body?.topic,
      apiKey: apiKey || undefined,
    });
    if (!apiKey && !result.ai.applied) result.ai.reason = notConfigured;
    return result;
  },
});

export default onRequest;
