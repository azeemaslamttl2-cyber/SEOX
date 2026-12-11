import { Link } from "react-router-dom";
import { CalendarClock } from "lucide-react";
import { useAuth } from "../../../context/AuthContext.jsx";

/** The schedule itself lives at /admin/schedule; this tab is the way in from Settings. */
export default function SchedulePanel() {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <p className="settings-lede">The service schedule is available to administrators only.</p>;
  return (
    <div className="space-y-3">
      <p className="settings-lede">See when every recurring service last ran, when it runs next, and change the timing or pause it.</p>
      <Link to="/admin/schedule" className="inline-flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-400">
        <CalendarClock size={16} /> Open service schedule
      </Link>
    </div>
  );
}
