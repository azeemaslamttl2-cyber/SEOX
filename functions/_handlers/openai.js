import { requireAuthenticatedUser } from "../_lib/request-auth.js";
import { AiProviderError, callAi } from "../_lib/ai-client.js";
import { aiNotConfiguredMessage, resolveAiCredentials } from "../_lib/ai-provider.js";

// Unified AI API endpoint for Content Writer - supports OpenAI, OpenRouter and Gemini with their own keys.
// provider "deepseek" / "claude" both mean "the system's own AI": they are served by whichever provider is
// active in admin Settings > AI Provider, using the server-side credentials (any apiKey in the body is ignored).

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

        const usesSystemAi = provider === 'deepseek' || provider === 'claude';

        // Gemini and the system AI (deepseek/claude) use server-side keys; the others require user-provided keys
        if (provider !== 'gemini' && !usesSystemAi && !apiKey) {
            const providerLabel = provider === 'openrouter' ? 'OpenRouter' : 'OpenAI';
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

        } else if (provider === 'gemini') {
            // Gemini API (Google) - uses server-side API key
            const GEMINI_KEY = process.env.GEMINI_API_KEY;
            if (!GEMINI_KEY) {
                return res.status(500).json({ error: 'Gemini API key not configured on server' });
            }

            const geminiModel = model || 'gemini-3-flash-preview';

            const requestBody = {
                contents: [
                    {
                        parts: [{ text: prompt }]
                    }
                ],
                generationConfig: {
                    temperature: temperature ?? 0.7,
                    maxOutputTokens: maxTokens || 8192,
                }
            };

            if (systemPrompt) {
                requestBody.systemInstruction = { parts: [{ text: systemPrompt }] };
            }

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 60000);

            const response = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${GEMINI_KEY}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(requestBody),
                    signal: controller.signal
                }
            );
            clearTimeout(timeoutId);

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                return res.status(response.status).json({
                    error: errorData.error?.message || `Gemini API error: ${response.status}`
                });
            }

            const data = await response.json();
            const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';

            return res.status(200).json({
                text,
                usage: data.usageMetadata,
                model: geminiModel,
                provider: 'gemini'
            });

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
            // OpenAI API (default)
            const messages = [];

            if (systemPrompt) {
                messages.push({ role: 'system', content: systemPrompt });
            }

            messages.push({ role: 'user', content: prompt });

            const response = await fetch('https://api.openai.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`
                },
                body: JSON.stringify({
                    model: model || 'gpt-4o',
                    messages: messages,
                    temperature: temperature,
                    max_completion_tokens: maxTokens
                })
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                return res.status(response.status).json({
                    error: errorData.error?.message || `OpenAI API error: ${response.status}`
                });
            }

            const data = await response.json();
            const text = data.choices?.[0]?.message?.content || '';

            return res.status(200).json({
                text,
                usage: data.usage,
                model: data.model,
                provider: 'openai'
            });
        }

    } catch (error) {
        console.error('AI API error:', error);
        return res.status(500).json({ error: error.message || 'Failed to call AI API' });
    }
}
