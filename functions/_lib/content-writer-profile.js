// Rules for merging changes into a user's Content Writer profile (content_writer_profiles.profile_data).
//
// Why this exists: the original save path had the BROWSER download the whole profile (every article's saved state),
// merge its one change in, and upload the whole thing again, with the server replacing the stored document with whatever
// it was sent. That made every save as big as the entire profile, let two quick saves overwrite each other, and - if the
// download ever failed - uploaded a profile containing only the current article, erasing all the others.
//
// Now the browser sends only the keys that changed and the server merges them into the stored document inside a locked
// transaction (see mergeMySqlProfile in mysql-repository.js). These pure functions are the rules of that merge.

// The only top-level keys the Writer saves: the articles list and one saved state per article.
export const PROFILE_KEY = /^(contentWriterArticles|contentWriterStates_[A-Za-z0-9_.:-]{1,80})$/;
export const MAX_FIELD_BYTES = 8 * 1024 * 1024;
export const MAX_FIELDS = 8;

const bad = (message) => Object.assign(new Error(message), { status: 400 });

/** Returns the fields to merge, or throws a 400. A value of null means "delete this key". */
export function validateProfileFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw bad('Send an object of profile fields to merge.');
  const entries = Object.entries(fields);
  if (!entries.length) throw bad('There are no fields to save.');
  if (entries.length > MAX_FIELDS) throw bad(`Too many fields in one save (max ${MAX_FIELDS}).`);
  for (const [key, value] of entries) {
    if (!PROFILE_KEY.test(key)) throw bad(`"${key.slice(0, 60)}" is not a Content Writer profile field.`);
    if (key === 'contentWriterArticles' && value !== null && !Array.isArray(value)) throw bad('contentWriterArticles must be a list.');
    if (key.startsWith('contentWriterStates_') && value !== null && (typeof value !== 'object' || Array.isArray(value))) throw bad(`${key} must be an object.`);
    if (value !== null && JSON.stringify(value).length > MAX_FIELD_BYTES) throw bad(`${key} is too large to save (over ${MAX_FIELD_BYTES / 1024 / 1024} MB).`);
  }
  return Object.fromEntries(entries);
}

/**
 * The stored document with `fields` applied. Each top-level key is REPLACED as a whole (an article's state is always sent
 * complete, so nothing half-old survives inside it); null deletes the key; every key not mentioned is left exactly as it was.
 * The input is never mutated.
 */
export function applyProfileFields(current, fields) {
  const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  const next = { ...base };
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}
