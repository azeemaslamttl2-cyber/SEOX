import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The whole point of the central AI provider setting: no feature may call an AI provider directly.
// Only functions/_lib/ai-client.js talks to any provider host (DeepSeek, Anthropic, OpenAI, Gemini, xAI, Llama hosts), so the admin's
// "Active AI provider" choice cannot be bypassed.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['functions', 'src', 'app', 'server'];
const SKIP_DIRS = new Set(['node_modules', 'seox-main', '.wrangler', 'dist', '.next']);
const ALLOWED = new Set(['functions/_lib/ai-client.js']);
const HOSTS = [
  'api.deepseek.com',
  'api.anthropic.com',
  'api.openai.com',
  'generativelanguage.googleapis.com',
  'api.x.ai',
  'api.llama.com',
  'api.groq.com',
  'api.together.xyz',
];
// deepseek_api_settings holds the per-user DeepSeek key: only its CRUD endpoint and the credential resolver read it.
const KEY_TABLE_ALLOWED = new Set(['functions/api/deepseek-settings.js', 'functions/_lib/ai-provider.js']);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (/\.(js|jsx|mjs|cjs)$/.test(entry.name) && !/\.test\.(js|jsx|mjs)$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

// Root-level config/entry files count too: vite.config.js serves API routes in production (vite preview).
const rootFiles = fs.readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(js|mjs|cjs)$/.test(entry.name) && !/^temp-/.test(entry.name))
  .map((entry) => path.join(root, entry.name));
const files = [...SCAN_DIRS.flatMap((dir) => walk(path.join(root, dir))), ...rootFiles];
const rel = (file) => path.relative(root, file).split(path.sep).join('/');

test('guard scans a real set of source files', () => {
  assert.ok(files.length > 200, `expected to scan the project, got ${files.length} files`);
  assert.ok(files.map(rel).includes('functions/_lib/ai-client.js'));
  assert.ok(files.map(rel).includes('vite.config.js'), 'root vite.config.js must be scanned');
});

test('only ai-client.js contains provider API hosts', () => {
  const offenders = [];
  for (const file of files) {
    if (ALLOWED.has(rel(file))) continue;
    const source = fs.readFileSync(file, 'utf8');
    for (const host of HOSTS) if (source.includes(host)) offenders.push(`${rel(file)} -> ${host}`);
  }
  assert.deepEqual(offenders, [], `direct provider calls outside the central client:\n${offenders.join('\n')}`);
});

test('the per-user DeepSeek key table is only read by its settings endpoint and the credential resolver', () => {
  const offenders = [];
  for (const file of files) {
    if (!rel(file).startsWith('functions/') || KEY_TABLE_ALLOWED.has(rel(file))) continue;
    if (fs.readFileSync(file, 'utf8').includes('deepseek_api_settings')) offenders.push(rel(file));
  }
  assert.deepEqual(offenders, [], `key lookups that bypass ai-provider.js:\n${offenders.join('\n')}`);
});

test('the central client really contains every provider host', () => {
  const source = fs.readFileSync(path.join(root, 'functions/_lib/ai-client.js'), 'utf8');
  for (const host of HOSTS) assert.ok(source.includes(host));
});

// A feature must never pick a provider's credentials for itself: the only code that may name a provider's key setting
// is the settings store, the credential resolver, the settings API and the settings catalog. Everything else asks
// resolveAiCredentials() for "the active provider's credentials".
const KEY_SETTING_PATTERN = /claude_api_key|openai_api_key|gemini_api_key|grok_api_key|llama_api_key|claude_model|ANTHROPIC_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY|XAI_API_KEY/;
const KEY_SETTING_ALLOWED = new Set([
  'functions/_lib/app-settings.js',
  'functions/_lib/ai-provider.js',
  'functions/api/settings/general.js',
  'src/pages/settings/settingsCatalog.js',
]);

test('provider key settings are only named by the settings store, the resolver, the settings API and the catalog', () => {
  const offenders = [];
  for (const file of files) {
    if (KEY_SETTING_ALLOWED.has(rel(file))) continue;
    if (KEY_SETTING_PATTERN.test(fs.readFileSync(file, 'utf8'))) offenders.push(rel(file));
  }
  assert.deepEqual(offenders, [], `code that reads a provider key itself instead of using the active provider:\n${offenders.join('\n')}`);
});

test('no browser code sends a provider choice or an API key to the AI endpoints', () => {
  const offenders = [];
  for (const file of files) {
    if (!rel(file).startsWith('src/')) continue;
    const source = fs.readFileSync(file, 'utf8');
    // A request body that names a provider/apiKey for /api/openai, /api/deepseek or /api/connect-deepseek.
    for (const match of source.matchAll(/fetch\(\s*['"`]\/api\/(openai|deepseek|connect-deepseek)['"`][\s\S]{0,400}?\)\s*;/g)) {
      if (/provider\s*:|apiKey\s*:/.test(match[0])) offenders.push(`${rel(file)} -> /api/${match[1]}`);
    }
  }
  assert.deepEqual(offenders, [], `browser code choosing its own provider/key:\n${offenders.join('\n')}`);
});
