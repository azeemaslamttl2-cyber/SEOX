// Results saved before runs were time-stamped get the row's save time, so a page can show "Last Run".
// Not for failed runs, or results annotated by a later failure: their save time is the failure's, not the run's.
export function withRunTime(result, savedEpochSeconds) {
  if (!result || typeof result !== 'object' || !Number(savedEpochSeconds)) return result;
  if (result.syncedAt || result.analyzedAt || result.generatedAt) return result;
  if (result.error || result.lastFailure || result.status === 'failed' || result.status === 'error') return result;
  return { ...result, syncedAt: new Date(Number(savedEpochSeconds) * 1000).toISOString() };
}
