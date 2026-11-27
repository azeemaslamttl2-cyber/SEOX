// A <input type="datetime-local"> has no timezone: these read and write it as wall-clock time in the website's zone.

function wallClock(ms, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const hour = String(Number(parts.hour) % 24).padStart(2, "0");
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}`;
}

const asUtc = (value) => Date.parse(`${value}:00Z`);

export function isoToZonedInput(iso, timeZone) {
  const ms = Date.parse(iso || "");
  if (Number.isNaN(ms)) return "";
  try {
    return wallClock(ms, timeZone);
  } catch {
    return "";
  }
}

export function zonedInputToIso(value, timeZone) {
  const text = String(value || "").slice(0, 16);
  // Date.parse accepts some fragments, so an empty or partial value is rejected first.
  const target = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text) ? asUtc(text) : NaN;
  if (Number.isNaN(target)) return null;
  try {
    // Correct the first guess by the zone's offset; twice covers a daylight-saving boundary.
    let ms = target;
    for (let i = 0; i < 2; i += 1) ms += target - asUtc(wallClock(ms, timeZone));
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}
