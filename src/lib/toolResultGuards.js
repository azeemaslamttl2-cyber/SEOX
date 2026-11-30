// A run that produced no usable data. It must never replace the last successful result: the failure is recorded on
// that result instead (lastFailure) so the previous valid data stays available everywhere, including the dashboard.
export function isFailedToolResult(toolKey, value) {
  if (!value || typeof value !== "object") return true;
  if (value.status === "failed" || value.status === "error") return true;
  if (toolKey === "speed") {
    const hasMobile = Number.isFinite(value.mobile?.score) && value.mobile.score > 0;
    const hasDesktop = Number.isFinite(value.desktop?.score) && value.desktop.score > 0;
    return !hasMobile && !hasDesktop;
  }
  return false;
}
