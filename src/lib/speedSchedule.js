// What the Speed page says about automatic testing, from the project's saved sync settings.

const FREQUENCY_LABELS = {
  "1h": "Every hour", "3h": "Every 3 hours", "6h": "Every 6 hours", "12h": "Every 12 hours",
  daily: "Every 24 hours", "2d": "Every 2 days", weekly: "Every week", monthly: "Every month",
};

function frequencyLabel({ frequency, customIntervalMinutes: minutes }) {
  if (frequency !== "custom") return FREQUENCY_LABELS[frequency] || frequency || "";
  return minutes % 60 === 0 ? `Every ${minutes / 60} hours` : `Every ${minutes} minutes`;
}

export function describeSpeedSchedule(settings, now = new Date(), { key = "pagespeed", label = "PageSpeed" } = {}) {
  const off = (reason) => ({ enabled: false, reason, frequency: "", nextAt: null, due: false });
  if (!settings?.enabled) return off("Automatic sync is turned off for this website.");
  if (settings.pausedReason) return off(`Automatic sync is paused: ${settings.pausedReason}`);
  // Each module has its own schedule; older answers carry only the website-wide one.
  const module = settings.modules?.[key];
  if (module ? !module.enabled : !settings.integrations?.includes(key)) return off(`${label} is not selected in this website's automatic sync.`);
  if (module) {
    const at = module.nextRunAt || null;
    return { enabled: true, reason: "", frequency: frequencyLabel(module), nextAt: at, due: Boolean(at) && Date.parse(at) <= now.getTime() };
  }
  // A resume slice that only finishes other work does not run PageSpeed; the normal slot does.
  const resume = settings.resumeScope || [];
  const nextAt = resume.length && !resume.includes(key) ? settings.normalNextRunAt : settings.nextRunAt;
  return {
    enabled: true,
    reason: "",
    frequency: frequencyLabel(settings),
    nextAt: nextAt || null,
    due: Boolean(nextAt) && Date.parse(nextAt) <= now.getTime(),
  };
}

/** "November 27, 2026 at 2:45 PM GMT+5", in the viewer's time zone unless one is given. */
export function formatReportTime(iso, timeZone) {
  const date = new Date(iso || NaN);
  if (Number.isNaN(date.getTime())) return "";
  const day = new Intl.DateTimeFormat("en-US", { timeZone, month: "long", day: "numeric", year: "numeric" }).format(date);
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date);
  return `${day} at ${time.replace(/\u202f/g, " ")}`;
}

/** "15 minutes ago" */
export function formatAgo(iso, now = new Date()) {
  const minutes = Math.floor((now.getTime() - Date.parse(iso || "")) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  const [amount, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"} ago`;
}

/** "in 5 days"; empty once the time has passed. */
export function formatUntil(iso, now = new Date()) {
  const minutes = Math.ceil((Date.parse(iso || "") - now.getTime()) / 60000);
  if (!(minutes > 0)) return "";
  const [amount, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
  return `in ${amount} ${unit}${amount === 1 ? "" : "s"}`;
}

/** When a saved result was produced; modules name the field differently. */
export const lastRunTime = (result) => result?.analyzedAt || result?.generatedAt || result?.syncedAt || "";

/** Whether the server holds a newer report, or a newer failure, than the one on screen. */
export function isNewerStamp(stamp, shown) {
  const later = (a, b) => Boolean(a) && Date.parse(a) > (Date.parse(b || "") || 0);
  return later(stamp?.analyzedAt, lastRunTime(shown)) || later(stamp?.failedAt, shown?.lastFailure?.at);
}
