// First-time automatic AI suggestions.
//
// When a tool result is saved for a project (today: the Search Console snapshot) and the project has NO saved
// analysis for that module yet, generate one in the background and store it in ai_analyses. Once an analysis
// exists this never runs again for that module: the page keeps showing the saved one until the user clicks
// Generate / Regenerate. Never throws and never blocks the save that triggered it.

import { getLatestAnalysis } from './repository.js';
import { generateSuggestions } from './service.js';

// After a failed attempt (no key, model error, invalid output) wait before trying again, so a dashboard that
// re-saves its snapshot every few minutes does not hammer the AI provider.
export const RETRY_COOLDOWN_MS = 15 * 60 * 1000;
const lastFailure = new Map();

export function resetAutoGenerateCooldown() {
  lastFailure.clear();
}

export async function autoGenerateSuggestions({
  user,
  projectId,
  project,
  moduleId,
  env,
  db,
  generate = generateSuggestions,
  getLatest = getLatestAnalysis,
  now = Date.now(),
}) {
  try {
    if (!user?.id || !projectId || !moduleId) return { started: false, reason: 'invalid' };

    const key = `${user.id}:${projectId}:${moduleId}`;
    const failedAt = lastFailure.get(key);
    if (failedAt && now - failedAt < RETRY_COOLDOWN_MS) return { started: false, reason: 'cooldown' };

    // Anything already saved (even an old one) wins: only the user regenerates.
    const existing = await getLatest(db, user.id, projectId, moduleId);
    if (existing) return { started: false, reason: 'exists' };

    const result = await generate({ user, projectId, project, moduleId, env, db });
    if (result?.status === 'ok') {
      lastFailure.delete(key);
      return { started: true, status: 'ok' };
    }
    // 'busy' means another run is already producing it; 'no_data' means nothing to analyse yet.
    if (result?.status !== 'busy') lastFailure.set(key, now);
    return { started: false, reason: result?.status || 'failed' };
  } catch (error) {
    console.error('[ai-suggestions] auto-generate failed:', String(error?.code || error?.message || 'error').slice(0, 120));
    return { started: false, reason: 'error' };
  }
}
