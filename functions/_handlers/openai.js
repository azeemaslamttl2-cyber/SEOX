import { requireAuthenticatedUser } from "../_lib/request-auth.js";
import { AiProviderError, callAi } from "../_lib/ai-client.js";
import { aiNotConfiguredMessage, resolveAiCredentials } from "../_lib/ai-provider.js";

// Unified AI API endpoint for Content Writer. Whatever `provider` / `apiKey` / `model` a browser sends, the request is
// served by the single provider that is active in admin Settings > AI Integrations, using the server-side credentials:
// there is no per-feature provider choice and no browser-supplied key. (The field names are kept so older clients that
// still send them keep working; they are simply ignored.)

export default async function handler(req, res, deps = {}) {
    // Set CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    try {
        let authUser;
        try {
            authUser = await (deps.requireAuthenticatedUser || requireAuthenticatedUser)(req);
        } catch (error) {
            return res.status(error?.status || 401).json({ error: error?.message || 'Unauthorized' });
        }

        const {
            prompt,
            model,
            systemPrompt,
            temperature = 0.7,
            maxTokens = 4000
        } = req.body;

        if (!prompt) {
            return res.status(400).json({ error: 'Prompt is required' });
        }

        const creds = await (deps.resolveAiCredentials || resolveAiCredentials)({ id: authUser?.uid }, process.env);
        if (!creds.apiKey) {
            return res.status(500).json({ error: aiNotConfiguredMessage(creds.provider) });
        }

        try {
            const result = await callAi({
                module: 'content-writer',
                provider: creds.provider,
                apiKey: creds.apiKey,
                model: model || creds.model,
                configuredModel: creds.model,
                system: systemPrompt,
                prompt,
                temperature,
                maxTokens,
                timeoutMs: 120000,
                fetchImpl: deps.fetchImpl || fetch,
            });
            return res.status(200).json({
                text: result.text,
                usage: result.usage,
                model: result.model,
                provider: result.provider,
                stopReason: result.finishReason,
            });
        } catch (error) {
            if (error instanceof AiProviderError) {
                return res.status(error.status || (error.code === 'timeout' ? 504 : 502)).json({ error: error.message });
            }
            throw error;
        }

    } catch (error) {
        console.error('AI API error:', error);
        return res.status(500).json({ error: error.message || 'Failed to call AI API' });
    }
}
