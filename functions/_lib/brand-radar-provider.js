// Brand Radar's view of a DataForSEO failure: which kind it is, the message the user sees, and whether retrying can help.
//
// Classification works from what DataForSEO actually returned (HTTP status, its numeric status_code and its
// status_message), never from "something failed, so it must be credits". Anything unrecognised stays a generic
// provider error carrying the provider's own message.
import { describeDataForSeoError } from "./dataforseo-errors.js";

export const BRAND_RADAR_MESSAGES = {
  credits: "DataForSEO AI Visibility data is currently unavailable because your DataForSEO account has insufficient API credits. Please recharge your DataForSEO account to resume AI Visibility and LLM Mentions collection. Other available Brand Radar data is still being displayed.",
  auth: "DataForSEO authentication failed. Please verify your DataForSEO API credentials in integration settings.",
  rate_limit: "DataForSEO API rate limit reached. AI Visibility collection will resume when the provider allows additional requests.",
  endpoint: "DataForSEO AI Visibility endpoint is currently unavailable. Other available Brand Radar data is still being collected.",
  timeout: "DataForSEO did not respond within the expected time. The request will be retried according to the configured retry policy.",
  no_results: "DataForSEO successfully processed the request, but no matching AI visibility records were returned for the selected brand, topic or query.",
  not_configured: "DataForSEO credentials are not set. Add the DataForSEO login and password in Settings to collect AI Visibility data. Other available Brand Radar data is still being displayed.",
  paused: "DataForSEO has paused or restricted this account. Contact DataForSEO support to restore access. Other available Brand Radar data is still being displayed.",
  error: "DataForSEO could not complete this request. Other available Brand Radar data is still being displayed.",
};

// credits and auth never fix themselves, so they are not retried automatically; a person has to act first.
const RETRYABLE = new Set(["rate_limit", "endpoint", "timeout", "error"]);

const ENDPOINT_TEXT = /not found|unavailable|temporarily|maintenance|bad gateway|service|not (?:supported|available)|forbidden|no access|permission|not subscribed|access denied|upgrade/i;

export function classifyBrandRadarError(error) {
  const data = error?.data || {};
  const task = data?.tasks?.[0] || {};
  const httpStatus = Number(error?.status || 0);
  const statusCode = Number(task.status_code || data.status_code || 0) || undefined;
  const providerMessage = String(task.status_message || data.status_message || error?.message || "").trim();

  const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError" || /timed? ?out|timeout|aborted|ETIMEDOUT|ECONNRESET|ECONNABORTED|fetch failed/i.test(`${error?.code || ""} ${error?.message || ""}`);
  if (!httpStatus && isTimeout) return build("timeout", { httpStatus, statusCode, providerMessage });

  const described = describeDataForSeoError({ httpStatus: httpStatus || 400, statusCode, statusMessage: providerMessage });
  const byCode = {
    DATAFORSEO_INSUFFICIENT_BALANCE: "credits",
    DATAFORSEO_AUTH_FAILED: "auth",
    DATAFORSEO_RATE_LIMITED: "rate_limit",
    DATAFORSEO_ACCOUNT_PAUSED: "paused",
  };
  if (byCode[described.code]) return build(byCode[described.code], { httpStatus, statusCode, providerMessage });

  if (httpStatus === 404 || httpStatus === 403 || httpStatus === 405 || httpStatus >= 500 || statusCode === 40400 || ENDPOINT_TEXT.test(providerMessage)) {
    return build("endpoint", { httpStatus, statusCode, providerMessage });
  }
  return build("error", { httpStatus, statusCode, providerMessage });
}

function build(kind, { httpStatus, statusCode, providerMessage }) {
  return {
    kind,
    code: `BRAND_RADAR_${kind.toUpperCase()}`,
    message: BRAND_RADAR_MESSAGES[kind],
    retryable: RETRYABLE.has(kind),
    suspend: kind === "credits" || kind === "auth" || kind === "paused",
    httpStatus: httpStatus || null,
    providerStatusCode: statusCode || null,
    // Kept for the collection log only; the UI shows `message`. Never contains credentials.
    providerMessage: providerMessage.slice(0, 500),
  };
}

export function noResultsNotice() {
  return { kind: "no_results", code: "BRAND_RADAR_NO_RESULTS", message: BRAND_RADAR_MESSAGES.no_results };
}

export function notConfiguredError() {
  return build("not_configured", { httpStatus: 0, statusCode: 0, providerMessage: "No DataForSEO login or password saved" });
}

/** Whether a successful response actually carries records (an empty one must not replace saved data). */
export function hasRecords(body) {
  if (!body || typeof body !== "object") return false;
  if (Array.isArray(body.brands) && body.brands.length) return true;
  if (Array.isArray(body.results) && body.results.length) return true;
  return false;
}
