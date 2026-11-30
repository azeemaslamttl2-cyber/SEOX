import { LIGHT_FLAG } from './projectDataKeys.js';

/**
 * Whether CrawlContext may write a project's crawl state to the server.
 *
 * Only a state produced by a crawl in this browser session is written. A
 * state that was READ - from the server list, a lazily loaded full crawl,
 * IndexedDB or localStorage - is never written back: for a project the server
 * knows (every project in the signed-in inventory) a stale browser copy would
 * otherwise overwrite the server's crawl about a second after page load, and
 * a light list copy (newest rows only) would replace the full one.
 *
 * @param state  { status, stats } of the selected project
 * @param hydrated  true when `state` is exactly an object read at hydration or
 *                  by the lazy full-crawl load (not produced by this session)
 * @param serverHasProject  the project exists on the server (default true:
 *                  the crawl side only flushes projects of the inventory)
 */
export function shouldFlushCrawlState(state, { hydrated = false, serverHasProject = true } = {}) {
  if (!state || !(Number(state?.stats?.crawledCount) > 0)) return false;
  if (state.stats[LIGHT_FLAG] === true) return false;
  if (hydrated && serverHasProject) return false;
  return true;
}
