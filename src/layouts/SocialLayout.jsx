import IconRail from "../components/auditor/IconRail.jsx";
import SocialSecondaryNav from "../components/social/SocialSecondaryNav.jsx";
import SocialTopBar from "../components/social/SocialTopBar.jsx";
import RouteOutlet from "../components/RouteOutlet.jsx";

export default function SocialLayout() {
  return (
    <div className="app-shell relative min-h-screen overflow-x-clip bg-ink-900 text-white">
      <div className="flex">
        <IconRail />
        <SocialSecondaryNav />
        <div className="flex min-w-0 flex-1 flex-col">
          <SocialTopBar />
          <main className="app-main min-w-0 flex-1 px-4 pb-12 pt-4 lg:px-6">
            <RouteOutlet />
          </main>
        </div>
      </div>
    </div>
  );
}
