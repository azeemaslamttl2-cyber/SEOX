/**
 * Turns finished project audits into alert issues, so the responsible person is emailed whenever an audit finds problems.
 *
 *  - One issue per (project, audit). Re-running an audit updates the same issue; an email is sent when the issue is new,
 *    reopened, or the audit now finds MORE problems than last time. An unchanged or improving result does not re-mail.
 *  - A clean re-run resolves the issue automatically.
 *  - Recipients come from the Responsible persons assignments of the audit's module (audit.eeat, audit.speed, ...), falling
 *    back to the active admins, exactly like every other alert.
 *  - Pure reporting: it reads what was just saved and never changes the saved result. Always fire-and-forget.
 */
import { defaultDb, getConfig, reportIssue, fingerprintFor, sanitizeText, setStatus, ensureAlertTables } from './alerts-core.js';
import { extractToolFindings, extractAuditIssueFindings, SUPPORTED_TOOL_KEYS } from './jira-eligible-sources.js';

const AUDITS = {
  eeat: { module: 'audit.eeat', label: 'EEAT Audit', path: '/tech-seo/eeat' },
  semantic: { module: 'audit.semantic', label: 'Semantic Audit', path: '/tech-seo/semantic' },
  speed: { module: 'audit.speed', label: 'Speed Optimization', path: '/tech-seo/speed' },
  robots: { module: 'audit.robots', label: 'Robots.txt Analyzer', path: '/tech-seo/robots' },
  crawlOptimization: { module: 'audit.crawl', label: 'Crawl Optimization', path: '/tech-seo/crawl' },
  'w3c-validation': { module: 'audit.w3c', label: 'W3C Validation', path: '/tech-seo/w3c' },
  duplicate: { module: 'audit.duplicate', label: 'Duplicate Checker', path: '/tech-seo/duplicate' },
  plagiarism: { module: 'audit.plagiarism', label: 'Plagiarism Checker', path: '/tech-seo/plagiarism' },
  crawl: { module: 'audit.site', label: 'Site Audit', path: '/auditor/issues' },
};

export const auditKeys = () => Object.keys(AUDITS);

const SEV_LABEL = { error: 'Error', warning: 'Warning', notice: 'Notice' };
const bucket = (sev) => (sev === 'error' ? 'high' : sev === 'notice' ? 'low' : 'medium');

/** Pure: findings -> { title, summary, severity, counts }. Exported for tests. */
export function summariseFindings(label, siteName, findings, { maxLines = 15 } = {}) {
  const counts = { error: 0, warning: 0, notice: 0 };
  for (const f of findings) counts[f.severity in counts ? f.severity : 'warning'] += 1;
  const total = findings.length;
  const ordered = [...findings].sort((a, b) => ['error', 'warning', 'notice'].indexOf(a.severity) - ['error', 'warning', 'notice'].indexOf(b.severity));
  const seen = new Set();
  const lines = [];
  for (const f of ordered) {
    const key = `${f.title}|${f.url || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`- [${SEV_LABEL[f.severity] || 'Warning'}] ${String(f.title || 'Issue').slice(0, 140)}${f.url ? ` (${String(f.url).slice(0, 120)})` : ''}`);
    if (lines.length >= maxLines) break;
  }
  const head = `${total} issue${total === 1 ? '' : 's'} found by ${label} on ${siteName}: ${counts.error} errors, ${counts.warning} warnings, ${counts.notice} notices.`;
  const more = total > lines.length ? `...and ${total - lines.length} more. Open the audit in AI Smart for the full list.` : '';
  return {
    title: `${label}: ${total} issue${total === 1 ? '' : 's'} found on ${siteName}`.slice(0, 250),
    summary: [head, ...lines, more].filter(Boolean).join('\n'),
    severity: counts.error ? 'high' : counts.warning ? 'medium' : 'low',
    counts,
    total,
  };
}

async function projectInfo(db, userId, projectId, projectUrl) {
  let row = null;
  try {
    row = await db.queryOne('SELECT domain, full_url FROM user_projects WHERE user_id = ? AND project_id = ? LIMIT 1', [userId, projectId]);
  } catch { /* optional */ }
  const site = String(row?.domain || '').trim() || String(row?.full_url || projectUrl || projectId).replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  return { site: site || String(projectId), url: row?.full_url || projectUrl || '' };
}

async function lastIssueCount(db, fingerprint) {
  const issue = await db.queryOne('SELECT id, status FROM alert_issues WHERE fingerprint = ?', [fingerprint]);
  if (!issue) return { issue: null, count: null };
  const ev = await db.queryOne('SELECT context FROM alert_events WHERE issue_id = ? ORDER BY id DESC LIMIT 1', [issue.id]);
  let count = null;
  try { count = ev?.context ? Number(JSON.parse(ev.context).issues) : null; } catch { /* ignore */ }
  return { issue, count: Number.isFinite(count) ? count : null };
}

/** Reports (or resolves) the alert for one audit run. */
export async function reportAudit({ auditKey, userId, projectId, projectUrl, findings }, deps = {}) {
  const db = deps.db || defaultDb;
  const audit = AUDITS[auditKey];
  if (!audit || !userId || !projectId) return { skipped: 'unsupported' };
  try {
    await ensureAlertTables(db);
    const cfg = await getConfig(db);
    if (!cfg.enabled && !deps.force) return { skipped: 'disabled' };
    const info = await projectInfo(db, userId, projectId, projectUrl);
    const fingerprint = fingerprintFor({ module: audit.module, errorClass: 'audit-findings', target: audit.label, scope: `${userId}:${projectId}` });
    const { issue, count } = await lastIssueCount(db, fingerprint);

    if (!findings.length) {
      if (issue && !['Resolved', 'Ignored'].includes(issue.status)) {
        await setStatus(issue.id, 'Resolved', { actor: 'system', reason: 'The latest audit found no issues' }, db);
        return { resolved: true };
      }
      return { clean: true };
    }

    const sum = summariseFindings(audit.label, info.site, findings);
    const worse = count != null && sum.total > count;
    const res = await reportIssue({
      module: audit.module, errorClass: 'audit-findings', target: audit.label, scope: `${userId}:${projectId}`,
      severity: sum.severity, title: sum.title, message: sum.summary, longMessage: true, refresh: true, immediate: true,
      forceNotify: worse, source: 'audit', projectId, userId: Number(userId) || null, url: audit.path,
      context: { issues: sum.total, errors: sum.counts.error, warnings: sum.counts.warning, notices: sum.counts.notice, site: info.site, audit: audit.label },
    }, { db, force: deps.force, quiet: true });
    return { reported: res.ok, notified: res.notified, total: sum.total };
  } catch (error) {
    if (!deps.quiet) console.error('[alerts] audit report failed:', sanitizeText(error?.message, 160));
    return { error: true };
  }
}

/** A saved tool result (tool_results row): EEAT, Semantic, Speed, Robots, Crawl Optimization, W3C, Duplicate, Plagiarism. */
export function reportToolAudit({ userId, projectId, projectUrl, toolKey, result }, deps = {}) {
  if (!AUDITS[toolKey] || !SUPPORTED_TOOL_KEYS.includes(toolKey)) return Promise.resolve({ skipped: 'unsupported' });
  let findings = [];
  try { findings = extractToolFindings(toolKey, result); } catch { return Promise.resolve({ error: true }); }
  return reportAudit({ auditKey: toolKey, userId, projectId, projectUrl, findings }, deps);
}

const lastCrawlReport = new Map();

/** A finished Site Audit crawl (project_data.crawlState). Debounced: the crawler saves the same state several times. */
export function reportCrawlAudit({ userId, projectId, crawlState }, deps = {}) {
  if (!crawlState || crawlState.status !== 'complete') return Promise.resolve({ skipped: 'incomplete' });
  const key = `${userId}:${projectId}`;
  const now = Date.now();
  if (now - (lastCrawlReport.get(key) || 0) < 60000) return Promise.resolve({ skipped: 'debounced' });
  lastCrawlReport.set(key, now);
  if (lastCrawlReport.size > 500) lastCrawlReport.clear();
  let findings = [];
  try { findings = extractAuditIssueFindings(crawlState.stats?.auditIssues, { crawledAt: crawlState.stats?.finishedAt || '' }); } catch { return Promise.resolve({ error: true }); }
  return reportAudit({ auditKey: 'crawl', userId, projectId, projectUrl: crawlState.stats?.startUrl || '', findings }, deps);
}

/** Fire-and-forget wrappers for request handlers. They never throw and do nothing under the test runner. */
export function fireToolAudit(args) {
  if (process.env.NODE_TEST_CONTEXT || process.env.ALERTS_DISABLED === '1') return;
  void reportToolAudit(args).catch(() => {});
}
export function fireCrawlAudit(args) {
  if (process.env.NODE_TEST_CONTEXT || process.env.ALERTS_DISABLED === '1') return;
  void reportCrawlAudit(args).catch(() => {});
}
