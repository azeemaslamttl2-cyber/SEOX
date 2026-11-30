/**
 * Ownership checks shared by every Studio endpoint. A foreign or unknown project is always a 404
 * (never 403) so the existence of other users' projects is not leaked.
 */
import { defaultDb, ready } from './studio-store.js';

export class StudioError extends Error {
  constructor(message, status = 500, code = null) {
    super(message);
    this.name = 'StudioError';
    this.status = status;
    if (code) this.code = code;
  }
}

const OWNED_SQL = 'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1';

/** Resolves when `userId` owns `projectId`; otherwise throws StudioError(404). */
export async function assertProjectAccess(db = defaultDb, userId, projectId) {
  await ready(db);
  if (!userId || !projectId || String(projectId).length > 255) throw new StudioError('Project not found.', 404);
  const row = await db.queryOne(OWNED_SQL, [userId, projectId]);
  if (!row) throw new StudioError('Project not found.', 404);
}
