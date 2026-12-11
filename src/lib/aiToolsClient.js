/**
 * Client for the semanticsx AI tools (Competitor Content Analyzer, CSV Generator, SEO Tools entities).
 *
 * These pages used to POST { operation, inputs } to /api/ai-tools, a route that has never existed in this
 * repository. The same work is done through the existing AI provider endpoint (/api/deepseek, which resolves the
 * active provider and key on the server) with prompts built here. Failures are thrown, never replaced by template text.
 */
import { callDeepSeekJson } from "./deepseekContent.js";
import { SECTION_NORMALIZERS, SECTION_PROMPTS } from "./contentAnalyzerService.js";

const COMPETITOR_SECTIONS = {
  "competitor-content.entities": "entities",
  "competitor-content.ngrams": "ngrams",
  "competitor-content.skipgrams": "skipGrams",
};

const CSV_TYPES = {
  comment: (topic, count) => `Write ${count} different short, natural blog comments (1-2 sentences each) about this topic: "${topic}". Each must read like a genuine reader reaction and must not contain links, commas or quotation marks.`,
  bio: (topic, count) => `Write ${count} different one-sentence personal bios for people interested in: "${topic}". No commas or quotation marks.`,
  "profile-bio": (topic, count) => `Write ${count} different one-sentence website overviews suitable for a profile bio for this site or topic: "${topic}". No commas or quotation marks.`,
  "domain-refine": (_topic, count) => `For each domain below, return the clean brand or website name (no TLD, no legal suffixes unless instructed). Return exactly ${count} names in the same order as the input.`,
};

export function buildAiToolRequest(operation, inputs = {}) {
  if (COMPETITOR_SECTIONS[operation]) {
    const section = COMPETITOR_SECTIONS[operation];
    return { prompt: SECTION_PROMPTS[section](String(inputs.content || "")), normalize: SECTION_NORMALIZERS[section], action: operation };
  }
  if (operation === "entities.generate") {
    const keyword = String(inputs.keyword || "").trim();
    return {
      action: operation,
      prompt: `Generate semantic SEO entities for this keyword: "${keyword}".

Return JSON only:
{ "entities": ["entity"], "entityTypes": { "entity": "Person | Organization | Location | Product | Concept | Technology" } }

Rules:
- 18 to 28 entities, each with a type in entityTypes.
- Include brands, concepts, subtopics, metrics and related search-intent terms where useful.
- No explanations.`,
      normalize: (value) => ({
        entities: Array.isArray(value?.entities) ? value.entities.map((item) => String(item ?? "").trim()).filter(Boolean) : [],
        entityTypes: value?.entityTypes && typeof value.entityTypes === "object" && !Array.isArray(value.entityTypes) ? value.entityTypes : {},
      }),
    };
  }
  if (operation === "csv.generate") {
    const { type, topic, count, command, extraContext } = inputs;
    const build = CSV_TYPES[type];
    if (!build) throw new Error(`Unsupported CSV content type: ${type}`);
    const n = Math.max(1, Math.min(200, Number(count) || 1));
    const extra = Array.isArray(extraContext) && extraContext.length ? `\n\nInput:\n${extraContext.slice(0, 200).join("\n")}` : "";
    return {
      action: operation,
      prompt: `${build(String(topic || ""), n)}${command ? `\n\nExtra instruction from the user: ${command}` : ""}${extra}\n\nReturn JSON only: { "results": ["text", "text"] } with exactly ${n} items.`,
      normalize: (value) => ({ results: Array.isArray(value?.results) ? value.results.map((item) => String(item ?? "").trim()) : [] }),
    };
  }
  throw new Error(`Unknown AI tool operation: ${operation}`);
}

/** Runs one AI tool operation and returns the parsed, normalised JSON. Throws when the AI provider fails. */
export async function runAiTool(operation, inputs = {}) {
  const { prompt, normalize, action } = buildAiToolRequest(operation, inputs);
  const payload = await callDeepSeekJson({ action, prompt, temperature: 0.4, maxTokens: 4096 });
  return normalize(payload);
}
