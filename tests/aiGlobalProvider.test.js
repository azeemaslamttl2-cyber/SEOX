import test from 'node:test';
import assert from 'node:assert/strict';
import deepseekHandler from '../functions/_handlers/deepseek.js';
import openaiHandler from '../functions/_handlers/openai.js';
import { callDeepSeekContent } from '../src/lib/deepseekContent.js';
import { providerAccountMessage } from '../functions/_lib/studio-jobs.js';
import { StudioAiError } from '../functions/_lib/studio-ai.js';
import { onRequest as activeAiRoute } from '../functions/api/settings/ai-active.js';
import { PROVIDERS, PROVIDER_LABELS } from '../functions/_lib/ai-client.js';

// The requirement: the AI provider chosen once in global settings serves EVERY AI feature. These tests drive real
// entry points with each of the six providers "active" and check the request lands on that provider and no other.

const HOST = {
  openai: 'api.openai.com',
  gemini: 'generativelanguage.googleapis.com',
  llama: 'api.llama.com',
  grok: 'api.x.ai',
  deepseek: 'api.deepseek.com',
  claude: 'api.anthropic.com',
};

const reply = (provider, text) => {
  if (provider === 'claude') return { content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'end_turn' };
  if (provider === 'gemini') return { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } };
  return { choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
};

function recorder(provider, text = 'from the active provider') {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init?.headers || {} });
    return { ok: true, status: 200, json: async () => reply(provider, text) };
  };
  return { calls, fetchImpl };
}

const creds = (provider) => ({ provider, apiKey: `key-${provider}`, model: '' });

function run(handler, body, deps) {
  const res = {
    statusCode: 200, payload: undefined, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(p) { this.payload = p; return this; },
    end() { return this; },
  };
  return handler({ method: 'POST', body, headers: {} }, res, { requireAuthenticatedUser: async () => ({ uid: 'u1' }), ...deps }).then(() => res);
}

test('/api/deepseek (every content tool) is served by whichever provider is active', async () => {
  for (const provider of PROVIDERS) {
    const { calls, fetchImpl } = recorder(provider);
    const res = await run(deepseekHandler, { prompt: 'hi', action: 'contentTool', systemInstruction: 'SYS' }, {
      resolveAiCredentials: async () => creds(provider), fetchImpl,
    });
    assert.equal(res.statusCode, 200, provider);
    assert.equal(calls.length, 1, provider);
    assert.ok(calls[0].url.includes(HOST[provider]), `${provider} -> ${calls[0].url}`);
    assert.equal(res.payload.text, 'from the active provider', provider);
  }
});

test('/api/openai ignores any provider/key the browser sends and uses the active provider', async () => {
  for (const active of PROVIDERS) {
    for (const requested of ['openai', 'claude', 'gemini', 'deepseek', 'openrouter']) {
      const { calls, fetchImpl } = recorder(active);
      const res = await run(openaiHandler, { prompt: 'hi', provider: requested, apiKey: 'browser-key', model: 'gpt-4o' }, {
        resolveAiCredentials: async () => creds(active), fetchImpl,
      });
      assert.equal(res.statusCode, 200, `${active}/${requested}`);
      assert.equal(calls.length, 1, `${active}/${requested}`);
      assert.ok(calls[0].url.includes(HOST[active]), `${active}/${requested} -> ${calls[0].url}`);
      assert.ok(!JSON.stringify(calls[0]).includes('browser-key'), 'a browser-supplied key must never be forwarded');
    }
  }
});

test('the content libraries (outline, n-grams, entities, ...) follow the active provider', async () => {
  const realFetch = globalThis.fetch;
  try {
    for (const provider of PROVIDERS) {
      const { calls, fetchImpl } = recorder(provider, '{"ok":true}');
      globalThis.fetch = fetchImpl;
      const out = await callDeepSeekContent({ prompt: 'p', apiKey: creds(provider) });
      assert.equal(calls.length, 1, provider);
      assert.ok(calls[0].url.includes(HOST[provider]), `${provider} -> ${calls[0].url}`);
      assert.equal(out.text, '{"ok":true}', provider);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('with no key, the error names the active provider (not DeepSeek)', async () => {
  for (const provider of PROVIDERS.filter((p) => p !== 'deepseek')) {
    await assert.rejects(
      () => callDeepSeekContent({ prompt: 'p', apiKey: { provider, apiKey: '', model: '' } }),
      (error) => error.message.startsWith(`${PROVIDER_LABELS[provider]} API is not configured`) && !/DeepSeek/.test(error.message),
      provider
    );
  }
});

test('Studio pauses with the right provider name and advice for any provider', () => {
  for (const provider of PROVIDERS) {
    const label = PROVIDER_LABELS[provider];
    const quota = providerAccountMessage(new StudioAiError('upstream', `${label} API error 429: You exceeded your current quota`, { status: 429, provider, kind: 'quota' }));
    assert.match(quota, new RegExp(`^${label.replace(/[()]/g, '\\$&')}: You exceeded your current quota\\. Studio is paused\\. Add credit to the ${label.replace(/[()]/g, '\\$&')} account`), provider);
    const auth = providerAccountMessage(new StudioAiError('upstream', `${label} API error 401: bad key`, { status: 401, provider, kind: 'auth' }));
    assert.match(auth, /Check the .* API key in Settings, then press Resume/, provider);
  }
  // Not an account problem: Studio keeps its normal retry behaviour.
  assert.equal(providerAccountMessage(new StudioAiError('upstream', 'Claude API error 529: overloaded', { status: 529, provider: 'claude', kind: 'unavailable' })), null);
  assert.equal(providerAccountMessage(new StudioAiError('upstream', 'OpenAI API error 429: slow down', { status: 429, provider: 'openai', kind: 'rate_limit' })), null);
  // The original DeepSeek and Claude wording is unchanged.
  assert.equal(
    providerAccountMessage(new StudioAiError('upstream', 'DeepSeek API error 402: Insufficient Balance', { status: 402 })),
    'DeepSeek: Insufficient Balance. Studio is paused. Add credit to the DeepSeek account, then press Resume.'
  );
});

test('GET /api/settings/ai-active tells any signed-in user which provider is in use, and never a key', async () => {
  const call = (deps) => activeAiRoute({ request: new Request('http://x/api/settings/ai-active'), env: {} }, deps);
  for (const provider of PROVIDERS) {
    const res = await call({ requireUser: async () => ({ uid: 'u1' }), resolveAiCredentials: async () => ({ provider, apiKey: 'sk-very-secret', model: 'm-1' }) });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { provider, label: PROVIDER_LABELS[provider], model: 'm-1', configured: true });
    assert.ok(!JSON.stringify(body).includes('sk-very-secret'));
  }
  const unconfigured = await (await call({ requireUser: async () => ({ uid: 'u1' }), resolveAiCredentials: async () => ({ provider: 'grok', apiKey: '', model: '' }) })).json();
  assert.equal(unconfigured.configured, false);
  const anonymous = await call({ requireUser: async () => { throw Object.assign(new Error('Unauthorized'), { status: 401 }); } });
  assert.equal(anonymous.status, 401);
});

import { callStudioAi } from '../functions/_lib/studio-ai.js';

test('Studio automatic operations (callStudioAi) follow the active provider and record it in the ledger', async () => {
  const schema = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };
  for (const provider of PROVIDERS) {
    const { calls, fetchImpl } = recorder(provider, '{"title":"t"}');
    const rows = [];
    const out = await callStudioAi({
      env: {}, user: { id: 7 }, projectId: 'p1', feature: 'studio.test', system: 'SYS', data: { a: 1 }, schema,
      deps: {
        fetch: fetchImpl,
        sleep: async () => {},
        resolveCredentials: async () => creds(provider),
        db: { insert: async (sql, params) => { rows.push({ sql, params }); } },
      },
    });
    assert.deepEqual(out.json, { title: 't' }, provider);
    assert.equal(out.provider, provider);
    assert.equal(calls.length, 1, provider);
    assert.ok(calls[0].url.includes(HOST[provider]), `${provider} -> ${calls[0].url}`);
    assert.ok(rows[0].params.includes(provider), `ledger records ${provider}`);
    // a price is only estimated for providers whose list price is known; nobody borrows another provider's price
    const metadata = JSON.parse(rows[0].params[rows[0].params.length - 1]);
    if (['deepseek', 'claude'].includes(provider)) assert.equal(typeof metadata.cost_usd_estimate, 'number', provider);
    else assert.equal(metadata.cost_usd_estimate, null, provider);
  }
});

test('Studio does not retry a 429 that means "out of quota"', async () => {
  const schema = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } };
  let attempts = 0;
  await assert.rejects(
    () => callStudioAi({
      env: {}, user: { id: 7 }, projectId: 'p1', feature: 'studio.test', system: 'SYS', data: {}, schema, retries: 2,
      deps: {
        fetch: async () => { attempts += 1; return { ok: false, status: 429, json: async () => ({ error: { message: 'You exceeded your current quota, please check your plan and billing details.' } }) }; },
        sleep: async () => {},
        resolveCredentials: async () => creds('openai'),
        db: { insert: async () => {} },
      },
    }),
    (error) => error.name === 'StudioAiError' && error.kind === 'quota' && error.provider === 'openai'
  );
  assert.equal(attempts, 1, 'a quota failure must not be retried');
});

import fs from 'node:fs';

test('every Content Creation module shows the active provider: the shared top bar renders the badge', () => {
  const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.match(read('src/layouts/ContentLayout.jsx'), /ContentTopBar/);
  const topBar = read('src/components/content/ContentTopBar.jsx');
  assert.match(topBar, /import ActiveAiBadge/);
  assert.match(topBar, /<ActiveAiBadge \/>/);
  // every module in the sidebar group has a breadcrumb title in that bar
  for (const route of ['ai-helper', 'outline', 'entities-extractor', 'entities-generator', 'ngrams', 'nlp', 'grammar', 'unique-ngrams', 'skip-gram', 'optimization', 'watermark-remover', 'semantic-generator', 'content-analyzer']) {
    assert.ok(topBar.includes(`"/content/${route}"`), `${route} has a title in the shared bar`);
  }
  // the badge reads the endpoint the server decides from, and offers no way to pick a provider
  const badge = read('src/components/content/ActiveAiBadge.jsx');
  assert.match(badge, /useActiveAi/);
  assert.doesNotMatch(badge, /<select|onChange|setProvider/);
});

test('every AI request in the Content Writer goes through aiFetch, so a refused request is shown, never swallowed', () => {
  const source = fs.readFileSync(new URL('../src/pages/content/SemanticContentWriter.jsx', import.meta.url), 'utf8');
  assert.equal([...source.matchAll(/(^|[^A-Za-z])fetch\(\s*'\/api\/connect-deepseek'/g)].length, 0, 'a raw fetch to the AI endpoint bypasses the error alert');
  assert.ok([...source.matchAll(/aiFetch\('\/api\/connect-deepseek'/g)].length >= 14);
  assert.match(source, /role="alert"[\s\S]{0,400}The AI request to \{activeAi\.label\} failed/);
  assert.match(source, /import \{ readAiError \} from '\.\.\/\.\.\/lib\/aiRequest\.js'/);
});

test('the Content Writer can finish a hand-written article when the AI provider is unavailable', () => {
  const source = fs.readFileSync(new URL('../src/pages/content/SemanticContentWriter.jsx', import.meta.url), 'utf8');
  // Finish no longer needs an AI-set title: it needs a title OR article text one can be derived from
  assert.match(source, /disabled=\{\(currentStep === 13 && !showWordCount && !canFinishArticle\(\{ articleTitle, content, mainKeyword \}\)\)/);
  assert.doesNotMatch(source, /disabled=\{\(currentStep === 13 && !showWordCount && !articleTitle\.trim\(\)\)/);
  // ...and it saves immediately and only leaves once that worked
  const finish = source.slice(source.indexOf('const finishArticle = async'), source.indexOf("navigate('/content/semantic-writer');\n    };", source.indexOf('const finishArticle = async')));
  assert.ok(finish.includes('await updateContentWriterProfile'), 'saves now, not after a debounce');
  assert.ok(finish.indexOf('await updateContentWriterProfile') < finish.length && /catch \(e\) \{[\s\S]*return;/.test(finish), 'a failed save keeps the writer on the page');
  assert.match(source, /onClick=\{currentStep === 13 && !showWordCount \? finishArticle : nextStep\}/);
  // the footer reports the real save outcome
  assert.doesNotMatch(source, />Auto-saved to local database</);
  assert.match(source, /saveStatus\.state === 'error'[\s\S]{0,400}Not saved:/);
  // a pasted article gets a score without AI
  assert.match(source, /localKeywordScore\(articlePlainText\(content\), allAutoSuggestKeywords\)/);
});
