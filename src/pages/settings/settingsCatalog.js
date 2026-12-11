import { CalendarClock, Link2, BrainCircuit, CreditCard, Gauge, Globe, KeyRound, Search, ShieldCheck, SquareKanban, Sparkles } from "lucide-react";

/**
 * Catalog for the central Settings page (`/settings/general`).
 *
 * The application's settings live in three existing stores and this file is the
 * only place that describes how they are presented:
 *
 *   admin_settings        -> /api/settings/general  (application-wide credentials)
 *   deepseek_api_settings -> /api/deepseek-settings (per-user AI provider key)
 *   stripe_connections    -> /api/stripe-connect    (per-user payouts account)
 *   jira_connections      -> /api/jira/*            (per-user, per-project)
 *
 * Nothing here stores a value. Tabs only decide which existing UI is shown, so
 * every setting keeps the single source of truth it already had.
 */

/**
 * Credential sections backed by `admin_settings`. These are the sections the
 * General Settings page has always rendered; they are unchanged apart from
 * being addressable by tab.
 */
export const CREDENTIAL_SECTIONS = [
  {
    id: "pagespeed",
    title: "PageSpeed",
    description: "Google PageSpeed Insights key used by the speed and project audits.",
    icon: Gauge,
    accent: "bg-amber-500/15 text-amber-300",
    keys: ["pagespeed_api_key"],
  },
  {
    id: "bing",
    title: "Bing Webmaster",
    description: "Key used by the Bing Webmaster Tools integration.",
    icon: Search,
    accent: "bg-sky-500/15 text-sky-300",
    keys: ["bing_webmaster_api_key"],
  },
  {
    id: "dataforseo",
    title: "DataForSEO",
    description:
      "Credentials for keyword research, Brand Radar, plagiarism and the other DataForSEO-backed tools.",
    icon: KeyRound,
    accent: "bg-violet-500/15 text-violet-300",
    keys: ["dataforseo_login", "dataforseo_password"],
  },
  {
    id: "openpagerank",
    title: "Open PageRank",
    description:
      "Free key for domain strength in Content Writer keyword difficulty, used when DataForSEO is unavailable.",
    icon: KeyRound,
    accent: "bg-violet-500/15 text-violet-300",
    keys: ["openpagerank_api_key"],
  },
  {
    id: "google-oauth",
    title: "Google OAuth / Search Console",
    description:
      "One Google OAuth client serves Search Console, Google sign-in and Business Profile. Each flow uses its own redirect URI below.",
    icon: ShieldCheck,
    accent: "bg-emerald-500/15 text-emerald-300",
    keys: ["google_client_id", "google_client_secret", "google_gsc_redirect_uri"],
  },
  {
    id: "google-flows",
    title: "Google Authentication / Business Profile",
    description:
      "Redirect URIs for the remaining Google flows. Each must match a redirect registered on the OAuth client.",
    icon: Globe,
    accent: "bg-rose-500/15 text-rose-300",
    keys: ["google_auth_redirect_uri", "google_gbp_redirect_uri"],
  },
  {
    id: "google-indexing",
    title: "Google Indexing API",
    description:
      "Service account used by Off-Page SEO > Backlink Indexer to submit URLs to the Google Indexing API. The key stays on the server.",
    icon: ShieldCheck,
    accent: "bg-amber-500/15 text-amber-300",
    keys: ["google_indexing_service_account"],
  },
  {
    id: "ai-provider",
    title: "AI Integrations",
    description:
      "Configure OpenAI, Gemini, Meta Llama, Grok, DeepSeek and Claude, test each one, and choose the single provider that powers every AI feature.",
    icon: Sparkles,
    accent: "bg-sky-500/15 text-sky-300",
    keys: ["ai_provider", "claude_api_key", "claude_model", "openai_api_key", "openai_model", "gemini_api_key", "gemini_model", "grok_api_key", "grok_model", "llama_api_key", "llama_model", "llama_host", "ai_provider_state"],
  },
];

export const SECTION_BY_ID = new Map(CREDENTIAL_SECTIONS.map((section) => [section.id, section]));

export const HINTS = {
  pagespeed_api_key: "Google Cloud API key with PageSpeed Insights enabled.",
  bing_webmaster_api_key: "Found in Bing Webmaster Tools under Settings > API access.",
  dataforseo_login: "Usually the account email address.",
  dataforseo_password: "The DataForSEO API password, not the dashboard password.",
  openpagerank_api_key: "Create it at keywordseverywhere.com/account/openpagerank and register this server's IP address there.",
  google_client_id: "Ends in .apps.googleusercontent.com.",
  google_client_secret: "Never leaves the server; it is only used for token exchange.",
  google_gsc_redirect_uri:
    "Must be exactly https://your-domain/gsc/oauth-callback and registered on the OAuth client.",
  google_auth_redirect_uri:
    "Must be exactly https://your-domain/api/auth/google/callback and registered on the OAuth client.",
  google_indexing_service_account:
    "Paste the full service-account JSON key. Enable the Web Search Indexing API on its project and add its client_email as an Owner of each site in Search Console.",
  ai_provider: "Exactly one provider is active at a time. Every AI tool in the application uses it.",
  claude_api_key: "Anthropic API key (starts with sk-ant-). Stored on the server and never sent back to the browser.",
  claude_model: "Leave blank to use the default, claude-sonnet-5-5.",
  google_gbp_redirect_uri:
    "Must be exactly https://your-domain/gbp/oauth-callback. Leave blank to use that automatically - do not reuse the Search Console or sign-in URI, they return to different pages.",
};

/**
 * The tabs, grouped by what each credential actually powers rather than by
 * which page used to host it.
 *
 * - `sections` : rendered by the shared admin_settings credential panel
 * - `panel`    : a self-contained integration panel with its own API
 */
export const SETTINGS_TABS = [
  {
    id: "seo-apis",
    label: "SEO APIs",
    icon: KeyRound,
    description:
      "Credentials for the SEO data providers: PageSpeed Insights, Bing Webmaster Tools and DataForSEO.",
    sections: ["pagespeed", "bing", "dataforseo", "openpagerank"],
  },
  {
    id: "google",
    label: "Google",
    icon: ShieldCheck,
    description:
      "One Google OAuth client powers sign-in, Search Console and Business Profile. Each flow uses its own redirect URI.",
    sections: ["google-oauth", "google-flows"],
  },
  {
    id: "stripe",
    label: "Stripe & Payments",
    icon: CreditCard,
    description: "Stripe Connect onboarding, payout status and account requirements.",
    panel: "stripe",
  },
  {
    id: "ai-provider",
    label: "AI Integrations",
    icon: Sparkles,
    description:
      "Every AI provider in one place: OpenAI, Gemini, Meta Llama, Grok, DeepSeek and Claude. Add each one's API key, test it, and activate the single provider every AI feature uses.",
    sections: ["ai-provider"],
    panel: "ai-provider",
  },
  {
    id: "jira",
    label: "Jira",
    icon: SquareKanban,
    description:
      "Connect a Jira project so SEO findings can be sent to your development backlog and their status tracked back into SEOX. Configured per project, so each site can use its own Jira.",
    panel: "jira",
  },
  {
    id: "ubersuggest",
    label: "Ubersuggest",
    icon: KeyRound,
    description:
      "Connect your Ubersuggest account (official MCP server, OAuth) so Keyword Difficulty Analysis can show a real External KD, search volume, CPC and paid difficulty.",
    panel: "ubersuggest",
  },
  {
    id: "moz",
    label: "Moz API",
    icon: Link2,
    description:
      "Connect the Moz API for Domain Authority, backlinks and keyword data. Tokens are stored encrypted on the server and never shown again.",
    panel: "moz",
  },
  {
    id: "gtmetrix",
    label: "GTmetrix",
    icon: Gauge,
    description:
      "Your GTmetrix API key for website performance tests. It is verified with GTmetrix, stored encrypted on the server and never shown again.",
    panel: "gtmetrix",
  },
  {
    id: "schedule",
    label: "Schedule",
    icon: CalendarClock,
    description: "When each recurring service runs next. Administrators can change the timing.",
    panel: "schedule",
  },
];

export const DEFAULT_TAB_ID = SETTINGS_TABS[0].id;

/**
 * Older links, bookmarks and the tab names suggested by the previous page
 * layout all keep working.
 */
const TAB_ALIASES = {
  general: "seo-apis",
  api: "seo-apis",
  apis: "seo-apis",
  seo: "seo-apis",
  "seo-api": "seo-apis",
  pagespeed: "seo-apis",
  bing: "seo-apis",
  dataforseo: "seo-apis",
  oauth: "google",
  gsc: "google",
  gbp: "google",
  payment: "stripe",
  payments: "stripe",
  ai: "ai-provider",
  deepseek: "ai-provider",
  "deepseek-ai": "ai-provider",
  claude: "ai-provider",
  "ai-provider": "ai-provider",
  anthropic: "ai-provider",
  gtmetrix: "gtmetrix",
  atlassian: "jira",
  issues: "jira",
  tickets: "jira",
  integrations: "jira",
};

const TAB_IDS = new Set(SETTINGS_TABS.map((tab) => tab.id));

/** Maps any incoming `?tab=` value onto a real tab, falling back to the first. */
export function resolveTabId(value) {
  const candidate = String(value || "").trim().toLowerCase();
  if (TAB_IDS.has(candidate)) return candidate;
  return TAB_ALIASES[candidate] || DEFAULT_TAB_ID;
}

export function getTab(id) {
  const resolved = resolveTabId(id);
  return SETTINGS_TABS.find((tab) => tab.id === resolved) || SETTINGS_TABS[0];
}

/** Every `admin_settings` key a credential tab is responsible for saving. */
export function keysForTab(tab) {
  return (tab.sections || []).flatMap((id) => SECTION_BY_ID.get(id)?.keys || []);
}
