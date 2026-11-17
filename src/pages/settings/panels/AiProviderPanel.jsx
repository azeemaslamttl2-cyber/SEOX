import { AlertCircle, CheckCircle2, Loader2, Save, Sparkles } from "lucide-react";
import { HINTS } from "../settingsCatalog.js";

/**
 * AI Provider panel: the one switch that decides which provider (DeepSeek or Claude) every AI feature uses,
 * plus the Claude credentials.
 *
 * It edits three `admin_settings` keys through the shared `useAppSettings` state and the existing
 * `/api/settings/general` endpoint, so there is no second store. Exactly one provider is active at a time:
 * the choice is a single value, and the server refuses to activate Claude until a Claude key exists.
 *
 * Presentation comes from the shared `.settings-*` rules in index.css.
 */

const PROVIDERS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    blurb: "Uses each user's DeepSeek key (DeepSeek AI tab), then the server key.",
  },
  {
    id: "claude",
    label: "Claude (Anthropic)",
    blurb: "Uses the single Claude API key stored below.",
  },
];

export default function AiProviderPanel({ state, keys }) {
  const { byKey, drafts, cleared, loading, saving, error, fieldErrors, success, setDraft, setCleared, reload, save } =
    state;

  const active = drafts.ai_provider === "claude" ? "claude" : "deepseek";
  const savedActive = byKey.get("ai_provider")?.value === "claude" ? "claude" : "deepseek";
  const claudeKey = byKey.get("claude_api_key");
  const claudeKeyCleared = Boolean(cleared.claude_api_key);

  function onSubmit(event) {
    event.preventDefault();
    save(keys);
  }

  return (
    <div className="settings-measure settings-panel">
      {error && (
        <p className="settings-banner" data-tone="error">
          <AlertCircle aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {success && (
        <p className="settings-banner" data-tone="success">
          <CheckCircle2 aria-hidden="true" />
          <span>{success}</span>
        </p>
      )}

      {loading ? (
        <div className="settings-loading">
          <Loader2 className="animate-spin" aria-hidden="true" />
          Loading settings...
        </div>
      ) : (
        <form onSubmit={onSubmit} className="settings-panel">
          <section className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon" data-tone="info" aria-hidden="true">
                <Sparkles />
              </span>
              <div className="settings-card-titles">
                <h2>Active AI provider</h2>
                <p>Currently active: {savedActive === "claude" ? "Claude" : "DeepSeek"}</p>
              </div>
              <div className="settings-card-aside">
                <span className="settings-pill" data-tone="success">
                  One at a time
                </span>
              </div>
            </div>

            <div className="settings-card-body">
              <div className="settings-field" role="radiogroup" aria-label="Active AI provider">
                {PROVIDERS.map((provider) => (
                  <label key={provider.id} className="settings-check" htmlFor={`ai-provider-${provider.id}`}>
                    <input
                      id={`ai-provider-${provider.id}`}
                      type="radio"
                      name="ai_provider"
                      value={provider.id}
                      checked={active === provider.id}
                      onChange={() => setDraft("ai_provider", provider.id)}
                      disabled={saving}
                    />
                    <span className="settings-check-text">
                      {provider.label}
                      <span className="settings-hint"> - {provider.blurb}</span>
                    </span>
                  </label>
                ))}
                <p className="settings-hint">{HINTS.ai_provider}</p>
                {fieldErrors.ai_provider && <p className="settings-error">{fieldErrors.ai_provider}</p>}
              </div>
            </div>
          </section>

          <section className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon" data-tone="navy" aria-hidden="true">
                <Sparkles />
              </span>
              <div className="settings-card-titles">
                <h2>Claude credentials</h2>
                <p>{claudeKey?.configured ? `Configured${claudeKey.preview ? ` (${claudeKey.preview})` : ""}` : "Not configured"}</p>
              </div>
              <div className="settings-card-aside">
                <span className="settings-pill" data-tone={claudeKey?.configured ? "success" : undefined}>
                  {claudeKey?.configured ? "Connected" : "Not set"}
                </span>
              </div>
            </div>

            <div className="settings-card-body">
              <div className="settings-field">
                <label className="settings-label" htmlFor="claude_api_key">
                  {claudeKey?.label || "Claude API Key"}
                </label>
                <input
                  id="claude_api_key"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  value={drafts.claude_api_key ?? ""}
                  onChange={(event) => setDraft("claude_api_key", event.target.value)}
                  disabled={saving || claudeKeyCleared}
                  placeholder={claudeKey?.configured ? "Enter a new value to replace the saved key" : "sk-ant-..."}
                  className="settings-input"
                />
                <div className="settings-field-foot">
                  <p className="settings-hint">{HINTS.claude_api_key}</p>
                  {claudeKey?.configured && (
                    <label className="settings-check-inline">
                      <input
                        type="checkbox"
                        checked={claudeKeyCleared}
                        onChange={(event) => setCleared("claude_api_key", event.target.checked)}
                        disabled={saving}
                      />
                      Clear saved value
                    </label>
                  )}
                </div>
                {fieldErrors.claude_api_key && <p className="settings-error">{fieldErrors.claude_api_key}</p>}
              </div>

              <div className="settings-field">
                <label className="settings-label" htmlFor="claude_model">
                  {byKey.get("claude_model")?.label || "Claude model"}
                </label>
                <input
                  id="claude_model"
                  type="text"
                  spellCheck={false}
                  value={drafts.claude_model ?? ""}
                  onChange={(event) => setDraft("claude_model", event.target.value)}
                  disabled={saving}
                  placeholder="claude-sonnet-5-5"
                  className="settings-input"
                />
                <p className="settings-hint">{HINTS.claude_model}</p>
                {fieldErrors.claude_model && <p className="settings-error">{fieldErrors.claude_model}</p>}
              </div>
            </div>
          </section>

          <div className="settings-actions">
            <button type="submit" disabled={saving} className="settings-btn is-primary">
              {saving ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Save aria-hidden="true" />}
              {saving ? "Saving..." : "Save AI provider"}
            </button>
            <button type="button" onClick={reload} disabled={saving} className="settings-btn">
              Reset
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
