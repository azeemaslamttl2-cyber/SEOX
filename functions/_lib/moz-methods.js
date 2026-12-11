// The Moz methods iSmart is allowed to call. For each: input validation, the rows it can cost, and a normaliser.
// Anything not listed here cannot be sent. Ranking-keyword and top-page methods are left out on purpose: their
// request and response shapes could not be verified.

export class MozInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MozInputError';
    this.status = 400;
  }
}

export const SCOPES = ['domain', 'subdomain', 'subfolder', 'url'];
export const LINK_FILTERS = ['external', 'follow', 'nofollow', 'deleted', 'not_deleted', 'redirect', 'not_redirect', 'gained_last_60_days', 'lost_last_60_days'];
export const LINK_SORTS = ['source_page_authority', 'source_domain_authority', 'source_spam_score', 'source_link_propensity', 'root_domains_to_source_page', 'root_domains_to_source_root_domain'];
export const DOMAIN_FILTERS = ['external', 'follow', 'nofollow', 'deleted', 'not_deleted'];
export const DOMAIN_SORTS = ['source_domain_authority', 'source_spam_score', 'source_link_propensity'];
export const HISTORY_METRICS = ['domain_authority', 'spam_score', 'root_domains_to_root_domain', 'external_pages_to_root_domain'];
export const DEVICES = ['desktop', 'mobile_android', 'mobile_ios'];
export const ENGINES = ['google', 'bing', 'yahoo'];
export const MAX_SITES = 20;
export const MAX_PAGE = 50;
const INTENT_LOCALES = ['en-AU', 'en-CA', 'en-GB', 'en-US'];

const pick = (value, allowed, fallback, label) => {
  if (value === undefined || value === null || value === '') return fallback;
  if (!allowed.includes(value)) throw new MozInputError(`${label} must be one of: ${allowed.join(', ')}.`);
  return value;
};

export function siteQuery(input, fallbackScope = 'domain') {
  const raw = String(input?.query ?? input ?? '').trim();
  const query = raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!query || query.length > 500 || /\s/.test(query) || !query.split('/')[0].includes('.')) {
    throw new MozInputError(`"${raw.slice(0, 80)}" is not a website address.`);
  }
  return { query, scope: pick(input?.scope, SCOPES, fallbackScope, 'scope') };
}

const sites = (list, max = MAX_SITES) => {
  const items = (Array.isArray(list) ? list : []).filter((v) => String(v?.query ?? v ?? '').trim());
  if (!items.length) throw new MozInputError('Enter at least one website address.');
  if (items.length > max) throw new MozInputError(`At most ${max} websites at a time.`);
  const seen = new Map();
  for (const item of items) {
    const q = siteQuery(item);
    seen.set(`${q.scope}|${q.query.toLowerCase()}`, q);
  }
  return [...seen.values()];
};

const offset = (input) => {
  const limit = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(input?.limit) || 25)));
  const token = input?.token ? String(input.token).slice(0, 2000) : null;
  return { token, limit };
};

function serpQuery(input, { devices = DEVICES, engines = ENGINES, locales = null } = {}) {
  const keyword = String(input?.keyword || '').trim();
  if (!keyword || keyword.length > 255) throw new MozInputError('Enter a keyword of up to 255 characters.');
  const locale = String(input?.locale || 'en-US');
  if (locales ? !locales.includes(locale) : !/^[a-z]{2}-[A-Z]{2}$/.test(locale)) {
    throw new MozInputError(locales ? `Locale must be one of: ${locales.join(', ')}.` : 'Locale must look like en-US.');
  }
  return {
    keyword,
    locale,
    device: pick(input?.device, devices, 'desktop', 'device'),
    engine: pick(input?.engine, engines, 'google', 'engine'),
  };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' && v ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);

/** A missing or impossible value is null (shown as "Not available"), never 0. */
export function normalizeSite(m) {
  if (!m || typeof m !== 'object') return null;
  const spam = num(m.spam_score);
  return {
    page: str(m.page),
    rootDomain: str(m.root_domain),
    title: str(m.title),
    lastCrawled: str(m.last_crawled),
    httpCode: num(m.http_code),
    domainAuthority: num(m.domain_authority),
    pageAuthority: num(m.page_authority),
    spamScore: spam === null || spam < 0 ? null : spam,
    linkPropensity: num(m.link_propensity),
    linkingDomainsToPage: num(m.root_domains_to_page),
    linkingDomains: num(m.root_domains_to_root_domain),
    inboundLinksToPage: num(m.external_pages_to_page),
    inboundLinks: num(m.external_pages_to_root_domain),
  };
}

const nextPage = (result) => ({ token: str(result?.offset?.token), limit: num(result?.offset?.limit) });

export const METHODS = {
  siteMetrics: {
    rpc: 'data.site.metrics.fetch',
    ttl: 'domain',
    build: (i) => ({ site_query: siteQuery(i) }),
    estimate: () => 1,
    normalize: (r) => ({ target: r?.site_query?.query ?? null, metrics: normalizeSite(r?.site_metrics) }),
    cost: () => 1,
  },
  siteMetricsMultiple: {
    rpc: 'data.site.metrics.fetch.multiple',
    ttl: 'competitor',
    build: (i) => ({ site_queries: sites(i?.targets) }),
    estimate: (d) => d.site_queries.length,
    normalize: (r) => ({
      results: list(r?.results_by_site).map((x) => ({ target: x?.site_query?.query ?? null, metrics: normalizeSite(x?.site_metrics) })),
      errors: list(r?.errors_by_site).map((x) => ({ target: x?.site_query?.query ?? null, message: String(x?.error?.name || 'Moz could not read this address') })),
    }),
    cost: (n) => n.results.length,
  },
  brandAuthority: {
    rpc: 'data.site.metrics.brand.authority.fetch',
    ttl: 'domain',
    build: (i) => ({ site_query: { query: siteQuery(i).query.split('/')[0], scope: 'domain' } }),
    estimate: () => 1,
    normalize: (r) => ({ target: r?.site_query?.query ?? null, brandAuthority: num(r?.site_metrics?.brand_authority_score) }),
    cost: () => 1,
  },
  metricHistory: {
    rpc: 'data.site.metrics.histories.fetch',
    ttl: 'domain',
    build: (i) => {
      const metrics = list(i?.metrics).filter((m) => HISTORY_METRICS.includes(m));
      return { site_query: siteQuery(i), get_monthly_history_values_for: metrics.length ? metrics : ['domain_authority'] };
    },
    // The row cost is the number of values returned; Moz caps one reply at 100.
    estimate: (d) => Math.min(100, d.get_monthly_history_values_for.length * 25),
    normalize: (r) => ({
      series: list(r?.site_metrics_histories?.monthly_history_values).map((s) => ({
        metric: s?.metric_name ?? null,
        points: list(s?.metric_values).map((p) => ({ date: str(p?.date), value: num(p?.value) })).filter((p) => p.date),
      })),
    }),
    cost: (n) => n.series.reduce((sum, s) => sum + s.points.length, 0),
  },
  links: {
    rpc: 'data.site.link.list',
    ttl: 'backlinks',
    build: (i) => {
      let filters = list(i?.filters).filter((f) => LINK_FILTERS.includes(f));
      // Moz requires "external" whenever several filters are combined.
      if (!filters.length) filters = ['external'];
      else if (filters.length > 1 && !filters.includes('external')) filters = ['external', ...filters];
      return {
        site_query: siteQuery(i),
        options: {
          scope: pick(i?.sourceScope, ['subdomain', 'domain', 'page'], 'page', 'sourceScope'),
          sort: pick(i?.sort, LINK_SORTS, 'source_page_authority', 'sort'),
          filters,
        },
        offset: offset(i),
      };
    },
    estimate: (d) => d.offset.limit,
    normalize: (r) => ({
      rows: list(r?.links).map((l) => {
        const source = normalizeSite(l?.source_site_metrics);
        return {
          sourcePage: source?.page ?? null,
          sourceTitle: source?.title ?? null,
          sourceDomain: source?.rootDomain ?? null,
          domainAuthority: source?.domainAuthority ?? null,
          pageAuthority: source?.pageAuthority ?? null,
          spamScore: source?.spamScore ?? null,
          targetPage: str(l?.target_site_metrics?.page),
          anchorText: typeof l?.anchor_text === 'string' ? l.anchor_text : null,
          nofollow: typeof l?.nofollow === 'boolean' ? l.nofollow : null,
          redirect: typeof l?.redirect === 'boolean' ? l.redirect : null,
          firstSeen: str(l?.date_first_seen),
          lastSeen: str(l?.date_last_seen),
          lostOn: str(l?.date_disappeared),
        };
      }),
      next: nextPage(r),
    }),
    cost: (n) => n.rows.length,
  },
  linkingDomains: {
    rpc: 'data.site.linking-domain.list',
    ttl: 'backlinks',
    build: (i) => ({
      site_query: siteQuery(i),
      options: {
        sort: pick(i?.sort, DOMAIN_SORTS, 'source_domain_authority', 'sort'),
        filters: list(i?.filters).filter((f) => DOMAIN_FILTERS.includes(f)).concat(list(i?.filters).length ? [] : ['external']),
      },
      offset: offset(i),
    }),
    estimate: (d) => d.offset.limit,
    normalize: (r) => ({
      rows: list(r?.linking_domains).map((l) => {
        const m = normalizeSite(l?.site_metrics);
        return {
          domain: m?.rootDomain ?? m?.page ?? null,
          domainAuthority: m?.domainAuthority ?? null,
          spamScore: m?.spamScore ?? null,
          targetedPages: num(l?.targeted_pages),
          nofollowPages: num(l?.targeted_nofollow_pages),
          deletedPages: num(l?.targeted_deleted_pages),
        };
      }),
      next: nextPage(r),
    }),
    cost: (n) => n.rows.length,
  },
  anchorText: {
    rpc: 'data.site.anchor-text.list',
    ttl: 'anchorText',
    build: (i) => ({ site_query: siteQuery(i), offset: offset(i) }),
    estimate: (d) => d.offset.limit,
    normalize: (r) => ({
      rows: list(r?.anchor_texts).map((a) => ({
        text: typeof a?.text === 'string' ? a.text : null,
        linkingDomains: num(a?.external_root_domains),
        links: num(a?.external_pages),
      })),
      next: nextPage(r),
    }),
    cost: (n) => n.rows.length,
  },
  linkIntersect: {
    rpc: 'data.site.link.intersect.fetch',
    ttl: 'competitor',
    build: (i) => {
      const linking = sites(i?.competitors, 6);
      const notLinking = i?.exclude ? [siteQuery(i.exclude)] : [];
      if (linking.length + notLinking.length > 6) throw new MozInputError('Link intersect compares at most 6 websites in total.');
      return {
        is_linking_to: linking,
        ...(notLinking.length ? { not_linking_to: notLinking } : {}),
        options: {
          minimum_matching_targets: Math.min(linking.length, Math.max(1, Math.floor(Number(i?.minimumMatches) || 1))),
          scope: 'domain',
        },
        offset: offset(i),
      };
    },
    // Each result costs one row per website compared.
    estimate: (d) => d.offset.limit * (d.is_linking_to.length + (d.not_linking_to?.length || 0)),
    normalize: (r) => ({
      rows: list(r?.link_intersects).map((x) => ({
        domain: str(x?.page),
        title: str(x?.title),
        domainAuthority: num(x?.domain_authority),
        spamScore: num(x?.spam_score) >= 0 ? num(x?.spam_score) : null,
        matches: list(x?.matching_target_indexes).filter((v) => Number.isInteger(v)),
      })),
      next: nextPage(r),
    }),
    cost: (n, d) => n.rows.length * (d.is_linking_to.length + (d.not_linking_to?.length || 0)),
  },
  keywordMetrics: {
    rpc: 'data.keyword.metrics.fetch',
    ttl: 'keyword',
    build: (i) => ({ serp_query: serpQuery(i) }),
    estimate: () => 4,
    normalize: (r) => ({
      volume: num(r?.keyword_metrics?.volume),
      difficulty: num(r?.keyword_metrics?.difficulty),
      organicCtr: num(r?.keyword_metrics?.organic_ctr),
      priority: num(r?.keyword_metrics?.priority),
    }),
    cost: (n) => Object.values(n).filter((v) => v !== null).length,
  },
  keywordIntent: {
    rpc: 'data.keyword.search.intent.fetch',
    ttl: 'keyword',
    build: (i) => ({ serp_query: serpQuery({ ...i, device: 'desktop', engine: 'google' }, { locales: INTENT_LOCALES }) }),
    estimate: () => 1,
    normalize: (r) => ({
      primary: list(r?.keyword_intent?.primary_intents).map((x) => (typeof x === 'string' ? x : x?.label)).filter(Boolean),
      all: list(r?.keyword_intent?.all_intents).map((x) => ({ label: str(x?.label), score: num(x?.score) })).filter((x) => x.label),
    }),
    cost: () => 1,
  },
  keywordSuggestions: {
    rpc: 'data.keyword.suggestions.list',
    ttl: 'keyword',
    build: (i) => ({
      serp_query: serpQuery({ ...i, device: 'desktop', engine: 'google' }),
      page: { n: 0, limit: Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(i?.limit) || 25))) },
    }),
    estimate: (d) => d.page.limit,
    normalize: (r) => ({ rows: list(r?.suggestions).map((s) => ({ keyword: str(s?.keyword), relevance: num(s?.relevance) })).filter((s) => s.keyword) }),
    cost: (n) => n.rows.length,
  },
};

export const QUOTA_METHOD = { rpc: 'quota.lookup', data: { path: 'api.limits.data.rows' } };

const QUOTA_KEYS = {
  total: ['total', 'limit', 'allotted', 'allotment', 'allowed', 'quota_limit', 'rows_limit', 'max'],
  used: ['used', 'consumed', 'rows_used', 'quota_used', 'usage'],
  remaining: ['remaining', 'quota_remaining', 'rows_remaining', 'left', 'balance'],
  reset: ['reset', 'reset_date', 'resets_at', 'period_end', 'end_date', 'expires_at'],
  periodStart: ['period_start', 'start_date'],
};

/**
 * Moz does not publish the quota reply's shape, so this only takes numbers from fields whose names leave no doubt,
 * and keeps the raw reply so it can be checked. `recognised` false means iSmart shows "Not available".
 */
export function parseQuota(result) {
  const found = {};
  const queue = [result];
  for (let seen = 0; queue.length && seen < 200; seen += 1) {
    const node = queue.shift();
    if (!node || typeof node !== 'object') continue;
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === 'object') { queue.push(value); continue; }
      const name = key.toLowerCase();
      for (const [field, names] of Object.entries(QUOTA_KEYS)) {
        if (found[field] !== undefined || !names.includes(name)) continue;
        if (field === 'reset' || field === 'periodStart') {
          if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) found[field] = value;
        } else if (typeof value === 'number' && Number.isFinite(value) && value >= 0) found[field] = value;
      }
    }
  }
  let { total = null, used = null, remaining = null } = found;
  if (remaining === null && total !== null && used !== null) remaining = Math.max(0, total - used);
  if (used === null && total !== null && remaining !== null) used = Math.max(0, total - remaining);
  if (total === null && used !== null && remaining !== null) total = used + remaining;
  return {
    recognised: remaining !== null,
    total,
    used,
    remaining,
    percentUsed: total > 0 && used !== null ? Math.round((used / total) * 1000) / 10 : null,
    resetsAt: found.reset ?? null,
    periodStart: found.periodStart ?? null,
    raw: JSON.stringify(result ?? null).slice(0, 2000),
  };
}
