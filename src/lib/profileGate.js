// Users cached before this release have profileCompleted undefined and are not gated.
export function needsProfile(user) {
  return user?.profileCompleted === false;
}
