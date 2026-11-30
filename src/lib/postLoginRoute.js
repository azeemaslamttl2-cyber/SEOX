export const DASHBOARD_PATH = "/dashboard";

// Everyone lands on the dashboard after signing in, never on a previously
// attempted deep link. Kept as a function so every login path shares one rule.
export function getPostLoginPath() {
  return DASHBOARD_PATH;
}

// Dashboard sends users with zero projects to the import screen, unless they
// just came from it (Dashboard / Cancel link) so they are not trapped there.
export function shouldRedirectToImport({ storageReady, projectCount, cameFromImport = false } = {}) {
  return Boolean(storageReady) && Number(projectCount) === 0 && !cameFromImport;
}
