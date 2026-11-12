/**
 * Bridge between AI Content Studio articles and the existing Semantic Writer editor (no second editor).
 *
 * The editor keeps its per-user documents in content_writer_profiles.profile_data under
 * `contentWriterArticles` (list) and `contentWriterStates_<id>` (state). patchMySqlDocument('project_data') REPLACES
 * the whole profile_data JSON with the object it is given (the editor client therefore does read -> merge -> write),
 * so every write here is a read-modify-write of the FULL profile that only touches those two keys.
 *
 * openInEditor  : Studio article (+ research, semantic results, approved prompt) -> editor state, idempotent, never
 *                 overwrites editor edits that have not been pulled yet.
 * pullFromEditor: editor state -> new Studio version (source 'editor') when the content really changed.
 */
import { createHash } from 'node:crypto';
import { getMySqlDocument, patchMySqlDocument } from './mysql-repository.js';
import { StudioError } from './studio-access.js';
import { ready, defaultDb } from './studio-store.js';
import { toSqlUtc } from './sync-store.js';
import { loadTopic, loadCompetitorPages } from './studio-competitors.js';
import { loadSemanticRows } from './studio-semantic.js';
import { loadPrompt } from './studio-prompts.js';
import { sanitizeHtml, updateArticle, loadVersions } from './studio-articles.js';
import { requestRescore, requestRevalidate } from './studio-optimize.js';
import { canTransition } from './studio-article-status.js';

export const EDITOR_ID_PREFIX = 'studio_';
const EXCLUDED_KEYS = ['competitorEntities', 'aiEntities', 'competitorNgrams', 'aiPickedNgrams', 'aiGeneratedNgrams', 'uniqueNgrams', 'nlpKeywords', 'skipGrams', 'grammar'];
const ID_RE = /^[A-Za-z0-9-]{1,36}$/;

/** `studio_<uuid>`: 43 chars, inside the editor's /^[A-Za-z0-9_-]{1,80}$/ rule. */
export const editorIdFor = (articleId) => `${EDITOR_ID_PREFIX}${articleId}`;

// ---------------------------------------------------------------- html helpers

const stripTags = (s) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const H1_RE = /<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi;

/** { title, body }: first <h1> text and the HTML without any <h1>. */
export function splitH1(html, fallbackTitle = '') {
  const source = String(html ?? '');
  const first = new RegExp(H1_RE.source, 'i').exec(source);
  return { title: first ? stripTags(first[1]) : String(fallbackTitle || '').trim(), body: source.replace(H1_RE, '').trim() };
}

const normalizeBody = (body) => sanitizeHtml(body).replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim();

/** Stable hash of what a human can edit in the editor: title + content (sanitised, whitespace-normalised). */
export function hashEditorContent(title, body) {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(JSON.stringify([t, normalizeBody(body)])).digest('hex');
}

const hashVersionHtml = (html, fallbackTitle) => {
  const { title, body } = splitH1(html, fallbackTitle);
  return hashEditorContent(title, body);
};

const outlineOf = (body) => [...String(body ?? '').matchAll(/<h([2-4])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi)]
  .map((m) => ({ level: Number(m[1]), text: stripTags(m[2]) })).filter((h) => h.text);

// ---------------------------------------------------------------- loading

const parseJson = (v, fallback) => {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
};

async function loadOwnedArticle(db, userId, projectId, articleId) {
  if (!userId || typeof projectId !== 'string' || !projectId || !ID_RE.test(String(articleId ?? ''))) throw new StudioError('Article not found.', 404);
  const row = await db.queryOne('SELECT * FROM studio_articles WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [String(articleId), userId, projectId]);
  if (!row) throw new StudioError('Article not found.', 404);
  return row;
}

const profileApi = (deps) => ({
  get: deps.getProfile || ((env, userId) => getMySqlDocument(env, 'project_data', userId)),
  save: deps.saveProfile || ((env, userId, profile) => patchMySqlDocument(env, 'project_data', userId, profile))
});

async function readProfile(api, env, userId) {
  const profile = (await api.get(env, userId)) || {};
  const { updatedAt, ...rest } = profile; // getMySqlDocument decorates the row with updatedAt
  return rest;
}

// ---------------------------------------------------------------- keywordData mapping

const strings = (list, pick) => [...new Set((Array.isArray(list) ? list : [])
  .map((item) => (typeof item === 'string' ? item : pick(item)))
  .map((s) => String(s ?? '').trim()).filter(Boolean))];

/** The 7 Studio tool results -> the editor's keywordData (flat string lists) + grammarResults (snake_case). */
export function mapSemanticToEditor(rows) {
  const data = (tool) => {
    const r = rows.get(tool);
    return r && r.status === 'done' ? r.result?.data ?? null : null;
  };
  const ng = data('ngrams') || {};
  const trigrams = strings(ng.ngrams?.trigrams, (n) => n?.ngram);
  const bigrams = strings(ng.ngrams?.bigrams, (n) => n?.ngram);
  const relations = data('grammar')?.relations || {};
  const grammar = Object.fromEntries(['properNouns', 'commonNouns', 'synonyms', 'antonyms', 'hyponyms', 'hypernyms', 'meronyms', 'holonyms']
    .map((k) => [k, strings(relations[k], (x) => x?.term)]));
  const keywordData = {
    competitorEntities: strings(data('entities_extractor')?.entities, (e) => e?.entity ?? e?.name),
    aiEntities: strings((data('entities_generator')?.groups || []).flatMap((g) => g?.entities || []), (e) => e?.entity ?? e?.name),
    competitorNgrams: [...new Set([...bigrams, ...trigrams])],
    aiPickedNgrams: [],
    aiGeneratedNgrams: ng.unique?.applied ? strings(ng.unique.ngrams, (n) => n?.ngram) : [],
    uniqueNgrams: strings(data('unique_ngrams')?.ngrams, (n) => n?.ngram),
    ngrams: { threeGrams: trigrams, fourGrams: [], aiPicked: [] },
    nlpKeywords: strings(data('nlp')?.keywords, (k) => k?.keyword),
    skipGrams: strings(data('skip_gram')?.words, (w) => w?.word),
    grammar,
    autoSuggest: []
  };
  const grammarResults = data('grammar') ? {
    proper_nouns: grammar.properNouns, common_nouns: grammar.commonNouns, synonyms: grammar.synonyms, antonyms: grammar.antonyms,
    hyponyms: grammar.hyponyms, hypernyms: grammar.hypernyms, meronyms: grammar.meronyms, holonyms: grammar.holonyms
  } : null;
  return { keywordData, grammarResults };
}

const headingList = (page) => (page.headings || []).map((h) => ({
  level: Number(String(h?.tag || h?.level || '2').replace(/\D/g, '')) || 2, tag: String(h?.tag || `h${Number(h?.level) || 2}`), text: String(h?.text ?? h ?? '').trim()
})).filter((h) => h.text);

async function buildEditorState({ db, userId, projectId, article, version }) {
  const topic = await loadTopic(db, userId, projectId, article.topic_id);
  const [allPages, semantic] = await Promise.all([
    loadCompetitorPages(db, userId, projectId, article.topic_id),
    loadSemanticRows(db, article.topic_id)
  ]);
  // only verified competitor pages (fetched): DeepSeek suggestions that could not be verified are not competitors
  const pages = allPages.filter((p) => p.status === 'fetched');
  const promptId = parseJson(version.meta, {})?.generation?.promptId ?? version.prompt_id ?? article.prompt_id;
  const prompt = promptId ? await loadPrompt(db, userId, projectId, promptId) : null;
  const { title, body } = splitH1(version.content_html, article.h1 || article.title);
  const content = sanitizeHtml(body);
  const urls = pages.map((p) => p.url).filter(Boolean);
  const { keywordData, grammarResults } = mapSemanticToEditor(semantic);
  const state = {
    currentStep: 13,
    mainKeyword: article.primary_keyword || topic?.primary_keyword || '',
    competitors: urls.length ? urls : [''],
    extractedOutlines: Object.fromEntries(pages.filter((p) => p.url).map((p) => [p.url, { title: p.title || '', headings: headingList(p) }])),
    combinedOutline: outlineOf(content),
    competitorContent: '',
    keywordData,
    excludedItems: Object.fromEntries(EXCLUDED_KEYS.map((k) => [k, []])),
    selectedRules: [],
    aiInstructions: { conciseWriting: true, naturalLanguage: true, avoidAIPatterns: true },
    masterPrompt: prompt?.prompt_text || '',
    articleTitle: title,
    content,
    contentScore: article.score == null ? 0 : Math.round(Number(article.score)),
    autoSuggestKeywords: {},
    aiPickedKeywords: [],
    checkedKeywords: [],
    grammarResults,
    skippedSteps: [],
    writerMode: 'express',
    headingWordCounts: {},
    studioArticleId: article.id,
    studioProjectId: projectId,
    studioTopicId: Number(article.topic_id),
    studioVersionId: Number(version.id),
    studioContentHash: hashEditorContent(title, content)
  };
  return state;
}

// ---------------------------------------------------------------- pull

async function currentVersionOf(db, article) {
  const versions = await loadVersions(db, article.id);
  const current = versions.find((v) => Number(v.id) === Number(article.current_version_id) && v.content_html) || null;
  return { versions, current };
}

async function insertEditorVersion(db, article, { html, meta, summary, hash, now, fallbackTitle }) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) { // a concurrent pull may have stored the very same content
      const dup = (await loadVersions(db, article.id)).find((v) => v.content_html && hashVersionHtml(v.content_html, fallbackTitle) === hash);
      if (dup) return { id: Number(dup.id), version: dup.version, existing: true };
    }
    const top = await db.queryOne('SELECT MAX(version) AS v FROM studio_article_versions WHERE article_id = ?', [article.id]);
    const version = Number(top?.v || 0) + 1;
    try {
      const res = await db.insert(
        `INSERT INTO studio_article_versions (article_id, version, source, content_html, meta, change_summary, prompt_id, tokens_in, tokens_out, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
        [article.id, version, 'editor', html, JSON.stringify(meta), summary, article.prompt_id ?? null, toSqlUtc(now)]
      );
      return { id: Number(res?.insertId), version };
    } catch (error) {
      if ((error?.code === 'ER_DUP_ENTRY' || error?.errno === 1062) && attempt < 3) continue;
      throw error;
    }
  }
  throw new Error('Could not allocate an article version.');
}

/** Reads the editor state; a real change becomes one new 'editor' version. Returns { changed, versionId }. */
export async function pullFromEditor({ db = defaultDb, env = {}, userId, projectId, articleId, deps = {} } = {}) {
  await ready(db);
  const article = await loadOwnedArticle(db, userId, projectId, articleId);
  const editorId = article.editor_article_id;
  if (!editorId) return { changed: false, versionId: article.current_version_id == null ? null : Number(article.current_version_id), reason: 'not_opened' };

  const profile = await readProfile(profileApi(deps), env, userId);
  const state = profile[`contentWriterStates_${editorId}`];
  if (!state || typeof state !== 'object' || typeof state.content !== 'string') {
    return { changed: false, versionId: article.current_version_id == null ? null : Number(article.current_version_id), reason: 'no_editor_state' };
  }

  const { versions, current } = await currentVersionOf(db, article);
  const { title: contentTitle, body } = splitH1(state.content, '');
  const title = String(state.articleTitle || contentTitle || article.h1 || article.title || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const hash = hashEditorContent(title, body);
  // Unchanged against the current version, or an untouched copy of any earlier version (editor opened before a newer
  // Studio version existed): nothing to pull.
  if (versions.some((v) => v.content_html && hashVersionHtml(v.content_html, article.h1 || article.title) === hash)) {
    return { changed: false, versionId: current ? Number(current.id) : null };
  }
  const gate = canTransition('select-version', article.status);
  if (!gate.ok) throw new StudioError(`The article cannot take editor changes while it is ${String(article.status).replace(/_/g, ' ')}.`, 409, 'not_editable');

  const html = sanitizeHtml(`<h1>${escapeHtml(title)}</h1>\n${body}`);
  const now = deps.now ? new Date(deps.now()) : new Date();
  const created = await insertEditorVersion(db, article, {
    html, hash, now, fallbackTitle: article.h1 || article.title,
    meta: { editor: { editorArticleId: editorId, contentHash: hash, pulledAt: now.toISOString(), basedOnVersionId: current ? Number(current.id) : null } },
    summary: 'Edited in the Semantic Writer editor'
  });
  if (created.existing) return { changed: false, versionId: created.id };

  const validation = parseJson(article.validation, {}) || {};
  delete validation.approval; // an edited article must be approved again
  await updateArticle(db, article, {
    current_version_id: created.id, title, h1: title, status: 'needs_review', score: null, score_json: null,
    validation: JSON.stringify(validation), last_error: null
  }, now);

  const opts = { deps: { db, now: () => now.getTime() } };
  for (const request of [deps.requestRescore || requestRescore, deps.requestRevalidate || requestRevalidate]) {
    try { await request(userId, projectId, article.id, opts); } catch { /* the version is stored; scoring can be re-requested */ }
  }
  return { changed: true, versionId: created.id };
}

// ---------------------------------------------------------------- open

/** Writes the editor state for a Studio article (pulling unsynced editor edits first). */
export async function openInEditor({ db = defaultDb, env = {}, userId, projectId, articleId, review = false, deps = {} } = {}) {
  await ready(db);
  let article = await loadOwnedArticle(db, userId, projectId, articleId);
  if (!article.current_version_id) throw new StudioError('The article has no generated version yet.', 409, 'no_version');
  const editorId = editorIdFor(article.id);
  const stateKey = `contentWriterStates_${editorId}`;
  const api = profileApi(deps);

  const existing = (await readProfile(api, env, userId))[stateKey];
  if (existing && typeof existing.content === 'string') {
    const { current } = await currentVersionOf(db, article);
    const { title, body } = splitH1(existing.content, '');
    const editorHash = hashEditorContent(existing.articleTitle || title, body);
    const currentHash = current ? hashVersionHtml(current.content_html, article.h1 || article.title) : null;
    if (editorHash !== existing.studioContentHash && editorHash !== currentHash) {
      try {
        await pullFromEditor({ db, env, userId, projectId, articleId: article.id, deps: { ...deps, now: deps.now } });
      } catch (error) {
        // not editable right now: keep the editor's unsaved work untouched rather than overwrite it
        if (error?.code === 'not_editable') return finish(db, article, editorId, projectId, null, review);
        throw error;
      }
      article = await loadOwnedArticle(db, userId, projectId, article.id);
    }
  }

  const { current } = await currentVersionOf(db, article);
  if (!current) throw new StudioError('The article has no generated version yet.', 409, 'no_version');
  const state = await buildEditorState({ db, userId, projectId, article, version: current });

  // fresh read right before the write: smallest possible window for a concurrent editor save
  const profile = await readProfile(api, env, userId);
  const list = Array.isArray(profile.contentWriterArticles) ? [...profile.contentWriterArticles] : [];
  const at = list.findIndex((a) => a?.id === editorId);
  const nowIso = (deps.now ? new Date(deps.now()) : new Date()).toISOString();
  const entry = {
    id: editorId, title: state.articleTitle || state.mainKeyword || 'Untitled', keyword: state.mainKeyword, mode: 'express',
    createdAt: at >= 0 ? list[at].createdAt || nowIso : nowIso, updatedAt: nowIso, currentStep: 13
  };
  if (at >= 0) list[at] = entry; else list.unshift(entry);
  const previous = profile[stateKey] && typeof profile[stateKey] === 'object' ? profile[stateKey] : {};
  await api.save(env, userId, { ...profile, [stateKey]: { ...previous, ...state }, contentWriterArticles: list });
  return finish(db, article, editorId, projectId, state, review);
}

async function finish(db, article, editorId, projectId, state, review = false) {
  if (article.editor_article_id !== editorId) {
    await db.update('UPDATE studio_articles SET editor_article_id = ? WHERE id = ? AND user_id = ? AND project_id = ?', [editorId, article.id, article.user_id, article.project_id]);
  }
  return {
    url: `/content/semantic-writer/editor?article=${editorId}&studioArticle=${article.id}&project=${encodeURIComponent(projectId)}${review ? '&review=1' : ''}`,
    editorArticleId: editorId,
    written: !!state
  };
}
