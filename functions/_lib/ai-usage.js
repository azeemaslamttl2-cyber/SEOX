// Per-call AI usage log. ai-client.js reports every callAi() outcome to the recorder registered here, so usage is
// tracked in one place no matter which provider is active or which feature made the call.
//
// Honesty rules: token counts are stored only when the provider reported them (tokens_reported = 1), and no cost
// is invented - providers do not return a price with a response, so estimated_cost / actual_cost stay NULL until a
// verified price source exists. Logging is best effort and can never fail or slow the AI call it describes.

import { query } from './mysql.js';
import { PROVIDERS, setAiUsageRecorder } from './ai-client.js';

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS \`ai_usage_logs\` (
  \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`provider\` VARCHAR(32) NOT NULL,
  \`model\` VARCHAR(128) NOT NULL DEFAULT '',
  \`module\` VARCHAR(80) NOT NULL DEFAULT '',
  \`request_type\` VARCHAR(40) NOT NULL DEFAULT '',
  \`user_id\` VARCHAR(64) NULL,
  \`project_id\` VARCHAR(64) NULL,
  \`article_id\` VARCHAR(64) NULL,
  \`input_tokens\` INT NULL,
  \`output_tokens\` INT NULL,
  \`total_tokens\` INT NULL,
  \`tokens_reported\` TINYINT(1) NOT NULL DEFAULT 0,
  \`estimated_cost\` DECIMAL(12,6) NULL,
  \`actual_cost\` DECIMAL(12,6) NULL,
  \`duration_ms\` INT NOT NULL DEFAULT 0,
  \`status\` VARCHAR(16) NOT NULL,
  \`error_kind\` VARCHAR(32) NULL,
  \`error_message\` VARCHAR(500) NULL,
  \`created_at\` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  KEY \`idx_ai_usage_created\` (\`created_at\`),
  KEY \`idx_ai_usage_provider\` (\`provider\`, \`created_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

let tableReady = null;

function ensureTable() {
  if (!tableReady) {
    tableReady = query(CREATE_TABLE).catch((error) => {
      tableReady = null; // try again on the next call (database may not have been configured yet)
      throw error;
    });
  }
  return tableReady;
}

const clip = (value, max) => (value == null ? null : String(value).slice(0, max));
const idOrNull = (value) => (value == null || value === '' ? null : clip(value, 64));

/** Writes one row. Exported for tests and for callers that want to log non-callAi work. */
export async function recordAiUsage(entry, deps = {}) {
  const run = deps.query || query;
  if (!deps.query) await ensureTable();
  const usage = entry?.usage || null;
  const reported = Boolean(entry?.usageReported && usage);
  const meta = entry?.meta || {};
  await run(
    'INSERT INTO `ai_usage_logs` (`provider`, `model`, `module`, `request_type`, `user_id`, `project_id`, `article_id`, ' +
      '`input_tokens`, `output_tokens`, `total_tokens`, `tokens_reported`, `duration_ms`, `status`, `error_kind`, `error_message`) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      clip(entry.provider, 32),
      clip(entry.model, 128) || '',
      clip(entry.module, 80) || '',
      clip(entry.requestType, 40) || '',
      idOrNull(meta.userId),
      idOrNull(meta.projectId),
      idOrNull(meta.articleId),
      reported ? usage.prompt_tokens : null,
      reported ? usage.completion_tokens : null,
      reported ? usage.total_tokens : null,
      reported ? 1 : 0,
      Math.max(0, Math.round(Number(entry.durationMs) || 0)),
      entry.status === 'ok' ? 'ok' : 'error',
      clip(entry.errorKind, 32),
      clip(entry.errorMessage, 500),
    ]
  );
}

// Registered on import. Failures are swallowed by ai-client's own guard, so this can stay simple.
setAiUsageRecorder((entry) => recordAiUsage(entry));

const toNumber = (value) => Number(value) || 0;

/** Aggregates for the usage dashboard. `days` is clamped to 1..365. Costs are intentionally absent (see top). */
export async function getAiUsageSummary({ days = 30 } = {}, deps = {}) {
  const run = deps.query || query;
  if (!deps.query) await ensureTable();
  const span = Math.min(365, Math.max(1, Math.round(Number(days) || 30)));
  const since = `DATE_SUB(NOW(), INTERVAL ${span} DAY)`;

  const group = (column) =>
    run(
      `SELECT \`${column}\` AS name, COUNT(*) AS requests, SUM(\`status\` = 'ok') AS ok, SUM(\`status\` <> 'ok') AS failed, ` +
        `COALESCE(SUM(\`total_tokens\`), 0) AS tokens FROM \`ai_usage_logs\` WHERE \`created_at\` >= ${since} ` +
        `GROUP BY \`${column}\` ORDER BY COUNT(*) DESC LIMIT 25`
    );

  const [totals, byProvider, byModel, byModule, byDay] = await Promise.all([
    run(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(\`status\` = 'ok'), 0) AS ok, COALESCE(SUM(\`status\` <> 'ok'), 0) AS failed, ` +
        `COALESCE(SUM(\`input_tokens\`), 0) AS input_tokens, COALESCE(SUM(\`output_tokens\`), 0) AS output_tokens, ` +
        `COALESCE(SUM(\`total_tokens\`), 0) AS total_tokens, COALESCE(SUM(\`tokens_reported\` = 0), 0) AS calls_without_token_counts ` +
        `FROM \`ai_usage_logs\` WHERE \`created_at\` >= ${since}`
    ),
    group('provider'),
    group('model'),
    group('module'),
    run(
      `SELECT DATE_FORMAT(\`created_at\`, '%Y-%m-%d') AS name, COUNT(*) AS requests, SUM(\`status\` = 'ok') AS ok, ` +
        `SUM(\`status\` <> 'ok') AS failed, COALESCE(SUM(\`total_tokens\`), 0) AS tokens FROM \`ai_usage_logs\` ` +
        `WHERE \`created_at\` >= ${since} GROUP BY DATE_FORMAT(\`created_at\`, '%Y-%m-%d') ` +
        `ORDER BY DATE_FORMAT(\`created_at\`, '%Y-%m-%d') DESC LIMIT 62`
    ),
  ]);

  const shape = (rows) =>
    (rows || []).map((row) => ({
      name: row.name || '(unspecified)',
      requests: toNumber(row.requests),
      ok: toNumber(row.ok),
      failed: toNumber(row.failed),
      tokens: toNumber(row.tokens),
    }));
  const t = totals?.[0] || {};
  return {
    days: span,
    totals: {
      requests: toNumber(t.requests),
      ok: toNumber(t.ok),
      failed: toNumber(t.failed),
      inputTokens: toNumber(t.input_tokens),
      outputTokens: toNumber(t.output_tokens),
      totalTokens: toNumber(t.total_tokens),
      callsWithoutTokenCounts: toNumber(t.calls_without_token_counts),
    },
    byProvider: shape(byProvider).filter((row) => PROVIDERS.includes(row.name)),
    byModel: shape(byModel),
    byModule: shape(byModule),
    byDay: shape(byDay),
    cost: { available: false, note: 'Providers do not return a price with each response, so no cost is shown.' },
  };
}
