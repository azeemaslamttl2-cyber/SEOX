import { getSessionToken } from '../../lib/authSession.js';

/** fetch() with the signed-in session token. The token is only ever sent to this application's own server. */
export async function authenticatedFetch(input, init = {}) {
    const token = getSessionToken();
    if (!token) throw new Error('Please sign in to continue.');
    const headers = new Headers(init.headers || {});
    if (init.body && !headers.has('Content-Type') && !(init.body instanceof FormData)) {
        headers.set('Content-Type', 'application/json');
    }

    const origin = window.location.origin;
    if (new URL(String(input), origin).origin === origin) headers.set('Authorization', `Bearer ${token}`);
    return fetch(input, { ...init, headers });
}

export async function authenticatedJson(input, init = {}) {
    const response = await authenticatedFetch(input, init);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
    return data;
}
