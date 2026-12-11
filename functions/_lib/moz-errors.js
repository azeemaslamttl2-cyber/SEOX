// A missing encryption key is a server setup problem the administrator must be told about, not a generic failure.
export function secretKeyError(error) {
  return /No encryption key is configured|ENCRYPTION_KEY/.test(String(error?.message || ''))
    ? 'The server has no encryption key, so Moz tokens cannot be stored safely. Ask the administrator to set AI_KEY_ENCRYPTION_KEY.'
    : '';
}
