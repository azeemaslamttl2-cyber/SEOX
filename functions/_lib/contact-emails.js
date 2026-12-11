// The e-mail addresses of the person who is told about a site's problems (monitoring, malware scans).
import { isEmail } from './mailer.js';

const bad = (message) => Object.assign(new Error(message), { status: 400 });

/** Up to 5 comma/semicolon/space separated addresses, lower-cased and de-duplicated. Returns a string or null. */
export function readContacts(value) {
  const list = [...new Set(String(value || '').split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (list.length > 5) throw bad('Enter at most 5 e-mail addresses.');
  const wrong = list.find((e) => !isEmail(e));
  if (wrong) throw bad(`"${wrong.slice(0, 60)}" is not a valid e-mail address.`);
  return list.join(', ') || null;
}

export const splitContacts = (value) => String(value || '').split(/[\s,;]+/).filter(Boolean);
export const readMode = (value) => (value === 'manual' ? 'manual' : 'auto');
