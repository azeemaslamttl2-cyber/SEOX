import { Globe2, Hash, Tags } from "lucide-react";
import { useProjectSelection } from "../../context/CrawlContext.jsx";
import { useBrandRadarConfig } from "../../lib/brandRadarDataforseo.js";
import { useBrandRadarWeb } from "../../lib/brandRadarWeb.js";

function formatWhen(value) {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function Card({ icon: Icon, title, hint, children }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01]">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-5 py-4">
        <Icon className="h-4 w-4 text-white/40" />
        <h3 className="text-sm font-bold text-white">{title}</h3>
        {hint ? <span className="text-xs text-white/35">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

function Empty({ children }) {
  return <p className="px-5 py-8 text-center text-sm text-white/40">{children}</p>;
}

// Which part of the web result to show: "mentions" (Overview) or "topics" (Topics page).
export default function BrandRadarWebSection({ show = "mentions" }) {
  const { project } = useProjectSelection();
  const config = useBrandRadarConfig();
  const { loading, error, data } = useBrandRadarWeb(project?.id, config);
  const title = show === "topics" ? "Topics from your website" : "Brand mentions on your website";

  return (
    <section className="space-y-4" aria-label={title}>
      <div>
        <h2 className="font-display text-base font-bold text-white">{title}</h2>
        <p className="text-xs text-white/40">
          Found by text analysis of the {project?.domain || "project"} pages saved by the crawler. Not AI data and not part of any AI score.
          {data?.pagesAnalysed ? ` ${data.pagesAnalysed.toLocaleString()} pages analysed${data.computedAt ? `, ${formatWhen(data.computedAt)}` : ""}.` : ""}
        </p>
      </div>

      {!project?.id ? (
        <Card icon={Globe2} title={title}><Empty>Select a project to see its website data.</Empty></Card>
      ) : error ? (
        <p className="rounded-2xl border border-amber-300/20 bg-amber-300/[0.04] px-5 py-6 text-sm text-amber-200/90">{error}</p>
      ) : loading && !data ? (
        <Card icon={Globe2} title={title}><Empty>Analysing saved pages</Empty></Card>
      ) : data?.empty ? (
        <Card icon={Globe2} title={title}><Empty>{data.message}</Empty></Card>
      ) : show === "topics" ? (
        <div className="grid gap-5 xl:grid-cols-2">
          <Card icon={Tags} title="Topics" hint="phrases used across pages">
            {data?.topics?.length ? (
              <table className="w-full text-left text-xs">
                <thead><tr className="border-b border-white/10"><th className="px-4 py-3 font-semibold text-white/45">Topic</th><th className="px-4 py-3 font-semibold text-white/45">Pages</th></tr></thead>
                <tbody>
                  {data.topics.map((item) => (
                    <tr key={item.topic} className="border-b border-white/[0.06]"><td className="px-4 py-2.5 text-white/80">{item.topic}</td><td className="px-4 py-2.5 text-white/60">{item.pages}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : <Empty>No recurring topics found yet.</Empty>}
            {data?.methods?.topics ? <p className="border-t border-white/10 px-5 py-3 text-[11px] text-white/35">{data.methods.topics}</p> : null}
          </Card>
          <Card icon={Hash} title="Entities" hint={data?.entities?.available ? `named entities (${data.entities.engine})` : "named entities"}>
            {data?.entities?.items?.length ? (
              <table className="w-full text-left text-xs">
                <thead><tr className="border-b border-white/10"><th className="px-4 py-3 font-semibold text-white/45">Entity</th><th className="px-4 py-3 font-semibold text-white/45">Type</th><th className="px-4 py-3 font-semibold text-white/45">Mentions</th></tr></thead>
                <tbody>
                  {data.entities.items.map((item) => (
                    <tr key={`${item.entity}-${item.type}`} className="border-b border-white/[0.06]"><td className="px-4 py-2.5 text-white/80">{item.entity}</td><td className="px-4 py-2.5 text-white/60">{item.type}</td><td className="px-4 py-2.5 text-white/60">{item.mentions}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : <Empty>{data?.methods?.entities || "No named entities found."}</Empty>}
          </Card>
        </div>
      ) : (
        <Card icon={Globe2} title="Pages that mention each name" hint="title, heading, description or URL">
          {data?.mentions?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-white/10">
                    {["Name", "Pages", "Exact", "Close spelling", "Positive", "Neutral", "Negative", "Example"].map((column) => (
                      <th key={column} className="px-4 py-3 font-semibold text-white/45">{column}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.mentions.map((item) => (
                    <tr key={item.name} className="border-b border-white/[0.06]">
                      <td className="px-4 py-3 font-medium text-white">{item.name}{item.role === "brand" ? <span className="ml-2 text-[10px] text-white/35">your brand</span> : null}</td>
                      <td className="px-4 py-3 text-white/70">{item.pages}</td>
                      <td className="px-4 py-3 text-white/70">{item.exact}</td>
                      <td className="px-4 py-3 text-white/70">{item.fuzzy}</td>
                      <td className="px-4 py-3 text-emerald-300/80">{item.sentiment.positive}</td>
                      <td className="px-4 py-3 text-white/60">{item.sentiment.neutral}</td>
                      <td className="px-4 py-3 text-amber-300/80">{item.sentiment.negative}</td>
                      <td className="max-w-[260px] truncate px-4 py-3 text-white/55" title={item.examples?.[0]?.url}>{item.examples?.[0]?.snippet || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <Empty>No names to look for. Set a brand on the Brand Radar page.</Empty>}
          {data?.methods?.mentions ? <p className="border-t border-white/10 px-5 py-3 text-[11px] text-white/35">{data.methods.mentions} {data.methods.sentiment}</p> : null}
        </Card>
      )}
    </section>
  );
}
