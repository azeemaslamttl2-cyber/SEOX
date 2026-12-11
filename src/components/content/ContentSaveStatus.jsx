// Small status line shown by every AI Content module: Generating... / Saving... / Saved / Save failed / Loading saved data...
export default function ContentSaveStatus({ persist }) {
  if (!persist) return null;
  const text = persist.hasProject ? persist.status : "Select a project to save your results.";
  if (!text) return null;
  const failed = /failed|could not/i.test(text);
  return (
    <div className={`text-right text-[11px] font-semibold ${failed ? "text-red-500" : text === "Saved" ? "text-emerald-600" : "text-white/50"}`} role="status" aria-live="polite" data-testid="content-save-status">
      {text}
    </div>
  );
}
