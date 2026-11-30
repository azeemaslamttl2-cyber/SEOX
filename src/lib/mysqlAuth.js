const AUTH_API_BASE = '/api/auth';

async function requestAuth(path, body, { token, method = 'POST' } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const init = { method, headers };
  if (method !== 'GET') init.body = JSON.stringify(body);
  const response = await fetch(`${AUTH_API_BASE}${path}`, init);

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    const message = payload.error || payload.message || 'Authentication failed';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  return payload;
}

export async function registerUser({ email, password, displayName }) {
  return requestAuth('/register', { email, password, displayName });
}

export async function signIn({ email, password }) {
  return requestAuth('/login', { email, password });
}

export async function logout() {
  return requestAuth('/logout', {});
}

export async function resetPassword(email) {
  return requestAuth('/password-reset', { email });
}

export async function passkeyLoginOptions() {
  return requestAuth('/passkey/login/options', {});
}

export async function passkeyLoginVerify({ response, challengeToken }) {
  return requestAuth('/passkey/login/verify', { response, challengeToken });
}

export async function passkeyRegisterOptions(token) {
  return requestAuth('/passkey/register/options', {}, { token });
}

export async function passkeyRegisterVerify({ response, challengeToken }, token) {
  return requestAuth('/passkey/register/verify', { response, challengeToken }, { token });
}

export async function fetchProfile(token) {
  return requestAuth('/profile', undefined, { token, method: 'GET' });
}

export async function saveProfile(input, token) {
  return requestAuth('/profile', input, { token });
}
