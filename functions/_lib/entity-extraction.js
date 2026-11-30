// One Entity Schema extraction: read the page (or take pasted text), run the local NLP service, consolidate, save.
import { createHash } from 'node:crypto';
import { analyzeViaNlp } from './nlp-client.js';
import { fetchEntityPage, parseEntityPage, MAX_TEXT_CHARS } from './entity-page.js';
import { consolidateEntities } from './entity-consolidate.js';
import { askAiForPage } from './entity-ai.js';

export const FORM_FIELDS = Object.freeze([
  'entityArticle', 'articleUrl', 'articleDescription', 'articleImage', 'entityLogoUrl', 'entityAuthorUrl',
  'entityDatePublished', 'entityDateModified', 'entityAuthorName', 'entityAuthorJobTitle', 'entitySocialLinks',
]);
const MIN_CHARS = 40;

const fail = (message, status = 422) => Object.assign(new Error(message), { status });
const emptyForm = () => Object.fromEntries(FORM_FIELDS.map((field) => [field, '']));
export const cleanForm = (value) => Object.fromEntries(
  FORM_FIELDS.filter((field) => typeof value?.[field] === 'string').map((field) => [field, value[field].slice(0, field === 'entityArticle' ? MAX_TEXT_CHARS : 4000)]),
);
export const sourceKey = (url, text) => createHash('sha1').update(url ? `url:${url}` : `text:${text}`).digest('hex');

/** What the browser gets: the extracted values with the user's own edits on top. */
export function present(record) {
  if (!record) return null;
  const { userId, sourceKey: key, extractedForm, userForm, ...rest } = record;
  return { ...rest, form: { ...emptyForm(), ...extractedForm, ...userForm } };
}

const running = new Map();

const bareHost = (value) => String(value || '').toLowerCase().replace(/^sc-domain:/, '').replace(/^[a-z]+:\/\//, '').split('/')[0].replace(/^www\./, '');

/** A page on a different domain than the selected website. Unknown website domain: not treated as a competitor. */
export function isCompetitorUrl(url, projectDomain) {
  const page = bareHost(url);
  const own = bareHost(projectDomain);
  return Boolean(page && own && page !== own && !page.endsWith(`.${own}`));
}

async function extract({ store, userId, projectId, url, text, deps, user, env }) {
  let page = null;
  let sourceUrl = '';
  let body = String(text || '').trim();
  if (url) {
    const fetched = await (deps.fetchPage || fetchEntityPage)(url);
    sourceUrl = String(url).trim();
    page = parseEntityPage(fetched.html, fetched.finalUrl);
    body = page.text;
  }
  body = body.slice(0, MAX_TEXT_CHARS);
  if (body.length < MIN_CHARS) {
    throw fail(url ? 'No readable text was found on that page. It may need JavaScript; paste its text in the Text tab instead.' : `Paste at least ${MIN_CHARS} characters of text.`);
  }
  if (page?.language && !page.language.startsWith('en')) {
    throw fail(`Only English pages are supported for now (this page says "${page.language}").`);
  }

  const analyse = deps.nlp || ((input) => analyzeViaNlp(input, { entities: true, bertMaxChars: 20_000, options: { top: 80 }, timeoutMs: 90_000 }));
  // A heading, button or list item has no full stop: add one for the models, so neighbours are not read as one name.
  const competitor = Boolean(page && deps.projectDomain && isCompetitorUrl(url, await deps.projectDomain(userId, projectId)));
  const [nlp, ai] = await Promise.all([
    analyse(body.replace(/([^.!?:;,\n])(?=\n)/g, '$1.')),
    competitor ? (deps.askAi || askAiForPage)({ page, user, env }) : null,
  ]);
  if (!nlp?.entities) throw fail('The NLP service is not responding. Please try again in a minute.', 503);

  const entities = consolidateEntities({ nlp, schemaNodes: page?.schemaNodes, text: body, aiEntities: ai?.entities });
  // the AI only fills what the page's own markup left empty
  const form = page ? { ...page.form } : { ...emptyForm(), entityArticle: body };
  let added = 0;
  for (const [field, value] of Object.entries(ai?.form || {})) {
    if (FORM_FIELDS.includes(field) && !form[field] && value) {
      form[field] = value;
      added += 1;
    }
  }
  const key = sourceKey(sourceUrl, body);
  const previous = await store.findByKey(userId, projectId, key);
  const pageData = {
    headings: page?.headings || [],
    images: page?.images || [],
    links: page?.links || null,
    jsonLd: page && JSON.stringify(page.jsonLd).length < 200_000 ? page.jsonLd : [],
    schemaTypes: page?.schemaTypes || [],
    textChars: body.length,
    modelReadChars: Number(nlp.bertChars) || null,
    ai: !ai ? null : ai.status === 'ok' ? { status: 'ok', provider: ai.provider, added } : { status: 'error', provider: ai.provider, message: ai.message },
  };
  const saved = await store.save({
    userId,
    projectId,
    sourceKey: key,
    sourceUrl,
    canonicalUrl: page?.canonicalUrl || '',
    pageTitle: page?.title || (sourceUrl ? '' : `Pasted text: ${body.slice(0, 60)}`),
    metaDescription: page?.metaDescription || '',
    status: 'completed',
    engine: nlp.entityEngine === 'hybrid' ? 'spaCy + NLTK + BERT' : 'spaCy + NLTK',
    model: [nlp.libraries?.spacy_model, nlp.libraries?.transformers_model].filter(Boolean).join(', '),
    entityCount: entities.length,
    extractedForm: form,
    userForm: previous?.userForm || {},
    entities,
    pageData,
  });
  return present(saved);
}

/** Runs one extraction. A second request for the same page while it is running gets the same result. */
export function runExtraction({ store, userId, projectId, url = '', text = '', deps = {}, user, env }) {
  const address = String(url || '').trim();
  if (!address && !String(text || '').trim()) return Promise.reject(fail('Enter a URL or paste some text.', 400));
  const id = JSON.stringify([userId, projectId, sourceKey(address, text)]);
  if (!running.has(id)) {
    running.set(id, extract({ store, userId, projectId, url: address, text, deps, user, env }).finally(() => running.delete(id)));
  }
  return running.get(id);
}

/** Keeps only the fields the user changed from what was extracted, so a later re-extraction can refresh the rest. */
export async function saveFormEdits({ store, userId, projectId, id, form }) {
  const record = await store.get(userId, projectId, id);
  if (!record) throw fail('That extraction no longer exists.', 404);
  const given = cleanForm(form);
  const userForm = { ...record.userForm };
  for (const [field, value] of Object.entries(given)) {
    if (value === (record.extractedForm?.[field] ?? '')) delete userForm[field];
    else userForm[field] = value;
  }
  return present(await store.save({ ...record, userForm }));
}
