import { useState } from "react";
import { AlertCircle, KeyRound, Loader2 } from "lucide-react";
import { COMPANY_SIZES, ROLES } from "../lib/profileOptions.js";
import { passkeyErrorMessage, registerPasskey } from "../lib/auth.js";
import { saveProfile } from "../lib/mysqlAuth.js";
import { clearSession, getPersistedAuthUser, getSessionToken, persistAuthUser } from "../lib/authSession.js";

function passkeysSupported() {
  return typeof window !== "undefined" && Boolean(window.PublicKeyCredential);
}

function wasRemembered() {
  try {
    return Boolean(window.localStorage.getItem("mysql-auth-user"));
  } catch {
    return false;
  }
}

// Mandatory modal: no close button, no Escape or backdrop dismissal.
export default function CompleteProfileModal({ onDone }) {
  const [step, setStep] = useState("profile");
  const [companySize, setCompanySize] = useState("");
  const [jobRole, setJobRole] = useState("");
  const [referralSource, setReferralSource] = useState("");
  const [newsletterOptIn, setNewsletterOptIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const canSubmit = Boolean(companySize && jobRole && referralSource.trim());

  async function handleSubmit(e) {
    e.preventDefault();
    if (!canSubmit || busy) return;
    setError("");
    setBusy(true);
    try {
      await saveProfile(
        { companySize, jobRole, referralSource: referralSource.trim(), newsletterOptIn },
        getSessionToken()
      );
      const current = getPersistedAuthUser();
      if (current) {
        persistAuthUser({ ...current, profileCompleted: true }, wasRemembered());
      }
      window.dispatchEvent(new Event("mysql-auth-changed"));
      if (passkeysSupported()) setStep("passkey");
      else onDone?.();
    } catch (err) {
      if (err?.status === 401) {
        // Session expired: leave the non-dismissable modal by signing out.
        clearSession();
        return;
      }
      setError(err?.message || "Could not save your details. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddPasskey() {
    setError("");
    setBusy(true);
    try {
      await registerPasskey();
      onDone?.();
    } catch (err) {
      setError(passkeyErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="profile-modal-overlay">
      <div className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title">
        {step === "profile" ? (
          <form onSubmit={handleSubmit} className="profile-modal-form">
            <h2 id="profile-modal-title" className="profile-modal-title">Complete your account</h2>

            <label className="profile-modal-field">
              <span className="profile-modal-label">How many people work at your company?</span>
              <select
                className="profile-modal-control"
                value={companySize}
                onChange={(e) => setCompanySize(e.target.value)}
                required
              >
                <option value="" disabled>Choose company size</option>
                {COMPANY_SIZES.map((size) => (
                  <option key={size} value={size}>{size}</option>
                ))}
              </select>
            </label>

            <label className="profile-modal-field">
              <span className="profile-modal-label">What's your role?</span>
              <select
                className="profile-modal-control"
                value={jobRole}
                onChange={(e) => setJobRole(e.target.value)}
                required
              >
                <option value="" disabled>Choose your role</option>
                {ROLES.map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
              </select>
            </label>

            <label className="profile-modal-field">
              <span className="profile-modal-label">Where did you learn about us?</span>
              <textarea
                className="profile-modal-control profile-modal-textarea"
                rows={3}
                maxLength={500}
                value={referralSource}
                onChange={(e) => setReferralSource(e.target.value)}
                placeholder="E.g. people, podcasts, ads, etc"
                required
              />
            </label>

            <label className="profile-modal-toggle">
              <input
                type="checkbox"
                role="switch"
                className="profile-modal-switch"
                checked={newsletterOptIn}
                onChange={(e) => setNewsletterOptIn(e.target.checked)}
              />
              <span>Receive our weekly newsletter with the best marketing content</span>
            </label>

            {error && (
              <div className="auth-alert auth-alert-error" role="alert">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button type="submit" disabled={!canSubmit || busy} className="auth-submit">
              {busy ? (<><Loader2 className="h-4 w-4 animate-spin" /> Saving…</>) : "Continue"}
            </button>
          </form>
        ) : (
          <div className="profile-modal-form">
            <h2 id="profile-modal-title" className="profile-modal-title">Add a passkey for faster sign-in</h2>
            <p className="profile-modal-text">
              Use your fingerprint, face or device PIN instead of a password next time.
            </p>

            {error && (
              <div className="auth-alert auth-alert-error" role="alert">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button type="button" onClick={handleAddPasskey} disabled={busy} className="auth-submit">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
              Add passkey
            </button>
            <button
              type="button"
              onClick={() => onDone?.()}
              disabled={busy}
              className="auth-social-button profile-modal-skip"
            >
              Skip
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
