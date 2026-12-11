// Centralized module registry for the ACL. The code below is the single source of truth: it is
// synced INTO acl_modules (insert-missing / update-labels, never delete), so a module added here is
// registered automatically and is granted to the Super Admin only (ordinary roles never get new
// modules by default).
//
//   key       stable identifier stored in role permissions (never rename; add a new module instead)
//   group     navigation grouping for the permission matrix
//   routes    frontend route prefixes (used to hide navigation / guard pages)
//   api       backend API path prefixes (longest prefix wins when a request is mapped to a module)
//   actions   standard permission types that apply to the module (view/create/edit/delete/manage/export/import/execute)
//   custom    extra module-specific permissions
//   write     how a non-GET request maps to an action: 'execute' (tools) or 'crud' (POST=create, PUT/PATCH=edit, DELETE=delete)
//   legacy    included in the seeded "Legacy Member" role (= what ordinary users can use today)
//   superOnly can never be granted to a non-Super-Admin role (privilege-escalation guard)
//
// API paths that serve several modules (AI gateways such as /api/proxy, /api/deepseek, /api/openai,
// /api/ai-tools, public settings, auth, schedulers/webhooks) are intentionally NOT mapped: they stay
// reachable by every signed-in user exactly as today.

export const STANDARD_ACTIONS = ['view', 'create', 'edit', 'delete', 'manage', 'export', 'import', 'execute'];

const ALL = STANDARD_ACTIONS;
const TOOL = ['view', 'execute', 'export'];

export const MODULES = [
  { key: 'dashboard', name: 'Dashboard', group: 'General', routes: ['/dashboard'], api: [], actions: ['view'], write: 'crud', legacy: true },
  { key: 'projects', name: 'Project Management', group: 'General', routes: ['/projects', '/sync'], api: ['/api/projects', '/api/project-info', '/api/project-details', '/api/add-project-detail', '/api/sync'], actions: ALL, write: 'crud', legacy: true },
  { key: 'settings', name: 'Personal Settings & Integrations', group: 'General', routes: ['/settings'], api: ['/api/settings', '/api/deepseek-settings', '/api/stripe-connect'], actions: ['view', 'edit', 'manage'], write: 'crud', legacy: true },

  { key: 'seo.auditor', name: 'Site Auditor / Website Crawler', group: 'SEO Tools', routes: ['/auditor'], api: ['/api/auditor', '/api/render', '/api/crawler', '/api/check-redirects', '/api/fetch-url-meta'], actions: ['view', 'execute', 'export', 'manage'], write: 'execute', legacy: true },
  { key: 'seo.on_page', name: 'On-Page Analyzer', group: 'SEO Tools', routes: ['/on-page'], api: ['/api/page-urls', '/api/ai-suggestions'], actions: ['view', 'execute', 'export', 'edit'], write: 'execute', legacy: true },
  { key: 'seo.tech.speed', name: 'Technical SEO: Speed / PageSpeed', group: 'SEO Tools', routes: ['/tech-seo/speed'], api: ['/api/pagespeed', '/api/tech-seo/speed'], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.moz', name: 'Moz Authority, Links & Keywords', group: 'SEO Tools', routes: [], api: ['/api/moz', '/api/integrations/moz'], actions: [...TOOL, 'manage'], write: 'execute', legacy: true },
  { key: 'seo.tech.gtmetrix', name: 'Technical SEO: GTmetrix', group: 'SEO Tools', routes: ['/tech-seo/gtmetrix'], api: ['/api/gtmetrix'], actions: [...TOOL, 'manage'], write: 'execute', legacy: true },
  { key: 'seo.tech.w3c', name: 'Technical SEO: W3C Validator', group: 'SEO Tools', routes: ['/tech-seo/w3c'], api: ['/api/tech-seo/w3c'], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.tech.security', name: 'Technical SEO: WordPress Security', group: 'SEO Tools', routes: ['/tech-seo/wordpress-security'], api: ['/api/tech-seo/wordpress-security'], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.tech.screaming_frog', name: 'Technical SEO: Screaming Frog Reports', group: 'SEO Tools', routes: ['/tech-seo/screaming-frog'], api: ['/api/tech-seo/screaming-frog'], actions: [...TOOL, 'import'], write: 'execute', legacy: true },
  { key: 'seo.tech.backlinks', name: 'Technical SEO: Backlink Analysis', group: 'SEO Tools', routes: ['/tech-seo/backlinks'], api: ['/api/tech-seo/backlinks'], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.tech', name: 'Technical SEO (other tools)', group: 'SEO Tools', routes: ['/tech-seo'], api: ['/api/tech-seo', '/api/seo/minhash'], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.keywords', name: 'Keyword Research & Optimization', group: 'SEO Tools', routes: ['/keywords'], api: ['/api/keywords', '/api/autocomplete'], actions: ALL, write: 'execute', legacy: true },
  { key: 'seo.gsc', name: 'Google Search Console / Webmaster Tools', group: 'SEO Tools', routes: ['/gsc'], api: ['/api/gsc-token', '/api/webmaster-api'], actions: ['view', 'execute', 'export', 'manage'], write: 'execute', legacy: true },
  { key: 'seo.off_page', name: 'Off-Page SEO', group: 'SEO Tools', routes: ['/off-page'], api: ['/api/off-page'], actions: [...TOOL, 'import'], write: 'execute', legacy: true },
  { key: 'seo.geo', name: 'GEO / AI Visibility', group: 'SEO Tools', routes: ['/geo'], api: ['/api/geo'], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.tools', name: 'SEO Utility Tools', group: 'SEO Tools', routes: ['/seo-tools'], api: ['/api/seo-tools'], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.brand_radar', name: 'Brand Radar', group: 'SEO Tools', routes: ['/brand-radar'], api: [], actions: TOOL, write: 'execute', legacy: true },
  { key: 'seo.intel', name: 'SEO Intelligence (research / NLP)', group: 'SEO Tools', routes: [], api: ['/api/seo/research'], actions: TOOL, write: 'execute', legacy: true },

  { key: 'content.writer', name: 'Content Writer & Semantic Tools', group: 'Content Management', routes: ['/content', '/semantic-seo', '/schema-seo', '/youtube'], api: ['/api/content', '/api/content-writer', '/api/content-writer-merge', '/api/nlp', '/api/schema/entity-extractions'], actions: [...ALL], write: 'execute', legacy: true },
  { key: 'content.studio', name: 'AI Content Studio', group: 'Content Management', routes: ['/studio'], api: ['/api/studio'], actions: ALL, custom: [{ key: 'publish', label: 'Publish' }], write: 'crud', legacy: true },

  { key: 'local.gbp', name: 'Local SEO / Google Business Profile', group: 'Local SEO', routes: ['/local-seo', '/gbp'], api: ['/api/gbp', '/api/local-leads', '/api/local-expired-finder'], actions: ALL, custom: [{ key: 'publish', label: 'Publish posts' }], write: 'crud', legacy: true },

  { key: 'integrations.jira', name: 'Jira Integration', group: 'Integrations', routes: ['/jira'], api: ['/api/jira'], actions: ['view', 'create', 'edit', 'manage', 'execute'], write: 'crud', legacy: true },

  // ---- administrative modules (never part of Legacy Member) ----
  { key: 'admin.panel', name: 'Admin Panel (analytics, payments, Stripe)', group: 'Administration', routes: ['/admin'], api: ['/api/admin-data', '/api/admin-stripe'], actions: ['view', 'edit', 'manage', 'export'], write: 'crud', legacy: false },
  { key: 'admin.system_settings', name: 'System Settings (AI providers, API configuration)', group: 'Administration', routes: ['/admin/apis'], api: ['/api/api-settings', '/api/settings/general', '/api/settings/ai-providers'], actions: ['view', 'edit', 'manage'], write: 'crud', legacy: false },
  { key: 'admin.email', name: 'Email (SMTP) Settings', group: 'Administration', routes: ['/admin/email'], api: ['/api/email-settings'], actions: ['view', 'edit', 'manage'], write: 'crud', legacy: false },
  { key: 'admin.users', name: 'User Management', group: 'Administration', routes: ['/admin/access'], api: [], actions: ['view', 'create', 'edit', 'manage'], write: 'crud', legacy: false },
  { key: 'admin.roles', name: 'Role & Permission Management', group: 'Administration', routes: [], api: [], actions: ['view', 'create', 'edit', 'delete', 'manage'], write: 'crud', legacy: false, superOnly: true },
  { key: 'admin.audit', name: 'ACL Audit Log', group: 'Administration', routes: [], api: [], actions: ['view', 'export'], write: 'crud', legacy: false, superOnly: true },
  { key: 'admin.alerts', name: 'Alert Management', group: 'Administration', routes: ['/admin/alerts'], api: ['/api/alerts'], actions: ['view', 'edit', 'manage'], write: 'crud', legacy: false },
  { key: 'admin.schedule', name: 'Service Schedule', group: 'Administration', routes: ['/admin/schedule'], api: ['/api/schedule'], actions: ['view', 'manage'], write: 'crud', legacy: false, superOnly: true },
];

const BY_KEY = new Map(MODULES.map((m) => [m.key, m]));

export const getModule = (key) => BY_KEY.get(key) || null;

/** Every permission key a module supports: standard actions + its custom ones. */
export function moduleActions(mod) {
  if (!mod) return [];
  return [...new Set([...(mod.actions || []), ...(mod.custom || []).map((c) => c.key)])];
}

export function isValidPermission(moduleKey, action) {
  const mod = getModule(moduleKey);
  return Boolean(mod) && moduleActions(mod).includes(action);
}

const normPath = (p) => String(p || '').replace(/\/+$/, '') || '/';
const prefixMatch = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

function longestMatch(path, field) {
  let best = null;
  let bestLen = -1;
  for (const mod of MODULES) {
    for (const prefix of mod[field] || []) {
      if (prefixMatch(path, prefix) && prefix.length > bestLen) {
        best = mod;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}

// Read by every signed-in user (public app config, which provider the UI should show): never module-gated.
const UNGUARDED_API = ['/api/settings/public', '/api/settings/ai-active', '/api/alerts-client'];

export const moduleForApiPath = (path) => {
  const p = normPath(path);
  if (UNGUARDED_API.some((u) => prefixMatch(p, u))) return null;
  return longestMatch(p, 'api');
};
export const moduleForRoute = (path) => longestMatch(normPath(path), 'routes');

/** HTTP method -> permission action for the module that owns the API path. */
export function actionForRequest(mod, method) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD') return 'view';
  if (mod?.write === 'execute') return 'execute';
  if (m === 'DELETE') return 'delete';
  if (m === 'PUT' || m === 'PATCH') return 'edit';
  return 'create';
}

/** Permission keys (module:action) the seeded Legacy Member role receives: everything non-admin users use today. */
export function legacyMemberPermissions() {
  const out = [];
  for (const mod of MODULES) {
    if (!mod.legacy) continue;
    for (const action of moduleActions(mod)) out.push([mod.key, action]);
  }
  return out;
}

export const SUPER_ROLE_KEY = 'super_admin';
export const DEFAULT_ROLE_KEY = 'legacy_member';
