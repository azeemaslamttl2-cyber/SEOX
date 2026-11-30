/**
 * The "keyword collection" gate for the writing step. Kept in its own tiny module so the semantic stage (which
 * enqueues the prompt job) and the prompt stage (which enforces its preconditions) share ONE rule without importing
 * each other.
 *
 * A topic is waiting for its keyword collection when the workflow scheduled the `keyword_sources` stage for it and the
 * collection has not been finalized yet. The stage writes a 'finalized' marker row (studio_keyword_sources) BEFORE it
 * reports done, so there is no window in which the stage looks finished but the gate is still closed (or the reverse).
 * Topics that never had the stage scheduled (runs started before this stage existed, or a deployment without it) are
 * never held back: existing behaviour is unchanged for them.
 */
export const KEYWORD_STAGE = 'keyword_sources';
export const FINALIZED_SOURCE = 'finalized';

/** True while the topic's keyword collection is scheduled but not finalized. */
export async function keywordCollectionPending(db, topicId) {
  const id = Number(topicId);
  if (!Number.isInteger(id) || id <= 0) return false;
  const scheduled = await db.queryOne("SELECT id FROM studio_run_stages WHERE topic_id = ? AND stage = 'keyword_sources' LIMIT 1", [id]);
  if (!scheduled) return false;
  const marker = await db.queryOne("SELECT id FROM studio_keyword_sources WHERE topic_id = ? AND source = 'finalized' LIMIT 1", [id]);
  return !marker;
}

export const KEYWORD_PENDING_MESSAGE = 'The keyword collection (Ubersuggest and Google Autocomplete suggestions) is not finished for this topic, so no prompt can be generated yet.';

const FLAGS = [['in_project', 'project'], ['in_topic', 'topic'], ['in_ubersuggest', 'ubersuggest'], ['in_autocomplete', 'autocomplete']];

/** The finalized keywords of a topic (priority order), each with the names of the sources that produced it. */
export async function loadCollectedKeywords(db, topicId, limit = 60) {
  const n = Math.max(1, Math.min(400, Number(limit) || 60));
  const rows = (await db.query(`SELECT keyword, primary_source, in_project, in_topic, in_ubersuggest, in_autocomplete FROM studio_topic_keywords WHERE topic_id = ? ORDER BY id ASC LIMIT ${n}`, [Number(topicId)])) || [];
  return rows.map((r) => ({ keyword: r.keyword, sources: FLAGS.filter(([col]) => Number(r[col]) === 1).map(([, name]) => name) }));
}
