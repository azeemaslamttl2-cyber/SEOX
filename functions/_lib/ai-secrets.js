// At-rest encryption for AI provider API keys held in admin_settings.
//
// A stored secret looks like  enc1:<KEY_NAME>:<v1.iv.ciphertext>  where KEY_NAME is the environment variable whose
// key sealed it. Recording the key name means the sealing key can be rotated to a new variable later without
// orphaning values that were sealed with the old one. Values without the prefix are legacy plaintext and are
// still read as-is, so enabling encryption never breaks an install that already has a key saved.
//
// Key choice: AI_KEY_ENCRYPTION_KEY if set, otherwise GBP_TOKEN_ENCRYPTION_KEY (already provisioned wherever the
// Business Profile integration runs). Generate a dedicated one with `openssl rand -base64 32`.
//
// The environment the settings code receives is not reliable: under `vite preview` process.env does not contain the
// .env values (handlers get them from loadDevApiEnv()), and getAdminSetting() is often called with bare
// process.env. So the key is looked up in the given env, then process.env, then the .env file next to the app.

import fs from 'node:fs';
import path from 'node:path';
import { decryptWithKey, encryptWithKey } from './secret-crypto.js';

const PREFIX = 'enc1:';
const KEY_NAMES = ['AI_KEY_ENCRYPTION_KEY', 'GBP_TOKEN_ENCRYPTION_KEY'];

let envFileCache; // undefined = not read yet

function readEnvFile() {
  if (envFileCache !== undefined) return envFileCache;
  envFileCache = {};
  try {
    const text = fs.readFileSync(path.join(process.cwd(), '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (!match || !KEY_NAMES.includes(match[1])) continue;
      envFileCache[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  } catch {
    // No readable .env: only the given env / process.env can supply the key.
  }
  return envFileCache;
}

/** Test hook: forget the cached .env contents. */
export function resetSecretEnvCache() {
  envFileCache = undefined;
}

function lookupKey(name, env) {
  return String(env?.[name] || process.env[name] || readEnvFile()[name] || '').trim();
}

/** The env to hand secret-crypto: just the key variables, resolved from every place they can live. */
function cryptoEnv(env) {
  const out = {};
  for (const name of KEY_NAMES) {
    const value = lookupKey(name, env);
    if (value) out[name] = value;
  }
  return out;
}

export function isSealedSecret(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function sealingKeyAvailable(env) {
  return KEY_NAMES.some((name) => Boolean(lookupKey(name, env)));
}

/** Encrypts `plaintext`. Throws (status 500) when no sealing key is configured. */
export async function sealSecret(plaintext, env) {
  const resolved = cryptoEnv(env);
  const keyName = KEY_NAMES.find((name) => resolved[name]);
  if (!keyName) {
    const error = new Error(
      'No encryption key is configured, so API keys cannot be stored safely. Set AI_KEY_ENCRYPTION_KEY (openssl rand -base64 32) and restart.'
    );
    error.status = 500;
    throw error;
  }
  const payload = await encryptWithKey(resolved, keyName, plaintext, 'AI provider key');
  return `${PREFIX}${keyName}:${payload}`;
}

/** Decrypts a sealed value; anything without the prefix is returned unchanged (legacy plaintext). */
export async function openSecret(stored, env) {
  if (!isSealedSecret(stored)) return stored;
  const rest = stored.slice(PREFIX.length);
  const split = rest.indexOf(':');
  const keyName = rest.slice(0, split);
  if (split < 0 || !KEY_NAMES.includes(keyName)) throw new Error('Unrecognised sealed secret format.');
  return decryptWithKey(cryptoEnv(env), keyName, rest.slice(split + 1), 'AI provider key');
}
