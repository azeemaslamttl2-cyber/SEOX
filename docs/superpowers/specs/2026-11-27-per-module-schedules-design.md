# Per-module sync schedules: design

Approved in chat on 2026-11-27.

## Intent
On the Auto Sync page (`/sync/:projectId`) each module has its own schedule, so different modules run at different
frequencies and times. Today a website has one frequency and one next-run time, and the checkboxes only choose what
that single run includes.

## Modules
Website crawling, Search Console, PageSpeed, EEAT Audit, Semantic Audit, Crawl Optimization, W3C Validation, GTmetrix.
Keywords follow Search Console. Business Profile keeps its own schedule.

## Behaviour
- Per module: on/off, frequency, "next run starts from" date and time (website timezone), last run and result, next run,
  Run now.
- "Automation enabled" stays the master switch for all modules. Timezone and crawl limits stay per website.
- "Apply one schedule to all" copies one frequency and start time to every row.
- Changing one module never moves another module's next run.
- Nothing changes on day one: every module copies the website's current frequency, start and next-run time.
- A run starts within a few minutes of the chosen time; later when many are due together.
- One module failing does not delay or reschedule the others. Crawl, Search Console and PageSpeed retry with backoff;
  the other five wait for their next slot.
- GTmetrix runs at most once a day (each test spends credits).
- Module pages, Speed page and the Auto Sync dashboard show the per-module times.

## Approaches
1. **A schedule row per module in a new table, one scheduler** (chosen). The project row keeps the lease and the
   earliest next-run time, so claiming stays as it is.
2. A JSON column on the existing settings row: smaller, but per-module status and retries are awkward and every update
   rewrites all modules.
3. A scheduler per module: they would collide and overload the server and outside services.

## Constraints
- Additive only: no existing table or data is dropped or altered. Old code ignores the new table (safe rollback).
- No project or schedule is deleted.
- Existing columns (`crawl_enabled`, `gsc_enabled`, `integrations_enabled`, `resume_scope`, `consecutive_failures`,
  `next_run_at`) stay maintained from the module rows, because other code reads them.

## Left to the builder
Layout details of the table, wording, helper names.
