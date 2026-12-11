import { usePagedList } from "../hooks/usePagedList.js";
import Pager from "./Pager.jsx";

/**
 * Pages a list that is rendered as cards or list items instead of a table.
 *   <PagedItems items={plugins}>{(rows) => <ul>{rows.map(...)}</ul>}</PagedItems>
 * Shows the shared pagination bar under the list only when there are more than 10 items.
 */
export default function PagedItems({ items, children, resetKey = "", className = "mt-3" }) {
  const list = Array.isArray(items) ? items : [];
  const { rows, pagerProps } = usePagedList(list, { resetKey: `${list.length}|${resetKey}` });
  return (
    <>
      {children(rows)}
      <Pager {...pagerProps} className={className} />
    </>
  );
}
