// One Entity Schema extraction: read the page (or take pasted text), run the local NLP service, consolidate, save.
import { createHash } from 'node:crypto';
import { analyzeViaNlp } from './nlp-client.js';
import { fetchEntityPage, parseEntityPage, MAX_TEXT_CHARS } from './entity-page.js';
import { consolidateEntities } from './entity-consolidate.js';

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

async function extract({ store, userId, projectId, url, text, deps }) {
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
  const nlp = await analyse(body.replace(/([^.!?:;,\n])(?=\n)/g, '$1.'));
  if (!nlp?.entities) throw fail('The NLP service is not responding. Please try again in a minute.', 503);

  const entities = consolidateEntities({ nlp, schemaNodes: page?.schemaNodes, text: body });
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
    extractedForm: page ? page.form : { ...emptyForm(), entityArticle: body },
    userForm: previous?.userForm || {},
    entities,
    pageData,
  });
  return present(saved);
}

/** Runs one extraction. A second request for the same page while it is running gets the same result. */
export function runExtraction({ store, userId, projectId, url = '', text = '', deps = {} }) {
  const address = String(url || '').trim();
  if (!address && !String(text || '').trim()) return Promise.reject(fail('Enter a URL or paste some text.', 400));
  const id = JSON.stringify([userId, projectId, sourceKey(address, text)]);
  if (!running.has(id)) {
    running.set(id, extract({ store, userId, projectId, url: address, text, deps }).finally(() => running.delete(id)));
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
