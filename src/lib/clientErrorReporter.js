// Reports browser errors and failed API calls to /api/alerts-client so the alert system can see them.
// Strictly best-effort: capped per session, de-duplicated, never sends request bodies, tokens or form values,
// and every failure inside this module is swallowed so it can never break a page.

import { getSessionToken } from "./authSession.js";

const ENDPOINT = "/api/alerts-client";
const MAX_PER_MINUTE = 5;
const seen = new Set();
let windowStart = 0;
let sentInWindow = 0;
let installed = false;

const cut = (v, n) => String(v == null ? "" : v).slice(0, n);

export function reportClientError(report) {
  try {
    if (typeof window === "undefined" || typeof window.fetch !== "function") return;
    const token = getSessionToken();
    if (!token) return; // only signed-in sessions can report
    const key = `${report.kind}|${report.status || ""}|${report.endpoint || ""}|${cut(report.message, 80)}`;
    if (seen.has(key) || seen.size > 200) return;
    const now = Date.now();
    if (now - windowStart > 60000) { windowStart = now; sentInWindow = 0; }
    if (sentInWindow >= MAX_PER_MINUTE) return;
    seen.add(key);
    sentInWindow += 1;
    const body = JSON.stringify({
      kind: report.kind,
      status: report.status || null,
      endpoint: cut(report.endpoint, 200),
      message: cut(report.message, 400),
      stack: cut(report.stack, 2000),
      path: cut(window.location.pathname, 200),
    });
    window.fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* never surface */
  }
}

const apiPathOf = (input) => {
  try {
    const raw = typeof input === "string" ? input : input?.url || "";
    const url = new URL(raw, window.location.origin);
    return url.origin === window.location.origin && url.pathname.startsWith("/api/") ? url.pathname : null;
  } catch {
    return null;
  }
};

export function installClientErrorReporter() {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (event) => {
    if (!event?.message || /ResizeObserver loop/i.test(event.message)) return;
    reportClientError({ kind: "js", message: event.message, stack: event.error?.stack });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event?.reason;
    reportClientError({ kind: "promise", message: reason?.message || String(reason || "Unhandled rejection"), stack: reason?.stack });
  });

  if (typeof window.fetch === "function") {
    const inner = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const path = apiPathOf(input);
      try {
        const response = await inner(input, init);
        if (path && response.status >= 500 && !path.startsWith("/api/alerts")) {
          reportClientError({ kind: "http", status: response.status, endpoint: path, message: `HTTP ${response.status}` });
        }
        return response;
      } catch (error) {
        if (path && !path.startsWith("/api/alerts") && error?.name !== "AbortError") {
          reportClientError({ kind: "network", endpoint: path, message: error?.message || "Network error" });
        }
        throw error;
      }
    };
  }
}
