import { useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, Clock, Database, Info, Loader2, RefreshCw } from "lucide-react";
import { useBrandRadarProviderStatus } from "../../lib/brandRadarDataforseo.js";
import { useBrandRadarSourceStatus, SOURCE_STATUS_LABELS } from "../../lib/brandRadarWeb.js";
import { useProjectSelection } from "../../context/CrawlContext.jsx";

const KIND_TITLES = {
  credits: "DataForSEO credits needed",
  auth: "DataForSEO sign-in failed",
  rate_limit: "DataForSEO rate limit",
  endpoint: "DataForSEO endpoint unavailable",
  timeout: "DataForSEO timed out",
  not_configured: "DataForSEO not set up",
  paused: "DataForSEO account restricted",
  error: "DataForSEO request failed",
};

const CREDIT_LABELS = { available: "Available", insufficient: "Insufficient", unknown: "Unknown" };

function formatWhen(value) {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function Row({ label, value, tone }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-white/[0.06] py-1.5 last:border-0">
      <dt className="text-white/45">{label}</dt>
      <dd className={`text-right font-medium ${tone || "text-white/80"}`}>{value}</dd>
    </div>
  );
}

const SOURCE_TONES = { completed: "text-emerald-300", configured: "text-white/70", not_connected: "text-white/45", no_data: "text-amber-300", unavailable: "text-amber-300" };

// The non-AI sources, from real saved state. Independent of DataForSEO: all of this works with zero credits.
function NonAiPanel() {
  const { project } = useProjectSelection();
  const { loading, error, data } = useBrandRadarSourceStatus(project?.id);
  return (
    <div className="border-t border-white/10 px-4 py-3 text-xs">
      <h4 className="mb-1 font-semibold text-white/80">Non-AI collection{project?.domain ? `: ${project.domain}` : ""}</h4>
      {!project?.id ? <p className="text-white/40">Select a project to see its non-AI sources.</p> : error ? <p className="text-amber-200/80">{error}</p> : loading && !data ? <p className="text-white/40">Loading</p> : (
        <ul className="grid gap-x-8 md:grid-cols-2">
          {(data?.sources || []).map((source) => (
            <li key={source.id} className="border-b border-white/[0.06] py-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-white/70">{source.label}</span>
                <span className={`font-medium ${SOURCE_TONES[source.status] || "text-white/60"}`}>{SOURCE_STATUS_LABELS[source.status] || source.status}</span>
              </div>
              <p className="mt-0.5 text-white/40">{source.detail}{source.lastAt ? ` Last: ${formatWhen(source.lastAt)}.` : ""}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProviderPanel() {
  const status = useBrandRadarProviderStatus(true);
  const info = status.data;
  const state = info?.state;
  const integration = !info ? "Checking" : !info.configured ? "Not configured" : state?.state === "ok" ? "Connected" : state?.state === "unknown" ? "Not used yet" : state?.suspended ? "Error (paused)" : "Error";
  const latest = !state?.lastAttemptAt ? "No collection yet" : state.lastFailureAt && new Date(state.lastFailureAt) >= new Date(state.lastAttemptAt) ? "Failed" : "Completed";
  const nextRetry = state?.suspended ? "Paused until you retry" : state?.nextRetryAt ? formatWhen(state.nextRetryAt) : "None scheduled";

  return (
    <div className="grid gap-4 border-t border-white/10 px-4 py-3 text-xs md:grid-cols-2">
      <div>
        <h4 className="mb-1 font-semibold text-white/80">AI Visibility: DataForSEO</h4>
        {status.error ? <p className="text-amber-200/80">{status.error}</p> : null}
        <dl>
          <Row label="Provider" value="DataForSEO" />
          <Row label="Integration status" value={integration} tone={integration === "Connected" ? "text-emerald-300" : integration.startsWith("Error") || integration === "Not configured" ? "text-amber-300" : undefined} />
          <Row label="Credit status" value={info ? CREDIT_LABELS[info.credit] || "Unknown" : "Checking"} tone={info?.credit === "insufficient" ? "text-amber-300" : info?.credit === "available" ? "text-emerald-300" : undefined} />
          {state?.balance !== null && state?.balance !== undefined ? <Row label="Balance" value={`$${Number(state.balance).toFixed(2)} (checked ${formatWhen(state.balanceCheckedAt)})`} /> : null}
          <Row label="Last successful collection" value={formatWhen(state?.lastSuccessAt)} />
          <Row label="Latest collection" value={latest} tone={latest === "Failed" ? "text-amber-300" : undefined} />
          {state?.errorMessage ? <Row label="Error reason" value={state.errorMessage} tone="text-amber-200/90" /> : null}
          {state?.providerStatusCode ? <Row label="Provider code" value={String(state.providerStatusCode)} /> : null}
          <Row label="Next retry" value={nextRetry} />
        </dl>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={status.checkCredits} disabled={status.loading} className="rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1 text-white/70 hover:bg-white/[0.09] disabled:opacity-50">
            Check credits
          </button>
          <button type="button" onClick={status.refresh} disabled={status.loading} className="rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1 text-white/70 hover:bg-white/[0.09] disabled:opacity-50">
            Refresh status
          </button>
        </div>
      </div>
      <div>
        <h4 className="mb-1 font-semibold text-white/80">Recent collection attempts</h4>
        {info?.log?.length ? (
          <ul className="space-y-1">
            {info.log.map((entry) => (
              <li key={entry.id} className="flex items-baseline justify-between gap-3 text-white/60">
                <span className="truncate">{entry.action.replace("brand_radar_", "")}</span>
                <span className={entry.outcome === "failed" ? "text-amber-300" : entry.outcome === "success" ? "text-emerald-300" : "text-white/45"}>
                  {entry.outcome}{entry.errorKind ? ` (${entry.errorKind})` : ""}
                </span>
                <span className="shrink-0 text-white/35">{formatWhen(entry.at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-white/40">{status.loading ? "Loading" : "Nothing collected yet."}</p>
        )}
      </div>
    </div>
  );
}

// Replaces the generic "nothing returned, try another brand" box. When DataForSEO failed, the reason is already shown in the
// status bar above, so this says what is missing and where the rest of the page's data is.
export function AiEmptyState({ state, title, hint }) {
  if (state?.needsSetup) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-6 py-10 text-center">
        <AlertCircle className="mx-auto h-8 w-8 text-white/25" />
        <h3 className="mt-3 text-sm font-semibold text-white/70">Select a project or enter a brand to begin</h3>
        <p className="mt-1 text-xs text-white/40">No request has been made. Brand Radar only contacts the data provider once it has a brand or domain to look up.</p>
      </div>
    );
  }
  const failed = Boolean(state?.providerError || state?.error);
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-6 py-10 text-center">
      <AlertCircle className={`mx-auto h-8 w-8 ${failed ? "text-amber-300/70" : "text-white/25"}`} />
      <h3 className="mt-3 text-sm font-semibold text-white/70">{failed ? `${title} is unavailable right now` : title}</h3>
      <p className="mt-1 text-xs text-white/40">
        {failed
          ? "DataForSEO could not provide this data (see the message above). Everything below that does not need DataForSEO is still shown."
          : hint}
      </p>
    </div>
  );
}

// `state` is what useBrandRadarAction returns. The older loading/error/data props still work.
export default function BrandRadarDataForSeoStatus({ state, loading, error, data, className = "" }) {
  const [open, setOpen] = useState(false);
  if (state?.needsSetup) return null; // the page shows its own "Select a project or enter a brand to begin" state
  const isLoading = state ? state.loading : loading;
  const message = state ? state.error : error;
  const payload = state ? state.data : data;
  const providerError = state?.providerError || null;
  const refreshing = Boolean(state?.refreshing);
  const stale = Boolean(state?.stale);
  const notice = state?.notice || null;
  const collectedAt = state?.collectedAt || payload?.collected_at || null;
  const isLive = Boolean(payload?.success) && !stale && !providerError;
  const failed = Boolean(message) || Boolean(providerError);
  const title = providerError ? KIND_TITLES[providerError.kind] || KIND_TITLES.error : message ? "DataForSEO request failed" : "";

  return (
    <div className={`rounded-xl border border-white/10 bg-white/[0.03] text-xs ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2 text-white/60">
          {isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin text-brand-300" />
          ) : failed ? (
            <AlertCircle className="h-4 w-4 text-amber-300" />
          ) : isLive ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-300" />
          ) : (
            <Database className="h-4 w-4 text-white/35" />
          )}
          <span>
            {isLoading
              ? "Loading DataForSEO data"
              : failed
                ? title
                : isLive
                  ? payload?.source === "saved" ? "DataForSEO data (saved)" : "Live DataForSEO data"
                  : "No live DataForSEO data returned"}
          </span>
          {collectedAt && !isLoading ? (
            <span className="flex items-center gap-1 text-white/35"><Clock className="h-3 w-3" />Last retrieved {formatWhen(collectedAt)}</span>
          ) : null}
          {refreshing ? (
            <span className="flex items-center gap-1 text-white/35" role="status"><Loader2 className="h-3 w-3 animate-spin" />Updating in the background</span>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          {isLive && Number(payload?.cost || 0) > 0 && payload?.source !== "saved" ? (
            <span className="font-mono text-white/35">cost ${Number(payload.cost || 0).toFixed(4)}</span>
          ) : null}
          {state?.retry ? (
            <button type="button" onClick={state.retry} disabled={isLoading || refreshing} className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1 text-white/75 hover:bg-white/[0.09] disabled:opacity-50">
              <RefreshCw className="h-3 w-3" />{failed ? "Retry now" : "Refresh"}
            </button>
          ) : null}
          <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex items-center gap-1 text-white/45 hover:text-white/80">
            Collection status<ChevronDown className={`h-3 w-3 transition ${open ? "rotate-180" : ""}`} />
          </button>
        </div>
      </div>

      {failed && !isLoading ? (
        <div className="border-t border-white/10 px-4 py-3 text-amber-200/90">
          <p>{providerError?.message || message}</p>
          {stale ? (
            <p className="mt-1.5 text-white/55">
              These are the last saved results, collected {formatWhen(collectedAt)}. They were not collected just now.
            </p>
          ) : null}
          {providerError?.suspended ? (
            <p className="mt-1.5 text-white/45">Paid requests are paused so credits are not used on repeated failures. Use Retry now once this is fixed.</p>
          ) : providerError?.nextRetryAt ? (
            <p className="mt-1.5 text-white/45">Next automatic retry after {formatWhen(providerError.nextRetryAt)}.</p>
          ) : null}
        </div>
      ) : null}

      {notice && !isLoading ? (
        <div className="flex items-start gap-2 border-t border-white/10 px-4 py-3 text-white/60">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/40" />
          <div>
            <p>{notice.message}</p>
            {stale ? <p className="mt-1 text-white/45">Showing the last saved results, collected {formatWhen(collectedAt)}.</p> : null}
          </div>
        </div>
      ) : null}

      {open ? <><ProviderPanel /><NonAiPanel /></> : null}
    </div>
  );
}
