import { Activity, Info, AlertTriangle, XCircle, Clock } from "lucide-react";
import { activityTone, relativeTime, stageLabel } from "../../lib/studioOverviewModel.js";

const TONE = {
  info: { Icon: Info, node: "bg-sky-500/15 text-sky-300 ring-sky-500/25" },
  warning: { Icon: AlertTriangle, node: "bg-amber-500/15 text-amber-300 ring-amber-500/25" },
  danger: { Icon: XCircle, node: "bg-rose-500/15 text-rose-300 ring-rose-500/25" },
};

function Item({ item, last, now, fmt }) {
  const tone = TONE[activityTone(item.level)] || TONE.info;
  const { Icon } = tone;
  const when = relativeTime(item.at, now) || fmt(item.at);
  return (
    <li className="relative flex gap-3.5 pb-5 last:pb-0">
      {/* timeline rail */}
      {!last && <span className="absolute left-[15px] top-8 bottom-0 w-px bg-white/10" aria-hidden="true" />}
      <span className={`relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ${tone.node}`}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {item.stage && (
            <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-white/60">{stageLabel(item.stage)}</span>
          )}
          {item.level !== "info" && (
            <span className={`text-[10.5px] font-bold uppercase tracking-wide ${item.level === "error" ? "text-rose-300" : "text-amber-300"}`}>{item.level === "warn" ? "warning" : item.level}</span>
          )}
          {when && (
            <time dateTime={item.at || undefined} title={fmt(item.at) || undefined} className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] text-white/35">
              <Clock className="h-3 w-3" aria-hidden="true" /> {when}
            </time>
          )}
        </div>
        <p className="mt-1 break-words text-[13px] leading-snug text-white/75">{item.message}</p>
      </div>
    </li>
  );
}

/** Latest workflow events as a timeline (newest first). `live` shows a pulse while the run is active. */
export default function StudioActivityPanel({ items, live, now, fmt }) {
  const list = Array.isArray(items) ? items : [];
  return (
    <section className="flex flex-col rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.04] to-white/[0.01] p-5">
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sky-300">
            <Activity className="h-[18px] w-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-white">Recent activity</h2>
            <p className="text-xs text-white/45">{list.length ? `Latest ${list.length} workflow events` : "Workflow events appear here"}</p>
          </div>
        </div>
        {live && (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-sky-400" />
            </span>
            Live
          </span>
        )}
      </header>

      {list.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-white/10 py-10 text-center">
          <Activity className="mb-2 h-6 w-6 text-white/20" aria-hidden="true" />
          <p className="text-sm text-white/45">No activity yet</p>
          <p className="mt-0.5 text-xs text-white/30">Start the workflow to see each step here.</p>
        </div>
      ) : (
        <ol className="max-h-[28rem] overflow-y-auto pr-1" aria-label="Recent workflow activity">
          {list.map((item, idx) => <Item key={`${item.at}-${idx}`} item={item} last={idx === list.length - 1} now={now} fmt={fmt} />)}
        </ol>
      )}
    </section>
  );
}
