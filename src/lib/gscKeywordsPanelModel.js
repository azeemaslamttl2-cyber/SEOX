import { describeFilterEmpty, describeSyncState } from './keywordIntelUi.js';

// Pure view selection for GscKeywordsPanel. Never throws; errors degrade to a muted notice.
export function selectPanelView({ projectId, loading = false, error = null, data = null } = {}) {
  if (!projectId) return { kind: 'idle' };
  if (error) return { kind: 'error', tone: 'muted', title: 'Search Console keywords are unavailable right now', body: '' };
  if (!data) return loading ? { kind: 'loading' } : { kind: 'idle' };
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (rows.length) return { kind: 'rows', rows, syncing: !!data.syncing };
  if (data.syncState === 'ready') return describeFilterEmpty();
  return describeSyncState(data.syncState, { syncing: !!data.syncing, lastSyncedAt: data.lastSyncedAt });
}
