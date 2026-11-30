import { useEffect } from "react";
import RunSchedule from "./RunSchedule.jsx";
import { useSpeedWatch } from "../../hooks/useSpeedWatch.js";
import { describeSpeedSchedule, isNewerStamp, lastRunTime } from "../../lib/speedSchedule.js";

/**
 * RunSchedule for a module the scheduler runs. `module` is its sync source key; `onNewer` is called when an
 * automatic run has stored something newer than `result` (the result on screen).
 */
export default function ModuleRunSchedule({ projectId, module, label, result, lastRunAt = lastRunTime(result), hasRun, failure = result?.lastFailure, onNewer }) {
  const watch = useSpeedWatch(projectId, undefined, lastRunAt, module);
  useEffect(() => {
    if (watch && isNewerStamp(watch.stamp, { ...result, syncedAt: result?.syncedAt || lastRunAt })) onNewer?.();
    // Only a new answer from the server can make the page stale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch]);

  return (
    <RunSchedule
      lastRunAt={lastRunAt}
      hasRun={hasRun}
      lastRunDetail={result?.source === "scheduled" ? "automatic" : ""}
      schedule={projectId ? (watch ? describeSpeedSchedule(watch.settings, new Date(), { key: module, label }) : null) : "none"}
      changeTo={watch && projectId ? `/sync/${encodeURIComponent(projectId)}` : ""}
      failure={failure}
    />
  );
}
