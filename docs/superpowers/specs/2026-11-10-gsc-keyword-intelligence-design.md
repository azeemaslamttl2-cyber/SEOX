# GSC Keyword Intelligence — Design

Date: 2026-11-10 · Status: draft for approval · Builds on: automated project sync (Stage 1 live, Stage 2 in progress)

## Goal

One server-side keyword dataset per project, fed by Google Search Console (GSC), classified for business relevance, and consumed by the Dashboard **Keyword Bucket** and the **New / Low Hanging / Lost** pages (plus Branded and Cannibalization). By default every list shows at most **10 Highly Relevant / Relevant** keywords with a **View All** link; the three Bucket links show **real counts** computed in SQL, not from the 10 shown.

## What exists today (from code recon — drives the design)

- All eight keyword pages already exist as routes under `/keywords/*`; New / Low Hanging / Lost / Branded are four thin wrappers around `src/components/keywords/GscKeywordExplorer.jsx` + `src/hooks/useGscKeywordData.js`.
- Today each page calls Google **from the browser** (token in sessionStorage), asks for `query+page`, `rowLimit 5000` (silent truncation), and saves up to 5,000 raw rows per period in `user_projects.project_data` — four near-duplicate copies that also ship with the project list. The Dashboard bucket only shows data after the user has visited each page.
- Two incompatible Low Hanging definitions exist (position 8–30 in `src/lib/keywordTools.js`, >3–≤20 in `gscInsightsCore.js`); "branded" = first label of the domain only; there is no business-context or relevance concept.
- The new sync (`functions/_lib/sync-gsc.js`) already stores **date + query + page** rows in `gsc_history` (deterministic ids, 90-day full / incremental, paginated) — this is the right raw source. It has **no** country / device / search-type columns and no runtime table creation.
- Keyword "Research / Suggest / Ubersuggest" are DeepSeek / Google-autocomplete tools (estimates), unrelated to GSC; they must stay separate from GSC metrics.

## Architecture

```
gsc_history (raw, date+query+page)  ← existing sync source 'gsc'
        │
        ▼  new sync source 'keywords' (runs after gsc, resumable like the crawler)
project_keywords           one row per project + normalized query:
                           first_observed_at, last_observed_at, brand flag,
                           relevance_score/category/reason/method/version/classified_at,
                           override ('relevant'|'irrelevant'|null), override_by/at
project_keyword_rollups    per project + keyword + window (7/28/90/180/365 days):
                           current & previous clicks/impressions/weighted position/ctr,
                           top_page, flags is_new / is_lost / is_declining / low_hanging,
                           score for ranking — rebuilt after each sync
project_business_context   cached JSON per project (summary, products/services, topics,
                           brand terms, built from user description + crawled titles/H1/meta
                           from project_crawl_pages + homepage) with content hash + version
project_keyword_settings   per project: brand variations, thresholds (low-hanging position
                           4–20, min impressions, lost comparison period/confirmation runs,
                           relevance category cut-offs, default list size 10)
        │
        ▼
KeywordIntelligenceService (functions/_lib/keyword-intelligence.js) — the ONLY reader
        │  GET /api/keywords/intel?view=dashboard|new|low-hanging|lost|counts|relevance ...
        ▼
Dashboard Keyword Bucket · New · Low Hanging · Lost · (Branded · Cannibalization)
```

Rules that keep numbers consistent: every module reads the same rollup rows; counts are `COUNT(*)` over the same `WHERE` as the list (project, window, flag, `visible_relevance`), never from the first 10 rows; metrics are summed per query across pages with impression-weighted position and `ctr = clicks/impressions` (never averaged per row); relevance columns never alter GSC metrics.

## Relevance classification (`KeywordRelevanceService`)

1. **Context** — build/refresh `project_business_context` when the project's crawl titles/H1/meta change (content hash) — never per page load.
2. **Deterministic pass** (free, instant): overlap with context terms/phrases, brand terms, stop-word/junk filters (URLs, gibberish, other brands, navigational noise) → provisional score. Clear matches/rejects are final.
3. **AI pass** (DeepSeek, existing key) only for uncertain or new keywords, batched (≈100 keywords per request, context included, JSON out with score + short reason), per-run budget; a failed batch leaves keywords `Needs Review` (hidden) and retries next run. Estimated cost is bounded by "new keywords per sync".
4. Categories: Highly Relevant 80–100, Relevant 60–79 (visible by default); Partially 40–59, Irrelevant 0–39, Needs Review (hidden). Thresholds in `project_keyword_settings`.
5. **Manual override** (admin): mark Relevant / Irrelevant / reset to Automatic, per project, never overwritten by background jobs; classification history kept in a small `project_keyword_relevance_log`.

## Definitions (configurable, one place)

- **New**: first observed in our stored history inside the current window and absent from the previous window; labelled "First Observed" (never "discovered by Google"); not flagged when the sync for the period is incomplete (run status check).
- **Low Hanging**: relevant AND position within [4, 20] (configurable) AND impressions ≥ min (default 50) AND CTR below an expected curve value for that position; ranked by relevance × potential clicks gain.
- **Lost / Declining**: relevant keyword with meaningful previous impressions/clicks that has zero impressions across a confirmation period (default: absent in the current window AND the last 2 completed sync checks) = Lost; ≥ 50% impression drop = Declining. Ranked by lost impressions then clicks.
- **Branded**: project name, domain stem, admin-defined variations (settings table); independent of relevance.
- **Cannibalization**: query with ≥ 2 pages above impression/click minimums, with per-URL metrics and a status (normal / possible / likely) from overlap and position fluctuation.

## API and UI

- One endpoint family under the existing pattern (`functions/api/keywords/intel.js`, session-authed, scoped by `user_id` + `project_id` with ownership check): `view=dashboard` (top 10 + counts + summary + last sync time + sync state), `view=new|low-hanging|lost` (paged, `limit`≤100, filters, date window), `view=counts`, `view=relevance` (+ `PUT` overrides).
- Dashboard `KeywordBucket.jsx`: keeps its layout/tabs; GSC tabs read the dashboard view; adds three compact cards **New Keywords (N)**, **Low Hanging Keywords (N)**, **Lost Keywords (N)** linking to `/keywords/new|low-hanging|lost?range=…` with the selected project preserved; clear empty states (no GSC / syncing / no relevant keywords / filters).
- New / Low Hanging / Lost pages: swap the browser-side GSC fetch for the server API; default top 10 relevant, **View All** = paged full relevant list, relevance filter control (admin sees hidden categories, reasons, override buttons). Branded and Cannibalization move to server views in phase C.
- Research / Suggest / Ubersuggest: unchanged functionality; add the relevant-GSC-keywords context and a clearly-labelled "from Search Console" vs "estimated/AI" distinction in phase C.

## Delivery phases (each phase deployable; subagent-driven, same review discipline as the sync work)

- **A. Backend core**: tables + guarded ensure + indexes on `gsc_history (project_id, snapshot_date, query)`, KeywordIntelligenceService, rollup builder, context builder, deterministic + AI relevance, `keywords` sync source (after gsc, resumable, budgeted), intel API, overrides, tests.
- **B. Dashboard + New/Low Hanging/Lost UI** wired to the API, counts, links, View All, states, admin override UI.
- **C. Branded, Cannibalization, Research/Suggest/Ubersuggest integration**, settings UI (brand variations, thresholds), regression pass, deploy.

## Decisions needed from you

1. **AI cost/engine** — use the existing DeepSeek key for batched relevance classification (≈1 request per 100 new keywords), with the deterministic pass first? (Recommended.) Alternative: heuristics only (free, less accurate).
2. **Country / device / search type** — `gsc_history` has none, and storing them multiplies rows 5–20×. Recommended: web search type, aggregated over country/device in phase A–C; add later if needed.
3. **Existing browser-side fetch** on the three pages — retire it in favour of the server dataset (recommended; the browser keeps its GSC token otherwise), keeping the pages' routes and look.
4. **Low-hanging default** — position 4–20 and ≥ 50 impressions (the two old definitions disagree; yours was 4–20).

## Non-goals

Replacing the Research/Suggest/Ubersuggest engines; multi-country dashboards; changing the sync scheduler's contracts (the new source plugs into the existing registry and resume mechanism).

## Decisions (answered 2026-11-10)

1. Relevance: rules first, DeepSeek (existing key) only for uncertain/new keywords, batched.
2. No country/device/search-type dimensions now (web search, all countries/devices).
3. Replace the browser-side GSC fetch on New / Low Hanging / Lost with the server dataset.
4. Low-hanging default: position 4–20, ≥ 50 impressions (configurable).
