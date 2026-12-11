// Autosave for Content Writer article states.
//
// One waiting save per article (a single shared timer used to drop the previous article's save on a quick switch),
// saves of one article never overlap, a failed save is kept for retry, and an unchanged article is not written.

/** The fields the editor itself manages: exactly what collectArticleState returns. */
export const STATE_KEYS = [
  'currentStep', 'mainKeyword', 'competitors', 'extractedOutlines', 'combinedOutline', 'competitorContent',
  'keywordData', 'excludedItems', 'selectedRules', 'aiInstructions', 'articleTitle', 'content', 'contentScore',
  'autoSuggestKeywords', 'aiPickedKeywords', 'checkedKeywords', 'aiGeneratedKeywords', 'keywordAiReview', 'grammarResults', 'skippedSteps', 'masterPrompt',
  'writerMode', 'headingWordCounts', 'kd', 'questionSuggestions',
];

/** Stored fields the editor does not manage (for example the AI Content Studio link), to be carried through saves. */
export function extraStateFields(stored) {
  if (!stored || typeof stored !== 'object') return {};
  return Object.fromEntries(Object.entries(stored).filter(([key]) => key !== 'currentArticleId' && !STATE_KEYS.includes(key)));
}

export function createArticleSaveQueue({
  save,
  delay = 3000,
  onStatus = () => {},
  timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
}) {
  const entries = new Map();

  const entryFor = (id) => {
    if (!entries.has(id)) entries.set(id, { pending: null, timer: null, saved: undefined, writing: undefined, chain: Promise.resolve() });
    return entries.get(id);
  };

  const stopTimer = (entry) => {
    if (entry.timer !== null) timers.clearTimeout(entry.timer);
    entry.timer = null;
  };

  function flush(id) {
    const entry = entryFor(id);
    stopTimer(entry);
    const run = entry.chain.then(async () => {
      const item = entry.pending;
      if (!item) return;
      entry.pending = null;
      entry.writing = item.json;
      onStatus({ id, state: 'saving' });
      try {
        await save(id, item.state);
        entry.saved = item.json;
        onStatus({ id, state: 'saved' });
      } catch (error) {
        // Keep it for a retry unless something newer is already waiting.
        if (!entry.pending) entry.pending = item;
        onStatus({ id, state: 'error', error });
        throw error;
      } finally {
        entry.writing = undefined;
      }
    });
    entry.chain = run.catch(() => {});
    return run;
  }

  return {
    flush,
    /** The stored copy already equals `state`: nothing to write until it differs. */
    markClean(id, state) {
      const entry = entryFor(id);
      stopTimer(entry);
      entry.pending = null;
      entry.saved = JSON.stringify(state);
    },
    schedule(id, state) {
      const entry = entryFor(id);
      const json = JSON.stringify(state);
      stopTimer(entry);
      // Compare with what will be stored once the running save finishes, not only with the last finished one.
      if (json === (entry.writing ?? entry.saved)) {
        entry.pending = null;
        return;
      }
      entry.pending = { state, json };
      entry.timer = timers.setTimeout(() => { entry.timer = null; flush(id).catch(() => {}); }, delay);
    },
    /** Drops anything waiting and resolves after a save already running, so a delete sent next is the last write. */
    cancel(id) {
      const entry = entryFor(id);
      stopTimer(entry);
      entry.pending = null;
      entry.saved = undefined;
      return entry.chain.then(() => { entry.pending = null; });
    },
  };
}
