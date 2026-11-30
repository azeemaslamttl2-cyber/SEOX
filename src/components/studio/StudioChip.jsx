const TONES = {
  success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  danger: "border-rose-500/30 bg-rose-500/10 text-rose-300",
  warning: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  info: "border-sky-500/30 bg-sky-500/10 text-sky-300",
  neutral: "border-white/10 bg-white/[0.04] text-white/60",
};

export default function StudioChip({ tone = "neutral", children }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONES[tone] || TONES.neutral}`}>
      {children}
    </span>
  );
}
