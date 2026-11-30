// Helpers for importing Search Console sites as projects.

/** "sc-domain:example.com" / "https://www.example.com/" -> "example.com" */
export function gscSiteToDomain(siteUrl = "") {
  const raw = String(siteUrl || "").trim();
  if (!raw) return "";
  if (raw.startsWith("sc-domain:")) {
    return raw.slice("sc-domain:".length).replace(/^www\./i, "").toLowerCase();
  }
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.hostname.replace(/^www\./i, "").toLowerCase()}${path}`;
  } catch {
    return "";
  }
}

/** Same project shape and defaults as the New Project wizard. */
export function buildImportedProject(domain, user, now = new Date()) {
  const createdAt = now.toISOString();
  const id = `proj_${now.getTime()}_${Math.random().toString(36).slice(2, 7)}`;
  const fullUrl = `https://${domain}`;
  const owner = user?.displayName || user?.name || user?.email || null;
  const defaults = {
    protocol: "https-http",
    scope: "subdomains",
    folder: "none",
    urlLimit: 10000,
    schedule: "weekly",
    userAgent: "seox-desktop",
    renderJs: false,
    respectRobots: true,
    notifyEmail: true,
  };
  return {
    id,
    project_id: id,
    name: domain,
    project_name: domain,
    domain,
    fullUrl,
    full_url: fullUrl,
    ...defaults,
    url_limit: defaults.urlLimit,
    user_agent: defaults.userAgent,
    render_js: defaults.renderJs,
    respect_robots: defaults.respectRobots,
    notify_email: defaults.notifyEmail,
    owner,
    owner_email: user?.email || null,
    owner_uid: user?.uid || null,
    total_urls: 0,
    compare_to: null,
    crawled_on: null,
    project_data: { ...defaults, owner, ownerEmail: user?.email || null, ownerUid: user?.uid || null },
    createdAt,
    created_at: createdAt,
    updatedAt: createdAt,
    updated_at: createdAt,
  };
}
