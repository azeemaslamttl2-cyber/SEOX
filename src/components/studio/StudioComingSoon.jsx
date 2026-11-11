export default function StudioComingSoon({ title, phase }) {
  return (
    <div className="mx-auto max-w-2xl rounded-2xl border border-white/10 bg-white/[0.02] p-8 text-center">
      <h1 className="text-lg font-semibold text-white">{title}</h1>
      <p className="mt-2 text-sm text-white/50">Coming in a later phase ({phase}).</p>
    </div>
  );
}
