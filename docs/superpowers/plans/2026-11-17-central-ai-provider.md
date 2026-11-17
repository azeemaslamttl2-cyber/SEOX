# Central AI Provider (DeepSeek / Claude) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One admin setting (`ai_provider` = `deepseek` | `claude`) controls which AI provider every AI feature in the project uses, with all provider HTTP calls living in one service.

**Architecture:** A pure transport module (`ai-client.js`, no DB imports, bundle-safe) speaks both the DeepSeek chat-completions API and the Claude Messages API and returns one normalized result. A resolver module (`ai-provider.js`) reads the active provider and credentials from the existing `admin_settings` store (`app-settings.js`). Every existing DeepSeek call site is rewritten to call `callAi()`; prompts, parsing and workflows are untouched. No new table, no new endpoint: the new settings ride `/api/settings/general`.

**Tech Stack:** Node ESM, Cloudflare Pages Functions + Vite dev handlers, MySQL `admin_settings`, React settings page, `node --test`.

**Spec:** Agreed in conversation 2026-11-17 (summarised in "Decisions" below). No separate design file.

## Decisions (from the user)

- Both DeepSeek and Claude fully work; exactly **one** is active; **no fallback** between them.
- The setting is **project-wide** (one value for the whole system), configured by an admin in Settings.
- Credentials are configurable through admin settings.
- Every AI feature must follow the active provider automatically. No hardcoded `api.deepseek.com` outside the central service.
- "If both are enabled, a clear rule": impossible by construction, because the setting is a single enum. Unset/invalid value means `deepseek` (keeps existing installs working).

Calls by me (override if wrong): DeepSeek keeps its existing per-user key -> `DEEPSEEK_API_KEY` env resolution; Claude key is one admin-level key (`claude_api_key`, env fallback `CLAUDE_API_KEY` then `ANTHROPIC_API_KEY`); default Claude model `claude-sonnet-5-5`, admin-editable (`claude_model`).

## Global Constraints

- Claude endpoint: `POST https://api.anthropic.com/v1/messages`, headers `x-api-key`, `anthropic-version: 2023-06-01`, `content-type: application/json`; `system` is a top-level string; `max_tokens` is required; temperature clamped to 0..1.
- DeepSeek endpoint: `POST https://api.deepseek.com/chat/completions`, default model `deepseek-chat`.
- Setting keys in `admin_settings`: `ai_provider`, `claude_api_key` (secret), `claude_model`. Valid `ai_provider` values: `deepseek`, `claude`.
- `api.deepseek.com` and `api.anthropic.com` appear in exactly one source file: `functions/_lib/ai-client.js`.
- Secrets are never logged, never returned to the browser, and are redacted from error messages.
- `ai-client.js` must not import MySQL or any Node-only module (it is reachable from `src/lib/deepseekContent.js`, which Vite bundles for the browser).
- Normalized `usage` uses DeepSeek field names: `{ prompt_tokens, completion_tokens, total_tokens }` for both providers, so existing consumers keep working.
- Existing tests keep passing; where a test asserted the DeepSeek URL/shape it is updated to go through the central client, not deleted.
- `seox-main/` is a stale duplicate tree; out of scope.
- Do not commit unless the user asks.

## Review Focus

- A `deepseek-*` model name (e.g. `studio-settings.js` default `deepseek-chat`) reaches Claude, or a `claude-*` name reaches DeepSeek: expected the provider default is used instead of a 400/404. (Task 1)
- Claude returns `stop_reason: "max_tokens"`: expected `finishReason: 'length'` so truncated-JSON repair logic in `studio-ai.js` still triggers. (Task 1, 3)
- JSON mode on Claude (no `response_format`): expected fenced or chatty JSON still parses with existing parsers. (Task 1)
- Claude active but no Claude key: expected an error naming Claude ("Claude API is not configured. Add the key in Settings > AI Provider."), never a silent switch to DeepSeek. (Task 2)
- Activating Claude via the settings API without any Claude key: expected 400. Provider value other than the two valid ones: expected 400. (Task 2)
- Settings cache (60 s per process): after saving, the saving process sees the change immediately; other workers within 60 s. Documented, not worked around. (Task 2)
- Empty/blank assistant content from either provider: expected a consistent `AiProviderError` (`upstream`), not `undefined`. (Task 1)

## File Structure

- Create `functions/_lib/ai-client.js`: transport, normalization, model mapping, errors. Only file with provider URLs.
- Create `functions/_lib/ai-provider.js`: `getActiveProvider`, `resolveAiCredentials`, `resolveAiApiKey`, not-configured messages.
- Modify `functions/_lib/deepseek-key.js`: becomes a thin back-compat re-export layer over `ai-provider.js`.
- Modify `functions/_lib/app-settings.js`, `functions/api/settings/general.js`: new settings + validation.
- Modify the call sites listed in Tasks 3 and 4.
- Create `src/pages/settings/panels/AiProviderPanel.jsx`; modify `settingsCatalog.js`, `SettingsPage.jsx`.
- Create `tests/aiClient.test.js`, `tests/aiProvider.test.js`, `tests/aiProviderSettings.test.js`, `tests/noDirectProviderCalls.test.js`.

---

### Task 1: Transport client `ai-client.js`

**Files:**
- Create: `functions/_lib/ai-client.js`
- Test: `tests/aiClient.test.js`

**Interfaces:**
- Produces:
  - `export const PROVIDERS = ['deepseek', 'claude']`
  - `export const DEFAULT_MODELS = { deepseek: 'deepseek-chat', claude: 'claude-sonnet-5-5' }`
  - `export class AiProviderError extends Error { code: 'no_key'|'timeout'|'upstream'; status?: number; retryable: boolean; details?: object }`
  - `export function modelForProvider(provider, requested, configured?): string` returns `requested` only if it belongs to the provider (`deepseek*` for deepseek, `claude*` for claude), else `configured` (Claude only) else the provider default.
  - `export async function callAi({ provider, apiKey, model, system, messages, prompt, temperature, maxTokens, json, timeoutMs = 60000, signal, fetchImpl = fetch }): Promise<{ text: string, usage: {prompt_tokens, completion_tokens, total_tokens}, model: string, finishReason: 'stop'|'length', provider }>`
    - Input is `system` plus either `messages` (`[{role:'user'|'assistant', content}]`, no system role) or `prompt` (one user turn).
    - `json: true` -> DeepSeek: `response_format: {type:'json_object'}` and "Return valid JSON only." appended to the system text; Claude: the same sentence appended to `system`.
    - Throws `AiProviderError` with `no_key` when `apiKey` is empty; `timeout` on abort/timeout (retryable); `upstream` on non-2xx (`status` set, `retryable` true for 429/5xx) and on empty content. Messages are redacted of `apiKey` and `sk-...` patterns, max 300 chars.

- [ ] **Step 1: Write failing tests in `tests/aiClient.test.js`** (inject `fetchImpl`):
  - `deepseek request shape`: URL `https://api.deepseek.com/chat/completions`, `Authorization: Bearer k`, body has `model:'deepseek-chat'`, system message first, `response_format` present only when `json:true`.
  - `claude request shape`: URL `https://api.anthropic.com/v1/messages`, headers `x-api-key:'k'` and `anthropic-version:'2023-06-01'`, body has top-level `system`, `max_tokens` (default 4096 when omitted), no `response_format`, `temperature` clamped (input `1.7` -> `1`).
  - `claude result normalization`: response `{content:[{type:'text',text:'a'},{type:'text',text:'b'}], usage:{input_tokens:3,output_tokens:4}, model:'claude-x', stop_reason:'max_tokens'}` -> `text 'ab'`, `usage {prompt_tokens:3, completion_tokens:4, total_tokens:7}`, `finishReason 'length'`.
  - `deepseek result normalization`: `finish_reason:'length'` -> `finishReason:'length'`; usage passed through.
  - `modelForProvider('claude','deepseek-chat')` -> `'claude-sonnet-5-5'`; with configured `'claude-opus-5-5'` -> that; `modelForProvider('deepseek','claude-sonnet-5-5')` -> `'deepseek-chat'`; matching names pass through.
  - `errors`: empty key -> `code 'no_key'`; 401 -> `upstream` status 401, `retryable false`; 429 -> `retryable true`; `{choices:[{message:{content:''}}]}` -> `upstream`; abort -> `timeout`; error text containing the key is redacted.
- [ ] **Step 2:** Run `node --test tests/aiClient.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `ai-client.js` per the Interfaces block. Keep it dependency-free (global `fetch`, `AbortSignal.timeout`).
- [ ] **Step 4:** Run `node --test tests/aiClient.test.js`. Expected: PASS.

---

### Task 2: Settings + resolver

**Files:**
- Modify: `functions/_lib/app-settings.js` (SETTING_DEFINITIONS), `functions/api/settings/general.js` (`validate`, POST), `functions/_lib/deepseek-key.js`
- Create: `functions/_lib/ai-provider.js`
- Test: `tests/aiProvider.test.js`, `tests/aiProviderSettings.test.js` (follow `tests/appSettings.test.js` style for DB stubbing)

**Interfaces:**
- Consumes: Task 1 `PROVIDERS`, `DEFAULT_MODELS`.
- Produces in `ai-provider.js`:
  - `getActiveProvider(env = process.env): Promise<'deepseek'|'claude'>`: reads `ai_provider` via `getAdminSetting`; anything other than `claude` returns `'deepseek'`.
  - `resolveAiCredentials(user, env): Promise<{ provider, apiKey, model }>`: `deepseek` -> existing `resolveDeepSeekApiKey` logic (per-user row, then `DEEPSEEK_API_KEY`), model `DEFAULT_MODELS.deepseek`; `claude` -> `getAdminSetting('claude_api_key')`, model = `claude_model` setting or default. `apiKey` is `''` when missing. Never throws for a missing key; DB errors other than `ER_NO_SUCH_TABLE` propagate as today.
  - `resolveAiApiKey(user, env): Promise<string>`: `(await resolveAiCredentials(...)).apiKey`.
  - `aiNotConfiguredMessage(provider): string`: `'DeepSeek API is not configured. Please configure it from DeepSeek Settings.'` (existing text) / `'Claude API is not configured. Add the key in Settings > AI Provider.'`
- `deepseek-key.js` keeps exporting `resolveDeepSeekApiKey` (now = `resolveAiApiKey`, so existing injections in tests and callers follow the active provider) and `DEEPSEEK_NOT_CONFIGURED`; add `export const AI_NOT_CONFIGURED = aiNotConfiguredMessage` re-export for callers that need the provider-aware text.
- New definitions in `SETTING_DEFINITIONS`: `ai_provider` (group `ai`, non-secret, no env keys, label "Active AI provider"), `claude_api_key` (secret, envKeys `['CLAUDE_API_KEY','ANTHROPIC_API_KEY']`), `claude_model` (non-secret).

- [ ] **Step 1: Write failing tests.**
  - `aiProvider.test.js`: unset/garbage `ai_provider` -> `deepseek`; `claude` -> `claude`; claude credentials come from `claude_api_key` and fall back to env `CLAUDE_API_KEY` then `ANTHROPIC_API_KEY`; deepseek credentials still prefer the per-user row over env; `resolveAiApiKey` returns `''` when nothing is configured; `aiNotConfiguredMessage('claude')` text above.
  - `aiProviderSettings.test.js` (exercise `general.js` validation as exported or via `onRequest` with stubs, matching how `appSettings.test.js` tests it): `ai_provider: 'gpt'` -> 400 with error for key `ai_provider`; `ai_provider: 'claude'` with no stored/env/submitted Claude key -> 400; `'claude'` submitted together with `claude_api_key` -> saved; `'deepseek'` always accepted; `describeAppSettings` never returns the `claude_api_key` value (only `preview`).
- [ ] **Step 2:** Run both files. Expected: FAIL.
- [ ] **Step 3:** Add the three definitions; add `ai_provider` enum validation and the "claude needs a key" rule to `general.js` (the rule must consider keys in the same request and the currently resolved key, including env); create `ai-provider.js`; re-point `deepseek-key.js`.
- [ ] **Step 4:** Run `node --test tests/aiProvider.test.js tests/aiProviderSettings.test.js tests/appSettings.test.js`. Expected: PASS.

---

### Task 3: Migrate library call sites (JSON/structured callers)

**Files (modify):** `functions/_lib/studio-ai.js`, `functions/_lib/keyword-ai/deepseek.js`, `functions/_lib/deepseek-keywords.js`, `functions/_lib/gbp-ai.js`, `functions/_lib/jira-ai.js`; plus their existing tests (`tests/studioAi.test.js`, `tests/keywordAi.test.js`, `tests/kwRelevanceAi.test.js`, any gbp/jira AI tests) updated to the new seam.

**Interfaces:**
- Consumes: `callAi`, `AiProviderError`, `modelForProvider` (Task 1); `resolveAiCredentials` / `resolveAiApiKey` (Task 2).
- Produces: unchanged public signatures of each module (`callStudioAi`, `callDeepSeekJson`, `generateKeywordsWithDeepSeek`, gbp/jira generators). Each module resolves `{provider, apiKey}` once and passes both to `callAi`. Where a module takes an injected `fetch`/`doFetch`, forward it as `fetchImpl`.

- [ ] **Step 1: Update tests first** so they assert the active provider is honored: for each module, one test with `ai_provider=deepseek` (request goes to the DeepSeek URL, existing assertions unchanged) and one with `claude` (request goes to the Claude URL with `x-api-key`, result parsed identically from a Claude-shaped response).
- [ ] **Step 2:** Run the affected test files. Expected: new Claude cases FAIL.
- [ ] **Step 3:** Rewrite each call site to `callAi`, preserving prompts, temperatures, token limits, timeouts and error mapping:
  - `studio-ai.js`: keep retry/backoff/repair loop, `StudioAiError` codes and `validate`; map `AiProviderError.code` to existing codes (`no_key`, `timeout`, `upstream`) and `retryable`; truncation detection uses `finishReason === 'length'`; ledger `provider` column and price constants come from the active provider (DeepSeek `0.27/1.1`, Claude estimate constants defined next to them, marked as estimates); error text names the active provider instead of the literal "DeepSeek"; request `model` goes through `modelForProvider` (so `studio-settings.js` default `deepseek-chat` is safe under Claude).
  - `gbp-ai.js` / `jira-ai.js`: keep `status` mapping (401 stays 401, others 502, timeout 504); replace their private key resolvers (`resolveDeepSeekKey`, inline `deepseek_api_settings` query) with `resolveAiCredentials`.
  - `keyword-ai/deepseek.js`, `deepseek-keywords.js`: keep `tuneOutboundNetworking()` before the call; `json: true`.
- [ ] **Step 4:** Run `node --test tests/` for the touched files. Expected: PASS.

---

### Task 4: Migrate endpoints, handlers and content pipeline

**Files (modify):** `functions/_handlers/deepseek.js`, `functions/_handlers/openai.js` (deepseek + claude branches only), `functions/api/geo/ai-chat.js`, `functions/api/geo/ai-compatibility.js`, `functions/api/geo/llms-generator.js`, `functions/api/content/semantic-writer/editor.js`, `functions/api/content/ai-helper.js`, `functions/_lib/content-endpoint.js`, `functions/api/content/{ngrams,unique-ngrams,skip-gram,grammar,outline,optimization,entities-generator}.js`, `functions/api/keywords/{bucket,ai-research}.js`, `functions/_lib/{keyword-research-service,kw-relevance-ai,studio-keyword-analysis,studio-competitor-analysis,studio-semantic,studio-overview}.js`, `src/lib/deepseekContent.js`; tests: `tests/aiHelperDeepseekConfig.test.js`, `tests/deepseekSettingsPreview.test.js`, `functions/api/deepseek.test.js`, `functions/api/connect-deepseek.test.js`, `functions/api/content/*.test.js`, `tests/keywordResearch.test.js` as needed.

**Interfaces:**
- Consumes: Tasks 1-2.
- Produces: no new exports except `createContentEndpoint`'s `run(body, { apiKey, provider, env })` (adds `provider`, resolved by `resolveAiCredentials`; the `needsDeepSeek` option name is kept for compatibility).

- [ ] **Step 1: Update/add tests.**
  - `/api/deepseek` and `/api/connect-deepseek` handler: with `ai_provider=claude` the upstream request is the Claude URL and the response body still has `{ text, action, usage, model }`; `analyzeBacklinkTitles` still returns `{ results, success }`; with no Claude key the 500 message is the Claude not-configured text.
  - Content endpoints: with Claude active, the not-configured `reason` text is Claude's; with a key, the AI path runs through `callAi` (stub `fetchImpl`).
  - `openai.js`: body `provider:'deepseek'` or `'claude'` is served by the active provider via the central client; `openai`/`openrouter`/`gemini` branches unchanged.
- [ ] **Step 2:** Run the touched tests. Expected: new cases FAIL.
- [ ] **Step 3:** Rewrite:
  - Every duplicated key loader (`loadApiKey`, `loadDeepSeekKey`, `loadDeepSeekApiKey`, `resolveDeepSeekApiKeyForUser`) is deleted in favor of `resolveAiCredentials`; `ai-helper.js` keeps its 400 behavior and now uses `aiNotConfiguredMessage(provider)`.
  - Every `fetch('https://api.deepseek.com/...')` becomes `callAi(...)` preserving prompt text, temperature, max tokens, `response_format` need (`json`), timeouts, fallback behavior (`llms-generator`, `ai-compatibility` fall back to canned output on failure exactly as today).
  - `src/lib/deepseekContent.js` non-browser branch: use `callAi` with `provider` taken from options (default `'deepseek'`); services that forward `{ apiKey }` also forward `provider` (endpoints pass it from `createContentEndpoint`'s ctx). Replace the "You are DeepSeek acting as..." persona line with provider-neutral wording ("You are an expert semantic SEO content assistant."). Browser branch is unchanged (it calls `/api/deepseek`, which is now provider-aware).
  - Provider-specific user-facing strings in handlers ("DeepSeek API error", "DeepSeek API key not configured on server") become provider-aware.
- [ ] **Step 4:** Run `node --test`. Expected: all PASS (pre-existing unrelated failures, if any, are recorded before starting and reported, not hidden).

---

### Task 5: Admin UI

**Files:**
- Create: `src/pages/settings/panels/AiProviderPanel.jsx`
- Modify: `src/pages/settings/settingsCatalog.js`, `src/pages/settings/SettingsPage.jsx`, `src/pages/settings/useAppSettings.js` only if it filters keys
- Test: `tests/settingsTabs.test.js` (extend)

**Interfaces:**
- Consumes: the shared `useAppSettings()` state (`byKey`, `drafts`, `setDraft`, `save(keys)`, etc.) used by `AppCredentialsPanel`, over `/api/settings/general`.
- Produces: tab `{ id: 'ai-provider', label: 'AI Provider', panel: 'ai-provider' }` placed before the existing `deepseek` tab; `TAB_ALIASES` maps `ai` -> `ai-provider` (it currently maps to `deepseek`); the `deepseek` tab description is changed to say it holds the per-user DeepSeek key used when DeepSeek is the active provider. `AiProviderPanel` receives `state` like `AppCredentialsPanel`.

- [ ] **Step 1: Extend `tests/settingsTabs.test.js`:** `resolveTabId('ai')` and `('ai-provider')` -> `'ai-provider'`; `'deepseek'` still resolves to `'deepseek'`; the tab list contains `ai-provider`.
- [ ] **Step 2:** Run `node --test tests/settingsTabs.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement the panel using the existing `.settings-*` classes: two selectable provider cards (DeepSeek, Claude) showing which is Active and each one's "configured / not set" status (Claude from `claude_api_key`; DeepSeek from the existing `/api/deepseek-settings` GET like `DeepSeekPanel`); Claude API key (password input, clear checkbox) and Claude model (text, hint shows default `claude-sonnet-5-5`); one Save button calling `save(['ai_provider','claude_api_key','claude_model'])`; server field errors (e.g. "Add a Claude key before activating Claude") shown inline.
- [ ] **Step 4:** Run `node --test tests/settingsTabs.test.js` and `npm run build`. Expected: tests PASS, build succeeds.
- [ ] **Step 5:** Start the dev server (`npm run dev`), open `/settings/general?tab=ai-provider` as admin, switch to Claude with a bad key, then back to DeepSeek; confirm the saved state survives reload and the key is never shown in the page or network responses.

---

### Task 6: Guard test and end-to-end verification

**Files:**
- Create: `tests/noDirectProviderCalls.test.js`

- [ ] **Step 1: Write the guard test:** walk `functions/`, `src/`, `app/`, `server/` (skip `node_modules`, `seox-main`, `.wrangler`, `*.test.js`, `tests/`), read each `.js/.jsx/.mjs`, assert the strings `api.deepseek.com` and `api.anthropic.com` occur only in `functions/_lib/ai-client.js`; also assert no file other than `ai-provider.js`/`deepseek-key.js`/`deepseek-settings.js`/`ai-provider` tests queries `deepseek_api_settings`... except `deepseek-settings.js` (the per-user key CRUD) and `ai-provider.js`.
- [ ] **Step 2:** Run it. Expected: PASS if Tasks 3-4 left nothing behind; otherwise it lists the offending files; fix them.
- [ ] **Step 3:** Run the full suite `node --test`; record the result in the handoff.
- [ ] **Step 4: Manual verification with real keys (user-provided):** with Claude active, run one call per family - a content tool (e.g. Outline), keyword AI research, a GEO chat message, a Studio job, a GBP draft, a Jira AI summary - and confirm each succeeds and a request log/ledger shows provider `claude`. Switch back to DeepSeek and repeat one. Report which were actually run.

---

## Self-review notes

- Coverage: both providers + one switch (Tasks 1-2, 5); every call site (3-4, enforced by 6); admin-configurable credentials (2, 5); prompts/workflows preserved (3-4 constraints); only one active (enum + validation, 2).
- Out of scope, by design: `openai`/`openrouter`/`gemini` branches in `openai.js`, and the GEO "model checker" features that query ChatGPT/Gemini/Perplexity as products; they are not this system's own AI.
- Rollout: no migration needed; default stays DeepSeek. Deploy is a separate step under the existing standing procedure.
