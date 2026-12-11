import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  Brain,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Power,
  RefreshCw,
  Save,
  Trash2,
  Zap,
} from "lucide-react";
import { getSessionToken } from "../../../lib/authSession.js";
import { AI_LOGOS } from "../../../lib/aiProviderLogos.js";

/**
 * AI Integrations: six providers (OpenAI, Gemini, Meta Llama, Grok, DeepSeek, Claude), each configured and tested
 * on its own, with exactly one active at a time.
 *
 * Layout: a header naming the active provider, a banner naming every provider that still needs an API key, a
 * quick-jump overview tile per provider (what it is waiting for, in plain words), then one full section per provider
 * with its current settings, an update form, and test/activate controls.
 *
 * Everything goes through `/api/settings/ai-providers`. The server is the source of truth for which provider is
 * active and for every status shown here; this component keeps no copy of it beyond the last response. API keys
 * are typed into a form field, sent once, and never come back: the server returns only a masked preview.
 *
 * Prod-styled variant: Tailwind utilities, because prod's Settings page predates the shared `.settings-*` rules.
 */

const API = "/api/settings/ai-providers";

// Prod-styled (Tailwind utility) variant of the AI Integrations panel: prod's Settings page predates the .settings-* rules.
const ICON = "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl [&_svg]:h-5 [&_svg]:w-5";
const BANNER = "flex items-center gap-2 rounded-xl border px-4 py-3 text-sm [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0";
const BANNER_TONE = {
  error: "border-red-400/20 bg-red-500/10 text-red-200",
  success: "border-emerald-400/20 bg-emerald-500/10 text-emerald-200",
  warning: "border-amber-400/25 bg-amber-500/10 text-amber-200",
};
const PILL = "inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold";
const PILL_TONE = {
  success: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
  error: "border-red-400/25 bg-red-500/10 text-red-200",
  warning: "border-amber-400/25 bg-amber-500/10 text-amber-200",
  none: "border-white/10 bg-white/[0.04] text-white/55",
};

const tileClass = (selected, active) =>
  `flex w-full flex-col gap-2 rounded-2xl border px-4 py-3.5 text-left transition ${active ? "border-emerald-400/30 bg-emerald-500/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.05]"} ${selected ? "ring-2 ring-brand-500" : ""}`;
const HINT_TONE = { error: "text-red-300", warning: "text-amber-300", success: "text-emerald-300" };
const hintClass = (tone) => `text-xs font-semibold leading-snug ${HINT_TONE[tone] || "text-white/45"}`;
const STEP_STATE = {
  done: "border-emerald-400/25 bg-emerald-500/10 text-emerald-200",
  next: "border-brand-500 text-white",
  todo: "border-white/10 bg-white/[0.03] text-white/45",
};
const cardClass = (active) =>
  `overflow-hidden rounded-2xl border bg-white/[0.03] ${active ? "border-emerald-400/40" : "border-white/10"}`;
const stepClass = (state) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold [&_svg]:h-3.5 [&_svg]:w-3.5 ${STEP_STATE[state]}`;

const BLURBS = {
  openai: "GPT models through the official OpenAI API.",
  gemini: "Gemini models through the Google AI (Gemini) API.",
  llama: "Llama models, direct from Meta or from a hosted provider you choose.",
  grok: "Grok models through the xAI API.",
  deepseek: "Uses your own DeepSeek key, then the server-wide key if you have none.",
  claude: "Claude models through the Anthropic API.",
};

// The provider's own logo, in one neutral colour on a plain tile, so the six providers read as a consistent set.
function Avatar({ id, large = false }) {
  const logo = AI_LOGOS[id];
  return (
    <span className={large ? "inline-flex shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] text-white/90 shadow-sm h-14 w-14 rounded-2xl [&_svg]:h-8 [&_svg]:w-8 [&_svg]:fill-current" : "inline-flex shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.06] text-white/90 shadow-sm h-[38px] w-[38px] [&_svg]:h-[22px] [&_svg]:w-[22px] [&_svg]:fill-current"} role="img" aria-label={logo?.title || "AI provider"}>
      {logo ? (
        <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true" focusable="false">
          {logo.paths.map((path) => (
            <path key={path.slice(0, 24)} d={path} />
          ))}
        </svg>
      ) : (
        "AI"
      )}
    </span>
  );
}

// Where an administrator creates the API key for each provider.
const KEY_LINKS = {
  openai: { url: "https://platform.openai.com/api-keys", label: "Get an OpenAI API key" },
  gemini: { url: "https://aistudio.google.com/apikey", label: "Get a Gemini API key" },
  grok: { url: "https://console.x.ai", label: "Get a Grok (xAI) API key" },
  claude: { url: "https://console.anthropic.com/settings/keys", label: "Get a Claude API key" },
  deepseek: { url: "https://platform.deepseek.com/api_keys", label: "Get a DeepSeek API key" },
};
const LLAMA_KEY_LINKS = {
  meta: { url: "https://llama.developer.meta.com", label: "Get a Meta Llama API key" },
  groq: { url: "https://console.groq.com/keys", label: "Get a Groq API key" },
  together: { url: "https://api.together.ai/settings/api-keys", label: "Get a Together AI API key" },
};

const KEY_PLACEHOLDER = {
  openai: "sk-...",
  gemini: "AIza...",
  llama: "Llama API key",
  grok: "xai-...",
  claude: "sk-ant-...",
};

// Claude and DeepSeek have a built-in default model, so "pick a model" is not a setup step for them.
const HAS_DEFAULT_MODEL = new Set(["claude", "deepseek"]);

function formatWhen(value) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Never" : date.toLocaleString();
}

/** What a provider is waiting for, in plain words, plus the badge tone. */
function setupInfo(provider) {
  const needsModel = !HAS_DEFAULT_MODEL.has(provider.id) && !provider.model;
  const failedHint =
    provider.lastErrorKind === "quota"
      ? "The last test failed: the account has no credit left."
      : provider.lastErrorKind === "auth"
        ? "The last test failed: the API key was rejected."
        : "The last test failed. Check the key and model.";

  if (provider.disabled) return { tone: "warning", badge: "Disabled", hint: "Turned off. Open it to enable it." };
  if (provider.isActive) {
    return provider.lastError
      ? { tone: "error", badge: "Active", hint: `In use, but ${failedHint.charAt(0).toLowerCase()}${failedHint.slice(1)}` }
      : { tone: "success", badge: "Active", hint: "Used for every AI feature right now." };
  }
  if (!provider.hasKey) {
    return {
      tone: "error",
      badge: "Setup needed",
      hint: "Needs an API key.",
    };
  }
  if (needsModel) return { tone: "error", badge: "Setup needed", hint: "Has a key. Needs a model." };
  if (provider.status === "Connection Failed") return { tone: "error", badge: "Test failed", hint: failedHint };
  if (provider.status === "Connected") return { tone: "success", badge: "Ready", hint: "Tested OK. Ready to activate." };
  return { tone: "warning", badge: "Not tested", hint: "Configured. Run a connection test." };
}

/** The four setup steps and which one is next. */
function setupSteps(provider) {
  const steps = [
    { id: "key", label: "API key", done: provider.hasKey },
    { id: "model", label: "Model", done: HAS_DEFAULT_MODEL.has(provider.id) || Boolean(provider.model) },
    { id: "test", label: "Test", done: provider.status === "Connected" || provider.status === "Active" },
    { id: "activate", label: "Activate", done: provider.isActive },
  ];
  const nextIndex = steps.findIndex((step) => !step.done);
  return steps.map((step, index) => ({ ...step, state: step.done ? "done" : index === nextIndex ? "next" : "todo" }));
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

/**
 * DeepSeek is the one provider whose key is per user, so it lives in its own record (`/api/deepseek-settings`,
 * table deepseek_api_settings) rather than in admin_settings. This is the former "DeepSeek AI" tab, folded into the
 * DeepSeek card: same endpoint, same record, so the key already saved keeps working.
 */
function DeepSeekKeyForm({ disabled, onChanged, onNotice }) {
  const [settings, setSettings] = useState({ hasSavedKey: false, apiKeyPreview: "", envConfigured: false });
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    request("/api/deepseek-settings")
      .then((payload) => !cancelled && setSettings(payload))
      .catch((error) => !cancelled && onNotice({ tone: "error", text: `DeepSeek: ${error.message}` }))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [onNotice]);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    try {
      setSettings(await request("/api/deepseek-settings", { method: "POST", body: { apiKey, clearApiKey: clearKey } }));
      setApiKey("");
      setClearKey(false);
      onNotice({ tone: "success", text: clearKey ? "DeepSeek API key removed." : "DeepSeek API key saved. Next: run a connection test." });
      onChanged?.();
    } catch (error) {
      onNotice({ tone: "error", text: `DeepSeek: ${error.message}` });
    } finally {
      setSaving(false);
    }
  }

  const locked = disabled || loading || saving;
  return (
    <form onSubmit={save} className="space-y-2">
      <label className="text-sm font-semibold text-white/75" htmlFor="deepseek-api-key">
        DeepSeek API key
      </label>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          id="deepseek-api-key"
          type={showKey ? "text" : "password"}
          autoComplete="new-password"
          spellCheck={false}
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          disabled={locked || clearKey}
          placeholder={
            settings.hasSavedKey ? `Saved (${settings.apiKeyPreview}). Enter a new key to replace it` : "sk-..."
          }
          className="settings-input w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm outline-none transition"
        />
        <button
          type="button"
          className="inline-flex shrink-0 items-center justify-center rounded-xl border border-white/10 px-3 text-white/70 transition hover:bg-white/[0.05] [&_svg]:h-4 [&_svg]:w-4"
          onClick={() => setShowKey((value) => !value)}
          aria-label={showKey ? "Hide key" : "Show key"}
        >
          {showKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </button>
      </div>
      <p className="text-xs text-white/45">
        Your own DeepSeek key, used whenever DeepSeek is the active provider
        {settings.envConfigured ? " (a server-wide DeepSeek key is also configured and is used when you have none)" : ""}.{" "}
        <a className="inline-flex items-center gap-1 font-semibold text-sky-300 underline underline-offset-2 [&_svg]:h-3 [&_svg]:w-3" href={KEY_LINKS.deepseek.url} target="_blank" rel="noopener noreferrer">
          {KEY_LINKS.deepseek.label} <ExternalLink aria-hidden="true" />
        </a>
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4" disabled={locked || (!apiKey.trim() && !clearKey)}>
          {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />}
          {saving ? "Saving..." : "Save API key"}
        </button>
        {settings.hasSavedKey && (
          <label className="flex items-center gap-2 text-xs text-white/55">
            <input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} disabled={locked} />
            Clear saved key
          </label>
        )}
      </div>
    </form>
  );
}

function ProviderTile({ provider, onJump }) {
  const info = setupInfo(provider);
  return (
    <div
      role="button"
      tabIndex={0}
      className={tileClass(false, provider.isActive)}
      onClick={() => onJump(provider.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onJump(provider.id);
        }
      }}
    >
      <span className="flex items-center gap-2.5">
        <Avatar id={provider.id} />
        <span className="min-w-0 flex-1 text-base font-bold leading-tight tracking-tight text-white">{provider.label}</span>
        <span className={`${PILL} ${PILL_TONE[info.tone] || PILL_TONE.none}`}>
          {info.badge}
        </span>
      </span>
      <span className={hintClass(info.tone)}>{info.hint}</span>
      <span className="mt-auto text-xs font-bold text-brand-400">{provider.hasKey ? "Go to settings" : "Add API key"}</span>
    </div>
  );
}

function ProviderCard({ provider, busy, anyBusy, onAction, onNotice, onReload }) {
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

  const info = setupInfo(provider);
  const steps = setupSteps(provider);
  const isDeepSeek = provider.id === "deepseek";
  const keyLink = provider.id === "llama" ? LLAMA_KEY_LINKS[host] : KEY_LINKS[provider.id];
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
    const ok = await onAction(provider, body, `${provider.label} settings saved. Next: run a connection test.`, (error) =>
      setFieldErrors(error.errors || {})
    );
    if (ok) setApiKey("");
  }

  const modelOptions = useMemo(() => {
    const ids = new Set(models.map((item) => item.id));
    if (model && !ids.has(model)) ids.add(model);
    return [...ids];
  }, [models, model]);

  return (
    <section className={cardClass(provider.isActive)} id={`ai-card-${provider.id}`}>
      <div className="flex flex-wrap items-center gap-4 border-b border-white/10 bg-white/[0.03] px-6 py-5">
        <Avatar id={provider.id} large />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[22px] font-bold leading-tight tracking-tight text-white">{provider.label}</h2>
          <p className="mt-1 text-[13.5px] leading-snug text-white/50">{BLURBS[provider.id]}</p>
        </div>
        <span className={`${PILL} ${PILL_TONE[info.tone] || PILL_TONE.none}`}>
          {info.badge}
        </span>
      </div>

      <div className="space-y-4 p-5">
        <ol className="flex flex-wrap gap-2" aria-label={`${provider.label} setup steps`}>
          {steps.map((step, index) => (
            <li key={step.id} className={stepClass(step.state)}>
              {step.state === "done" ? <CheckCircle2 aria-hidden="true" /> : <span aria-hidden="true">{index + 1}</span>}
              {step.label}
            </li>
          ))}
        </ol>

        <p className={hintClass(info.tone)}>{info.hint}</p>

        {provider.lastError && (
          <p className={`${BANNER} ${BANNER_TONE.error}`}>
            <AlertCircle aria-hidden="true" />
            <span>{provider.lastError}</span>
          </p>
        )}

        <h3 className="mt-1.5 border-t border-white/10 pt-3.5 text-[11px] font-bold uppercase tracking-wider text-white/40">Current settings</h3>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Model</span>
            <span className="break-words text-[13px] font-semibold text-white/85">{provider.model || (isDeepSeek ? "deepseek-chat" : "Not selected")}</span>
          </div>
          <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">API key</span>
            <span className="break-words text-[13px] font-semibold text-white/85">
              {provider.hasKey
                ? `${provider.keyPreview || "Set"}${provider.keySource === "env" ? " (server environment)" : ""}`
                : "Not set"}
            </span>
          </div>
          {provider.connectionType && (
            <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
              <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Connection</span>
              <span className="break-words text-[13px] font-semibold text-white/85">{provider.connectionType}</span>
            </div>
          )}
          <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Last tested</span>
            <span className="break-words text-[13px] font-semibold text-white/85">{formatWhen(provider.lastTestedAt)}</span>
          </div>
          <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
            <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Last success</span>
            <span className="break-words text-[13px] font-semibold text-white/85">{formatWhen(provider.lastSuccessAt)}</span>
          </div>
        </div>

        <h3 className="mt-1.5 border-t border-white/10 pt-3.5 text-[11px] font-bold uppercase tracking-wider text-white/40">{isDeepSeek ? "API key" : "Update settings"}</h3>
        {isDeepSeek ? (
          <DeepSeekKeyForm disabled={anyBusy} onChanged={onReload} onNotice={onNotice} />
        ) : (
          <>
            {provider.id === "llama" && (
              <div className="space-y-2">
                <label className="text-sm font-semibold text-white/75" htmlFor="llama-host">
                  Where is Llama hosted?
                </label>
                <select
                  id="llama-host"
                  className="settings-input w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm outline-none transition"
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
                <p className="text-xs text-white/45">
                  {provider.hostOptions.find((option) => option.id === host)?.direct
                    ? "Meta's own Llama API (a preview product; access may require Meta approval)."
                    : "A third-party company hosts the Llama weights. This is not a direct Meta API connection."}
                </p>
                {fieldErrors.host && <p className="text-xs text-red-300">{fieldErrors.host}</p>}
              </div>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm font-semibold text-white/75" htmlFor={`${provider.id}-key`}>
                  API key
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
                    placeholder={provider.hasKey ? `Saved (${provider.keyPreview}). Enter a new key to replace it` : KEY_PLACEHOLDER[provider.id]}
                    className="settings-input w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm outline-none transition"
                  />
                  <button
                    type="button"
                    className="inline-flex shrink-0 items-center justify-center rounded-xl border border-white/10 px-3 text-white/70 transition hover:bg-white/[0.05] [&_svg]:h-4 [&_svg]:w-4"
                    onClick={() => setShowKey((value) => !value)}
                    aria-label={showKey ? "Hide key" : "Show key"}
                  >
                    {showKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </button>
                </div>
                <p className="text-xs text-white/45">
                  Stored encrypted on the server and never sent back to the browser.{" "}
                  {keyLink && (
                    <a className="inline-flex items-center gap-1 font-semibold text-sky-300 underline underline-offset-2 [&_svg]:h-3 [&_svg]:w-3" href={keyLink.url} target="_blank" rel="noopener noreferrer">
                      {keyLink.label} <ExternalLink aria-hidden="true" />
                    </a>
                  )}
                </p>
                {fieldErrors.apiKey && <p className="text-xs text-red-300">{fieldErrors.apiKey}</p>}
              </div>

              <div className="space-y-2">
                <label className="text-sm font-semibold text-white/75" htmlFor={`${provider.id}-model`}>
                  Model
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  {models.length > 0 ? (
                    <select
                      id={`${provider.id}-model`}
                      className="settings-input w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm outline-none transition"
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
                      className="settings-input w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm outline-none transition"
                    />
                  )}
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-xs font-semibold text-white/75 transition hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-3.5 [&_svg]:w-3.5"
                    style={{ whiteSpace: "nowrap" }}
                    onClick={loadModels}
                    disabled={working || loadingModels || (!provider.hasKey && !apiKey.trim())}
                  >
                    {loadingModels ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
                    Load models
                  </button>
                </div>
                <p className="text-xs text-white/45">
                  "Load models" asks {provider.label} which models this key can use. You can also type a model id.
                </p>
                {fieldErrors.model && <p className="text-xs text-red-300">{fieldErrors.model}</p>}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4" onClick={save} disabled={anyBusy || !dirty}>
                {working === "save" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />}
                Save settings
              </button>
              {provider.hasKey && provider.keySource !== "env" && (
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-xl border border-red-400/30 px-4 py-2.5 text-sm font-semibold text-red-200 transition hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4"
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

        <h3 className="mt-1.5 border-t border-white/10 pt-3.5 text-[11px] font-bold uppercase tracking-wider text-white/40">Test and activate</h3>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-sm font-semibold text-white/75 transition hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4"
            disabled={anyBusy || !provider.hasKey}
            onClick={() => onAction(provider, { action: "test", provider: provider.id }, null)}
          >
            {working === "test" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Zap aria-hidden="true" />}
            Test connection
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4"
            disabled={anyBusy || provider.isActive || provider.disabled || !provider.hasKey}
            onClick={() => onAction(provider, { action: "activate", provider: provider.id }, `${provider.label} is now the active provider.`)}
          >
            {working === "activate" ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Power aria-hidden="true" />}
            {provider.isActive ? "Active" : "Activate this provider"}
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-xs font-semibold text-white/75 transition hover:bg-white/[0.05] disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-3.5 [&_svg]:w-3.5"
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
        <p className="text-xs text-white/45">
          Activating runs a real test request first and only switches if it succeeds. If it fails, the current provider
          stays active. Capabilities: text generation{provider.capabilities?.jsonMode === "native" ? ", native JSON mode" : ", JSON by instruction"}
          {provider.capabilities?.streaming ? ", streaming" : ", no streaming"}.
        </p>
      </div>
    </section>
  );
}

/**
 * NLP Engine: the Python service that does the Content Writer's entity / n-gram / keyword / skip-gram extraction
 * (spaCy + NLTK + a Hugging Face token-classification model). It is independent of the AI provider above.
 * "Test NLP engine" runs a REAL sample extraction and reports what is actually installed and loaded; it never shows
 * a healthy status unless that extraction really returned entities, n-grams and noun phrases.
 */
function NlpEngineSection() {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function runTest() {
    setBusy(true);
    setError("");
    try {
      setReport(await request("/api/content/writer-nlp", { method: "POST", body: { action: "diagnostics" } }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const info = report
    ? { tone: report.status === "ok" ? "success" : report.status === "degraded" ? "warning" : "error", label: report.status === "ok" ? "Operational" : report.status === "degraded" ? "Degraded" : "Not working" }
    : { tone: "warning", label: "Not tested" };
  const yesNo = (value) => (value ? "Yes" : "No");

  return (
    <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03]" id="nlp-engine">
      <div className="flex items-start gap-3 border-b border-white/10 px-5 py-4">
        <span className={`${ICON} bg-sky-500/15 text-sky-300`} aria-hidden="true">
          <Brain />
        </span>
        <div className="min-w-0 flex-1 [&_h2]:font-display [&_h2]:text-base [&_h2]:font-bold [&_h2]:text-white [&_p]:text-xs [&_p]:text-white/40">
          <h2>NLP engine</h2>
          <p>spaCy, NLTK and a Hugging Face model power entity, n-gram, keyword and skip-gram extraction in the Content Writer.</p>
        </div>
        <div className="shrink-0">
          <span className={`${PILL} ${PILL_TONE[info.tone] || PILL_TONE.none}`}>
            {info.label}
          </span>
        </div>
      </div>
      <div className="space-y-4 p-5">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-brand-400 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-4 [&_svg]:w-4" onClick={runTest} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Zap aria-hidden="true" />}
            {busy ? "Running a sample extraction..." : "Test NLP engine"}
          </button>
        </div>
        {error && (
          <p className={`${BANNER} ${BANNER_TONE.error}`}>
            <AlertCircle aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
        {report && (
          <>
            {report.problems?.length > 0 && (
              <p className={`${BANNER} ${BANNER_TONE.warning}`}>
                <AlertCircle aria-hidden="true" />
                <span>{report.problems.join(" ")}</span>
              </p>
            )}
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">spaCy</span>
                <span className="break-words text-[13px] font-semibold text-white/85">{report.spacy.installed ? `${report.spacy.version || "installed"}${report.spacy.model ? ` (${report.spacy.model})` : ""}` : "Not loaded"}</span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">NLTK</span>
                <span className="break-words text-[13px] font-semibold text-white/85">{report.nltk.installed ? report.nltk.version || "installed" : "Not available"}</span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Hugging Face model</span>
                <span className="break-words text-[13px] font-semibold text-white/85">{report.transformers.loaded ? report.transformers.model : `Not loaded${report.transformers.model ? ` (${report.transformers.model})` : ""}`}</span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Service reachable</span>
                <span className="break-words text-[13px] font-semibold text-white/85">{yesNo(report.service.reachable)}{report.service.ms != null ? ` (${report.service.ms} ms)` : ""}</span>
              </div>
              {report.sample && (
                <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                  <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Sample extraction</span>
                  <span className="break-words text-[13px] font-semibold text-white/85">{`${report.sample.entities} entities, ${report.sample.ngrams} n-grams, ${report.sample.skipGrams} skip-grams in ${report.sample.ms} ms`}</span>
                </div>
              )}
              <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Last successful research</span>
                <span className="break-words text-[13px] font-semibold text-white/85">{report.lastSuccessAt ? formatWhen(`${String(report.lastSuccessAt).replace(" ", "T")}Z`) : "Never"}</span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                <span className="text-[10.5px] font-bold uppercase tracking-wide text-white/40">Last error</span>
                <span className="break-words text-[13px] font-semibold text-white/85">{report.lastError ? report.lastError.message : "None"}</span>
              </div>
            </div>
            {report.sample?.examples?.entities?.length > 0 && (
              <p className="text-xs text-white/45">Sample entities found: {report.sample.examples.entities.join(", ")}</p>
            )}
            <p className="text-xs text-white/45">{report.nltk.datasets}</p>
          </>
        )}
        {!report && !error && (
          <p className="text-xs text-white/45">
            Press the button to run a real sample extraction through the engine. The status is only "Operational" when that
            extraction really returns entities, n-grams and noun phrases from loaded models.
          </p>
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
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-white/75">{title}</h3>
      {rows?.length ? (
        <table className="text-white/70" style={{ width: "100%", fontSize: 13 }}>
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
        <p className="text-xs text-white/45">No requests recorded in this period.</p>
      )}
    </div>
  );

  return (
    <section className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03]">
      <div className="flex items-start gap-3 border-b border-white/10 px-5 py-4">
        <span className={`${ICON} bg-sky-500/15 text-sky-300`} aria-hidden="true">
          <BarChart3 />
        </span>
        <div className="min-w-0 flex-1 [&_h2]:font-display [&_h2]:text-base [&_h2]:font-bold [&_h2]:text-white [&_p]:text-xs [&_p]:text-white/40">
          <h2>AI usage</h2>
          <p>Every AI request, whichever provider handled it.</p>
        </div>
        <div className="shrink-0">
          <select className="settings-input w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 text-sm outline-none transition" value={days} onChange={(event) => setDays(Number(event.target.value))} aria-label="Period">
            <option value={1}>Last 24 hours</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </div>
      </div>
      <div className="space-y-4 p-5">
        {error && (
          <p className={`${BANNER} ${BANNER_TONE.error}`}>
            <AlertCircle aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}
        {loading && !usage ? (
          <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-8 text-sm text-white/50 [&_svg]:h-4 [&_svg]:w-4">
            <Loader2 className="animate-spin" aria-hidden="true" />
            Loading usage...
          </div>
        ) : (
          usage && (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <div className="flex flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-xs text-white/50 [&_strong]:text-xl [&_strong]:text-white">
                  <span>Requests</span>
                  <strong>{usage.totals.requests}</strong>
                </div>
                <div className="flex flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-xs text-white/50 [&_strong]:text-xl [&_strong]:text-white">
                  <span>Successful</span>
                  <strong>{usage.totals.ok}</strong>
                </div>
                <div className="flex flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-xs text-white/50 [&_strong]:text-xl [&_strong]:text-white">
                  <span>Failed</span>
                  <strong>{usage.totals.failed}</strong>
                </div>
                <div className="flex flex-col gap-1 rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-xs text-white/50 [&_strong]:text-xl [&_strong]:text-white">
                  <span>Tokens reported</span>
                  <strong>{usage.totals.totalTokens}</strong>
                </div>
              </div>
              <p className="text-xs text-white/45">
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
            ? { tone: "success", text: `${provider.label} responded in ${payload.result.latencyMs} ms using ${payload.result.model}. You can activate it now.` }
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
  const needSetup = data ? data.providers.filter((provider) => !provider.hasKey) : [];
  const readyCount = data ? data.providers.length - needSetup.length : 0;
  const activeProvider = data?.providers.find((provider) => provider.isActive);
  // The active provider always comes first, in the overview and as the first section; the rest keep their fixed order.
  const ordered = data ? [...data.providers].sort((x, y) => Number(y.isActive) - Number(x.isActive)) : [];

  // The overview tiles are a quick-jump bar: every provider has its own full section further down.
  function jumpTo(id) {
    document.getElementById(`ai-card-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="max-w-4xl space-y-6 pb-10">
      {notice && (
        <p className={`${BANNER} ${BANNER_TONE[notice.tone] || BANNER_TONE.error}`}>
          {notice.tone === "error" ? <AlertCircle aria-hidden="true" /> : <CheckCircle2 aria-hidden="true" />}
          <span>{notice.text}</span>
        </p>
      )}

      {loading && !data ? (
        <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-8 text-sm text-white/50 [&_svg]:h-4 [&_svg]:w-4">
          <Loader2 className="animate-spin" aria-hidden="true" />
          Loading AI providers...
        </div>
      ) : (
        data && (
          <>
            <section className="flex flex-col gap-3.5 rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-500/10 to-white/[0.02] p-6" aria-label="Active AI provider">
              <div className="flex flex-wrap items-center gap-4">
                <Avatar id={activeProvider?.id} large />
                <div className="min-w-0 flex-1">
                  <p className="mb-0.5 text-[11.5px] font-extrabold uppercase tracking-widest text-emerald-300">Active AI provider</p>
                  <h2 className="font-display text-[32px] font-extrabold leading-none tracking-tight text-white">{data.activeLabel}</h2>
                  <p className="mt-1.5 text-[13.5px] text-white/55">
                    {activeProvider?.model ? `Model: ${activeProvider.model}` : "Default model"}
                    {activeProvider?.hasKey ? ` · API key ${activeProvider.keyPreview || "set"}` : " · No API key"}
                    {activeProvider?.lastSuccessAt ? ` · Last success ${formatWhen(activeProvider.lastSuccessAt)}` : ""}
                  </p>
                </div>
                <span className={`${PILL} ${PILL_TONE.success}`}>
                  {readyCount} of {data.providers.length} providers have a key
                </span>
              </div>
              {activeProvider?.lastError && (
                <p className={`${BANNER} ${BANNER_TONE.error}`}>
                  <AlertCircle aria-hidden="true" />
                  <span>
                    {data.activeLabel} is active, but its last test failed: {activeProvider.lastError}
                  </span>
                </p>
              )}
              {needSetup.length > 0 && (
                <p className={`${BANNER} ${BANNER_TONE.warning}`}>
                  <AlertCircle aria-hidden="true" />
                  <span>
                    <strong>API key needed for: </strong>
                    {needSetup.map((provider) => provider.label).join(", ")}. Each provider has its own section below.
                  </span>
                </p>
              )}
              <p className="text-xs text-white/45">
                Every AI feature uses this one provider, with no automatic fallback. To switch: add a provider's API key,
                pick a model, run a test, then press Activate. Requests already running finish on the provider they started with.
              </p>
            </section>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" role="group" aria-label="AI providers overview">
              {ordered.map((provider) => (
                <ProviderTile key={provider.id} provider={provider} onJump={jumpTo} />
              ))}
            </div>

            {ordered.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                busy={busy.provider === provider.id ? busy.action : ""}
                anyBusy={anyBusy}
                onAction={onAction}
                onNotice={setNotice}
                onReload={load}
              />
            ))}

            <NlpEngineSection />

            <UsageSection />
          </>
        )
      )}
    </div>
  );
}
