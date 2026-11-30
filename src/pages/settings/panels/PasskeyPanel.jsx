import { useState } from "react";
import { AlertCircle, CheckCircle2, KeyRound, Loader2 } from "lucide-react";
import { passkeyErrorMessage, registerPasskey } from "../../../lib/auth.js";

export default function PasskeyPanel() {
  const supported = typeof window !== "undefined" && Boolean(window.PublicKeyCredential);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  async function handleAdd() {
    setError("");
    setDone(false);
    setBusy(true);
    try {
      await registerPasskey();
      setDone(true);
    } catch (err) {
      setError(passkeyErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!supported) {
    return <p className="settings-lede">This browser does not support passkeys.</p>;
  }

  return (
    <div className="grid gap-3">
      <div>
        <button type="button" onClick={handleAdd} disabled={busy} className="settings-btn is-primary">
          {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <KeyRound aria-hidden="true" />}
          Add a passkey
        </button>
      </div>
      {done && (
        <div className="auth-alert auth-alert-success" role="status">
          <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
          <span>Passkey added. You can now sign in with it from the login page.</span>
        </div>
      )}
      {error && (
        <div className="auth-alert auth-alert-error" role="alert">
          <AlertCircle className="h-4 w-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
