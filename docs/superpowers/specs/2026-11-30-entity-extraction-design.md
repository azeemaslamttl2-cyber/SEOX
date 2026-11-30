# Entity Schema: NLP extraction (stage 1)

Intent: extract entities from a page or pasted text with spaCy, NLTK and BERT (no paid AI), fill the Entity Schema
form, and keep form and results per website so they come back next time.

Approaches considered: (1) one new table, one row per user + website + URL - picked; (2) reuse the SEO Intelligence
tables - built for keyword research, history and duplicate prevention awkward; (3) one tool_results blob - no history.

Stage 1: server-side fetch (SSRF guard, robots.txt, size/time limits), form values only from what the page states,
entity table with type filters, saved form edits, previous extractions (View / Re-extract / Delete, paged), database +
global state + localStorage. Warning when the URL is not the selected website.
Not in stage 1: relationships and diagram, richer JSON-LD and validation, background jobs, languages other than English,
custom NER models. Confidence is shown only where a model gives one (BERT).
Later stages: 2 relationships; 3 JSON-LD generation and validation without paid AI.
