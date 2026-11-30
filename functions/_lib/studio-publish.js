/**
 * Publishing a Studio article to the project's WordPress site (spec section 16).
 *
 * Rules (each one is enforced here, not in the UI):
 *  - DEFAULT mode is 'draft' (WordPress status "draft"). 'publish' is allowed only when
 *      (a) an explicit user action by the project owner (the Publish button = the authorization), or
 *      (b) the background job `studio.publish`, which additionally needs settings.autoPublish AND
 *          settings.autoPublishAuthorizedAt (set by the settings API only when the owner turns autoPublish on).
 *  - Approval gate: when settings.requireArticleApproval (default true) a publish needs an approved current version
 *    (status ready_to_publish + validation.approval). Saving a draft is allowed from needs_review / draft / ready_to_publish.
 *  - Pre-publish validation lists every failure (SEO title, meta description, slug, H1, content, heading structure,
 *    internal links, destination connection). Required media: none is required by Studio articles.
 *  - A studio_publications row is written `pending` BEFORE WordPress is called; success is recorded ONLY when the
 *    response is HTTP 2xx AND has a numeric `id` AND a `link` (studio-wp.js confirmPost). Anything else is an `error`
 *    row (retry history = one row per attempt) and the article status is never advanced.
 *  - Duplicate prevention: once a post id is stored for the article, later calls UPDATE that post (action 'update')
 *    instead of creating another; a fresh `pending` row blocks a concurrent call (409).
 *  - Credentials live encrypted in studio_cms_connections.credentials; they are decrypted only here, never returned,
 *    never logged, and scrubbed from every stored error.
 */
import { registerHandler } from './studio-jobs.js';
import { enqueueJob } from './studio-job-store.js';
import { getStudioSettings } from './studio-settings.js';
import { defaultDb, ready, toSqlUtc, isoFromSql } from './studio-store.js';
import { parseArticle } from './studio-scoring.js';
import { updateArticle, nowOf, sanitizeHtml, MIN_ARTICLE_CHARS } from './studio-articles.js';
import { checkMetadata, checkHeadingHierarchy } from './studio-validate.js';
import { maybeEnqueuePerformance } from './studio-performance.js';
import { encryptWithKey, decryptWithKey, secretKeyConfigured } from './secret-crypto.js';
import { createPost as realCreatePost, updatePost as realUpdatePost, findPostBySlug as realFindPostBySlug, confirmPost, redactSecrets, sanitizePostResponse, WpError } from './studio-wp.js';

export const PUBLISH_JOB = 'studio.publish';
export const PENDING_STALE_MS = 10 * 60 * 1000;
export const STUDIO_KEY = 'STUDIO_CMS_ENCRYPTION_KEY';
export const FALLBACK_KEY = 'GBP_TOKEN_ENCRYPTION_KEY';
const DRAFT_FROM = ['needs_review', 'draft', 'ready_to_publish'];

export class PublishError extends Error {
  constructor(message, status = 400, code = 'bad_request', extra = {}) {
    super(message);
    this.name = 'PublishError';
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

const parseJson = (v, fallback) => {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v) ?? fallback; } catch { return fallback; }
};
const iso = isoFromSql;

// ---------------------------------------------------------------- credentials at rest

export function cmsKeyName(env) {
  if (secretKeyConfigured(env, STUDIO_KEY)) return STUDIO_KEY;
  if (secretKeyConfigured(env, FALLBACK_KEY)) return FALLBACK_KEY;
  return null;
}
export const encryptionConfigured = (env) => cmsKeyName(env) !== null;

/** Encrypts { username, applicationPassword }. Never stores plaintext: no key -> PublishError 503. */
export async function encryptCredentials(env, creds) {
  const keyName = cmsKeyName(env);
  if (!keyName) throw new PublishError('Encryption key not configured. Set STUDIO_CMS_ENCRYPTION_KEY (or GBP_TOKEN_ENCRYPTION_KEY) on the server before connecting WordPress.', 503, 'encryption_not_configured');
  try {
    return await encryptWithKey(env, keyName, JSON.stringify({ username: creds.username, applicationPassword: creds.applicationPassword }), 'CMS credentials');
  } catch {
    throw new PublishError('Encryption key not configured correctly (it must be base64 for 32 bytes). Credentials were not saved.', 503, 'encryption_not_configured');
  }
}

export async function decryptCredentials(env, stored) {
  const keyName = cmsKeyName(env);
  if (!keyName) throw new PublishError('Encryption key not configured; the saved WordPress credentials cannot be read.', 503, 'encryption_not_configured');
  try {
    const parsed = JSON.parse(await decryptWithKey(env, keyName, stored, 'CMS credentials'));
    if (!parsed?.username || !parsed?.applicationPassword) throw new Error('empty');
    return { username: String(parsed.username), applicationPassword: String(parsed.applicationPassword) };
  } catch {
    throw new PublishError('The saved WordPress credentials could not be decrypted (the encryption key changed). Reconnect WordPress.', 409, 'credentials_unreadable');
  }
}

export async function loadConnection(db, userId, projectId) {
  return (await db.queryOne('SELECT * FROM studio_cms_connections WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId])) || null;
}

// ---------------------------------------------------------------- pre-publish validation (pure)

const stripTags = (html) => String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/** Returns { ok, failures: [{ id, label, messages[] }] }. Warnings never block. */
export function validatePrePublish({ article, html, connection, validation }) {
  const failures = [];
  const add = (id, label, messages) => { if (messages.length) failures.push({ id, label, messages }); };

  const text = stripTags(html);
  add('content', 'Article content', text.length < MIN_ARTICLE_CHARS ? [text ? `The article body is too short (${text.length} characters).` : 'The article has no content.'] : []);

  const meta = checkMetadata({ seoTitle: article.seo_title, metaDescription: article.meta_description, slug: article.slug });
  if (meta.status === 'fail') {
    const msgs = meta.messages.filter((m) => /missing|not URL-safe/i.test(m));
    add('metadata', 'SEO title, meta description and slug', msgs);
  }
  if (html) {
    const heads = checkHeadingHierarchy(parseArticle(html));
    if (heads.status === 'fail') add('headings', 'H1 and heading structure', heads.messages);
  }

  const links = parseJson(article.internal_links, []);
  const broken = (Array.isArray(links) ? links : []).filter((l) => l && l.status === 'broken');
  const vBroken = (validation?.checks || []).filter((c) => ['internalLinks', 'brokenLinks'].includes(c.id) && c.status === 'fail');
  add('internalLinks', 'Internal links', [
    ...broken.map((l) => `Broken internal link: ${String(l.url || '').slice(0, 200)}`),
    ...vBroken.flatMap((c) => c.messages || [])
  ]);

  if (!connection) add('destination', 'Publishing destination', ['No WordPress site is connected for this project. Connect one in Studio settings.']);
  else if (connection.status !== 'active') add('destination', 'Publishing destination', [`The WordPress connection is ${connection.status || 'not active'}${connection.last_error ? `: ${String(connection.last_error).slice(0, 200)}` : ''}. Test or reconnect it in Studio settings.`]);
  else if (!connection.credentials || !connection.site_url) add('destination', 'Publishing destination', ['The WordPress connection has no saved credentials.']);
  return { ok: failures.length === 0, failures };
}

export function approvalOk(article, validation) {
  const a = validation?.approval || {};
  return a.approved === true && Number(a.versionId) === Number(article.current_version_id) && ['ready_to_publish', 'published'].includes(article.status);
}

function presentPublication(row) {
  const err = parseJson(row.error_json, null);
  return {
    id: Number(row.id), cms: row.cms, action: row.action, status: row.status, cmsPostId: row.cms_post_id || null, publishedUrl: row.remote_url || null,
    attempt: Number(row.attempt) || 1, createdAt: iso(row.created_at), error: err ? String(err.message || '').slice(0, 500) : null
  };
}

const defaultIsOwner = async (db, userId, projectId) => !!(await db.queryOne('SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]));

// ---------------------------------------------------------------- publish

/**
 * Publishes or saves a draft. Throws PublishError for request / state problems (404, 400, 403, 409, 503).
 * Returns { ok, confirmed, status: 'draft_saved'|'published'|'error', remoteUrl, cmsPostId, publication, httpStatus, warning? }.
 * A CMS failure is returned (ok:false, status:'error'), not thrown, after the error row is recorded.
 */
export async function publishArticle({ db = defaultDb, env = {}, userId, projectId, articleId, mode = 'draft', auto = false, deps = {} } = {}) {
  await ready(db);
  if (!['draft', 'publish'].includes(mode)) throw new PublishError('mode must be "draft" or "publish".', 400, 'invalid_mode');
  const article = await db.queryOne('SELECT * FROM studio_articles WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [String(articleId), userId, projectId]);
  if (!article) throw new PublishError('Article not found.', 404, 'not_found');
  const now = nowOf(deps);
  const settings = (await (deps.getStudioSettings || getStudioSettings)(userId, projectId, { db })) || {};

  if (mode === 'publish') {
    if (auto) {
      if (!(settings.autoPublish === true && settings.autoPublishAuthorizedAt)) throw new PublishError('Auto-publish is not enabled and authorized by the project owner.', 403, 'auto_publish_not_authorized');
    } else if (!(await (deps.isOwner || defaultIsOwner)(db, userId, projectId))) {
      throw new PublishError('Only the project owner can publish. Save as draft instead.', 403, 'owner_required');
    }
  }

  const rows = (await db.query('SELECT * FROM studio_publications WHERE article_id = ? AND user_id = ? AND project_id = ?', [article.id, userId, projectId])) || [];
  const byIdDesc = [...rows].sort((a, b) => Number(b.id) - Number(a.id));
  const existing = byIdDesc.find((r) => ['draft_saved', 'published'].includes(r.status) && r.cms_post_id) || null;

  // concurrent / duplicate guard
  let abandoned = false;
  for (const r of byIdDesc.filter((x) => x.status === 'pending')) {
    const age = now.getTime() - new Date(iso(r.created_at)).getTime();
    if (Number.isFinite(age) && age < PENDING_STALE_MS) throw new PublishError('A publish for this article is already in progress.', 409, 'in_progress');
    await db.update("UPDATE studio_publications SET status = 'error', error_json = ? WHERE id = ? AND status = 'pending'", [JSON.stringify({ message: 'Attempt abandoned (no result was recorded).', code: 'abandoned' }), r.id]);
    abandoned = true;
  }

  const validation = parseJson(article.validation, {}) || {};
  const effectivePublish = mode === 'publish' || existing?.status === 'published';

  // status + approval gate
  const allowedStatuses = effectivePublish && settings.requireArticleApproval !== false ? ['ready_to_publish'] : DRAFT_FROM;
  const statusOk = allowedStatuses.includes(article.status) || (existing && article.status === 'published');
  if (!statusOk) {
    throw new PublishError(`The article cannot be ${effectivePublish ? 'published' : 'saved as a draft'} while it is ${String(article.status).replace(/_/g, ' ')}.`, 409, 'illegal_status', { articleStatus: article.status });
  }
  if (effectivePublish && settings.requireArticleApproval !== false && !approvalOk(article, validation)) {
    throw new PublishError('Approve the current version of the article before publishing.', 409, 'approval_required');
  }
  if (!article.current_version_id) throw new PublishError('The article has no generated version to publish.', 409, 'no_version');
  const version = await db.queryOne('SELECT * FROM studio_article_versions WHERE id = ? AND article_id = ? LIMIT 1', [Number(article.current_version_id), article.id]);
  const html = version?.content_html ? sanitizeHtml(version.content_html) : '';

  const connection = await loadConnection(db, userId, projectId);
  const pre = validatePrePublish({ article, html, connection, validation });
  if (!pre.ok) throw new PublishError(`Pre-publish validation failed: ${pre.failures.map((f) => f.label).join(', ')}.`, 400, 'prepublish_failed', { failingChecks: pre.failures });
  if (effectivePublish && settings.requireArticleApproval !== false && Number(validation.versionId) !== Number(article.current_version_id)) {
    throw new PublishError('The current version has not been validated. Run validation first.', 409, 'validation_required');
  }

  const creds = await decryptCredentials(env, connection.credentials);
  const conn = { siteUrl: connection.site_url, username: creds.username, applicationPassword: creds.applicationPassword };
  const wp = { createPost: realCreatePost, updatePost: realUpdatePost, findPostBySlug: realFindPostBySlug, ...(deps.wp || {}) };
  const wpOpts = { fetchImpl: deps.fetchImpl, timeoutMs: deps.timeoutMs, lookupImpl: deps.lookupImpl };

  // A previous create with an UNKNOWN outcome (timeout / network error / abandoned) may have produced a post: look it up by slug
  // and adopt it (update instead of create) so a retry can never leave two WordPress posts.
  let adopted = null;
  const unknownOutcome = abandoned || rows.some((r) => r.status === 'error' && !r.cms_post_id && ['timeout', 'network', 'abandoned'].includes(parseJson(r.error_json, {})?.code));
  if (!existing && unknownOutcome && article.slug) {
    let found = null;
    try { found = await wp.findPostBySlug(conn, article.slug, wpOpts); } catch (error) {
      throw new PublishError(`Could not check WordPress for a post from the earlier attempt: ${redactSecrets(error?.message || 'lookup failed', conn).slice(0, 200)}`, 502, 'wp_lookup_failed', { retryable: true });
    }
    const exact = found && String(found.slug) === String(article.slug) && ['draft', 'publish', 'pending', 'future'].includes(String(found.status));
    const c = exact ? confirmPost({ httpStatus: 200, json: found }) : null;
    if (c?.confirmed) adopted = { id: c.id, link: c.link };
  }
  const action = existing || adopted ? 'update' : (effectivePublish ? 'publish' : 'save_draft');
  const attempt = rows.filter((r) => r.action === action).length + 1;

  const ins = await db.insert(
    `INSERT INTO studio_publications (article_id, user_id, project_id, connection_id, cms, action, status, attempt, created_at)
     VALUES (?, ?, ?, ?, 'wordpress', ?, 'pending', ?, ?)`,
    [article.id, userId, projectId, connection.id ?? null, action, attempt, toSqlUtc(now)]
  );
  const pubId = Number(ins?.insertId);

  // lost a race with a concurrent call: the earlier pending row wins
  const after = (await db.query('SELECT * FROM studio_publications WHERE article_id = ? AND user_id = ? AND project_id = ?', [article.id, userId, projectId])) || [];
  if (after.some((r) => r.status === 'pending' && Number(r.id) < pubId)) {
    await db.update("UPDATE studio_publications SET status = 'error', error_json = ? WHERE id = ?", [JSON.stringify({ message: 'Another publish for this article started first.', code: 'in_progress' }), pubId]);
    throw new PublishError('A publish for this article is already in progress.', 409, 'in_progress');
  }

  const finish = async (fields) => {
    await db.update(
      'UPDATE studio_publications SET status = ?, cms_post_id = ?, remote_url = ?, cms_response = ?, error_json = ? WHERE id = ? AND user_id = ? AND project_id = ?',
      [fields.status, fields.cmsPostId ?? null, fields.remoteUrl ?? null, fields.cmsResponse ? JSON.stringify(fields.cmsResponse) : null, fields.error ? JSON.stringify(fields.error) : null, pubId, userId, projectId]
    );
    const row = await db.queryOne('SELECT * FROM studio_publications WHERE id = ? AND user_id = ? AND project_id = ? LIMIT 1', [pubId, userId, projectId]);
    return presentPublication(row || { id: pubId, cms: 'wordpress', action, status: fields.status, attempt });
  };

  const post = {
    title: article.h1 || article.title || article.seo_title,
    content: html.replace(/<h1\b[^>]*>[\s\S]*?<\/h1>\s*/i, ''), // WordPress renders the post title as the H1
    slug: article.slug, excerpt: article.meta_description, status: effectivePublish ? 'publish' : 'draft'
  };
  let result;
  let failure = null;
  try {
    const targetId = existing?.cms_post_id ?? adopted?.id ?? null;
    result = targetId ? await wp.updatePost(conn, targetId, post, wpOpts) : await wp.createPost(conn, post, wpOpts);
  } catch (error) {
    failure = {
      message: redactSecrets(error?.message || 'WordPress request failed.', conn).slice(0, 400),
      code: error instanceof WpError ? error.code : 'wp_error', httpStatus: error?.httpStatus ?? null
    };
  }
  const confirm = failure ? null : confirmPost(result);
  if (!failure && !confirm.confirmed) {
    failure = { message: confirm.reason, code: 'unconfirmed', httpStatus: result?.httpStatus ?? null };
  }

  if (failure) {
    const publication = await finish({ status: 'error', error: failure });
    await updateArticle(db, article, { last_error: `Publish failed: ${failure.message}`.slice(0, 1000) }, now);
    return { ok: false, confirmed: false, status: 'error', remoteUrl: null, cmsPostId: null, publication, httpStatus: 502, error: failure.message, errorCode: failure.code, retryable: ['timeout', 'network', 'server_error', 'rate_limited'].includes(failure.code) };
  }

  const published = confirm.wpStatus === 'publish';
  const status = published ? 'published' : 'draft_saved';
  const warning = effectivePublish && !published
    ? `WordPress saved the post but did not publish it (WordPress status "${confirm.wpStatus || 'unknown'}"). It is NOT live; check the user's publishing permission in WordPress.` : null;
  const publication = await finish({ status, cmsPostId: String(confirm.id), remoteUrl: confirm.link, cmsResponse: sanitizePostResponse(result.json) });

  const fields = { status: published ? 'published' : 'draft', last_error: null };
  if (!published && validation.approval) fields.validation = JSON.stringify({ ...validation, approval: { ...validation.approval, approved: false } });
  await updateArticle(db, article, fields, now);
  // Performance feedback (Task 8.3): only a CMS-confirmed live post starts the recurring GSC sync; never fails the publish.
  if (published) { try { await maybeEnqueuePerformance({ db, userId, projectId, settings, deps }); } catch { /* optional */ } }
  return { ok: true, confirmed: !warning, status, remoteUrl: confirm.link, cmsPostId: String(confirm.id), publication, httpStatus: 200, ...(warning ? { warning } : {}) };
}

// ---------------------------------------------------------------- auto-publish

/**
 * Called from the validate step after a successful validation. Enqueues one `studio.publish` job per article version, and
 * ONLY when the owner enabled AND authorized auto-publish and the approval requirement is satisfied. Default settings: no job.
 * Returns { enqueued, reason }.
 */
export async function maybeEnqueueAutoPublish({ db, userId, projectId, article, settings, failing = 0, nextStatus, deps = {} } = {}) {
  if (!settings || settings.autoPublish !== true) return { enqueued: false, reason: 'auto_publish_off' };
  if (!settings.autoPublishAuthorizedAt) return { enqueued: false, reason: 'not_authorized' };
  if (failing > 0) return { enqueued: false, reason: 'validation_failed' };
  const validation = parseJson(article.validation, {}) || {};
  const approvalNeeded = settings.requireArticleApproval !== false;
  if (approvalNeeded ? !(nextStatus === 'ready_to_publish' && approvalOk({ ...article, status: 'ready_to_publish' }, validation)) : nextStatus !== 'ready_to_publish') {
    return { enqueued: false, reason: 'approval_pending' };
  }
  const res = await enqueueJob({ db }, {
    userId, projectId, articleId: article.id, topicId: article.topic_id ?? null, jobType: PUBLISH_JOB,
    payload: { articleId: article.id, versionId: Number(article.current_version_id), mode: 'publish' },
    idempotencyKey: `studio:publish:${article.id}:v${Number(article.current_version_id)}`, revive: true, maxAttempts: 3
  });
  return { enqueued: true, jobId: res.id, created: res.created };
}

export async function runPublishJob(job, ctx) {
  const { db, env, deps = {} } = ctx;
  const articleId = job.article_id || job.payload?.articleId;
  try {
    const r = await publishArticle({ db, env, userId: job.user_id, projectId: job.project_id, articleId, mode: 'publish', auto: true, deps });
    if (!r.ok) {
      return r.retryable
        ? { outcome: 'retry', message: `Auto-publish failed: ${r.error}` }
        : { outcome: 'blocked', message: `Auto-publish failed: ${r.error}` };
    }
    return { outcome: 'done', message: r.confirmed ? `Published: ${r.remoteUrl}` : r.warning, resultRef: { articleId, status: r.status } };
  } catch (error) {
    if (error instanceof PublishError) {
      if (error.code === 'auto_publish_not_authorized') return { outcome: 'done', skipped: 'auto_publish_off', message: error.message };
      return { outcome: 'blocked', message: `Auto-publish did not run: ${error.message}` };
    }
    throw error;
  }
}

registerHandler(PUBLISH_JOB, runPublishJob);
