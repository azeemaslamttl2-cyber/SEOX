// One definition of "how many issues", shared by the All issues page and the sidebar badge so they cannot disagree.
// An issue here is an issue type that was actually found in the crawl (at least one affected URL).
export function issueItems(issueCategories) {
  return (issueCategories || []).flatMap((cat) =>
    cat.subgroups ? cat.subgroups.flatMap((group) => group.items) : cat.items || []
  );
}

export function actualIssueCount(issueCategories) {
  return issueItems(issueCategories).filter((item) => (item.crawled || 0) > 0).length;
}
