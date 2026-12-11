import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useProjectSelection } from "../context/CrawlContext.jsx";
import IconRail from "../components/auditor/IconRail.jsx";
import BrandRadarSecondaryNav from "../components/brandradar/BrandRadarSecondaryNav.jsx";
import BrandRadarTopBar from "../components/brandradar/BrandRadarTopBar.jsx";
import RouteOutlet from "../components/RouteOutlet.jsx";

export default function BrandRadarLayout() {
  const { project } = useProjectSelection();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const projectId = project?.id ? String(project.id) : "";
  const lastProject = useRef(projectId);
  // Switching project drops the old project's ?brand=&domain= from the URL so the new project's own data loads.
  useEffect(() => {
    if (lastProject.current && lastProject.current !== projectId && search) navigate(pathname, { replace: true });
    lastProject.current = projectId;
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="app-shell relative min-h-screen overflow-x-clip bg-ink-900 text-white">
      <div className="flex">
        <IconRail />
        <BrandRadarSecondaryNav />
        <div className="flex min-w-0 flex-1 flex-col">
          <BrandRadarTopBar />
          <main className="app-main min-w-0 flex-1 px-4 pb-12 pt-4 lg:px-6">
            <RouteOutlet />
          </main>
        </div>
      </div>
    </div>
  );
}
