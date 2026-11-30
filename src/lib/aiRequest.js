// Turns a failed answer from one of the app's AI endpoints into a message a person can read.
//
// The Content Writer talks to /api/connect-deepseek (a legacy route NAME: the server answers with whichever provider is
// active in Settings > AI Integrations). When that provider refuses - no credit, a rejected key, a rate limit - the
// server passes its reason through in { error }. Without this the writer swallowed the failure and the button simply
// did nothing, so the reason was only visible in the browser's network tab.

/** Resolves to a readable message when `response` is a failure, or null when it succeeded. Never throws. */
export async function readAiError(response) {
  if (!response || response.ok) return null;
  let message = '';
  try {
    const body = await response.clone().json();
    message = typeof body?.error === 'string' ? body.error : typeof body?.message === 'string' ? body.message : '';
  } catch {
    // not JSON: fall back to the status below
  }
  return String(message || `The AI request failed (HTTP ${response.status}).`).replace(/\s+/g, ' ').trim().slice(0, 400);
}
