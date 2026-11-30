// Central AI transport. This is the ONLY file that talks to an AI provider's HTTP API.
// Everything else calls callAi() and gets one normalized result, whichever provider is active.
// Keep this module free of DB / Node-only imports: src/lib/deepseekContent.js reaches it and is bundled by Vite.

// Order is the order the settings page shows the provider cards in.
export const PROVIDERS = ['openai', 'gemini', 'llama', 'grok', 'deepseek', 'claude'];

// Suggested starting points only. The admin picks the real model from the provider's own model list (see
// listModels) and a provider cannot be activated until a model has been saved and a live test has passed.
export const DEFAULT_MODELS = {
  deepseek: 'deepseek-chat',
  claude: 'claude-sonnet-5-5',
  openai: 'gpt-4.1',
  gemini: 'gemini-2.5-flash',
  grok: 'grok-4',
  llama: 'Llama-4-Maverick-17B-128E-Instruct-FP8',
};

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const DEEPSEEK_MODELS_URL = 'https://api.deepseek.com/models';
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const CLAUDE_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100';
const CLAUDE_VERSION = '2023-06-01';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
const GROK_URL = 'https://api.x.ai/v1/chat/completions';
const GROK_MODELS_URL = 'https://api.x.ai/v1/models';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const JSON_ONLY = 'Return valid JSON only.';
const DEFAULT_MAX_TOKENS = 4096;

/**
 * Where Llama models are served from. Meta's consumer "Meta AI" chatbot has no developer API: Llama is reached
 * either through Meta's own Llama API (a preview product with an OpenAI-compatible route) or through a
 * third-party host of the open weights. The admin picks the host explicitly and the UI says which kind it is.
 * The hosts are a fixed allow-list, so the endpoint can never be pointed at an arbitrary URL (SSRF).
 */
export const LLAMA_HOSTS = {
  meta: { label: 'Meta Llama API (direct)', direct: true, base: 'https://api.llama.com/compat/v1' },
  groq: { label: 'Groq (third-party host)', direct: false, base: 'https://api.groq.com/openai/v1' },
  together: { label: 'Together AI (third-party host)', direct: false, base: 'https://api.together.xyz/v1' },
};
export const DEFAULT_LLAMA_HOST = 'meta';

export function resolveLlamaHost(host) {
  const key = String(host || '').trim().toLowerCase();
  return LLAMA_HOSTS[key] ? key : DEFAULT_LLAMA_HOST;
}

// The Llama host is one server-wide admin setting, not something each caller chooses. ai-provider.js records it here
// whenever it resolves Llama credentials, so a callAi() that was not handed `host` still reaches the right host.
let serverLlamaHost = DEFAULT_LLAMA_HOST;
export function setServerLlamaHost(host) {
  serverLlamaHost = resolveLlamaHost(host);
}

/** What each provider can do through callAi(). Callers can check this instead of discovering it from an error. */
export const PROVIDER_CAPABILITIES = {
  deepseek: { text: true, jsonMode: 'native', streaming: false, modelDiscovery: true },
  claude: { text: true, jsonMode: 'prompted', streaming: false, modelDiscovery: true },
  openai: { text: true, jsonMode: 'native', streaming: false, modelDiscovery: true },
  gemini: { text: true, jsonMode: 'native', streaming: false, modelDiscovery: true },
  grok: { text: true, jsonMode: 'native', streaming: false, modelDiscovery: true },
  llama: { text: true, jsonMode: 'prompted', streaming: false, modelDiscovery: true },
};

// A model id only belongs to a provider when it starts with one of these; anything else is some other
// provider's model name leaking in from a caller and gets replaced by this provider's configured/default model.
const MODEL_PREFIXES = {
  deepseek: ['deepseek'],
  claude: ['claude'],
  openai: ['gpt', 'chatgpt', 'o1', 'o3', 'o4'],
  gemini: ['gemini'],
  grok: ['grok'],
  llama: ['llama', 'meta-llama', 'meta/'],
};

export class AiProviderError extends Error {
  constructor(code, message, { status, retryable = false, details, kind } = {}) {
    super(message);
    this.name = 'AiProviderError';
    this.code = code; // 'no_key' | 'timeout' | 'upstream'
    // Finer class for the UI: 'auth' | 'quota' | 'rate_limit' | 'model' | 'context' | 'bad_request' | 'unavailable'
    this.kind = kind || code;
    this.retryable = retryable;
    if (status !== undefined) this.status = status;
    if (details !== undefined) this.details = details;
  }
}

export const PROVIDER_LABELS = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  llama: 'Meta Llama',
  grok: 'Grok (xAI)',
  deepseek: 'DeepSeek',
  claude: 'Claude',
};

/** Turns an HTTP status + provider message into a stable error class the UI can explain. */
export function classifyAiFailure(status, message = '') {
  const text = String(message).toLowerCase();
  if (status === 402 || /insufficient[_ ](quota|balance|credit)|exceeded your current quota|credit balance|billing/.test(text)) {
    return 'quota';
  }
  if (status === 401 || status === 403 || /api key|apikey|unauthor|authentication|permission denied/.test(text)) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status === 404 || /model.*(not found|does not exist|not supported|unavailable)|unknown model/.test(text)) return 'model';
  if (/context (length|window)|maximum context|too many tokens|token limit/.test(text)) return 'context';
  if (status === 400) return 'bad_request';
  if (status >= 500) return 'unavailable';
  return 'upstream';
}

const redact = (text, key) => {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('[redacted]');
  return out
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/xai-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/gsk_[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/LLM\|[A-Za-z0-9_|-]{8,}/g, '[redacted]')
    .slice(0, 300);
};

/**
 * The content libraries in src/lib take an opaque `apiKey` option. It may be a plain key string (DeepSeek, the
 * historical meaning) or a credentials object { provider, apiKey, model, host } from ai-provider.js, so the
 * active provider travels with the key without changing any of those function signatures.
 */
export function normalizeAiCredentials(input) {
  if (input && typeof input === 'object') {
    const credentials = {
      provider: PROVIDERS.includes(input.provider) ? input.provider : 'deepseek',
      apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
      model: typeof input.model === 'string' ? input.model : '',
    };
    if (typeof input.host === 'string' && input.host) credentials.host = input.host;
    return credentials;
  }
  return { provider: 'deepseek', apiKey: typeof input === 'string' ? input.trim() : '', model: '' };
}

/**
 * Providers without a strict JSON mode may wrap the JSON in a code fence or add a sentence around it.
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

/** A model name only makes sense for the provider that owns it; anything else gets that provider's configured/default model. */
export function modelForProvider(provider, requested, configured) {
  const name = String(requested || '').trim();
  const owns = (MODEL_PREFIXES[provider] || []).some((prefix) => name.toLowerCase().startsWith(prefix));
  if (provider === 'deepseek') return owns ? name : DEFAULT_MODELS.deepseek;
  if (owns) return name;
  return String(configured || '').trim() || DEFAULT_MODELS[provider] || '';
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

function withSystem(turns, system) {
  return system ? [{ role: 'system', content: system }, ...turns] : [...turns];
}

function buildDeepSeekRequest({ apiKey, model, system, turns, temperature, maxTokens, json }) {
  const body = {
    model,
    messages: withSystem(turns, joinSystem(system, json)),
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

// OpenAI: newer models (GPT-5 and the o-series) reject `max_tokens` and a custom `temperature`, so the call uses
// `max_completion_tokens` and leaves temperature at the API default.
function buildOpenAiRequest({ apiKey, model, system, turns, maxTokens, json }) {
  const body = {
    model,
    messages: withSystem(turns, joinSystem(system, json)),
    max_completion_tokens: maxTokens,
  };
  if (json) body.response_format = { type: 'json_object' };
  return {
    url: OPENAI_URL,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body,
  };
}

// xAI's chat-completions route is OpenAI-compatible. Reasoning Grok models reject some sampling parameters,
// so only the token cap and JSON mode are sent.
function buildGrokRequest({ apiKey, model, system, turns, maxTokens, json }) {
  const body = {
    model,
    messages: withSystem(turns, joinSystem(system, json)),
    max_completion_tokens: maxTokens,
  };
  if (json) body.response_format = { type: 'json_object' };
  return {
    url: GROK_URL,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body,
  };
}

// Llama hosts speak the OpenAI chat-completions dialect. JSON is requested in the prompt (not response_format,
// whose support differs per host) and cleaned up with extractJsonText afterwards.
function buildLlamaRequest({ apiKey, model, system, turns, temperature, maxTokens, json, host }) {
  const base = LLAMA_HOSTS[resolveLlamaHost(host)].base;
  return {
    url: `${base}/chat/completions`,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: {
      model,
      messages: withSystem(turns, joinSystem(system, json)),
      temperature: clamp(temperature, 0.7, 0, 2),
      max_tokens: maxTokens,
    },
  };
}

// Gemini: the key travels in a header (never the URL, where it would end up in logs); the model is part of the path.
function buildGeminiRequest({ apiKey, model, system, turns, maxTokens, json }) {
  const body = {
    contents: turns.map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    })),
    generationConfig: { maxOutputTokens: maxTokens },
  };
  const sys = joinSystem(system, json);
  if (sys) body.systemInstruction = { parts: [{ text: sys }] };
  if (json) body.generationConfig.responseMimeType = 'application/json';
  return {
    url: `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body,
  };
}

function openAiStyleUsage(usage) {
  const prompt = Number(usage?.prompt_tokens) || 0;
  const completion = Number(usage?.completion_tokens) || 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: Number(usage?.total_tokens) || prompt + completion,
  };
}

function parseOpenAiStyle(data, model) {
  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  return {
    text: typeof content === 'string' ? content : '',
    usage: openAiStyleUsage(data?.usage),
    usageReported: Boolean(data?.usage),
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
    usageReported: Boolean(data?.usage),
    model: data?.model || model,
    finishReason: data?.stop_reason === 'max_tokens' ? 'length' : 'stop',
  };
}

function parseGemini(data, model) {
  const candidate = data?.candidates?.[0];
  const text = Array.isArray(candidate?.content?.parts)
    ? candidate.content.parts.filter((part) => typeof part?.text === 'string' && !part.thought).map((part) => part.text).join('')
    : '';
  const meta = data?.usageMetadata;
  const prompt = Number(meta?.promptTokenCount) || 0;
  const completion = (Number(meta?.candidatesTokenCount) || 0) + (Number(meta?.thoughtsTokenCount) || 0);
  return {
    text,
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: Number(meta?.totalTokenCount) || prompt + completion },
    usageReported: Boolean(meta),
    model: data?.modelVersion || model,
    finishReason: candidate?.finishReason === 'MAX_TOKENS' ? 'length' : 'stop',
    blockReason: data?.promptFeedback?.blockReason || (candidate?.finishReason === 'SAFETY' ? 'SAFETY' : ''),
  };
}

const ADAPTERS = {
  deepseek: { build: buildDeepSeekRequest, parse: parseOpenAiStyle },
  claude: { build: buildClaudeRequest, parse: parseClaude, cleanJson: true },
  openai: { build: buildOpenAiRequest, parse: parseOpenAiStyle },
  grok: { build: buildGrokRequest, parse: parseOpenAiStyle, cleanJson: true },
  llama: { build: buildLlamaRequest, parse: parseOpenAiStyle, cleanJson: true },
  gemini: { build: buildGeminiRequest, parse: parseGemini, cleanJson: true },
};

// Optional sink for per-call usage records. The server registers one (ai-usage.js); this module stays DB-free.
let usageRecorder = null;
export function setAiUsageRecorder(recorder) {
  usageRecorder = typeof recorder === 'function' ? recorder : null;
}

function record(entry) {
  if (!usageRecorder) return;
  try {
    const result = usageRecorder(entry);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    // Usage logging must never affect the AI call it describes.
  }
}

/**
 * One AI call against the chosen provider.
 * Input: `system` plus either `messages` (user/assistant turns, no system role) or `prompt` (one user turn).
 * Output: { text, usage:{prompt_tokens,completion_tokens,total_tokens,reported}, model, finishReason:'stop'|'length', provider }.
 * `module` / `requestType` / `meta` are optional labels for usage tracking only; they are never sent to the provider.
 */
export async function callAi({
  provider = 'deepseek',
  apiKey,
  model,
  configuredModel,
  host,
  system,
  messages,
  prompt,
  temperature,
  maxTokens,
  json = false,
  timeoutMs = 60000,
  signal,
  fetchImpl = fetch,
  module: moduleName,
  requestType,
  meta,
} = {}) {
  const active = PROVIDERS.includes(provider) ? provider : 'deepseek';
  const label = PROVIDER_LABELS[active];
  const key = String(apiKey || '').trim();
  const startedAt = Date.now();
  let resolvedModel = '';

  const usageBase = () => ({
    provider: active,
    model: resolvedModel,
    module: moduleName || '',
    requestType: requestType || (json ? 'json' : 'text'),
    meta: meta || null,
    durationMs: Date.now() - startedAt,
  });
  const fail = (error) => {
    record({ ...usageBase(), status: 'error', errorKind: error.kind, errorMessage: error.message, usage: null });
    return error;
  };

  if (!key) throw fail(new AiProviderError('no_key', `${label} API key is not configured.`));

  const turns = Array.isArray(messages) && messages.length
    ? messages.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') }))
    : [{ role: 'user', content: String(prompt ?? '') }];
  resolvedModel = modelForProvider(active, model, configuredModel);
  if (!resolvedModel) throw fail(new AiProviderError('no_model', `${label} has no model selected.`, { kind: 'model' }));
  const tokens = clamp(maxTokens, DEFAULT_MAX_TOKENS, 1, 64000);
  const adapter = ADAPTERS[active];
  const request = adapter.build({
    apiKey: key,
    model: resolvedModel,
    system,
    turns,
    temperature,
    maxTokens: tokens,
    json,
    host: host || serverLlamaHost,
  });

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
      throw fail(new AiProviderError('timeout', `${label} request timed out after ${timeoutMs}ms.`, { retryable: true }));
    }
    throw fail(new AiProviderError('upstream', `${label} network error: ${redact(error?.message, key)}`, {
      retryable: true,
      details: { network: true },
      kind: 'network',
    }));
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    const rawDetail = data?.error?.message || data?.error || data?.message;
    const detail = redact(typeof rawDetail === 'string' ? rawDetail : '', key);
    const kind = classifyAiFailure(response.status, detail);
    throw fail(new AiProviderError('upstream', `${label} API error ${response.status}${detail ? `: ${detail}` : ''}`, {
      status: response.status,
      // A quota/credit failure will not clear on retry even though some hosts answer it with a 429.
      retryable: retryable && kind !== 'quota',
      details: { status: response.status },
      kind,
    }));
  }
  if (!data || typeof data !== 'object') {
    throw fail(new AiProviderError('upstream', `${label} returned an unreadable response body.`, { retryable: true }));
  }

  const parsed = adapter.parse(data, resolvedModel);
  if (!parsed.text.trim()) {
    const why = parsed.blockReason ? ` (blocked: ${parsed.blockReason})` : parsed.finishReason === 'length' ? ' (the token limit was reached before any text)' : '';
    throw fail(new AiProviderError('upstream', `${label} returned an empty response${why}.`, { retryable: !parsed.blockReason }));
  }
  if (json && adapter.cleanJson) parsed.text = extractJsonText(parsed.text);
  delete parsed.blockReason;
  const usageReported = parsed.usageReported;
  delete parsed.usageReported;
  record({ ...usageBase(), status: 'ok', usage: parsed.usage, usageReported, model: parsed.model || resolvedModel });
  return { ...parsed, provider: active };
}

// Models that are not chat/text generators and so cannot be activated.
const NON_CHAT_MODEL = /embed|whisper|tts|dall-e|image|moderation|transcri|speech|audio|realtime|rerank|guard|vision-preview|imagen|veo|aqa/i;

/**
 * The provider's own model list (official model-discovery endpoint), reduced to [{ id, label }] sorted by id.
 * Throws AiProviderError like callAi does. Never returns the key.
 */
export async function listModels({ provider, apiKey, host, timeoutMs = 20000, fetchImpl = fetch } = {}) {
  const active = PROVIDERS.includes(provider) ? provider : '';
  if (!active) throw new AiProviderError('upstream', 'Unknown AI provider.');
  const label = PROVIDER_LABELS[active];
  const key = String(apiKey || '').trim();
  if (!key) throw new AiProviderError('no_key', `${label} API key is not configured.`);

  let url;
  let headers;
  if (active === 'claude') {
    url = CLAUDE_MODELS_URL;
    headers = { 'x-api-key': key, 'anthropic-version': CLAUDE_VERSION };
  } else if (active === 'gemini') {
    url = `${GEMINI_BASE}/models?pageSize=200`;
    headers = { 'x-goog-api-key': key };
  } else {
    url = {
      deepseek: DEEPSEEK_MODELS_URL,
      openai: OPENAI_MODELS_URL,
      grok: GROK_MODELS_URL,
      llama: `${LLAMA_HOSTS[resolveLlamaHost(host)].base}/models`,
    }[active];
    headers = { Authorization: `Bearer ${key}` };
  }

  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new AiProviderError('timeout', `${label} model list timed out after ${timeoutMs}ms.`, { retryable: true });
    }
    throw new AiProviderError('upstream', `${label} network error: ${redact(error?.message, key)}`, { retryable: true, kind: 'network' });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const rawDetail = data?.error?.message || data?.error || data?.message;
    const detail = redact(typeof rawDetail === 'string' ? rawDetail : '', key);
    throw new AiProviderError('upstream', `${label} API error ${response.status}${detail ? `: ${detail}` : ''}`, {
      status: response.status,
      retryable: response.status === 429 || response.status >= 500,
      kind: classifyAiFailure(response.status, detail),
    });
  }

  let items = [];
  if (active === 'gemini') {
    items = (Array.isArray(data?.models) ? data.models : [])
      .filter((item) => !Array.isArray(item?.supportedGenerationMethods) || item.supportedGenerationMethods.includes('generateContent'))
      .map((item) => ({ id: String(item?.name || '').replace(/^models\//, ''), label: item?.displayName || '' }));
  } else {
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
    items = list.map((item) => ({ id: String(item?.id || ''), label: item?.display_name || '' }));
  }
  return items
    .filter((item) => item.id && !NON_CHAT_MODEL.test(item.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}
