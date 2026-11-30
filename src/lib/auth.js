import { startAuthentication as browserStartAuthentication, startRegistration as browserStartRegistration } from "@simplewebauthn/browser";
import {
  registerUser as registerMysqlUser,
  signIn as signInMysqlUser,
  logout as logoutMysqlUser,
  resetPassword as resetMysqlPassword,
  passkeyLoginOptions,
  passkeyLoginVerify,
  passkeyRegisterOptions,
  passkeyRegisterVerify,
} from "./mysqlAuth.js";
import { clearSession, getSessionToken } from "./authSession.js";

export async function signUp({ email, password, displayName }) {
  const payload = await registerMysqlUser({ email, password, displayName });
  return payload.user;
}

export async function signIn({ email, password, remember = true }) {
  void remember;
  const payload = await signInMysqlUser({ email, password });
  return payload.user;
}

export function signInWithGoogle({ returnTo = "/dashboard" } = {}) {
  if (typeof window === "undefined") throw new Error("Google sign-in is only available in a browser.");
  window.location.assign(`/api/auth/google?returnTo=${encodeURIComponent(returnTo)}`);
}

export async function logout() {
  try {
    await logoutMysqlUser();
  } catch {
    // Local logout must still complete when the server request is unavailable.
  } finally {
    clearSession();
  }
}

export async function resetPassword(email) {
  await resetMysqlPassword(email);
}

export async function signInWithPasskey({ startAuthentication = browserStartAuthentication } = {}) {
  const { options, challengeToken } = await passkeyLoginOptions();
  const response = await startAuthentication({ optionsJSON: options });
  const payload = await passkeyLoginVerify({ response, challengeToken });
  return payload.user;
}

export async function registerPasskey({ startRegistration = browserStartRegistration } = {}) {
  const token = getSessionToken();
  const { options, challengeToken } = await passkeyRegisterOptions(token);
  const response = await startRegistration({ optionsJSON: options });
  await passkeyRegisterVerify({ response, challengeToken }, token);
}

export function passkeyErrorMessage(error) {
  if (error?.name === "NotAllowedError") return "Passkey sign-in was cancelled.";
  if (error?.name === "InvalidStateError") return "This device already has a passkey for your account.";
  const message = error?.message || "Passkey sign-in failed.";
  if (error?.status === 401 && message.startsWith("No passkey found")) {
    return `${message} Sign in with email, then add one in Settings.`;
  }
  return message;
}
