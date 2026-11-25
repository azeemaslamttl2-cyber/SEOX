// Hides navigation entries the signed-in role cannot open, so a menu never offers a link that would end in
// "Access denied". `canRoute` comes from AuthContext and already knows the enforcement mode: while access control
// is report-only (or the user is a Super Admin) every entry is kept, so this changes nothing until it is enforced.

/** Flat list: keep entries whose `to` is allowed (entries without a `to` are always kept). */
export function filterItems(items, canRoute) {
  return (items || []).filter((item) => !item?.to || canRoute(item.to));
}

/** Sectioned list ({ items: [...] }): filter each section and drop sections that end up empty. */
export function filterNav(sections, canRoute) {
  return (sections || [])
    .map((section) => ({ ...section, items: filterItems(section.items, canRoute) }))
    .filter((section) => section.items.length > 0);
}
