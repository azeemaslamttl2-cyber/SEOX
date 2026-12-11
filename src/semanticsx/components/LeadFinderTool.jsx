import { Link } from 'react-router-dom';
import { AlertCircle, MapPin, Settings } from 'lucide-react';
import ProvenanceBadge from '../../components/ProvenanceBadge.jsx';

/**
 * Lead Finder needs a server-side Google Places search backend that does not exist yet. Until it does, this page
 * says so plainly instead of calling a missing route or showing leads nobody searched for.
 */
const LeadFinderTool = () => (
  <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
    <div className="flex items-center gap-3">
      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.06]"><MapPin className="h-5 w-5" /></span>
      <div>
        <h1 className="text-xl font-bold">Lead Finder</h1>
        <p className="text-sm opacity-70">Find local businesses that need SEO help.</p>
      </div>
      <ProvenanceBadge status="UNAVAILABLE" className="ml-auto" />
    </div>

    <div className="app-alert app-alert-warning" role="status">
      <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
      <div className="space-y-2 text-sm">
        <p className="font-semibold">This tool&apos;s data source is not configured yet.</p>
        <p>
          Lead Finder searches Google Places for businesses in a location and then scores them. That needs a server-side
          Google Places search service (with a Places API key kept on the server), and it has not been built or connected to
          this installation. No leads, scores or contact details are shown because none can be measured.
        </p>
        <p className="opacity-80">What is needed: a Google Places search backend and a Places API key stored in Settings.</p>
      </div>
    </div>

    <Link to="/settings" className="ui-button inline-flex items-center gap-2">
      <Settings className="h-4 w-4" /> Open Settings
    </Link>
  </div>
);

export default LeadFinderTool;
