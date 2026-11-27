import { CalendarClock, History, Repeat } from "lucide-react";
import { Link } from "react-router-dom";
import { formatAgo, formatReportTime, formatUntil } from "../../lib/speedSchedule.js";

function Item({ icon: Icon, label, value, detail, muted }) {
  return (
    <div className="flex min-w-0 items-start gap-3 p-4">
      <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-brand-500/10 text-brand-500">
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <dt className="text-[11px] font-bold uppercase tracking-wide text-white/45">{label}</dt>
        <dd className={`mt-0.5 text-sm font-bold ${muted ? "text-white/55" : ""}`}>{value}</dd>
        {detail && <dd className="mt-0.5 break-words text-xs text-white/50">{detail}</dd>}
      </div>
    </div>
  );
}

/**
 * Last Run / Next Automatic Run / Frequency for a Technical SEO module.
 * `schedule` is describeSpeedSchedule()'s answer, null while it loads, or "none" for a module the scheduler does
 * not run.
 */
export default function RunSchedule({ lastRunAt, hasRun, lastRunDetail, schedule = "none", changeTo, failure }) {
  const ran = formatReportTime(lastRunAt);
  const last = ran
    ? { value: ran, detail: [formatAgo(lastRunAt), lastRunDetail].filter(Boolean).join(" · ") }
    : { value: hasRun ? "Date not recorded" : "Not run yet", detail: lastRunDetail, muted: true };

  let next = { value: "Loading…", muted: true };
  let frequency = { value: "Loading…", muted: true };
  if (schedule === "none") {
    next = { value: "Not scheduled", detail: "This module has no automatic schedule. Run it manually.", muted: true };
    frequency = { value: "Manual only", muted: true };
  } else if (schedule && !schedule.enabled) {
    next = { value: "Automatic Scheduling Disabled", detail: schedule.reason, muted: true };
    frequency = { value: "—", muted: true };
  } else if (schedule) {
    next = schedule.due
      ? { value: "Due now", detail: "Starts at the next scheduler check" }
      : { value: formatReportTime(schedule.nextAt) || "Being scheduled", detail: formatUntil(schedule.nextAt) };
    frequency = { value: schedule.frequency };
  }

  return (
    <section aria-label="Run schedule" className="mt-4 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
      <dl className="grid divide-y divide-white/10 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <Item icon={History} label="Last Run" {...last} />
        <Item icon={CalendarClock} label="Next Automatic Run" {...next} />
        <Item icon={Repeat} label="Frequency" {...frequency} />
      </dl>
      {(failure || changeTo) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-4 py-2.5 text-xs">
          {failure ? (
            <span className="font-semibold text-amber-600">
              Last attempt failed on {formatReportTime(failure.at)}: {failure.error}
            </span>
          ) : <span />}
          {changeTo && <Link to={changeTo} className="font-semibold text-brand-500 hover:underline">Change schedule</Link>}
        </div>
      )}
    </section>
  );
}
