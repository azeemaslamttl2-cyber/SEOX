// The one date rule for the Search Console screens, so their totals agree.
// Ranges end two days ago: that is the newest day Google reports as final.
export const GSC_LAG_DAYS = 2;

/** Last day of a range, at local noon so converting to UTC cannot move it to another day. */
export function gscEndDate(now = new Date()) {
  const date = new Date(now);
  date.setDate(date.getDate() - GSC_LAG_DAYS);
  date.setHours(12, 0, 0, 0);
  return date;
}

/** YYYY-MM-DD of the local calendar day (toISOString would give the UTC day, one earlier in Pakistan at midnight). */
export function localIsoDate(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
