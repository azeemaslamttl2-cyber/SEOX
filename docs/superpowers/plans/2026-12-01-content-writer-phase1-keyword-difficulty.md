# Content Writer Phase 1: Keyword Difficulty Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A calculated, explainable keyword difficulty inside the Content Writer, using APIs when available and free sources otherwise.

**Architecture:** Pure scoring module; server adapters for DataForSEO, Open PageRank and page fetching; a background job stored in one new table; one panel in step 1.

**Tech Stack:** Node `node --test`, jsdom, MySQL, React.

**Spec:** [docs/superpowers/specs/2026-12-01-content-writer-kd-ai-design.md](../specs/2026-12-01-content-writer-kd-ai-design.md), Phase 1 and "Builder's calls". Executed natively on branch `feature/content-writer-kd-ai-generation`.

## Global Constraints
- No AI call anywhere in KD. Never read `keyword_bucket`, AI keyword-research volumes or the DA/PA tool.
- Missing data is never zero: the factor is "unavailable" with a reason, weights rescale.
- Version `kd-1`; weights domain 20, backlinks 20, content 15, topical 15, onPage 15, serp 15.
- Bands 0-20 Very Easy, 21-40 Easy, 41-60 Medium, 61-80 Hard, 81-100 Very Hard.
- Provisional when domain, backlinks or serp is missing. Confidence High (>=85% weight and >=7 pages), Medium (>=60% and >=5), else Low.
- A factor needs 3 competitors. Fewer than 3 readable pages: no score.
- Paid calls only on Analyze/Refresh; one running analysis per article. GSC figures are context only.
- Additive table only. `vite.config.js` and Settings files are patched, never overwritten, on the server.
- DataForSEO uses `location_name` (country name) and `language_code: "en"`.

## API facts checked 2026-12-01 (DataForSEO fields come from summarised docs: parse defensively)
- `POST https://api.dataforseo.com/v3/backlinks/bulk_ranks/live` `[{targets, rank_scale:"one_hundred"}]` -> `tasks[0].result[0].items[].{target,rank}`
- `.../v3/backlinks/bulk_referring_domains/live` `[{targets}]` -> `...items[].{target,referring_domains}`
- `.../v3/dataforseo_labs/google/bulk_keyword_difficulty/live` `[{keywords,location_name,language_code}]` -> `...items[].keyword_difficulty`
- `.../v3/keywords_data/google_ads/search_volume/live` same body -> `tasks[0].result[0].{search_volume,cpc}`
- `POST https://openpagerank.keywordseverywhere.com/v1/domains/bulk`, `Authorization: Bearer <key>`, `{domains (<=100), include_history:false}` -> `results[].{domain,found,open_page_rank (0-10),referring_domains}`. Free keys work from one registered IPv4 (403 otherwise).

Deviation from the spec (builder's call): Open PageRank also returns referring domains, so backlink fallback order is DataForSEO page counts -> uploaded CSV -> Open PageRank domain-level counts (labelled "domain-level").

## Review Focus
1. DataForSEO out of balance: analysis still finishes on free sources and says why.
2. A competitor page blocks fetching or is not HTML: listed as unreadable, not scored as empty.
3. Fewer than 3 usable competitors: clear message, no number.
4. Article belongs to another project than the one selected: analysis blocked.
5. Server restarts mid-analysis: the run becomes "failed", not "running" forever.

### Task 1: Scoring (`src/lib/kdScore.js`, test `src/lib/kdScore.test.js`)
**Produces:** `KD_VERSION`, `KD_WEIGHTS`, `kdBand(n)`, `containsKeyword(text, keyword)` (every keyword word present as a whole word), `readability(text)` (Flesch reading ease clamped 0-100), `domainScore(ranks)`, `backlinkScore(counts)`, `contentScore(pages)`, `topicalScore(pages /*[{text}]*/, terms /*[{term,pages}]*/) -> {score, coreTerms}|null`, `onPageScore(pages, keyword)`, `serpScore(results /*[{url,title}]*/, keyword)` (each `number|null`, null under 3 items), `combine(factors /*{id:{score,source}|{reason}}*/, readablePages) -> {overall, contentDifficulty, competitorDifficulty, serpCompetition, band, provisional, confidence, coverage, weights}` (`overall` null under 3 readable pages).
Page score: words min(1,w/2000)*40 + min(1,subheadings/8)*25 + (has lists + has tables + has images)/3*15 + readability*0.20. Topical core = terms on >= ceil(n/2) pages, top 40 by pages; score = average share of core present per page. On-page = six equal checks (title, h1, url, metaDescription, firstParagraph, a subheading). SERP = 60% titles containing keyword + 40% non-home URLs.
- [ ] Failing tests: hand-computed value per factor; unavailable factor rescales rather than counting zero; no API data gives provisional + only content/topical/onPage; same input same output; bands at 20/21, 80/81; confidence three levels; under 3 pages `overall === null`.
- [ ] Implement, pass, commit.

### Task 2: Page reading and external sources (`functions/_lib/kd-page.js`, `functions/_lib/kd-sources.js`, test `functions/_lib/kd-sources.test.js`)
**Produces:** `parsePageForKd(html, url) -> {url,title,h1,metaDescription,firstParagraph,subheadings[],words,lists,tables,images,text,readability}` (scripts, styles, nav, header, footer, aside removed; jsdom without running scripts); `createDataForSeo({env, deps}) -> {serp(keyword,country,ownDomain), domainRanks(domains), referringDomains(urls), keywordDifficulty(keyword,country), searchVolume(keyword,country)}` each resolving `{ok:true,data}|{ok:false,reason}`; after an account failure (401/402/403 or task 40100/40200/40210) later calls return that reason without calling. `openPageRank(domains, {env,deps}) -> {ok, data: {domain:{rank,referringDomains}}, reason}` (rank = score*10; unknown domains omitted).
Deps: `getAdminSetting`, `callDataForSEO`, `fetchImpl`. SERP uses `serpOrganic` with `deps.blocklist: []`, depth 10, `location` = country name.
- [ ] Failing tests with fake deps: parsing a fixture; not configured; balance error stops further calls; reasons never contain the password or key; OPR 403 message names the IP restriction.
- [ ] Implement, pass, commit.

### Task 3: Analysis and storage (`functions/_lib/kd-analyze.js`, `functions/_lib/kd-store.js`, tests beside them; scratch MySQL gated by `PROJECT_DATA_SCRATCH_MYSQL=1`)
**Produces:** `runKdAnalysis({userId,projectId,keyword,country,competitorUrls,external,backlinks,ownDomain}, {env,db,deps}) -> result` with `{version,keyword,country,scores,factors,competitors[{url,domain,readable,error,words}],competitorListSource:'serp'|'user',externalKd:{value,source}|null,volume,cpc,supporting[{keyword,source}],entities[{entity,pages}],gsc,explanation[],message}`. `kd-store`: `startRun(db,key,meta) -> {id,alreadyRunning}`, `finishRun(db,id,result)`, `failRun(db,id,message)`, `latestRun(db,key)`, `listRuns(db,key)`, `getRun(db,key,id)`; key = `{userId,projectId,articleId}`; running older than 10 minutes reads as failed. Table `writer_kd_analyses` created on demand.
Order: SERP or user URLs (own domain removed, max 10) -> fetch 4 at a time -> terms from `analyzeViaNlp` + `aggregateWriterResults` (bertMaxChars 2000), else built-in 1-2 word terms labelled "built-in" -> authority sources per the table in the spec -> `combine`. Supporting keywords: GSC queries sharing a keyword word, Google autocomplete, core terms; each labelled.
- [ ] Failing tests: everything unavailable but pages -> provisional score; DataForSEO data wins over CSV, typed External KD and OPR; one source per factor; 2 readable pages -> message and no score; unreadable page listed; stores separate users/projects/articles, second start while running is `alreadyRunning`, stale run reads failed.
- [ ] Implement, pass, commit.

### Task 4: Route and settings key (`functions/api/content/writer-kd.js` + test, `vite.config.js`, `functions/_lib/app-settings.js`, `src/pages/settings/settingsCatalog.js`)
`GET ?projectId&articleId[&history=1|&id=]`, `POST {action:'analyze',projectId,articleId,keyword,country,competitorUrls,external,backlinks}` -> 202 `{id,status}`. Session auth + `assertProjectAccess`, like `writer-nlp.js`. Route in `STUDIO_ROUTES`. Setting `openpagerank_api_key` (secret, env `OPENPAGERANK_API_KEY`) shown beside DataForSEO.
- [ ] Failing tests: 401, foreign project 404, missing keyword 400, bad country 400, analyze returns 202 and the run completes via injected deps, a second POST does not start another.
- [ ] Implement, pass, commit.

### Task 5: Panel (`src/lib/writerKd.js` + test, `src/components/content/KdPanel.jsx`, `SemanticContentWriter.jsx`, `writerAutosave.js`)
**Produces:** `KD_COUNTRIES`, `defaultCountry(domain)`, `isHomeUrl(url)`, `rankingUrls(competitors, ticks)` (inner pages ticked by default, home pages not), `parseBacklinkCsv(text) -> {entries, skipped}`, `fetchKd`, `startKd`, `waitForKd`. New article state field `kd` = `{projectId,country,ranking,external,backlinks}` added to `STATE_KEYS`, collect, autosave list, session copy, load, new, reset.
Panel after Competitor URLs: country, URL ticks (hidden note when a live SERP was used), External KD value + tool, CSV upload, Analyze/Refresh, History, Scoring Breakdown, all result fields listed in the spec, unavailable reasons, warning that AI-suggested URLs may not be ranking pages; blocked with a message when the article's project differs. Buttons use `ui-button` classes.
- [ ] Failing tests for the library; wiring tests keep passing.
- [ ] Implement; `npx vite build`; browser check with stubbed API (empty, running, result, provisional, error, other-project). Commit.

### Task 6: Verify and ship
- [ ] `npm test` (3 known failures only); one fresh reviewer on the branch diff; fix real findings.
- [ ] Merge to local `main`. Server: compare EVERY imported file with prod first, back up files, `dist`, database; patch; import check; build; restart; roll back unless page 200 and route 401.
- [ ] On the server, run one real analysis for a project through `runKdAnalysis` without writing to user data, and report which sources worked.
