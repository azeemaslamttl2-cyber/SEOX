# AI Smart: Alert, Issue Reporting & Notification System. Phase 1 Audit and Proposal

Date: 2026-11-25. Status: **ANALYSIS ONLY. Nothing has been changed** (no code, schema, config, data or deployment).
Method: read-only code survey (backend, jobs/infra, frontend, database) plus a read-only check of the local dev DB schema. Production was not accessed.
Labels: **[E]** = evidence seen in code/notes, **[H]** = hypothesis/unverified, **[ADMIN]** = needs your input.

---

## 0. Executive summary

1. **There is no alerting of any kind today.** No email sender, no SMS/WhatsApp, no Slack/webhook, no client-side error reporting, no generic health endpoint, no CI. Failures are returned to the user's screen, written to module-specific tables, or `console.error`'d to journald. [E]
2. **A lot of failure data already exists** and can feed alerts without touching module behaviour: `ai_usage_logs`, `project_sync_runs`/`project_sync_source_runs`, `studio_runs`/`studio_run_logs`/`studio_jobs`, `gbp_jobs`/`gbp_job_alerts`/`gbp_api_usage`, `jira_sync_logs`/`jira_jobs`, `gtmetrix_*`, `worker_heartbeats`. [E]
3. **Two prerequisites would block a dashboard:**
   - **Admin UI looks unreachable.** `AuthContext` always sets `claims = {}`, so `isAdmin` is always false and `ProtectedRoute requireAdmin` redirects everyone. Admin pages also call `user.getIdToken()` (a Firebase leftover) which the stored session object does not have. I confirmed `claims` is never populated in `src/context/AuthContext.jsx`. I did not test it in a browser. [E/H]
   - **No mail transport exists** and no provider has been chosen. [ADMIN]
4. **Strongest current-issue evidence** (from project notes, not re-verified today): prod AI is down: Claude and DeepSeek both out of credit (2026-11-24); GBP quota = 0 (case open since 2026-09-11); `worker_heartbeats` has no schema in the repo.
5. **Recommended approach:** a small additive layer: one `alerts_*` table family (lazy `CREATE TABLE IF NOT EXISTS`, no FKs, matching house conventions), a single `reportIssue()` server function, a **poller** that turns existing failure data into issues (zero changes to existing modules for phase A), a mail outbox worker, and a dashboard in the admin area. Existing modules are only touched later, one at a time, behind a feature flag, and only to add a non-throwing `reportIssue()` call.

---

## 1. Application inventory (modules)

Runtime: single Node process (vite preview :4173 behind nginx, systemd `seo-crawl.service`) + Python NLP service (127.0.0.1:8765) + MySQL. Handlers use Cloudflare-style `onRequest`. Frontend: React/Vite, lazy routes. [E]

| # | Module | Frontend routes | Backend (functions/api, _lib) | Background work |
|---|---|---|---|---|
| 1 | Auth & accounts | /login /register | auth.js, auth-token.js, passkeys | none |
| 2 | Admin & settings | /admin/*, /settings/* | admin-data, api-settings, settings/*, admin-stripe, ai-integrations | none |
| 3 | Projects & dashboard | /dashboard /projects | projects.js, project-info/details, page-urls | none |
| 4 | Site Auditor / crawler | /auditor/* | auditor.js, crawler/fetch, check-redirects | **browser-driven crawl** (no server job) |
| 5 | Project Sync (auto) | /sync | sync/index, sync/jobs, sync-*.js | cron tick, 1 project/tick |
| 6 | On-Page SEO | /on-page/* | page-urls (new), ai-suggestions | none (browser engine) |
| 7 | Technical SEO | /tech-seo/* | pagespeed, gtmetrix, w3c, wordpress-security, screaming-frog, backlinks | PageSpeed in sync |
| 8 | Keywords | /keywords/* | keywords/*, autocomplete, kw-*, keyword-*.js | keywords source in sync |
| 9 | Content Writer / semantic tools | /content/*, /semantic-seo | content-writer*, content/*, nlp/*, writer-nlp | NLP service |
| 10 | AI Content Studio | /studio/* | studio/* (~15 endpoints, ~40 libs, 21 tables) | cron tick (studio jobs) |
| 11 | Local SEO / GBP | /local-seo/* | gbp/* (14 endpoints) | cron tick every 10 min |
| 12 | GSC / Bing / Yandex | /gsc/* | gsc-token, webmaster-api | GSC source in sync |
| 13 | Off-page | /off-page/* | off-page/* | none |
| 14 | GEO | /geo/* | geo/* (9 endpoints) | none |
| 15 | SEO tools | /seo-tools/* | seo-tools/* | none |
| 16 | Brand Radar / YouTube / Schema | /brand-radar, /youtube, /schema-seo | proxy (DataForSEO), ai-tools | none |
| 17 | Jira integration | /jira/tickets | jira/* (~10 endpoints, ~20 libs) | cron tick every 5 min |
| 18 | Payments (Stripe Connect) | /admin/stripe, /admin/payments, settings | stripe-connect, admin-stripe | none; **no webhook, no billing code** |
| 19 | AI provider layer | (Settings → AI) | ai-client.js (6 providers), ai-provider, ai-integrations, ai-usage | n/a |
| 20 | SEO Intelligence | (API only) | seo/research, seo-intel-*, nlp-service | NLP |
| 21 | Infra | n/a | nginx, systemd, certbot, backups, MySQL | cron backup |

Not present in code [E]: email sending, SMS, WhatsApp, Social module, billing/pricing pages. The brief lists SMS/WhatsApp/payment-gateway monitoring; only Stripe Connect exists, so those items are **N/A until built**.

### AI providers actually wired [E]
`openai, gemini, llama, grok, deepseek, claude`: exactly **one active at a time** (`admin_settings.ai_provider`), no fallback between providers. Which is live on prod is [H]; project notes say Claude was active and both Claude and DeepSeek returned credit errors on 2026-11-24. Other providers' keys are untested.

---

## 2. Architecture overview (relevant to alerting)

- **Auth:** HS256 JWT (8 h), user re-checked every request. Two admin mechanisms: `users.is_admin`/`role` (JWT) and a second static `admin_token`/`ADMIN_TOKEN` check used by content/keyword/W3C tools. [E] (The static token is a security smell: see §9.)
- **Scheduling:** none in-process. Four runner endpoints (`/api/sync|gbp|jira|studio/jobs`) need an **external cron** with shared-secret headers. Documented cron: Jira */5, GBP */10, DB backup daily 02:30. **No documented cron for Sync or Studio.** Whether they exist on prod is unknown. [E/H]
- **DB conventions to follow:** lazy `ensure*Tables`, `CREATE TABLE IF NOT EXISTS`, no FKs, `user_id BIGINT UNSIGNED`, `project_id VARCHAR(255)`, `utf8mb4_general_ci`, UTC datetimes via helper, mirrored in `mysql_tables.sql` + dated file in `migration/mysql/`. Prod quirks: 256K sort buffer (never sort wide rows), collation mismatch on joins to `users`/`user_projects`. [E]

---

## 3. Existing error detection and logging

| Mechanism | What it captures | Gap |
|---|---|---|
| `console.error/warn` (unstructured, `[sync-runner]` prefixes) | server 5xx via `errorResponse`, sync runner, module-processor | no structure, no retention beyond journald, no routing |
| 4 different error JSON shapes (`{error}`, `{success,status,message}`, `{ok,error}`, `{success,error}`) | | no central handler; many handlers bypass helpers |
| `ai_usage_logs` | every AI call outcome incl. `error_kind` (quota/auth/rate_limit/model/unavailable…) | best-effort write (swallowed); table breaks conventions (VARCHAR(64) ids, no COLLATE) |
| `project_sync_runs`, `project_sync_source_runs`, `project_sync_settings.consecutive_failures` | per-run/per-source errors, reaper marks stuck runs failed after 30 min | no auto-pause, no admin-wide view, no alert |
| `studio_runs.last_error`, `studio_run_logs`, `studio_jobs` (failed/dead) | stage failures, dead letters | no heartbeat, no alert |
| `gbp_jobs`, `gbp_job_alerts` (with acknowledge), `gbp_api_usage`, `gbp_sync_logs` | job failures, API status codes | GBP-only, visible only on that page |
| `jira_jobs`, `jira_sync_logs` | dead jobs, HTTP status | no heartbeat, no alert |
| `worker_heartbeats` | last_seen/status for **'sync' and 'gbp-scheduler' only** | **no CREATE in repo**; deploy guide says "confirm it exists"; only consumer is the GBP page |
| Frontend | `RouteErrorBoundary` → `console.error`; chunk-reload listener | **no `window.onerror`, nothing reported to server**; ~100 empty `catch` blocks (§5.4) |

---

## 4. Findings, classified

### 4.1 CONFIRMED / currently evidenced (not hypothetical)
IDs are proposed identifiers for the future issue register.

| ID | Title | Section | Severity | Evidence |
|---|---|---|---|---|
| CUR-01 | Prod AI providers out of credit (Claude "credit balance too low", DeepSeek 402) | AI Integrations | **Critical** | project note 2026-11-24 (open at last note) |
| CUR-02 | Google Business Profile API quota is 0 → all calls 429 | GBP | High | `gbp-quota.js` header; case 3-9564000042240 filed 2026-09-11; local `gbp_api_usage` 30 rows |
| CUR-03 | Admin UI unreachable: `claims` never populated; `getIdToken()` missing | Admin/Auth | High (blocks this project) | `AuthContext.jsx` (verified by me); `useAdminData.js:94`, `AdminApis.jsx:46` |
| CUR-04 | No email transport; password reset is a stub returning ok | Notifications/Auth | Medium | `auth.js:425`; grep for mail libs found none |
| CUR-05 | `worker_heartbeats` table has no DDL in repo | Monitoring | Medium | only `rate-limit.js` + deploy guide |
| CUR-06 | NLP service failures are silent (null → built-in fallback) | Content/NLP | Medium | `nlp-client.js:5-6,40-78`; no unit file/health probe in repo |
| CUR-07 | Expired Domain Finder availability is `Math.random()` (simulated) | Off-page | Medium | project note 2026-11-18; excluded from AI Suggestions |
| CUR-08 | "Ubersuggest" feature wraps Google autocomplete (no Neil Patel API call found) | Keywords | Low | file headers only [H-leaning] |
| CUR-09 | Silent data-loss paths in `CrawlContext` (project save/delete/IndexedDB `.catch(()=>{})`) | Auditor | Medium | ~10 sites, e.g. `:684 :722 :727 :1051` |
| CUR-10 | Expired JWT not detected client-side; raw-`fetch` pages show generic error instead of sign-out; `clearInvalidSession` is dead code | Auth/Frontend | Medium | `authenticatedApiFetch.js:36-39` |
| CUR-11 | `ADMIN_TOKEN` static env token grants admin in ~19 places (no expiry/identity) | Security | High | grep in functions |
| CUR-12 | GBP/Jira DDL not reproducible from git (Jira only in `migration.txt`) | DB | Low | no CREATE found |
| CUR-13 | No CI; tests optional in deploy guide; 3 pre-existing failing admin/settings tests | Quality | Low | `node --test` baseline (I ran it today) |
| CUR-14 | `build.log`, `vite-dev.*.log` are git-tracked (credentials file and service-account.json are NOT) | Hygiene | Low | `git ls-files` |
| CUR-15 | Stripe: no webhook endpoint, no payment-failure handling | Payments | Medium | only Connect calls in `stripe.js` |

### 4.2 Potential issues that should be monitored (NOT confirmed bugs)
- Scheduler cron missing/stopped for **Sync or Studio** (503 when token unset; reaper only runs inside a tick). Jira doc example URL lacks `/api/jira/jobs` (doc typo [H]).
- Sync throughput cap 12 projects/hour (1 per 5-min tick); no auto-pause after repeated failures (backoff max 6 h, retries forever).
- Bare `fetch` to Google bypassing `googleFetch()` (IPv6 ETIMEDOUT class); sort-buffer "Out of sort memory" class on any wide-row ORDER BY.
- Provider-key problems for OpenAI/Gemini/Llama/Grok (untested); `AI_KEY_ENCRYPTION_KEY` absent on prod (falls back to GBP key).
- WPScan free quota (25/day install-wide); DataForSEO balance/pause (402/40201); GTmetrix credits; PageSpeed key missing; PageSpeed/Bing not configured.
- Google OAuth reachability (split-horizon DNS; branding verification previously failed).
- SSL expiry (certbot renew, no monitoring), disk/RAM (manual only), nightly backup success (no check; kept 14 days on same VPS), MySQL availability.
- Auth anomalies: `failed_login_attempts`/`locked_until` exist in `users`: usable for brute-force alerts.
- `ai_usage_logs` write failures swallowed → blind spot.

### 4.3 Recommended improvements (design-level)
Structured logger, one error envelope, global fetch observer on the client, `reportSwallowed()` for known silent catches, `/api/health` endpoint, heartbeats for Jira/Studio, NLP health probe, auto-pause for chronically failing sync projects.

---

## 5. Recommended monitoring points per module

### 5.1 Frontend (client reporter → `POST /api/alerts/client-events`)
Hook points [E]: `main.jsx` + `App.jsx:247` (install), `RouteErrorBoundary.componentDidCatch`, the `window.fetch` patch in `authenticatedApiFetch.js` (single choke point for all `/api/*` failures: 5xx, network, 401 bursts), `window.onerror`, `unhandledrejection`. Rate-limit and sample client-side (e.g. max 5/min/session, dedupe by fingerprint) so a broken page cannot flood the server. Never send request bodies, tokens or form values.

### 5.2 Backend
Central `reportIssue()` called from: `errorResponse`/`apiErrorResponse` (the two existing 5xx choke points), DB connection failures (`mysql.js` pool errors), long requests (>N s), and the job runners' catch blocks. Handlers that bypass the helpers (`Response.json`) need a one-line wrapper later, module by module.

### 5.3 AI / third-party (event + poll)
Source of truth = `ai_usage_logs` (poll grouped by provider/`error_kind`/window) plus `classifyAiFailure`, `describeDataForSeoError`, `GtmetrixError.kind`, GBP backoff state, Jira `CIRCUIT_OPEN`. Rules: quota/auth on the **active** provider = Critical; rate_limit/unavailable above threshold = High; inactive provider failure = Low. Only configured providers are monitored (read `admin_settings`, never assume).

### 5.4 SEO / content modules
Event-based from existing result rows where they exist (sync sources: gsc/keywords/crawl/pagespeed; studio stages; gtmetrix tests; wp-security scans). Browser-only tools (On-Page, Auditor, content tools) are covered by the client reporter + API 5xx. Known silent-catch hotspots to convert **later and individually**: CrawlContext (`:208 :650 :684 :722 :727 :1022 :1051–1062 :1321`), ProjectsContext `:300`, Auditor explorers/reports, SemanticContentWriter autosave, GbpCard, techseo hooks, ~18 in `semanticsx`.

### 5.5 Automation
Heartbeat staleness per worker (`sync`, `gbp-scheduler` exist; add `jira`, `studio`, `nlp`, `backup`); dead-lettered jobs (gbp/jira/studio); stuck-running runs (>30 min, already reaped, alert on reaper action); `consecutive_failures ≥ N`; unacknowledged `gbp_job_alerts`; scheduler 503 (token unset).

### 5.6 Security & infrastructure
Auth failures/lockouts (`users.failed_login_attempts`, `locked_until`), admin-token use (log identity), 403s on admin endpoints, SSL expiry (certbot/`openssl s_client`), disk/RAM/swap, MySQL up/slow, backup file age, NLP `/health`. **Email content for security events is redacted** (no IPs/emails of third parties, no tokens); detail only on the dashboard behind admin auth.

---

## 6. Responsible-person / team matrix  **[ADMIN input required for every name/email]**

No people, teams or addresses are invented. All assignments below default to **Pending Administrator Assignment**.

| Section | Suggested owner role | Backup | Default severity floor to email | Reminder | Escalation |
|---|---|---|---|---|---|
| AI provider layer & credits | AI/Backend | Pending | Critical/High immediate | 4 h until acked | Admin after 1 h (Critical) |
| Auth & sessions | Backend | Pending | High | 24 h | Admin after 4 h |
| Project Sync / Crawler | Technical | Pending | High | 24 h | Admin after 4 h |
| Site Auditor / On-Page / Tech SEO | SEO | Pending | High (digest for Med/Low) | 24 h | Admin after 24 h |
| Content Writer / Studio / NLP | Content + Backend | Pending | High | 24 h | Admin after 24 h |
| Keywords / GSC | SEO | Pending | High | 24 h | n/a |
| GBP / Local SEO | Local SEO owner | Pending | High (quota issue is already known: suppress duplicates) | 72 h | n/a |
| Jira integration | Backend | Pending | High | 24 h | n/a |
| Payments (Stripe) | Finance/Technical | Pending | Critical/High | 4 h | Admin after 1 h |
| Infra (SSL, disk, DB, backups, cron) | System administrator | Pending | Critical/High immediate | 4 h | Admin-of-admins [ADMIN] |
| Frontend client errors | Frontend | Pending | digest only unless spike | daily | n/a |

Model: a `person` can own many sections; a section can have many recipients plus backups; "Unassigned" issues roll up to all active admins (`users.is_admin`).

---

## 7. Severity, dedup and escalation rules (proposal) **[ADMIN to approve thresholds]**

- **Critical:** outage/security/data-loss risk: active AI provider quota/auth failure, DB unreachable, SSL < 7 days, backup missing > 36 h, all workers stale, repeated admin-auth abuse. → immediate email + dashboard; reminder 4 h; escalate to admins after 1 h unacknowledged.
- **High:** major feature/integration down: sync/studio/jira/gbp worker stale > 2× interval, dead-lettered jobs, provider rate-limit storm, 5xx rate spike on a module. → immediate (configurable), reminder 24 h.
- **Medium:** partial/recurring: single-project sync failures, NLP fallback in use, repeated client JS errors on one route. → hourly/daily digest.
- **Low:** isolated warnings, config nags. → daily/weekly digest.
- **Dedup key:** `module + error_class + normalized_target` (+ project for project-scoped). Same key increments `occurrences`/`last_seen_at` on the open issue. **No new email** unless: severity increases, status goes Resolved→Reopened, a reminder interval elapses, or occurrence count crosses a configured step (10, 100…).
- **Throttle:** max N emails per recipient per hour; excess collapses into one "N more issues" digest. **Loop guard:** failures of the alert system itself (mail send, poller) are recorded as `system.alerts` issues but **never trigger mail through the same failing path**: they surface on the dashboard and via a secondary channel [ADMIN].
- **Auto-resolve:** poller-sourced issues resolve after M clean windows (suggested; ignored/acked issues are respected).

---

## 8. Centralized dashboard design

Location: new admin page (route near `App.jsx:377-385`, nav item in `AdminLayout.jsx:13-20`, page `src/pages/admin/AdminAlerts.jsx`), plus an "Alerts" tab in Settings for recipient/rule config (`settingsCatalog.js`). Avoid the name clash with existing `/auditor/alerts` (that is an Auditor issues view). Reuse `.admin-card`, `.admin-stat`, `.admin-table`, `.admin-badge`, `.app-pagination`, `PageStatus`, `useClientPagination`, dark `AdminLayout` style.

- **Overview cards:** total, Critical/High/Medium/Low, New, In progress, Resolved, Reopened, Unassigned, system-health strip (worker heartbeats, mail queue depth, last poller run).
- **Issue list:** filters (section, severity, status), search by ID/title, recurring flag, sort by last seen/occurrences. Detail drawer: sanitized error, stack (admin-only), affected URL/page, occurrences timeline, assignee(s), comments, status history, notification history (sent/failed/retried).
- **Actions:** reassign, change status, comment, Ignore (mandatory reason, auditable), re-send/test email.
- **Statuses:** New → Assigned → Notification Sent → In Progress → Resolved ↔ Reopened; Ignored (reason required).
- **Config pages:** people, section assignments, severity rules, schedules/digest, escalation, reminder intervals, test email, delivery history, configuration change log.
- **Extensibility:** modules registered in an `alert_modules` table (seeded by code, new rows auto-added on first report) so new app modules need no schema change.

---

## 9. Email notification workflow

1. Source calls `reportIssue({module, errorClass, severity, title, message, url, context})` (never throws, never awaits mail).
2. Sanitizer strips secrets (reuse `redact()` from `ai-client.js`, plus key/token/email/pattern scrubbing; truncate stack/context).
3. Dedup lookup by fingerprint → create or update issue (one transaction).
4. Resolve recipients (section → people → backups; fall back to admins; else "Pending Administrator Assignment").
5. Insert row(s) into `alert_notifications` (outbox, status `queued`), mark issue `Notification Sent` only after delivery.
6. Outbox worker (run from the existing cron pattern, or a new `/api/alerts/jobs` tick with its own token) sends via the chosen provider, records result, retries with backoff (e.g. 1/5/30 min, max 5), then `failed` → surfaces on dashboard.
7. Reminders/escalation evaluated each tick against `last_notified_at`, status, severity.
8. Digests for Medium/Low built from open issues since last digest.

**Email body:** Issue ID, title, section, affected page/functionality, severity, detected time (UTC + recipient tz, `users.timezone` exists), sanitized error, stack only where policy allows (default: Critical/High to technical owners, never in security-class mails), repro steps if known, URL, assignee, deep link to dashboard issue, recommended next action. **Never** secrets, tokens, passwords or unnecessary personal data.

**Transport options [ADMIN decision]:** (a) company SMTP relay (needs host/port/credentials in `admin_settings`, sealed like AI keys), (b) transactional API (Resend/SendGrid/Mailgun, new vendor + key), (c) Microsoft 365/Google Workspace SMTP. Requires no new npm dependency if done with Node's built-in `net/tls` or `fetch` to an HTTP API; SMTP library (`nodemailer`) is the usual choice but would be a **new dependency, needing your approval**. Also needs SPF/DKIM for the sending domain [ADMIN/IT].

---

## 10. Proposed database schema (additive; finalize after approval)

All tables: `ENGINE=InnoDB utf8mb4 utf8mb4_general_ci`, no FKs, UTC `DATETIME`, lazy `ensureAlertTables(pool)` + mirror in `mysql_tables.sql` + dated migration file. **No existing table is altered.**

| Table | Purpose | Key columns / indexes |
|---|---|---|
| `alert_modules` | module registry (code-seeded) | `module_key` UNIQUE, name, enabled, default_severity_floor |
| `alert_people` | responsible persons | id, name, email, `user_id` NULL, active, timezone |
| `alert_assignments` | person ↔ module, role primary/backup/cc | UNIQUE(module_key, person_id, role) |
| `alert_issues` | one row per deduped issue | `public_id` UNIQUE, `fingerprint` (indexed, unique per open state via `open_key`), module_key, severity, status, title, summary, first_seen_at, last_seen_at, occurrences, assignee_person_id, project_id/user_id NULL, source, resolved_at, ignored_reason |
| `alert_events` | occurrence log (bounded, pruned) | issue_id, occurred_at, sanitized message, context JSON (size-capped), request id |
| `alert_comments` | internal notes | issue_id, author_user_id, body, created_at |
| `alert_status_history` | audit trail | issue_id, from, to, actor, reason, at |
| `alert_notifications` | mail outbox + history | issue_id, person_id, kind(immediate/reminder/escalation/digest), status(queued/sent/failed), attempts, next_attempt_at, provider_message_id, error |
| `alert_rules` | per-module/severity thresholds, digest schedule, reminder & escalation intervals | module_key NULL = global |
| `alert_config_log` | audit of configuration changes | actor, change JSON, at |
| `alert_poll_state` | cursor per poller source (e.g. last `ai_usage_logs.id`) | source UNIQUE, cursor, last_run_at, last_status |

Reuse (read-only): `users.is_admin/role/email/timezone/notification_preferences`, `ai_usage_logs`, run/job tables above, `worker_heartbeats` (**add DDL via lazy ensure only after confirming prod state**), `gbp_job_alerts` (left as is; mirrored into the central view, not replaced). Collation: always explicit; join to `users` via ids fetched separately or `COLLATE` clauses.

---

## 11. Backend and frontend requirements

**Backend (new files only in phase 1 of build):** `functions/_lib/alerts-schema.js`, `alerts-store.js`, `alerts-report.js` (`reportIssue`, sanitizer, fingerprint), `alerts-poller.js` (sources: ai_usage_logs, sync runs, studio/gbp/jira jobs, heartbeats, system checks), `alerts-mailer.js` (transport adapter), `functions/api/alerts/*.js` (issues, people, rules, notifications, client-events, jobs, health), cron entry. Auth: `requireAdmin` (JWT identity) only. **Do not use the static `ADMIN_TOKEN` path.** Register routes in `vite.config.js` (prod serves `/api` from vite preview) and `app/api/...`.
**Frontend:** fix admin claims/token plumbing (CUR-03) first; `AdminAlerts` page + components; settings tab; client reporter module (≈100 lines) installed at `main.jsx`.
**Prerequisite fix scope (needs your approval, it changes existing code):** populate `claims` from the login payload/`/api/auth/profile`; replace `user.getIdToken()` with `getSessionToken()` in 4 files.

---

## 12. Security & performance considerations
- Admin-only endpoints via JWT admin; the client-events endpoint is authenticated (any user) but rate-limited, size-capped and sanitized; unauthenticated errors (login page) go through a very small capped anonymous endpoint [ADMIN decision] or are dropped.
- Secrets never stored: scrub before persist, not only before email. Mail credentials sealed like AI keys.
- All reporting is fire-and-forget with a try/catch and a short in-memory circuit breaker so the monitor can never break a request or loop.
- Poller reads with index-backed `id > cursor` queries (add index on `ai_usage_logs(created_at)` only if missing, via lazy ensure after checking prod). Never `ORDER BY` wide rows (256K sort buffer).
- Event table retention (e.g. 90 days) mirrors `pruneOldRuns`.
- Monitor-the-monitor: heartbeat `alerts-poller` and `alerts-mailer`; a stale one is shown in the dashboard header and (if mail still works) mailed to admins; separate cron-level check (`curl --fail` + local mail) recommended [ADMIN].
- Client reporter: dedupe + sampling, `sendBeacon`/fetch with `keepalive`, no PII.

---

## 13. Data protection, backup and rollback strategy (for the approved build)
1. Before any change: full `mysqldump` of prod (single-transaction), verify with `gzip -t` + table count + "Dump completed"; copy off-server (current backups are on the same VPS). Record `SHOW CREATE TABLE` for every table, `dist/` copy, per-file `.bak-<date>` copies, and env/config inventory (names only).
2. Schema is **create-only**; no `ALTER`/`DROP`/`TRUNCATE` on existing tables. Rollback = restore file backups + `DROP TABLE alert_*` (new tables only; no user data inside).
3. Test every migration on a staging/local copy restored from the dump (MySQL 8 prod vs 9.1 local collation differences noted).
4. Feature flag `alerts.enabled` in `admin_settings` (default off); phase deploys behind it; per-module enable switches.
5. Compare row counts of key tables (users, user_projects, project_sync_*, ai_usage_logs, gbp_*, studio_*) before/after.

## 14. Regression testing strategy
- Baseline now: `node --test` = 3162 tests, 3159 pass, 3 pre-existing failures (admin validation route, two settings-tab tests). New work must not add failures.
- Add: unit tests (fingerprint/dedup, sanitizer with secret fixtures, severity/escalation engine, throttling, outbox retry), real-MySQL integration test like `tests/pageUrls.test.js` (idempotent upserts, transactions, isolation), poller tests against fixture rows, mailer tested with a stub transport, fault-injection (mailer down, DB down → no user-visible effect, no loops).
- Manual/browser regression on staging: login, projects, audit, on-page analyzer, sync, studio, GBP, settings, admin. Verify admin fix does not expose admin pages to non-admins.
- Load: poller cost per tick, mail outbox under a 1000-event burst, client reporter flood test.

---

## 15. Phased roadmap, effort and risk
Effort = engineer-days (single experienced dev, includes tests; ±30%).

| # | Phase | Scope | Complexity | Days | Key risks |
|---|---|---|---|---|---|
| 0 | Admin approval + decisions | owners, mail transport, thresholds | n/a | n/a | blocks everything |
| 1 | Prerequisite fixes | admin claims + token plumbing; `worker_heartbeats` DDL check | Low-Med | 1-2 | touches auth UI; must not widen admin access |
| 2 | Schema + store | `alerts-schema`, store, tests, migration file | Med | 2-3 | collation/sort-buffer on prod |
| 3 | People/assignments/rules admin API+UI | | Med | 3-4 | UX scope creep |
| 4 | `reportIssue` + poller (no module edits) | AI usage, sync, studio/gbp/jira jobs, heartbeats, system checks | Med-High | 4-6 | false positives; threshold tuning |
| 5 | Mail engine | outbox, transport, retry, throttle, reminders, digest | Med-High | 4-5 | deliverability (SPF/DKIM), dependency choice |
| 6 | Dashboard | overview, list, detail, comments, status, history | Med-High | 5-7 | size of UI |
| 7 | Client reporter + server-error hook | `main.jsx`, boundary, fetch observer, `errorResponse` hook | Med | 3-4 | flood/PII, must never break pages |
| 8 | Escalation & reporting | escalation ladder, weekly report | Med | 2-3 | |
| 9 | Hardening/regression | full regression, load, security review | Med | 3-4 | |
| 10 | Production rollout | backup, staged flag-on, monitor | Low-Med | 1-2 | prod drift (teammate edits, CRLF patches) |
| 11 | Optional: module-level hooks, silent-catch conversion | one module at a time | Low each | 5-10 | regression risk per module |

**Total core (1-10): ≈ 28-40 engineer-days** (about 6-8 calendar weeks for one developer). Optional module hooks add 1-2 weeks.

## 16. Risks and mitigations
- Alert fatigue → dedup, digests, floors per module, "Ignore with reason", tuning period with email to admins only.
- Monitor causes outage → fire-and-forget, circuit breaker, size caps, off-by-default flag, kill switch.
- Silent mail failure → outbox status, dashboard banner, secondary channel.
- Prod drift / CRLF patching → drift-check every touched file (known list of server-only edits), new files preferred over edits.
- Secret leakage in logs/emails → scrub-before-persist, fixtures-based tests, security-class mails carry no detail.
- Known open prod problems (AI credit, GBP quota) will page immediately on day one → pre-agree suppression/acknowledge state.
- Admin-claims fix could mis-grant admin → server remains the authority (`requireAdmin`), UI flag is cosmetic; test with non-admin account.

## 17. Final recommendations
1. Approve the **additive poller-first design**: highest value, lowest regression risk (existing modules untouched in phases 1-8 except the admin-claims fix and the optional client reporter).
2. Decide the **mail transport** (and whether adding `nodemailer` is acceptable).
3. Provide owners/emails per §6, thresholds per §7, and a secondary channel for "the alerter is down".
4. Authorize prerequisite fix CUR-03 and, separately, retiring the static `ADMIN_TOKEN` path (CUR-11) as a security follow-up.
5. Immediately (independent of this project): top up or switch the AI provider (CUR-01), confirm prod crons for Sync/Studio/Jira/GBP, confirm `worker_heartbeats` exists on prod, and stop tracking `build.log`/`vite-dev.*.log` (CUR-14).

## 18. Items requiring administrator input
Responsible persons/teams and emails (§6) · mail transport + sender domain (§9) · severity thresholds, digest times, reminder/escalation intervals (§7) · who receives alerts about the alerting system itself · whether anonymous (pre-login) client errors are collected · retention periods · approval for any new dependency · approval of the admin-claims fix · confirmation of which AI provider is active on prod and which crons exist · SMS/WhatsApp/payment-gateway scope (none exist today).

## 19. Audit limitations
Read-only code survey; ~400 backend files were sampled by directory, not read line by line. Production was **not** accessed (cron entries, `worker_heartbeats`, active provider, live error rates are unverified). Local DB row contents were not inspected. Items marked [H] are hypotheses. `AUDIT_REPORT_FINAL.md`, `PERFORMANCE_UPGRADE_PLAN.md`, `CLOUDFLARE.md` were not read in depth.
