/**
 * New-project kickoff for AI Content Studio. Called fire-and-forget from the project save path:
 * it never throws and the caller never awaits it. Ownership is checked via the studio settings
 * lookup (null when the user does not own the project); startRun is idempotent per project.
 */
import { defaultDb } from './studio-store.js';
import { getStudioSettings, saveStudioSettings, DEFAULT_PROMPT_RULES } from './studio-settings.js';
import { startRun } from './studio-workflow.js';
import './studio-handlers.js';

export async function maybeStartStudioRun({ db = defaultDb, env = {}, userId, projectId, deps = {} } = {}) {
  try {
    if (!userId || !projectId) return { started: false, reason: 'missing ids' };
    const settings = await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db });
    if (!settings) return { started: false, reason: 'project not found' };
    if (settings.autoStart === false) return { started: false, reason: 'auto start disabled' };
    const result = await (deps.startRun || startRun)({ db }, { userId, projectId, trigger: 'new_project' });
    // Brand-new project only (a run was just created): seed starter Prompt Rules before the prompt stage is reached.
    // Never re-seeds later, so rules the owner deleted or edited are not brought back.
    if (result?.created !== false && !(settings.promptRules || []).length) {
      try { await (deps.saveStudioSettings || saveStudioSettings)(userId, projectId, { promptRules: DEFAULT_PROMPT_RULES.map((r) => ({ ...r })) }, { db }); } catch { /* optional: rules can be added in settings */ }
    }
    return { started: true, created: result?.created !== false, runId: result?.run?.id ?? null };
  } catch (error) {
    const message = String(error?.message || error).replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 300);
    console.error('[studio-kickoff] failed:', message);
    return { started: false, error: message };
  }
}
