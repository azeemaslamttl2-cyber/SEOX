import { Loader2 } from "lucide-react";
import { STATUS_STYLE, SEVERITY_STYLE, gradeTone } from "../../lib/gtmetrixFormat.js";

export function Card({ title, subtitle, action, children, className = "" }) {
  return (
    <section className={`rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5 ${className}`}>
      {(title || action) && (
        <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {title && <h3 className="font-display text-sm font-bold">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs text-white/45">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function StatusChip({ status }) {
  const s = STATUS_STYLE[status];
  if (!s) return <span className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] font-semibold text-white/40">Not provided</span>;
  return <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${s.text} ${s.bg} ${s.border}`}>{s.label}</span>;
}

export function SeverityChip({ severity }) {
  const s = SEVERITY_STYLE[severity] || SEVERITY_STYLE.info;
  return <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${s.text} ${s.bg} ${s.border}`}>{s.label}</span>;
}

/** Circular grade/score badge. `value` null renders an em dash, never a made-up number. */
export function GradeRing({ grade, score, size = 112, label }) {
  const stroke = 9;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const pct = score === null || score === undefined ? 0 : Math.max(0, Math.min(100, score));
  const color = gradeTone(grade);
  return (
    <div className="relative flex-shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${label || "Score"}: ${grade || "no grade"}${score !== null && score !== undefined ? `, ${score} out of 100` : ""}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={circ - (pct / 100) * circ} style={{ transition: "stroke-dashoffset 700ms ease" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-3xl font-black leading-none" style={{ color }}>{grade || "—"}</span>
        <span className="mt-1 text-[11px] font-semibold tabular-nums text-white/50">{score === null || score === undefined ? "—" : `${Math.round(score)}%`}</span>
      </div>
    </div>
  );
}

export function Spinner({ label }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-white/60">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}
    </span>
  );
}

export function Empty({ icon: Icon, title, children }) {
  return (
    <div className="app-empty-state">
      {Icon && <Icon className="h-6 w-6" />}
      <p className="font-semibold">{title}</p>
      {children && <p>{children}</p>}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="tablist">
      {tabs.map((t) => {
        const active = value === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`gtmetrix-tab-${t.id}`}
            aria-selected={active}
            aria-current={active ? "page" : undefined}
            onClick={() => onChange(t.id)}
            className={`flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-bold transition ${active
              ? "bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30"
              : "text-white/40 hover:bg-white/[0.04] hover:text-white/70"}`}
          >
            {t.icon}
            {t.label}
            {t.badge !== undefined && t.badge !== null && (
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${active ? "bg-brand-500/20" : "bg-white/10"}`}>{t.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
