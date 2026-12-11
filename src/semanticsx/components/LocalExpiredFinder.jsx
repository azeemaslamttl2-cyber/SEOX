import { Link } from 'react-router-dom';
import { AlertCircle, Globe, Settings } from 'lucide-react';
import ProvenanceBadge from '../../components/ProvenanceBadge.jsx';

/**
 * Local Expired Finder needs a local-business source plus a domain registration check. The registration check
 * (RDAP) now exists in the Expired Domain Finder, but there is no local-business source, so this page does not
 * run searches and points to the tool that does work.
 */
export default function LocalExpiredFinder() {
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.06]"><Globe className="h-5 w-5" /></span>
        <div>
          <h1 className="text-xl font-bold">Local Expired Finder</h1>
          <p className="text-sm opacity-70">Find expired or lapsed domains of local businesses.</p>
        </div>
        <ProvenanceBadge status="UNAVAILABLE" className="ml-auto" />
      </div>

      <div className="app-alert app-alert-warning" role="status">
        <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
        <div className="space-y-2 text-sm">
          <p className="font-semibold">This tool&apos;s data source is not configured yet.</p>
          <p>
            Local Expired Finder needs two things: a local-business source (for example a Google Places search backend) to
            list businesses and their websites in an area, and a registration check to see whether each domain has lapsed.
            The registration check (RDAP) is available in the Expired Domain Finder, but the local-business source has not
            been connected, so no businesses or domain statuses are shown here.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Link to="/off-page/expired-domains" className="ui-button ui-button-primary inline-flex items-center gap-2">
          <Globe className="h-4 w-4" /> Check a pasted domain list (Expired Domain Finder)
        </Link>
        <Link to="/settings" className="ui-button inline-flex items-center gap-2">
          <Settings className="h-4 w-4" /> Open Settings
        </Link>
      </div>
    </div>
  );
}
