# AI Suggestions & Recommendations — Design Spec

Date: 2026-11-06 · Status: draft for review

## 1. Goal
Add an AI Suggestions page per sidebar category that turns each module's **saved audit result** into prioritised, actionable recommendations (what is wrong, why it matters, how to fix, expected impact), using the **existing DeepSeek integration**. No new API key, no new provider, no hardcoded or invented findings.

## 2. Scope: module decisions
A module gets a tab only if it saves analysable audit data. Everything else is skipped.

### Included (11) — save results in `tool_results` today
| Category page | Module (tab) | `tool_key` source |
|---|---|---|
| Technical SEO | EEAT Audit, Semantic Audit, Robots.txt Analyzer, Crawl Optimization, Speed Optimization, W3C Validation | `useTechSeoToolResult` |
| Search Console | GSC Audit, Bing Webmaster | `useTechSeoToolResult` |
| Content & Links | Backlinks Audit, Duplicate Checker, Plagiarism Checker | `useTechSeoToolResult` |

(Exact `tool_key` strings are read from each page when the registry is written.)

### Deferred — registered automatically once they save a result
- **Screaming Frog, WordPress Security** (Content & Links): no stored result today; no tab until they save one.
- **Keyword Cannibalization** (Keywords): saves results, but is the only such module in its group; add when a Keywords hub is justified.
- **Site Auditor** (`/auditor`): has its own issue list; revisit separately.

### Skipped — no audit output (generators, lookups, action tools)
Dashboard, Projects, GSC Insights pages (Overview/Pages/Keywords/Anonymous), On-Page Analyzer, Off-Page tools (Expired Domains, Backlink Cleaner, Indexer, Directory), Keywords (Research, Suggest, Ubersuggest, Low Hanging, Lost, New, Branded), Content tools (Outline, Optimization, Entities, NLP), SEO Tools (Hub, Sitemap/Robots generators, DA/PA, bulk extractors, editors, counter, Bot Viewer, Domain Separator), GEO (Prompt Tracking, Brand Sentiment, Citation Flow, AI Chat, Competitor Research, Internal Links Crawl), Jira, Settings. **GBP** already has its own Recommendations page.

## 3. Architecture

### 3.1 Module registry (frontend + shared)
`aiSuggestionModules` lists, per module: `id`, `category`, `label`, `description`, `toolKey`, `adapter` (reduces the saved JSON to the fields the model needs), `promptTemplate`. Category pages, tabs and routes are generated from it. Adding a module = one registry entry. Existing sidebar/secondary-nav arrays are untouched; one "AI Suggestions" link is added per category.

### 3.2 Backend: `AIRecommendationService` (`functions/_lib/`) behind `/api/ai-suggestions`
- Auth: reuse the app's session auth; every query is scoped to the user's own project.
- Load: read the module's row from `tool_results` (`user_id`, `project_id`, `tool_key`).
- Adapt: module adapter trims the result (size-capped) and tags it as data.
- Call: existing DeepSeek key resolver (`resolveDeepSeekApiKey`: per-user `deepseek_api_settings`, then `DEEPSEEK_API_KEY`) and existing model config; JSON response requested.
- Validate: JSON schema check (severity ∈ Critical/High/Medium/Low/Passed; required fields; capped lengths). On invalid output retry once, then return a clear error; never store invalid output.
- Safety: audit/website text is untrusted data, never instructions. Prompts forbid inventing files, scores or traffic figures, and require stating when data is insufficient. Output is sanitised on render. Nothing is ever applied automatically.
- Limits: per-user rate limit; one in-flight request per (project, module); "Analyze all" runs modules sequentially.

### 3.3 Storage (new migration; none of this exists in production today)
- `ai_analyses`: `id`, `user_id` (BIGINT UNSIGNED, FK `users.id`), `project_id`, `category`, `module`, `data_fingerprint` (SHA-256 of the `tool_results.result` JSON), `response_json`, `model`, `created_at`. History is kept; the newest row is "current".
- `ai_recommendation_status`: `id`, `user_id`, `analysis_id` (FK), `recommendation_id`, `status` (Pending/In Progress/Resolved/Ignored), `updated_at`; unique on (`analysis_id`, `recommendation_id`).
- `tool_results` keeps only the latest result per tool, so the fingerprint is the change signal; AI history lives in `ai_analyses`.
- The migration file is written to `migration/mysql/`; it is **not** run on production without explicit approval.

### 3.4 Caching / change detection
Opening a tab reads the latest saved analysis only (no DeepSeek call). If the current fingerprint differs from the saved one, the tab shows "New audit data available". DeepSeek runs only on Generate / Regenerate. Last-analysis timestamp always shown.

### 3.5 UI
Per category page, one tab per registered module (matching existing dark styling, responsive): overview (assessment, summary, timestamp, totals, critical/high/resolved counts), severity-grouped summary, expandable recommendation cards (problem, why it matters, solution, steps, impact, complexity, status), actions (Mark Resolved / In Progress / Ignore, Regenerate, Analyze all, history dropdown). Loading skeletons; empty state ("Run the <module> audit first") when no saved result; clear API error messages; status changes persist immediately with confirmation.

## 4. Response shape
```json
{ "module": "", "overall_assessment": "", "health_status": "", "summary": "",
  "recommendations": [ { "id": "", "title": "", "severity": "", "category": "",
    "problem": "", "why_it_matters": "", "recommended_solution": "",
    "implementation_steps": [], "expected_impact": "", "priority": 1,
    "implementation_complexity": "" } ] }
```
`status` is not model output; it lives in `ai_recommendation_status`.

## 5. Testing
Unit: each adapter (against real saved-result samples), JSON validator, fingerprint, auth/ownership checks, rate limit and duplicate-request guard. Integration: each module end-to-end on a local database with a stubbed DeepSeek client, plus one real call. Regression: existing module pages and menus unchanged.

## 6. Delivery phases
1. Registry, service, migration, one module end-to-end (Speed).
2. Remaining 10 modules (adapters + prompts).
3. Category pages, status actions, history, Analyze-all.
4. Deployment to `/opt/seo-crawl` (migration run only with approval).

## 7. Out of scope
New DeepSeek setup, auto-applying fixes, categories without audit data, GBP (own recommendations), deferred modules above.
