/** Plain-language reading of a donut when the page does not supply its own message. */
export function describeSegments(segments) {
  const segs = (segments || []).filter((s) => s && Number.isFinite(Number(s.value)));
  const total = segs.reduce((a, s) => a + Number(s.value), 0);
  if (!total) return { tone: "neutral", text: "No data for this chart yet." };
  const n = (v) => Number(v).toLocaleString();
  const find = (re) => segs.find((s) => re.test(String(s.label)));
  const bad = find(/^(?!.*\b(without|no)\b).*(broken|error|fail)/i);
  const http = find(/^http$/i);
  const https = find(/^https$/i);
  const redirect = find(/redirect/i);
  const parts = [];
  let tone = "ok";
  if (http || https) {
    if (http && http.value > 0) { tone = "warn"; parts.push(`${n(http.value)} of ${n(total)} URLs still use insecure HTTP. Move them to HTTPS.`); }
    else parts.push(`All ${n(total)} URLs use secure HTTPS.`);
  } else {
    const top = segs.reduce((a, s) => (s.value > a.value ? s : a), segs[0]);
    const share = Math.round((top.value / total) * 1000) / 10;
    parts.push(`${top.label}: ${n(top.value)} of ${n(total)} (${share}%).`);
  }
  if (bad && bad.value > 0) { tone = "warn"; parts.push(`${n(bad.value)} ${String(bad.label).toLowerCase()} need fixing first.`); }
  else if (redirect && redirect.value > 0) { parts.push(`${n(redirect.value)} redirect${redirect.value === 1 ? "" : "s"}; keep redirect chains short.`); }
  else if (!http && !https && /status|success|2xx/i.test(segs.map((s) => s.label).join(" "))) parts.push("No broken links.");
  return { tone, text: parts.join(" ") };
}

/**
 * Animated SVG donut chart.
 *
 * Props:
 *   segments: [{ label, value, color }]
 *   size: pixel diameter
 *   thickness: stroke width
 */
export default function DonutChart({ segments, size = 150, thickness = 18, center, centerLabel, message }) {
  const auto = message === undefined && segments.length > 0;
  const note = auto ? describeSegments(segments) : message;
  const hasTotal = segments.reduce((sum, s) => sum + s.value, 0) > 0;
  if (auto && center === undefined && hasTotal) { center = segments.reduce((sum, s) => sum + s.value, 0); centerLabel = centerLabel || "total"; }
  const total = segments.reduce((sum, s) => sum + s.value, 0) || 1;
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="flex items-center gap-5">
      <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          {/* Track */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#e2e5ee"
            strokeWidth={thickness}
          />
          {/* Segments */}
          {segments.map((seg, i) => {
            const length = (seg.value / total) * circumference;
            const dasharray = `${length} ${circumference}`;
            const el = (
              <circle
                key={i}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={thickness}
                strokeDasharray={dasharray}
                strokeDashoffset={-offset}
                strokeLinecap="butt"
                className="origin-center transition-all duration-700"
              />
            );
            offset += length;
            return el;
          })}
        </svg>
        {center !== undefined && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="font-display text-2xl font-bold tabular-nums">
              {center.toLocaleString()}
            </span>
            {centerLabel && (
              <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/50">
                {centerLabel}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <ul className="space-y-2 text-sm">
          {segments.map((s, i) => (
            <li key={i} className="flex items-center gap-2.5">
              <span
                className="h-2.5 w-2.5 flex-shrink-0 rounded-full"
                style={{ backgroundColor: s.color }}
              />
              <span className="flex-1 truncate text-white/70">{s.label}</span>
              <span className="font-semibold tabular-nums text-white">
                {s.value.toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
        {note && (
          <p className={`mt-3 rounded-lg border px-3 py-2 text-xs leading-snug ${note.tone === "warn" ? "border-amber-500/30 bg-amber-500/10 text-amber-200" : note.tone === "neutral" ? "border-white/10 bg-white/[0.03] text-white/55" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"}`}>
            {note.text}
          </p>
        )}
      </div>
    </div>
  );
}
