// Pure data + helpers for the Content Creation menu. The AI Content Studio pages live inside this menu
// (one secondary nav for /content/* and /studio/*), and the rail's Content Creation icon covers both.

export const CONTENT_TOOLS = Object.freeze([
  { label: 'Content Writer', to: '/content/semantic-writer', icon: 'PenTool' },
  { label: 'AI Content Helper', to: '/content/ai-helper', icon: 'Sparkles' },
  { label: 'Outline Creator', to: '/content/outline', icon: 'FileText' },
  { label: 'Entities Extractor', to: '/content/entities-extractor', icon: 'Scan' },
  { label: 'Entities Generator', to: '/content/entities-generator', icon: 'Sparkles' },
  { label: 'N-Grams Extractor', to: '/content/ngrams', icon: 'Hash' },
  { label: 'NLP Extractor', to: '/content/nlp', icon: 'Brain' },
  { label: 'Grammar Generator', to: '/content/grammar', icon: 'BookOpen' },
  { label: 'Unique N-Grams', to: '/content/unique-ngrams', icon: 'Fingerprint' },
  { label: 'Skip Gram Words', to: '/content/skip-gram', icon: 'Network' },
  { label: 'Content Optimization', to: '/content/optimization', icon: 'PenTool' },
  { label: 'Grammar & Writing Quality', to: '/content/writing-quality', icon: 'BookOpen' },
  { label: 'ChatGPT Watermark Remover', to: '/content/watermark-remover', icon: 'ShieldCheck' },
  { label: 'Semantic Generator', to: '/content/semantic-generator', icon: 'Brain' },
  { label: 'Content Analyzer', to: '/content/content-analyzer', icon: 'Eye' },
]);

export const STUDIO_PAGES = Object.freeze([
  { label: 'Studio Overview', to: '/studio/overview', icon: 'LayoutDashboard' },
  { label: 'Topic Strategy', to: '/studio/topics', icon: 'Lightbulb' },
  { label: 'All Articles', to: '/studio/articles', icon: 'FileText' },
  { label: 'Article Prompts', to: '/studio/prompts', icon: 'MessageSquareText' },
  { label: 'Content Calendar', to: '/studio/calendar', icon: 'CalendarDays' },
  { label: 'Published Articles', to: '/studio/published', icon: 'Send' },
  { label: 'Studio Settings', to: '/studio/settings', icon: 'Settings' },
]);

export const CONTENT_CREATION_GROUPS = Object.freeze([
  { title: 'Content Creation', icon: 'PenTool', items: CONTENT_TOOLS, exact: true },
  { title: 'AI Content Studio', icon: 'Wand2', items: STUDIO_PAGES, exact: false },
]);

/** Rail item is active on its own prefix or any extra prefix it also covers (e.g. Content Creation covers /studio). */
export const isRailActive = (pathname, tool) =>
  [tool.to, ...(tool.also || [])].some((prefix) => String(pathname || '').startsWith(prefix));
