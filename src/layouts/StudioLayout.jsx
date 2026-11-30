import IconRail from "../components/auditor/IconRail.jsx";
import StudioSecondaryNav from "../components/studio/StudioSecondaryNav.jsx";
import ProjectSelector from "../components/ProjectSelector.jsx";
import UserMenu from "../components/UserMenu.jsx";
import RouteOutlet from "../components/RouteOutlet.jsx";

export default function StudioLayout() {
  return (
    <div className="app-shell flex h-[100dvh] overflow-hidden bg-ink-900 text-white">
      <IconRail />
      <StudioSecondaryNav />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-white/10 bg-ink-900/80 px-4 backdrop-blur-md lg:px-6">
          <ProjectSelector />
          <UserMenu />
        </header>
        <main className="app-main min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-6 lg:px-8">
          <RouteOutlet />
        </main>
      </div>
    </div>
  );
}
