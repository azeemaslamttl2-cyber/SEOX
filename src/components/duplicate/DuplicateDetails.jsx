import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import Pager from "../Pager.jsx";
import { useClientPagination } from "../../hooks/useClientPagination.js";
import { SENTENCE_CAP, duplicateActions, sectionOf } from "../../lib/duplicateInsights.js";

const CARD = "rounded-2xl border border-white/[0.06] bg-white/[0.02] p-6";
const INPUT = "rounded-lg border border-white/10 bg-ink-900 px-2.5 py-2 text-xs text-white/80 outline-none focus:border-brand-500/60";
const n = (value) => Number(value || 0).toLocaleString("en-US");

const PageLink = ({ url }) => <a href={url} target="_blank" rel="noreferrer" className="break-all text-violet-400 underline">{url}</a>;

function Bar({ percent, color = "bg-violet-500" }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </div>
  );
}

const matchColor = (percent) => (percent > 50 ? "bg-rose-500" : percent > 25 ? "bg-amber-500" : "bg-emerald-400");

function Table({ head, children }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-white/10 uppercase tracking-wide text-white/40">{head.map((h) => <th key={h} className="px-2 py-2">{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Section({ title, note, children }) {
  return (
    <section className={CARD}>
      <h3 className="font-display text-base font-bold">{title}</h3>
      {note && <p className="mt-1 text-xs text-white/45">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Paged({ rows, label, head, render }) {
  const { pageRows, pagerProps } = useClientPagination(rows, rows);
  return (
    <>
      <Table head={head}>{pageRows.map(render)}</Table>
      <Pager {...pagerProps} label={label} className="mt-3" />
    </>
  );
}

function SentenceRow({ item }) {
  const [open, setOpen] = useState(false);
  return (
    <tr className="border-b border-white/[0.05] align-top">
      <td className="px-2 py-2">
        {item.text}
        {open && <ul className="mt-2 space-y-1">{item.urls.map((url) => <li key={url}><PageLink url={url} /></li>)}</ul>}
      </td>
      <td className="px-2 py-2">
        <button type="button" className="underline" aria-expanded={open} onClick={() => setOpen(!open)}>{item.pages} pages</button>
      </td>
      <td className="px-2 py-2">{item.words}</td>
      <td className="px-2 py-2"><span className={`app-badge app-badge-${item.template ? "neutral" : "warning"}`}>{item.template ? "Template" : "Content"}</span></td>
    </tr>
  );
}

/** The Summary tab below the donut: totals, spread, what to do, and where the repetition is. */
export function DuplicateOverview({ pages, insights }) {
  const [kind, setKind] = useState("all");
  const sentences = useMemo(() => insights.sentences.filter((s) => kind === "all" || (kind === "template") === s.template), [insights, kind]);
  const worst = useMemo(() => [...pages].filter((p) => p.matchPercent > 0).sort((a, b) => b.matchPercent - a.matchPercent || b.matchWords - a.matchWords).slice(0, 10), [pages]);
  if (!pages.length) return null;
  const { totals, bands } = insights;
  const tiles = [
    ["Unique words", n(totals.unique)],
    ["Duplicate words", n(totals.duplicate)],
    ["Common words", n(totals.common)],
    ["Average words per page", n(totals.averageWords)],
    ["Average repeated text per page", `${totals.averageMatch}%`],
    ["Pages over 25% repeated", n(totals.highOverlap)],
    ["Thin pages (under 300 words)", n(totals.thin)],
    ["Repeated sentences found", n(totals.sentences)],
    ["Page pairs sharing text", n(totals.pairs)],
    ["Titles used more than once", n(insights.duplicateTitles.length)],
    ["Template sentences", n(totals.templateSentences)],
    ["Average HTML size", `${n(totals.averageSizeKb)} KB`],
  ];
  const biggest = Math.max(1, ...bands.map((b) => b.pages));

  return (
    <div className="mt-5 space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3 text-center">
            <div className="font-display text-xl font-black text-white">{value}</div>
            <div className="text-[11px] text-white/45">{label}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="What to look at first">
          <ol className="list-decimal space-y-2 pl-5 text-sm">{duplicateActions(insights).map((text) => <li key={text}>{text}</li>)}</ol>
        </Section>
        <Section title="Pages by share of repeated text">
          <div className="space-y-3">
            {bands.map((band) => (
              <div key={band.label} className="grid grid-cols-[130px_1fr_70px] items-center gap-3 text-xs">
                <span>{band.label}</span>
                <Bar percent={(band.pages / biggest) * 100} color={matchColor(band.min)} />
                <span className="text-right font-bold">{band.pages} pages</span>
              </div>
            ))}
          </div>
        </Section>
      </div>

      <Section title="Most affected pages">
        {worst.length ? (
          <Table head={["Page", "Repeated", "Repeated words", "Total words", "Shares text with"]}>
            {worst.map((p) => (
              <tr key={p.url} className="border-b border-white/[0.05] align-top">
                <td className="px-2 py-2"><div className="font-semibold">{p.title}</div><PageLink url={p.url} /></td>
                <td className="w-40 px-2 py-2"><div className="flex items-center gap-2"><Bar percent={p.matchPercent} color={matchColor(p.matchPercent)} /><strong>{p.matchPercent}%</strong></div></td>
                <td className="px-2 py-2">{n(p.matchWords)}</td>
                <td className="px-2 py-2">{n(p.wordCount || p.words)}</td>
                <td className="px-2 py-2">{n(p.matchPages)} pages</td>
              </tr>
            ))}
          </Table>
        ) : <p className="text-sm text-white/45">No page has repeated text.</p>}
      </Section>

      <Section title="Repeated sentences" note={`Ordered by how much text they repeat. Drawn from up to ${SENTENCE_CAP} repeated sentences per page. "Template" means it appears on at least half of the pages.`}>
        <select className={`${INPUT} mb-3`} aria-label="Kind of sentence" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="all">All sentences</option><option value="content">Content only</option><option value="template">Template only</option>
        </select>
        {sentences.length
          ? <Paged rows={sentences} label="Repeated sentences pagination" head={["Sentence", "Found on", "Words", "Kind"]} render={(item) => <SentenceRow key={item.text} item={item} />} />
          : <p className="text-sm text-white/45">No repeated sentences of this kind.</p>}
      </Section>

      <Section title="Page pairs sharing the most text" note="Sentences that appear on both pages. Template sentences are left out.">
        {insights.pairs.length ? (
          <Paged
            rows={insights.pairs}
            label="Page pairs pagination"
            head={["Page A", "Page B", "Shared sentences", "Shared words", "Example"]}
            render={(pair) => (
              <tr key={`${pair.a} ${pair.b}`} className="border-b border-white/[0.05] align-top">
                <td className="max-w-[260px] px-2 py-2"><PageLink url={pair.a} /></td>
                <td className="max-w-[260px] px-2 py-2"><PageLink url={pair.b} /></td>
                <td className="px-2 py-2">{pair.sentences}</td>
                <td className="px-2 py-2 font-bold">{n(pair.words)}</td>
                <td className="max-w-[320px] px-2 py-2 text-white/45">{pair.example.slice(0, 160)}{pair.example.length > 160 ? "…" : ""}</td>
              </tr>
            )}
          />
        ) : <p className="text-sm text-white/45">No two pages share a sentence.</p>}
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="By site section">
          <Table head={["Section", "Pages", "Words", "Average repeated", "Highest"]}>
            {insights.sections.map((s) => (
              <tr key={s.name} className="border-b border-white/[0.05]">
                <td className="px-2 py-2 font-semibold">{s.name}</td>
                <td className="px-2 py-2">{s.pages}</td>
                <td className="px-2 py-2">{n(s.words)}</td>
                <td className="px-2 py-2">{s.averageMatch}%</td>
                <td className="px-2 py-2">{s.highest}%</td>
              </tr>
            ))}
          </Table>
        </Section>
        <Section title="Titles used more than once">
          {insights.duplicateTitles.length ? (
            <ul className="space-y-3 text-xs">
              {insights.duplicateTitles.slice(0, 15).map((t) => (
                <li key={t.title}>
                  <div className="font-semibold">{t.title} <span className="text-white/45">({t.urls.length} pages)</span></div>
                  {t.urls.slice(0, 5).map((url) => <div key={url}><PageLink url={url} /></div>)}
                  {t.urls.length > 5 && <div className="text-white/45">and {t.urls.length - 5} more</div>}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-white/45">Every scanned page has its own title.</p>}
        </Section>
      </div>
    </div>
  );
}

const COLUMNS = [
  ["Page", (p) => p.url],
  ["Match %", (p) => p.matchPercent],
  ["Match words", (p) => p.matchWords],
  ["Duplicate", (p) => p.duplicateWords],
  ["Common", (p) => p.commonWords],
  ["Unique", (p) => p.uniqueWords],
  ["Words", (p) => p.wordCount || p.words],
  ["Match pages", (p) => p.matchPages],
  ["Size KB", (p) => p.sizeKb],
];

function PageRow({ page }) {
  const [open, setOpen] = useState(false);
  const matches = page.matches || [];
  return (
    <>
      <tr className="border-b border-white/[0.05] align-top">
        <td className="max-w-[360px] px-2 py-2">
          <button type="button" className="text-left font-semibold underline" aria-expanded={open} onClick={() => setOpen(!open)}>{page.title || "Untitled"}</button>
          <div><PageLink url={page.url} /></div>
        </td>
        <td className="px-2 py-2"><div className="flex w-24 items-center gap-2"><Bar percent={page.matchPercent} color={matchColor(page.matchPercent)} /><strong>{page.matchPercent}%</strong></div></td>
        {COLUMNS.slice(2).map(([label, value]) => <td key={label} className="px-2 py-2">{n(value(page))}</td>)}
      </tr>
      {open && (
        <tr>
          <td colSpan={COLUMNS.length} className="bg-white/[0.03] px-3 py-3 text-xs">
            <p className="mb-2 text-white/45">Section: {sectionOf(page.url)}</p>
            {matches.length ? (
              <ul className="space-y-2">
                {matches.map((match, i) => (
                  <li key={i}>
                    <span className={`app-badge app-badge-${match.type === "duplicate" ? "danger" : "warning"} mr-2`}>{match.type === "duplicate" ? "On one other page" : `On ${match.matchPages.length} other pages`}</span>
                    {match.text}
                    <div className="mt-0.5 text-white/45">
                      {match.matchPages.slice(0, 5).map((other) => <div key={other.url}><PageLink url={other.url} /></div>)}
                      {match.matchPages.length > 5 && <div>and {match.matchPages.length - 5} more</div>}
                    </div>
                  </li>
                ))}
                {matches.length >= SENTENCE_CAP && <li className="text-white/45">Only the first {SENTENCE_CAP} repeated sentences of a page are kept.</li>}
              </ul>
            ) : <p>{page.matchPercent > 0 ? "Short phrases are shared with other pages, but no whole sentence." : "No repeated sentences on this page."}</p>}
          </td>
        </tr>
      )}
    </>
  );
}

/** The Duplicate Content tab: every scanned page, searchable, filterable and sortable. */
export function DuplicatePagesTable({ pages, busy }) {
  const [query, setQuery] = useState("");
  const [min, setMin] = useState("0");
  const [sort, setSort] = useState({ column: 1, down: true });
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const value = COLUMNS[sort.column][1];
    return pages
      .filter((p) => p.matchPercent >= Number(min) && (!needle || `${p.url} ${p.title}`.toLowerCase().includes(needle)))
      .sort((a, b) => {
        const x = value(a) ?? 0;
        const y = value(b) ?? 0;
        const order = typeof x === "string" ? x.localeCompare(y) : x - y;
        return sort.down ? -order : order;
      });
  }, [pages, query, min, sort]);
  const { pageRows, pagerProps } = useClientPagination(rows, rows);

  return (
    <div className="mt-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className={`${INPUT} min-w-[240px]`} placeholder="Search URL or title" aria-label="Search URL or title" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select className={INPUT} aria-label="Minimum repeated text" value={min} onChange={(e) => setMin(e.target.value)}>
          <option value="0">All scanned pages</option><option value="1">With repeated text</option><option value="11">Over 10%</option><option value="26">Over 25%</option><option value="51">Over 50%</option>
        </select>
        <span className="text-xs text-white/45">{rows.length} of {pages.length} pages. Click a title to see its repeated sentences.</span>
      </div>
      <div className="overflow-x-auto rounded-2xl border border-white/[0.06] bg-white/[0.02] px-3">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-white/10 uppercase tracking-wide text-white/40">
              {COLUMNS.map(([label], i) => {
                const active = sort.column === i;
                const Icon = !active ? ArrowUpDown : sort.down ? ArrowDown : ArrowUp;
                return (
                  <th key={label} className="px-2 py-3" aria-sort={active ? (sort.down ? "descending" : "ascending") : "none"}>
                    <button type="button" className="flex items-center gap-1 font-bold uppercase" onClick={() => setSort({ column: i, down: active ? !sort.down : i !== 0 })}>
                      {label} <Icon className="h-3 w-3" />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>{pageRows.map((page) => <PageRow key={page.url} page={page} />)}</tbody>
        </table>
        {!rows.length && (
          <p className="py-10 text-center text-sm text-white/45">
            {pages.length ? "No page matches this search." : busy ? "Scan in progress..." : "No duplicate content records yet. Run Scan Site to check this website."}
          </p>
        )}
      </div>
      <Pager {...pagerProps} label="Duplicate content pagination" className="mt-4" />
    </div>
  );
}
