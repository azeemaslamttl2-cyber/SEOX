// Central AI transport. This is the ONLY file that talks to an AI provider's HTTP API.
// Everything else calls callAi() and gets one normalized result, whichever provider is active.
// Keep this module free of DB / Node-only imports: src/lib/deepseekContent.js reaches it and is bundled by Vite.

export const PROVIDERS = ['deepseek', 'claude'];

export const DEFAULT_MODELS = { deepseek: 'deepseek-chat', claude: 'claude-sonnet-5-5' };

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const CLAUDE_VERSION = '2023-06-01';
const JSON_ONLY = 'Return valid JSON only.';
const DEFAULT_MAX_TOKENS = 4096;

export class AiProviderError extends Error {
  constructor(code, message, { status, retryable = false, details } = {}) {
    super(message);
    this.name = 'AiProviderError';
    this.code = code; // 'no_key' | 'timeout' | 'upstream'
    this.retryable = retryable;
    if (status !== undefined) this.status = status;
    if (details !== undefined) this.details = details;
  }
}

export const PROVIDER_LABELS = { deepseek: 'DeepSeek', claude: 'Claude' };

const redact = (text, key) => {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('[redacted]');
  return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]').slice(0, 300);
};

/**
 * The content libraries in src/lib take an opaque `apiKey` option. It may be a plain key string (DeepSeek, the
 * historical meaning) or a credentials object { provider, apiKey, model } from ai-provider.js, so the active
 * provider travels with the key without changing any of those function signatures.
 */
export function normalizeAiCredentials(input) {
  if (input && typeof input === 'object') {
    return {
      provider: input.provider === 'claude' ? 'claude' : 'deepseek',
      apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
      model: typeof input.model === 'string' ? input.model : '',
    };
  }
  return { provider: 'deepseek', apiKey: typeof input === 'string' ? input.trim() : '', model: '' };
}

/**
 * Claude has no JSON-mode flag, so in json mode it may wrap the JSON in a code fence or add a sentence around it.
 * Returns just the JSON when the reply contains exactly one parseable object/array; otherwise the text unchanged
 * (callers' own parsers and repair loops then behave as they do today).
 */
export function extractJsonText(text) {
  const raw = String(text ?? '');
  const tryParse = (candidate) => {
    try { JSON.parse(candidate); return true; } catch { return false; }
  };
  const trimmed = raw.trim();
  if (tryParse(trimmed)) return trimmed;

  const start = trimmed.search(/[{[]/);
  if (start < 0) return raw;
  const open = trimmed[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (ch === '\\') i += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        const candidate = trimmed.slice(start, i + 1);
        return tryParse(candidate) ? candidate : raw;
      }
    }
  }
  return raw;
}

/** A model name only makes sense for the provider that owns it; anything else gets that provider's default. */
export function modelForProvider(provider, requested, configured) {
  const name = String(requested || '').trim();
  if (provider === 'claude') {
    if (name.startsWith('claude')) return name;
    return String(configured || '').trim() || DEFAULT_MODELS.claude;
  }
  if (name.startsWith('deepseek')) return name;
  return DEFAULT_MODELS.deepseek;
}

const clamp = (value, fallback, min, max) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

function joinSystem(system, json) {
  const parts = [];
  if (system) parts.push(String(system));
  if (json) parts.push(JSON_ONLY);
  return parts.join('\n\n');
}

function buildDeepSeekRequest({ apiKey, model, system, turns, temperature, maxTokens, json }) {
  const messages = [];
  const sys = joinSystem(system, json);
  if (sys) messages.push({ role: 'system', content: sys });
  messages.push(...turns);
  const body = {
    model,
    messages,
    temperature: clamp(temperature, 0.7, 0, 2),
    max_tokens: maxTokens,
    stream: false,
  };
  if (json) body.response_format = { type: 'json_object' };
  return {
    url: DEEPSEEK_URL,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body,
  };
}

// `temperature` is intentionally not sent: current Claude models reject it with a 400
// ("`temperature` is deprecated for this model"), and the API default is fine for these tasks.
function buildClaudeRequest({ apiKey, model, system, turns, maxTokens, json }) {
  const body = {
    model,
    max_tokens: maxTokens,
    messages: turns,
  };
  const sys = joinSystem(system, json);
  if (sys) body.system = sys;
  return {
    url: CLAUDE_URL,
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': CLAUDE_VERSION },
    body,
  };
}

function parseDeepSeek(data, model) {
  const choice = data?.choices?.[0];
  const usage = data?.usage || {};
  const prompt = Number(usage.prompt_tokens) || 0;
  const completion = Number(usage.completion_tokens) || 0;
  return {
    text: typeof choice?.message?.content === 'string' ? choice.message.content : '',
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: Number(usage.total_tokens) || prompt + completion },
    model: data?.model || model,
    finishReason: choice?.finish_reason === 'length' ? 'length' : 'stop',
  };
}

function parseClaude(data, model) {
  const text = Array.isArray(data?.content)
    ? data.content.filter((block) => block?.type === 'text').map((block) => block.text).join('')
    : '';
  const prompt = Number(data?.usage?.input_tokens) || 0;
  const completion = Number(data?.usage?.output_tokens) || 0;
  return {
    text,
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
    model: data?.model || model,
    finishReason: data?.stop_reason === 'max_tokens' ? 'length' : 'stop',
  };
}

/**
 * One AI call against the chosen provider.
 * Input: `system` plus either `messages` (user/assistant turns, no system role) or `prompt` (one user turn).
 * Output: { text, usage:{prompt_tokens,completion_tokens,total_tokens}, model, finishReason:'stop'|'length', provider }.
 */
export async function callAi({
  provider = 'deepseek',
  apiKey,
  model,
  configuredModel,
  system,
  messages,
  prompt,
  temperature,
  maxTokens,
  json = false,
  timeoutMs = 60000,
  signal,
  fetchImpl = fetch,
} = {}) {
  const active = provider === 'claude' ? 'claude' : 'deepseek';
  const label = PROVIDER_LABELS[active];
  const key = String(apiKey || '').trim();
  if (!key) throw new AiProviderError('no_key', `${label} API key is not configured.`);

  const turns = Array.isArray(messages) && messages.length
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') }))
    : [{ role: 'user', content: String(prompt ?? '') }];
  const resolvedModel = modelForProvider(active, model, configuredModel);
  const tokens = clamp(maxTokens, DEFAULT_MAX_TOKENS, 1, 64000);
  const build = active === 'claude' ? buildClaudeRequest : buildDeepSeekRequest;
  const request = build({ apiKey: key, model: resolvedModel, system, turns, temperature, maxTokens: tokens, json });

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combined = signal && AbortSignal.any ? AbortSignal.any([signal, timeoutSignal]) : (signal || timeoutSignal);

  let response;
  try {
    response = await fetchImpl(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: combined,
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new AiProviderError('timeout', `${label} request timed out after ${timeoutMs}ms.`, { retryable: true });
    }
    throw new AiProviderError('upstream', `${label} network error: ${redact(error?.message, key)}`, { retryable: true, details: { network: true } });
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    const detail = redact(data?.error?.message || data?.message, key);
    throw new AiProviderError('upstream', `${label} API error ${response.status}${detail ? `: ${detail}` : ''}`, {
      status: response.status,
      retryable,
      details: { status: response.status },
    });
  }
  if (!data || typeof data !== 'object') {
    throw new AiProviderError('upstream', `${label} returned an unreadable response body.`, { retryable: true });
  }

  const parsed = active === 'claude' ? parseClaude(data, resolvedModel) : parseDeepSeek(data, resolvedModel);
  if (!parsed.text.trim()) {
    throw new AiProviderError('upstream', `${label} returned an empty response.`, { retryable: true });
  }
  if (json && active === 'claude') parsed.text = extractJsonText(parsed.text);
  return { ...parsed, provider: active };
}
