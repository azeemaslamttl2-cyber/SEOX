import { requireAuthenticatedUser } from "../_lib/request-auth.js";
import { AiProviderError, callAi } from "../_lib/ai-client.js";
import { aiNotConfiguredMessage, resolveAiCredentials } from "../_lib/ai-provider.js";

// Shared Node-style handler used by the Cloudflare Pages Function wrapper.
// The route name is historical: every AI tool posts here, and the request is served by the active AI provider
// (DeepSeek or Claude, chosen in admin Settings > AI Provider). Credentials come from ai-provider.js.
// Mirrors the old Gemini endpoint shape so existing tools can switch providers cleanly.
const MAX_PROMPT_CHARS = 60_000;
const MAX_SYSTEM_CHARS = 12_000;
const MAX_TOKENS = 8192;

export default async function handler(req, res, deps = {}) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    let user;
    try {
        user = await (deps.requireAuthenticatedUser || requireAuthenticatedUser)(req);
    } catch (error) {
        return res.status(error?.status || 401).json({ error: error?.message || 'Unauthorized' });
    }

    const creds = await (deps.resolveAiCredentials || resolveAiCredentials)({ id: user.uid }, process.env);
    const { apiKey } = creds;

    if (!apiKey) {
        return res.status(500).json({ error: aiNotConfiguredMessage(creds.provider) });
    }

    const {
        prompt,
        action,
        systemInstruction,
        responseMimeType,
        temperature,
        maxTokens,
        model,
        titles,
    } = req.body;

    if (action === 'analyzeBacklinkTitles') {
        return handleBacklinkTitleAnalysis(req, res, creds, titles, deps);
    }

    if (!prompt) {
        return res.status(400).json({ error: 'Prompt is required' });
    }
    if (String(prompt).length > MAX_PROMPT_CHARS || String(systemInstruction || '').length > MAX_SYSTEM_CHARS) {
        return res.status(413).json({ error: 'Prompt is too large' });
    }

    try {
        const result = await callActiveProvider({
            creds,
            deps,
            prompt,
            systemInstruction,
            responseMimeType,
            temperature,
            maxTokens,
            model,
        });

        return res.status(200).json({
            text: result.text,
            action,
            usage: result.usage,
            model: result.model,
        });
    } catch (error) {
        console.error('AI provider error:', error.details || error);
        return res.status(error.status || 500).json({
            error: error.message || 'Failed to call the AI provider',
            details: error.details,
        });
    }
}

async function callActiveProvider({
    creds,
    deps = {},
    prompt,
    systemInstruction,
    responseMimeType,
    temperature = 0.7,
    maxTokens = 8192,
    model,
}) {
    try {
        const result = await callAi({
          module: 'content-tools',
            provider: creds.provider,
            apiKey: creds.apiKey,
            // A model the client names is honored only if it belongs to the active provider;
            // otherwise the provider's configured/default model is used.
            model: model || creds.model,
            configuredModel: creds.model,
            system: systemInstruction,
            prompt,
            temperature: clampNumber(temperature, 0.7, 0, 2),
            maxTokens: clampNumber(maxTokens, 8192, 1, MAX_TOKENS),
            json: responseMimeType === 'application/json',
            timeoutMs: 60000,
            fetchImpl: deps.fetchImpl || fetch,
        });
        return { text: result.text, usage: result.usage, model: result.model };
    } catch (cause) {
        if (cause instanceof AiProviderError) {
            const error = new Error(cause.message);
            error.status = cause.status || (cause.code === 'timeout' ? 504 : 502);
            error.details = cause.details;
            throw error;
        }
        throw cause;
    }
}

async function handleBacklinkTitleAnalysis(req, res, creds, titles, deps = {}) {
    if (!titles || !Array.isArray(titles) || titles.length === 0) {
        return res.status(400).json({ error: 'Titles array is required' });
    }

    try {
        const titlesToAnalyze = titles.slice(0, 50);

        const prompt = `You are an SEO expert analyzing backlink page titles for spam and quality indicators.

Analyze these page titles from backlink sources and flag any that appear to be:
- Spam/scam pages
- Adult content
- Casino/gambling content
- Pharmaceutical spam
- Hacked pages
- PBN (Private Blog Network) pages
- Low-quality/doorway pages
- Foreign language spam
- Auto-generated content
- Link farms

For each title, provide spam flags if applicable. Only flag pages that show clear spam signals.

Page titles to analyze:
${titlesToAnalyze.map((t, i) => `${i + 1}. [ID:${t.id}] Domain: ${t.domain} | Title: "${t.title}"`).join('\n')}

Respond in JSON format:
{
  "results": [
    {
      "id": <number>,
      "flags": ["flag1", "flag2"],
      "spamScore": <0-100>
    }
  ]
}

Only include entries that have actual spam flags (score >= 30). Skip clean entries.`;

        const result = await callActiveProvider({
            creds,
            deps,
            prompt,
            systemInstruction: 'Return valid JSON only.',
            responseMimeType: 'application/json',
            temperature: 0.3,
            maxTokens: 4096,
        });

        try {
            const parsed = JSON.parse(cleanJsonText(result.text || '{}'));
            return res.status(200).json({
                results: parsed.results || [],
                success: true,
                usage: result.usage,
                model: result.model,
            });
        } catch {
            console.error('Failed to parse AI response:', result.text);
            return res.status(200).json({ results: [], error: 'Failed to parse AI response' });
        }
    } catch (error) {
        console.error('Analyze backlinks error:', error.details || error);
        return res.status(200).json({
            results: [],
            error: error.message,
            success: false,
        });
    }
}

function cleanJsonText(text) {
    return text.replace(/```json/g, '').replace(/```/g, '').trim();
}

function clampNumber(value, fallback, min, max) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(max, Math.max(min, numeric));
}
