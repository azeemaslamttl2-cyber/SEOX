import { Link } from "react-router-dom";
import { Card } from "../gtmetrix/ui.jsx";
import { projectIdOf, show } from "../../lib/mozApi.js";
import { SourceLine, Tile, useMozQuery } from "./MozShared.jsx";

const hostOf = (project) => {
  const raw = String(project?.fullUrl || project?.url || project?.domain || "").trim();
  try { return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./i, ""); } catch { return ""; }
};

/** Website overview: shows saved Moz figures only, so opening the dashboard never spends rows. */
export default function MozDashboardCard({ project }) {
  const site = hostOf(project);
  const q = useMozQuery("site-metrics", projectIdOf(project), site ? { query: site } : null);
  if (!site) return null;
  const m = q.result?.data?.metrics;
  return (
    <Card title="Moz authority" subtitle="Moz's predictive scores, not Google ranking factors."
      action={<Link to="/tech-seo/backlinks?view=moz" className="ui-button ui-button-secondary">Open Moz data</Link>}>
      {m ? (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-4">
            <Tile label="Domain Authority" value={show(m.domainAuthority)} />
            <Tile label="Spam Score" value={show(m.spamScore, "%")} />
            <Tile label="Linking root domains" value={show(m.linkingDomains)} />
            <Tile label="Inbound links" value={show(m.inboundLinks)} />
          </div>
          <SourceLine result={q.result} />
        </div>
      ) : (
        <p className="text-sm text-white/45">No Moz figures saved for {site} yet.</p>
      )}
    </Card>
  );
}
