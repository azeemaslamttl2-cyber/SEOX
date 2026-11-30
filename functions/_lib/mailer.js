/**
 * SMTP mailer for user notifications.
 *
 *  - Configuration lives in ONE admin_settings row (`smtp_config`, JSON). The SMTP password is sealed at rest with
 *    the same AES-GCM mechanism as the AI provider keys and is NEVER returned to the browser or written to a log.
 *  - Every send attempt is recorded in `email_log` (recipient, subject, status, sanitized error; never the body).
 *  - Header injection is prevented (CR/LF stripped, recipients validated); HTML is built from escaped text only.
 *  - Sending never throws to callers: sendMail/sendNotification resolve to { ok, error? } so a mail problem can
 *    never break the request that triggered it.
 */
import nodemailer from 'nodemailer';
import * as mysql from './mysql.js';
import { defaultDb, toSqlUtc } from './page-urls-store.js';
import { sealSecret, openSecret, isSealedSecret, sealingKeyAvailable } from './ai-secrets.js';

export { defaultDb };

export const SMTP_KEY = 'smtp_config';
export const SECURITY_MODES = ['ssl', 'starttls', 'none'];
const err = (status, message) => Object.assign(new Error(message), { status });
const clip = (v, n) => (v == null ? '' : String(v).slice(0, n));
const LINE_BREAKS = new RegExp('[\r\n\u2028\u2029]+', 'g');
const oneLine = (v, n) => clip(v, n).replace(LINE_BREAKS, ' ').trim();

let schemaReady = null;
export function __resetMailerMemoForTests() { schemaReady = null; }

export async function ensureEmailTables(db = defaultDb) {
  if (db !== defaultDb) return;
  if (!schemaReady) {
    schemaReady = mysql.getPool().query(`
      CREATE TABLE IF NOT EXISTS email_log (
        id BIGINT NOT NULL AUTO_INCREMENT,
        kind VARCHAR(40) NOT NULL,
        to_email VARCHAR(255) NOT NULL,
        subject VARCHAR(200) NULL,
        status VARCHAR(12) NOT NULL,
        error VARCHAR(500) NULL,
        message_id VARCHAR(255) NULL,
        actor_user_id BIGINT UNSIGNED NULL,
        created_at DATETIME NOT NULL,
        PRIMARY KEY (id),
        KEY idx_email_log_created (created_at),
        KEY idx_email_log_kind (kind, actor_user_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci
    `).catch((e) => { schemaReady = null; throw e; });
  }
  await schemaReady;
}

// ------------------------------------------------------------------ config

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
export const isEmail = (v) => typeof v === 'string' && v.length <= 254 && EMAIL_RE.test(v);

/** Validate + normalise admin input. A blank password keeps the stored one. Pure (no I/O). */
export function validateSmtpInput(input = {}, existing = null) {
  const host = oneLine(input.host, 253).toLowerCase();
  if (!HOST_RE.test(host)) throw err(400, 'Enter a valid SMTP host name (for example smtp.example.com).');
  const port = Number.parseInt(input.port, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw err(400, 'Port must be a number between 1 and 65535.');
  const security = SECURITY_MODES.includes(input.security) ? input.security : null;
  if (!security) throw err(400, 'Choose a connection security: SSL/TLS, STARTTLS or none.');
  const user = oneLine(input.user, 255);
  const fromEmail = oneLine(input.fromEmail, 254);
  if (!isEmail(fromEmail)) throw err(400, 'A valid "From" email address is required.');
  const replyTo = oneLine(input.replyTo, 254);
  if (replyTo && !isEmail(replyTo)) throw err(400, 'Reply-To must be a valid email address.');
  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length > 1000) throw err(400, 'Password is too long.');
  if (user && !password && !existing?.passwordSealed) throw err(400, 'A password is required when a username is set.');
  return {
    enabled: input.enabled !== false,
    host, port, security, user,
    fromEmail,
    fromName: oneLine(input.fromName, 120),
    replyTo,
    password, // '' = keep existing
  };
}

async function readRow(db) {
  const row = await db.queryOne('SELECT setting_value, updated_at, updated_by FROM admin_settings WHERE setting_key = ?', [SMTP_KEY]);
  if (!row) return null;
  let v = row.setting_value;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } }
  return v && typeof v === 'object' ? { ...v, updatedAt: row.updated_at, updatedBy: row.updated_by } : null;
}

/** What the browser may see: never the password, only whether one is stored. */
export function publicConfig(row) {
  if (!row) return { configured: false, enabled: false, host: '', port: 587, security: 'starttls', user: '', fromEmail: '', fromName: '', replyTo: '', passwordSet: false, updatedAt: null };
  return {
    configured: true, enabled: row.enabled !== false, host: row.host || '', port: row.port || 587, security: row.security || 'starttls',
    user: row.user || '', fromEmail: row.fromEmail || '', fromName: row.fromName || '', replyTo: row.replyTo || '',
    passwordSet: Boolean(row.passwordSealed), updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString?.() ?? null : null,
  };
}

export async function getSmtpPublicConfig(db = defaultDb) {
  return publicConfig(await readRow(db));
}

/** Server-side only: the config with the password opened. Returns null when not configured. */
export async function loadSmtpConfig(env, db = defaultDb) {
  const row = await readRow(db);
  if (!row || !row.host) return null;
  let password = '';
  if (row.passwordSealed) {
    try { password = isSealedSecret(row.passwordSealed) ? await openSecret(row.passwordSealed, env) : row.passwordSealed; } catch { password = ''; }
  }
  return { ...row, password };
}

export async function saveSmtpConfig(actorId, input, env, db = defaultDb) {
  const existing = await readRow(db);
  const v = validateSmtpInput(input, existing);
  let passwordSealed = existing?.passwordSealed || '';
  const passwordChanged = Boolean(v.password);
  if (v.password) {
    if (!sealingKeyAvailable(env)) throw err(500, 'No encryption key is configured on the server, so the SMTP password cannot be stored safely.');
    passwordSealed = await sealSecret(v.password, env);
  }
  if (!v.user) passwordSealed = v.password ? passwordSealed : (existing?.passwordSealed || '');
  const value = {
    enabled: v.enabled, host: v.host, port: v.port, security: v.security, user: v.user,
    fromEmail: v.fromEmail, fromName: v.fromName, replyTo: v.replyTo, passwordSealed,
  };
  await db.query(
    `INSERT INTO admin_settings (setting_key, setting_value, updated_at, updated_by) VALUES (?,?,?,?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = VALUES(updated_at), updated_by = VALUES(updated_by)`,
    [SMTP_KEY, JSON.stringify(value), toSqlUtc(new Date()), clip(String(actorId ?? ''), 64)]
  );
  return { config: publicConfig({ ...value, updatedAt: new Date() }), passwordChanged, before: existing ? { host: existing.host, port: existing.port, security: existing.security, user: existing.user, fromEmail: existing.fromEmail, enabled: existing.enabled !== false } : null,
    after: { host: v.host, port: v.port, security: v.security, user: v.user, fromEmail: v.fromEmail, enabled: v.enabled } };
}

// ------------------------------------------------------------------ sending

export function buildTransport(cfg) {
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.security === 'ssl',
    requireTLS: cfg.security === 'starttls',
    ignoreTLS: cfg.security === 'none',
    auth: cfg.user ? { user: cfg.user, pass: cfg.password } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
}

/** Turn a transport error into a short, safe message (never includes credentials). */
export function describeMailError(error, cfg = {}) {
  const code = String(error?.code || '');
  let msg;
  if (code === 'EAUTH' || error?.responseCode === 535) msg = 'The SMTP server rejected the username or password.';
  else if (code === 'ECONNREFUSED') msg = 'The SMTP server refused the connection (check host, port and firewall).';
  else if (code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'ECONNECTION' || code === 'EDNS') msg = 'Could not reach the SMTP server (timed out or unreachable).';
  else if (code === 'ENOTFOUND' || code === 'EDNS') msg = 'The SMTP host name could not be resolved.';
  else if (code === 'ETLS' || /tls|ssl|certificate|wrong version/i.test(String(error?.message))) msg = 'TLS negotiation failed. Check the connection security setting (SSL/TLS vs STARTTLS) and port.';
  else if (code === 'EENVELOPE') msg = 'The server rejected the sender or recipient address.';
  else msg = `Sending failed${error?.responseCode ? ` (SMTP ${error.responseCode})` : ''}.`;
  let out = msg;
  for (const secret of [cfg.password, cfg.user].filter((s) => s && s.length > 3)) out = out.split(secret).join('[redacted]');
  return out.slice(0, 500);
}

async function logSend(db, entry) {
  try {
    await ensureEmailTables(db);
    await db.query(
      'INSERT INTO email_log (kind, to_email, subject, status, error, message_id, actor_user_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [clip(entry.kind, 40), clip(entry.to, 255), oneLine(entry.subject, 200), entry.status, entry.error ? clip(entry.error, 500) : null,
        entry.messageId ? clip(entry.messageId, 255) : null, entry.actorUserId == null ? null : Number(entry.actorUserId) || null, toSqlUtc(new Date())]
    );
  } catch { /* logging must never break sending */ }
}

/**
 * Send one email. Resolves { ok: true, messageId } or { ok: false, error }. Never throws.
 * `deps.transportFactory` / `deps.config` exist for tests.
 */
export async function sendMail({ to, subject, text, html, kind = 'notification', actorUserId } = {}, env = process.env, deps = {}) {
  const db = deps.db || defaultDb;
  const recipient = oneLine(to, 254);
  const subj = oneLine(subject, 200);
  if (!isEmail(recipient)) return { ok: false, error: 'Invalid recipient address.' };
  if (!subj) return { ok: false, error: 'A subject is required.' };
  let cfg = null;
  try {
    cfg = deps.config || (await loadSmtpConfig(env, db));
  } catch {
    return { ok: false, error: 'Email settings could not be loaded.' };
  }
  if (!cfg || cfg.enabled === false) return { ok: false, error: 'Email is not configured or is disabled.' };
  try {
    const transport = (deps.transportFactory || buildTransport)(cfg);
    const from = cfg.fromName ? { name: oneLine(cfg.fromName, 120), address: cfg.fromEmail } : cfg.fromEmail;
    const info = await transport.sendMail({
      from, to: recipient, subject: subj, text: String(text || ''), html: html || undefined,
      replyTo: cfg.replyTo || undefined,
    });
    await logSend(db, { kind, to: recipient, subject: subj, status: 'sent', messageId: info?.messageId, actorUserId });
    return { ok: true, messageId: info?.messageId || null };
  } catch (error) {
    const message = describeMailError(error, cfg);
    await logSend(db, { kind, to: recipient, subject: subj, status: 'failed', error: message, actorUserId });
    return { ok: false, error: message };
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Branded notification email built from plain text parts (escaped). Reusable for any event. */
export function renderNotification({ heading, lines = [], ctaUrl, ctaLabel, footer } = {}) {
  const safeLines = (Array.isArray(lines) ? lines : [lines]).map((l) => String(l ?? '')).filter(Boolean);
  const safeUrl = typeof ctaUrl === 'string' && /^https?:\/\//i.test(ctaUrl) ? ctaUrl : '';
  const text = [heading, '', ...safeLines, safeUrl ? `\n${ctaLabel || 'Open'}: ${safeUrl}` : '', footer ? `\n${footer}` : ''].filter((l) => l !== undefined).join('\n');
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1b1d2a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:28px">
<tr><td><h1 style="margin:0 0 16px;font-size:20px">${esc(heading)}</h1>
${safeLines.map((l) => `<p style="margin:0 0 12px;font-size:14px;line-height:1.55">${esc(l)}</p>`).join('')}
${safeUrl ? `<p style="margin:20px 0"><a href="${esc(safeUrl)}" style="background:#df3c27;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px">${esc(ctaLabel || 'Open')}</a></p>` : ''}
${footer ? `<p style="margin:20px 0 0;font-size:12px;color:#6b7280">${esc(footer)}</p>` : ''}
</td></tr></table></td></tr></table></body></html>`;
  return { text, html };
}

/** Generic user notification. Wire any event to this; failures are returned, never thrown. */
export async function sendNotification({ to, subject, heading, lines, ctaUrl, ctaLabel, footer, kind = 'notification', actorUserId } = {}, env = process.env, deps = {}) {
  const { text, html } = renderNotification({ heading: heading || subject, lines, ctaUrl, ctaLabel, footer });
  return sendMail({ to, subject, text, html, kind, actorUserId }, env, deps);
}

export async function sendTestEmail(actorUserId, to, env = process.env, deps = {}) {
  const db = deps.db || defaultDb;
  await ensureEmailTables(db);
  const recent = await db.queryOne(
    "SELECT COUNT(*) AS c FROM email_log WHERE kind = 'test' AND actor_user_id = ? AND created_at > ?",
    [Number(actorUserId) || 0, toSqlUtc(new Date(Date.now() - 3600000))]
  );
  if (Number(recent?.c || 0) >= 5) throw err(429, 'Too many test emails. Try again in an hour.');
  return sendNotification({
    to, subject: 'AI Smart test email', heading: 'SMTP is working',
    lines: ['This is a test message sent from the AI Smart email settings.', 'If you received it, notification emails can be delivered from this server.'],
    kind: 'test', actorUserId,
  }, env, deps);
}

export async function listEmailLog({ page, pageSize } = {}, db = defaultDb) {
  await ensureEmailTables(db);
  const size = Math.max(1, Math.min(Number.parseInt(pageSize, 10) || 25, 100));
  const p = Math.max(1, Number.parseInt(page, 10) || 1);
  const rows = await db.query(
    `SELECT id, kind, to_email, subject, status, error, created_at FROM email_log ORDER BY id DESC LIMIT ${size} OFFSET ${(p - 1) * size}`);
  const total = await db.queryOne('SELECT COUNT(*) AS c FROM email_log');
  const iso = (v) => (v instanceof Date ? new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds())).toISOString() : null);
  return {
    items: (rows || []).map((r) => ({ id: Number(r.id), kind: r.kind, to: r.to_email, subject: r.subject, status: r.status, error: r.error, createdAt: iso(r.created_at) })),
    total: Number(total?.c || 0), page: p, pageSize: size,
  };
}
