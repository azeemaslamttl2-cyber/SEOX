# Speed page: progress, report time and automatic test schedule

Approved 2026-11-27 ("yes"), with the condition: nothing belonging to a project is deleted without admin approval.

**Why:** users should know when a speed test is running, how old the report is, and when the next automatic test is due.

**Today:** the 5-minute sync scheduler already runs PageSpeed per project, but mobile only, into sync history; the Speed
page and dashboard read `project_data.speed`, so they never change. "Cached 0h ago" is fixed text.

**Approaches:** (a) extend the existing sync PageSpeed step to build and save the full homepage report (chosen);
(b) a separate speed scheduler - rejected, duplicate jobs and duplicate PageSpeed requests.

**Design**
- Scheduled run also tests desktop and saves the homepage report to `project_data.speed` (same shape as a manual test).
  A failure keeps the last good report and records `speed.lastFailure`.
- Manual test: "Page Speed Test in Progress...", buttons disabled, survives leaving the page; a failed run never
  replaces a good report with estimates.
- Page shows Last Tested, Testing Frequency, Next Automatic Test / "Automatic Testing Disabled", link to /sync.
  Times in the browser's time zone with its abbreviation.
- Speed page and dashboard check every minute (while visible) and load a newer report.

**Non-goals:** new history tables, changing frequencies or scheduler capacity, deleting orphan schedules or projects.
