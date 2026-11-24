import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  Brain,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Power,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { getSessionToken } from "../../../lib/authSession.js";

/**
 * AI Integrations: six providers (OpenAI, Gemini, Meta Llama, Grok, DeepSeek, Claude), each configured and tested
 * on its own, with exactly one active at a time.
 *
 * Everything goes through `/api/settings/ai-providers`. The server is the source of truth for which provider is
 * active and for every status shown here; this component keeps no copy of it beyond the last response. API keys
 * are typed into a form field, sent once, and never come back: the server returns only a masked preview.
 *
 * Presentation comes from the shared `.settings-*` rules in index.css.
 */

const API = "/api/settings/ai-providers";

const BLURBS = {
  openai: "GPT models through the official OpenAI API.",
  gemini: "Gemini models through the Google AI (Gemini) API.",
  llama: "Llama models, direct from Meta or from a hosted provider you choose.",
  grok: "Grok models through the xAI API.",
  deepseek: "Uses each user's DeepSeek key (DeepSeek AI tab), then the server key.",
  claude: "Claude models through the Anthropic API.",
};

const STATUS_TONE = {
  Active: "success",
  Connected: "success",
  "Connection Failed": "error",
  Disabled: "warning",
};

const KEY_PLACEHOLDER = {
  openai: "sk-...",
  gemini: "AIza...",
  llama: "Llama API key",
  grok: "xai-...",
  claude: "sk-ant-...",
};

function formatWhen(value) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Never" : date.toLocaleString();
}

async function request(path, options = {}) {
  const token = getSessionToken();
  if (!token) throw new Error("Sign in as an administrator to manage AI providers.");
  const response = await fetch(path, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.body ? { "Content-Type": "application/json" } : {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.error) {
    const error = new Error(payload.error || `Request failed (${response.status}).`);
    error.errors = payload.errors;
    throw error;
  }
  return payload;
}

function ProviderCard({ provider, busy, anyBusy, onAction, onNotice }) {
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState(provider.model || "");
  const [host, setHost] = useState(provider.host || "meta");
  const [models, setModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});

  // Follow the server after every action (a saved model, a changed host).
  useEffect(() => {
    setModel(provider.model || "");
    setHost(provider.host || "meta");
  }, [provider.model, provider.host]);

  const tone = STATUS_TONE[provider.status];
  const isDeepSeek = provider.id === "deepseek";
  const dirty =
    apiKey.trim() !== "" || model.trim() !== (provider.model || "") || (provider.id === "llama" && host !== provider.host);
  const working = busy;

  async function loadModels() {
    setLoadingModels(true);
    try {
      const payload = await request(API, {
        method: "POST",
        body: { action: "models", provider: provider.id, apiKey: apiKey.trim() || undefined, host: provider.id === "llama" ? host : undefined },
      });
      setModels(payload.models || []);
      onNotice({ tone: "success", text: `${provider.label}: ${payload.models?.length || 0} models available.` });
    } catch (error) {
      onNotice({ tone: "error", text: `${provider.label}: ${error.message}` });
    } finally {
      setLoadingModels(false);
    }
  }

  async function save() {
    setFieldErrors({});
    const body = { action: "save", provider: provider.id, model: model.trim() };
    if (apiKey.trim()) body.apiKey = apiKey.trim();
    if (provider.id === "llama") body.host = host;
    const ok = await onAction(provider, body, `${provider.label} settings saved.`, (error) => setFieldErrors(error.errors || {}));
    if (ok) setApiKey("");
  }

  const modelOptions = useMemo(() => {
    const ids = new Set(models.map((item) => item.id));
    if (model && !ids.has(model)) ids.add(model);
    return [...ids];
  }, [models, model]);

  return (
    <section className="settings-card" data-active={provider.isActive ? "true" : undefined}>
      <div className="settings-card-head">
        <span className="settings-card-icon" data-tone={provider.isActive ? "success" : "navy"} aria-hidden="true">
          {provider.isActive ? <CheckCircle2 /> : <Brain />}
        </span>
        <div className="settings-card-titles">
          <h2>{provider.label}</h2>
          <p>{BLURBS[provider.id]}</p>
        </div>
        <div className="settings-card-aside">
          <span className="settings-pill" data-tone={tone}>
            {provider.status}
          </span>
        </div>
      </div>

      <div className="settings-card-body">
        <dl className="settings-hint" style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", margin: 0 }}>
          <dt>Model</dt>
          <dd style={{ margin: 0 }}>{provider.model || (isDeepSeek ? "deepseek-chat" : "Not selected")}</dd>
          <dt>API key</dt>
          <dd style={{ margin: 0 }}>
            {provider.hasKey
              ? `${provider.keyPreview || "Set"}${provider.keySource === "env" ? " (server environment)" : ""}`
              : "Not set"}
          </dd>
          {provider.connectionType && (
            <>
              <dt>Connection</dt>
              <dd style={{ margin: 0 }}>{provider.connectionType}</dd>
            </>
          )}
          <dt>Last tested</dt>
          <dd style={{ margin: 0 }}>{formatWhen(provider.lastTestedAt)}</dd>
          <dt>Last success</dt>
          <dd style={{ margin: 0 }}>{formatWhen(provider.lastSuccessAt)}</dd>
        </dl>

        {provider.lastError && (
          <p className="settings-banner" data-tone="error">
            <AlertCircle aria-hidden="true" />
            <span>{provider.lastError}</span>
          </p>
        )}

        <div className="settings-actions">
          <button type="button" className="settings-btn is-small" onClick={() => setOpen((value) => !value)} disabled={working}>
            {open ? "Hide settings" : isDeepSeek ? "Details" : "Configure"}
          </button>
          <button
            type="button"
            className="settings-btn is-small"
            disabled={anyBusy || !provider.hasKey}
            onClick={() => onAction(provider, { action: "test", provider: provider.id }, null)}
          >
            {working === "test" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Zap aria-hidden="true" />}
            Test connection
          </button>
          <button
            type="button"
            className="settings-btn is-small is-primary"
            disabled={anyBusy || provider.isActive || provider.disabled || !provider.hasKey}
            onClick={() => onAction(provider, { action: "activate", provider: provider.id }, `${provider.label} is now the active provider.`)}
          >
            {working === "activate" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Power aria-hidden="true" />}
            {provider.isActive ? "Active" : "Activate"}
          </button>
        </div>

        {open && (
          <div className="settings-panel" style={{ marginTop: 12 }}>
            {isDeepSeek ? (
              <p className="settings-hint">
                The DeepSeek key is managed in the DeepSeek AI tab (per user) and the server environment. Activating DeepSeek
                tests that key with a real request.
              </p>
            ) : (
              <>
                {provider.id === "llama" && (
                  <div className="settings-field">
                    <label className="settings-label" htmlFor="llama-host">
                      Llama host
                    </label>
                    <select
                      id="llama-host"
                      className="settings-input"
                      value={host}
                      onChange={(event) => setHost(event.target.value)}
                      disabled={working}
                    >
                      {provider.hostOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <p className="settings-hint">
                      {provider.hostOptions.find((option) => option.id === host)?.direct
                        ? "Meta's own Llama API (a preview product; access may require Meta approval)."
                        : "A third-party company hosts the Llama weights. This is not a direct Meta API connection."}
                    </p>
                    {fieldErrors.host && <p className="settings-error">{fieldErrors.host}</p>}
                  </div>
                )}

                <div className="settings-field">
                  <label className="settings-label" htmlFor={`${provider.id}-key`}>
                    {provider.label} API key
                  </label>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      id={`${provider.id}-key`}
                      type={showKey ? "text" : "password"}
                      autoComplete="new-password"
                      spellCheck={false}
                      value={apiKey}
                      onChange={(event) => setApiKey(event.target.value)}
                      disabled={working}
                      placeholder={provider.hasKey ? "Enter a new key to replace the saved one" : KEY_PLACEHOLDER[provider.id]}
                      className="settings-input"
                    />
                    <button
                      type="button"
                      className="settings-btn is-icon"
                      onClick={() => setShowKey((value) => !value)}
                      aria-label={showKey ? "Hide key" : "Show key"}
                    >
                      {showKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                    </button>
                  </div>
                  <p className="settings-hint">Stored encrypted on the server and never sent back to the browser.</p>
                  {fieldErrors.apiKey && <p className="settings-error">{fieldErrors.apiKey}</p>}
                </div>

                <div className="settings-field">
                  <label className="settings-label" htmlFor={`${provider.id}-model`}>
                    Model
                  </label>
                  <div style={{ display: "flex", gap: 8 }}>
                    {models.length > 0 ? (
                      <select
                        id={`${provider.id}-model`}
                        className="settings-input"
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        disabled={working}
                      >
                        <option value="">Select a model...</option>
                        {modelOptions.map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={`${provider.id}-model`}
                        type="text"
                        spellCheck={false}
                        value={model}
                        onChange={(event) => setModel(event.target.value)}
                        disabled={working}
                        placeholder={`e.g. ${provider.suggestedModel}`}
                        className="settings-input"
                      />
                    )}
                    <button
                      type="button"
                      className="settings-btn is-small"
                      onClick={loadModels}
                      disabled={working || loadingModels || (!provider.hasKey && !apiKey.trim())}
                    >
                      {loadingModels ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
                      Load models
                    </button>
                  </div>
                  <p className="settings-hint">
                    "Load models" asks {provider.label} which models this key can use. You can also type a model id.
                  </p>
                  {fieldErrors.model && <p className="settings-error">{fieldErrors.model}</p>}
                </div>

                <div className="settings-actions">
                  <button type="button" className="settings-btn is-primary" onClick={save} disabled={anyBusy || !dirty}>
                    {working === "save" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />}
                    Save settings
                  </button>
                  {provider.hasKey && provider.keySource !== "env" && (
                    <button
                      type="button"
                      className="settings-btn is-danger"
                      disabled={anyBusy || provider.isActive}
                      title={provider.isActive ? "Activate another provider before removing this key." : undefined}
                      onClick={() => {
                        if (window.confirm(`Remove the saved ${provider.label} API key?`)) {
                          onAction(provider, { action: "clearKey", provider: provider.id }, `${provider.label} key removed.`);
                        }
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                      Remove key
                    </button>
                  )}
                </div>
              </>
            )}

            <div className="settings-actions">
              <button
                type="button"
                className="settings-btn is-small"
                disabled={anyBusy || provider.isActive}
                title={provider.isActive ? "Activate another provider before disabling this one." : undefined}
                onClick={() =>
                  onAction(
                    provider,
                    { action: provider.disabled ? "enable" : "disable", provider: provider.id },
                    provider.disabled ? `${provider.label} enabled.` : `${provider.label} disabled.`
                  )
                }
              >
                {provider.disabled ? "Enable provider" : "Disable provider"}
              </button>
            </div>

            <p className="settings-hint">
              Capabilities: text generation{provider.capabilities?.jsonMode === "native" ? ", native JSON mode" : ", JSON by instruction"}
              {provider.capabilities?.streaming ? ", streaming" : ", no streaming"}.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function UsageSection() {
  const [days, setDays] = useState(30);
  const [usage, setUsage] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setUsage((await request(`${API}?usage=1&days=${days}`)).usage);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);

  const Table = ({ title, rows }) => (
    <div className="settings-field">
      <h3 className="settings-label">{title}</h3>
      {rows?.length ? (
        <table style={{ width: "100%", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left" }}>
              <th>Name</th>
              <th>Requests</th>
              <th>Failed</th>
              <th>Tokens</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.name}>
                <td>{row.name}</td>
                <td>{row.requests}</td>
                <td>{row.failed}</td>
                <td>{row.tokens || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="settings-hint">No requests recorded in this period.</p>
      )}
    </div>
  );

  return (
    <section className="settings-card">
      <div className="settings-card-head">
        <span className="settings-card-icon" data-tone="info" aria-hidden="true">
          <BarChart3 />
        </span>
        <div className="settings-card-titles">
          <h2>AI usage</h2>
          <p>Every AI request, whichever provider handled it.</p>
        </div>
        <div className="settings-card-aside">
          <select className="settings-input" value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label="Period">
            <option value={1}>Last 24 hours</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </div>
      </div>
      <div className="settings-card-body">
        {error && (
          <p className="settings-banner" data-tone="error">
            <AlertCircle aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
        {loading && !usage ? (
          <div className="settings-loading">
            <Loader2 className="animate-spin" aria-hidden="true" />
            Loading usage...
          </div>
        ) : (
          usage && (
            <>
              <div className="settings-stats">
                <div className="settings-stat">
                  <span>Requests</span>
                  <strong>{usage.totals.requests}</strong>
                </div>
                <div className="settings-stat">
                  <span>Successful</span>
                  <strong>{usage.totals.ok}</strong>
                </div>
                <div className="settings-stat">
                  <span>Failed</span>
                  <strong>{usage.totals.failed}</strong>
                </div>
                <div className="settings-stat">
                  <span>Tokens reported</span>
                  <strong>{usage.totals.totalTokens}</strong>
                </div>
              </div>
              <p className="settings-hint">
                Token counts are the ones each provider reported
                {usage.totals.callsWithoutTokenCounts ? ` (${usage.totals.callsWithoutTokenCounts} calls reported none)` : ""}. {usage.cost?.note}
              </p>
              <Table title="By provider" rows={usage.byProvider} />
              <Table title="By module" rows={usage.byModule} />
              <Table title="By model" rows={usage.byModel} />
              <Table title="By day" rows={usage.byDay} />
            </>
          )
        )}
      </div>
    </section>
  );
}

export default function AiProviderPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState({ provider: "", action: "" });
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await request(API));
      setNotice(null);
    } catch (error) {
      setNotice({ tone: "error", text: error.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // One action at a time across the whole panel: activation is a global switch and must not race a save or a test.
  const onAction = useCallback(async (provider, body, successText, onError) => {
    setBusy({ provider: provider.id, action: body.action });
    setNotice(null);
    try {
      const payload = await request(API, { method: "POST", body });
      if (payload.providers) setData({ active: payload.active, activeLabel: payload.activeLabel, providers: payload.providers });
      if (body.action === "test") {
        setNotice(
          payload.result?.ok
            ? { tone: "success", text: `${provider.label} responded in ${payload.result.latencyMs} ms using ${payload.result.model}.` }
            : { tone: "error", text: `${provider.label}: ${payload.result?.message || "the test failed."}` }
        );
      } else if (successText) {
        setNotice({ tone: "success", text: successText });
      }
      return true;
    } catch (error) {
      onError?.(error);
      setNotice({ tone: "error", text: `${provider.label}: ${error.message}` });
      // A failed activation still recorded a test result; show it.
      load();
      return false;
    } finally {
      setBusy({ provider: "", action: "" });
    }
  }, [load]);

  const anyBusy = Boolean(busy.action);

  return (
    <div className="settings-measure settings-panel">
      {notice && (
        <p className="settings-banner" data-tone={notice.tone}>
          {notice.tone === "error" ? <AlertCircle aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
          <span>{notice.text}</span>
        </p>
      )}

      {loading && !data ? (
        <div className="settings-loading">
          <Loader2 className="animate-spin" aria-hidden="true" />
          Loading AI providers...
        </div>
      ) : (
        data && (
          <>
            <section className="settings-card">
              <div className="settings-card-head">
                <span className="settings-card-icon" data-tone="success" aria-hidden="true">
                  <Sparkles />
                </span>
                <div className="settings-card-titles">
                  <h2>Active AI Provider: {data.activeLabel}</h2>
                  <p>Every AI feature uses this one provider. There is no automatic fallback if it fails.</p>
                </div>
                <div className="settings-card-aside">
                  <span className="settings-pill" data-tone="success">
                    One at a time
                  </span>
                </div>
              </div>
              <div className="settings-card-body">
                <p className="settings-hint">
                  To switch, configure another provider and press Activate. It is tested with a real request first, and only
                  switches if that succeeds. Requests already running finish on the provider they started with.
                </p>
              </div>
            </section>

            {data.providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                busy={busy.provider === provider.id ? busy.action : ""}
                anyBusy={anyBusy}
                onAction={onAction}
                onNotice={setNotice}
              />
            ))}

            <UsageSection />
          </>
        )
      )}
    </div>
  );
}
