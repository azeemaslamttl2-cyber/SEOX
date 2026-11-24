import { requireAuthenticatedUser } from "../_lib/request-auth.js";
import { AiProviderError, callAi } from "../_lib/ai-client.js";
import { aiNotConfiguredMessage, resolveAiCredentials } from "../_lib/ai-provider.js";

// Unified AI API endpoint for Content Writer. provider "deepseek" / "claude" / "openai" / "gemini" all mean "the
// system's own AI": they are served by whichever single provider is active in admin Settings > AI Integrations,
// using the server-side credentials (any apiKey in the body is ignored). Only "openrouter" (user's own key) stays
// separate; it is not one of the managed providers.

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
            apiKey,
            model,
            systemPrompt,
            temperature = 0.7,
            maxTokens = 4000,
            provider = 'openai' // 'openai' | 'openrouter' | 'claude' | 'deepseek' | 'gemini'
        } = req.body;

        if (!prompt) {
            return res.status(400).json({ error: 'Prompt is required' });
        }

        // openai and gemini are also system providers now: whichever single provider the admin activated serves the request.
        const usesSystemAi = ['deepseek', 'claude', 'openai', 'gemini'].includes(provider);

        // The system AI uses the server-side key of the active provider; OpenRouter needs a user-provided key
        if (!usesSystemAi && !apiKey) {
            const providerLabel = provider === 'openrouter' ? 'OpenRouter' : provider;
            return res.status(400).json({ error: `${providerLabel} API key is required. Please add it in Settings.` });
        }

        // Route to appropriate provider
        if (usesSystemAi) {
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

        } else if (provider === 'openrouter') {
            // OpenRouter API
            const messages = [];

            if (systemPrompt) {
                messages.push({ role: 'system', content: systemPrompt });
            }

            messages.push({ role: 'user', content: prompt });

            const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`,
                    'HTTP-Referer': req.headers.origin || 'https://www.seox.com',
                    'X-Title': 'SEOX Content Writer'
                },
                body: JSON.stringify({
                    model: model || 'openai/gpt-4o-mini',
                    messages: messages,
                    temperature: temperature,
                    max_tokens: maxTokens
                })
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                return res.status(response.status).json({
                    error: errorData.error?.message || errorData.message || `OpenRouter API error: ${response.status}`
                });
            }

            const data = await response.json();
            const text = data.choices?.[0]?.message?.content || '';

            return res.status(200).json({
                text,
                usage: data.usage,
                model: data.model,
                provider: 'openrouter'
            });

        } else {
            return res.status(400).json({ error: `Unsupported AI provider: ${provider}` });
        }

    } catch (error) {
        console.error('AI API error:', error);
        return res.status(500).json({ error: error.message || 'Failed to call AI API' });
    }
}
