// Saving and loading the Content Writer's articles (one profile document per user, stored in MySQL).
//
// Saves send ONLY the keys that changed to /api/content-writer-merge, where the server merges them atomically. They used to
// download the whole profile, merge locally and upload all of it again through a replace-everything endpoint: every save
// grew with the profile, quick saves could overwrite each other, and a failed download led to uploading a profile that
// contained just one article (erasing the rest).

async function failure(response, what) {
  let detail = '';
  try {
    const body = await response.clone().json();
    detail = typeof body?.error === 'string' ? body.error : '';
  } catch {
    // not JSON (a proxy page, for example): the status is still useful
  }
  return Object.assign(new Error(`${what} (HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''})`), { status: response.status });
}

export async function loadContentWriterProfile() {
  const response = await fetch('/api/content-writer');
  if (!response.ok) throw await failure(response, 'Could not load saved articles.');
  return response.json();
}

/** Replaces the WHOLE stored profile. Only for callers that really hold the complete document. */
export async function saveContentWriterProfile(profile) {
  const response = await fetch('/api/content-writer', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile) });
  if (!response.ok) throw await failure(response, 'Could not save articles.');
}

/**
 * Saves the given top-level fields (a null value deletes a key). Safe by construction: it sends just those fields, and the
 * server merges them into the stored profile.
 */
export async function updateContentWriterProfile(fields) {
  const response = await fetch('/api/content-writer-merge', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) });
  if (response.ok) return;

  // A server without the merge endpoint (404/405) gets the old read-merge-write. A failed read STOPS it: writing a profile
  // built from nothing would replace every saved article with just this one.
  if (response.status === 404 || response.status === 405) {
    const current = await loadContentWriterProfile();
    return saveContentWriterProfile({ ...current, ...fields });
  }
  throw await failure(response, 'Could not save articles.');
}
