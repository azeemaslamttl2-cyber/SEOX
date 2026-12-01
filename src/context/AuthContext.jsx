import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { normalizeTier } from "../lib/tiers.js";
import { getPersistedAuthUser } from "../lib/authSession.js";
import { clearAll as clearProjectDataStore } from "../lib/projectDataStore.js";
import { purgeDuplicateCache } from "../lib/duplicateCache.js";
import { getMyAccess } from "../lib/aclApi.js";

const AuthContext = createContext({
  user: null,
  claims: {},
  loading: true,
  isAdmin: false,
  acl: null,
  can: () => true,
  canRoute: () => true,
});

const normPath = (p) => String(p || "").replace(/\/+$/, "") || "/";

// Longest registered route prefix wins (same rule as the server registry).
function moduleForRoute(modules, pathname) {
  const path = normPath(pathname);
  let best = null;
  let bestLen = -1;
  for (const mod of modules || []) {
    for (const prefix of mod.routes || []) {
      if ((path === prefix || path.startsWith(`${prefix}/`)) && prefix.length > bestLen) {
        best = mod;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [claims, setClaims] = useState({});
  const [loading, setLoading] = useState(true);
  const [acl, setAcl] = useState(null);

  const refreshAuthUser = useCallback(() => {
    const persistedUser = getPersistedAuthUser();
    // Sign-out and user-switch both arrive here. Cached project data is
    // per-user and must not survive either, so drop it before the new identity
    // is published.
    clearProjectDataStore();
    purgeDuplicateCache(persistedUser?.uid || persistedUser?.id || "");
    setUser(null);
    if (persistedUser) {
      if (!persistedUser.uid && persistedUser.id) persistedUser.uid = persistedUser.id;
      // Admin pages and a few shared helpers still call user.getIdToken() (left over from the Firebase
      // days). Provide it, non-enumerable so it never ends up in the JSON stored in localStorage.
      if (typeof persistedUser.getIdToken !== "function") {
        Object.defineProperty(persistedUser, "getIdToken", {
          value: async () => persistedUser.accessToken,
          enumerable: false,
        });
      }
      setUser(persistedUser);
    }
    setClaims({});
    setLoading(false);
  }, []);

  useEffect(() => {
    refreshAuthUser();
    window.addEventListener("mysql-auth-changed", refreshAuthUser);
    return () => window.removeEventListener("mysql-auth-changed", refreshAuthUser);
  }, [refreshAuthUser]);

  // Effective access comes from the server, which is the authority. If the call fails, acl stays null:
  // the UI stays open and every API request is still checked server-side.
  const uid = user?.uid || user?.id || null;
  useEffect(() => {
    let alive = true;
    setAcl(null);
    if (!uid) return undefined;
    getMyAccess()
      .then((access) => { if (alive) setAcl(access); })
      .catch(() => { if (alive) setAcl(null); });
    return () => { alive = false; };
  }, [uid]);

  const isAdmin = Boolean(claims.admin || normalizeTier(claims.level || claims.plan) === "admin" || acl?.isSuper);

  const can = useCallback(
    (moduleKey, action = "view") => {
      if (!acl || acl.isSuper) return true;
      return acl.permissions.includes(`${moduleKey}:${action}`);
    },
    [acl]
  );

  // Deny a page only when its module is in enforce mode (report-only never changes the UI), except
  // administration modules, which are always enforced.
  const canRoute = useCallback(
    (pathname) => {
      if (!acl || acl.isSuper) return true;
      const mod = moduleForRoute(acl.modules, pathname);
      if (!mod) return true;
      const mode = mod.key.startsWith("admin.")
        ? "enforce"
        : acl.enforcement?.modules?.[mod.key] || acl.enforcement?.default || "report";
      if (mode !== "enforce") return true;
      return acl.permissions.includes(`${mod.key}:view`);
    },
    [acl]
  );

  const value = useMemo(
    () => ({ user, claims, loading, isAdmin, refreshAuthUser, acl, can, canRoute }),
    [claims, isAdmin, loading, refreshAuthUser, user, acl, can, canRoute]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  return useContext(AuthContext);
}
