import { Navigate } from "react-router-dom";
import { Database, Loader2 } from "lucide-react";
import IconRail from "../components/auditor/IconRail.jsx";
import SecondaryNav from "../components/auditor/SecondaryNav.jsx";
import TopBar from "../components/auditor/TopBar.jsx";
import { useFullCrawlState, useProjectSelection } from "../context/CrawlContext.jsx";
import RouteOutlet from "../components/RouteOutlet.jsx";

export default function AuditorLayout() {
  const { projects, storageReady } = useProjectSelection();
  // The project list carries only the newest crawl rows of large crawls; the
  // auditor reports read every row, so the full crawl is fetched here.
  const fullCrawlStatus = useFullCrawlState();

  if (!storageReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-900 px-6 text-white">
        <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-ink-800/70 px-5 py-4 shadow-2xl shadow-black/20">
          <span className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-brand-500/15 text-brand-300">
            <Database className="h-5 w-5" />
            <Loader2 className="absolute -right-1 -top-1 h-4 w-4 animate-spin text-brand-400" />
          </span>
          <div>
            <p className="text-sm font-semibold">Restoring your audit</p>
            <p className="text-xs text-white/50">
              Loading saved project URLs, issues, and crawl history.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (projects.length === 0) {
    return <Navigate to="/projects/add" replace />;
  }

  return (
    <div className="app-shell relative min-h-screen overflow-x-clip bg-ink-900 text-white">
      <div className="flex">
        <IconRail />
        <SecondaryNav />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <main className="app-main min-w-0 flex-1 px-4 pb-12 pt-4 lg:px-6">
            {fullCrawlStatus === "loading" && (
              <div className="mb-3 flex items-center gap-2 rounded-xl border border-white/10 bg-ink-800/70 px-4 py-2 text-xs text-white/70" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-400" />
                Loading the full crawl - showing the latest crawled URLs until it arrives.
              </div>
            )}
            {fullCrawlStatus === "error" && (
              <div className="mb-3 rounded-xl border border-amber-300/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200" role="alert">
                The full crawl could not be loaded; reports show the latest crawled URLs only. Reload the page to try again.
              </div>
            )}
            <RouteOutlet />
          </main>
        </div>
      </div>
    </div>
  );
}
