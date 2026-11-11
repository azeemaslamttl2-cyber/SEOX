import {
  deleteStoredDocument,
  getStoredDocument,
  upsertStoredDocument,
  verifyAccessToken,
} from "../_lib/mysql-storage.js";
import {
  corsHeaders,
  emptyResponse,
  errorResponse,
  jsonResponse,
  readJson,
} from "../_lib/http.js";
import { getAdminSettings } from "../_lib/app-settings.js";
import { googleFetch } from "../_lib/google-fetch.js";

const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";
const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

function gscTokenCollection(userId, projectId) {
  return projectId
    ? `users/${userId}/projects/${projectId}/gscConnection`
    : `users/${userId}/gscConnection`;
}

function cleanFields(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  );
}

async function getOAuthConfig(env) {
  const settings = await getAdminSettings(['google_client_id', 'google_client_secret'], env);
  return {
    clientId: settings.google_client_id,
    clientSecret: settings.google_client_secret,
  };
}

function encodeState(payload) {
  const json = JSON.stringify(payload || {});
  if (typeof btoa === "function") return btoa(json);
  return Buffer.from(json, "utf8").toString("base64");
}

function createServerGscAuthUrl({ clientId, redirectUri, returnTo, source, projectId, projectDomain, projectUrl }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: `${GSC_SCOPE} https://www.googleapis.com/auth/userinfo.email`,
    access_type: "offline",
    prompt: "consent",
    state: encodeState({
      source: source || "gsc-insights",
      returnTo: returnTo || "/gsc",
      projectId: projectId || null,
      projectDomain: projectDomain || null,
      projectUrl: projectUrl || null,
    }),
  });

  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`;
}

async function fetchGoogleEmail(accessToken) {
  const response = await googleFetch(USERINFO_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) return null;
  const data = await response.json().catch(() => ({}));
  return data.email || null;
}

async function refreshStoredTokens(env, userId, storedTokens, projectId) {
  if (!storedTokens?.refreshToken) {
    return jsonResponse(
      { error: "No refresh token available. Please reconnect Search Console." },
      400,
      corsHeaders("POST, OPTIONS")
    );
  }

  const { clientId, clientSecret } = await getOAuthConfig(env);
  const refreshResponse = await googleFetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: storedTokens.refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    }),
  });

  const data = await refreshResponse.json().catch(() => ({}));

  if (!refreshResponse.ok || !data.access_token) {
    await deleteStoredDocument(env, gscTokenCollection(userId, projectId), "tokens");
    return jsonResponse(
      {
        error: "Token refresh failed. Please reconnect Search Console.",
        details: data,
      },
      400,
      corsHeaders("POST, OPTIONS")
    );
  }

  const expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  const googleEmail = storedTokens.googleEmail || (await fetchGoogleEmail(data.access_token));

  await upsertStoredDocument(env, gscTokenCollection(userId, projectId), "tokens", {
    ...storedTokens,
    accessToken: data.access_token,
    expiresAt,
    googleEmail,
    updatedAt: new Date().toISOString(),
  });

  return jsonResponse(
    {
      success: true,
      connected: true,
      accessToken: data.access_token,
      expiresAt,
      googleEmail,
    },
    200,
    corsHeaders("POST, OPTIONS")
  );
}

export async function onRequest({ request, env }) {
  const headers = {
    ...corsHeaders("POST, OPTIONS"),
    "Cache-Control": "no-store",
  };

  if (request.method === "OPTIONS") return emptyResponse(204, headers);
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  }

  try {
    const decoded = await verifyAccessToken(request, env);
    const body = await readJson(request);
    const { action, code, userId, projectId, projectDomain, projectUrl, redirectUri, returnTo, source } = body;
    const scopedUserId = decoded.uid;
    const { clientId, clientSecret } = await getOAuthConfig(env);

    if (!clientId || (action !== "auth-url" && !clientSecret)) {
      return jsonResponse(
        { error: "Google OAuth credentials are not configured" },
        500,
        headers
      );
    }

    if (action === "auth-url") {
      if (!redirectUri) {
        return jsonResponse({ error: "Missing redirect URI" }, 400, headers);
      }

      return jsonResponse(
        {
          success: true,
          authUrl: createServerGscAuthUrl({
            clientId,
            redirectUri,
            returnTo,
            source,
            projectId,
            projectDomain,
            projectUrl,
          }),
        },
        200,
        headers
      );
    }

    if (action === "exchange") {
      if (!code || !redirectUri) {
        return jsonResponse({ error: "Missing required parameters" }, 400, headers);
      }
      if (userId && userId !== scopedUserId) {
        return jsonResponse({ error: "Cannot connect Search Console for another user" }, 403, headers);
      }
      if (projectId) {
        const project = await getStoredDocument(
          env,
          `users/${scopedUserId}/projects`,
          projectId
        );
        if (!project) return jsonResponse({ error: "Project was not found" }, 404, headers);
      }

      const tokenResponse = await googleFetch(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
      });

      const tokens = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok || !tokens.access_token) {
        return jsonResponse(
          { error: "Token exchange failed", details: tokens },
          400,
          headers
        );
      }

      const previous = await getStoredDocument(
        env,
        gscTokenCollection(scopedUserId, projectId),
        "tokens"
      );
      const expiresAt = Date.now() + Number(tokens.expires_in || 3600) * 1000;
      const googleEmail = await fetchGoogleEmail(tokens.access_token);

      try {
        await upsertStoredDocument(
          env,
          gscTokenCollection(scopedUserId, projectId),
          "tokens",
          cleanFields({
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token || previous?.refreshToken || null,
            expiresAt,
            googleEmail: googleEmail || previous?.googleEmail || null,
            updatedAt: new Date().toISOString(),
          })
        );
      } catch (dbError) {
        const errorMsg = dbError?.message || String(dbError);
        console.error('GSC token storage error:', { error: errorMsg, userId: scopedUserId });
        return jsonResponse(
          { error: `Failed to save GSC connection: ${errorMsg}` },
          500,
          headers
        );
      }

      return jsonResponse(
        {
          success: true,
          connected: true,
          accessToken: tokens.access_token,
          expiresAt,
          googleEmail: googleEmail || previous?.googleEmail || null,
        },
        200,
        headers
      );
    }

    if (action === "get") {
      if (userId && userId !== scopedUserId) {
        return jsonResponse({ error: "Cannot read Search Console tokens for another user" }, 403, headers);
      }

      const storedTokens = await getStoredDocument(
        env,
        gscTokenCollection(scopedUserId, projectId),
        "tokens"
      );

      if (!storedTokens?.accessToken) {
        return jsonResponse({ connected: false }, 200, headers);
      }

      if (Number(storedTokens.expiresAt || 0) <= Date.now() + 120000) {
        return refreshStoredTokens(env, scopedUserId, storedTokens, projectId);
      }

      return jsonResponse(
        {
          connected: true,
          accessToken: storedTokens.accessToken,
          expiresAt: storedTokens.expiresAt,
          googleEmail: storedTokens.googleEmail || null,
        },
        200,
        headers
      );
    }

    if (action === "refresh") {
      if (userId && userId !== scopedUserId) {
        return jsonResponse({ error: "Cannot refresh Search Console tokens for another user" }, 403, headers);
      }

      const storedTokens = await getStoredDocument(
        env,
        gscTokenCollection(scopedUserId),
        "tokens"
      );
      return refreshStoredTokens(env, scopedUserId, storedTokens, projectId);
    }

    if (action === "disconnect") {
      if (userId && userId !== scopedUserId) {
        return jsonResponse({ error: "Cannot disconnect Search Console for another user" }, 403, headers);
      }
      await deleteStoredDocument(env, gscTokenCollection(scopedUserId, projectId), "tokens");
      return jsonResponse({ success: true }, 200, headers);
    }

    return jsonResponse({ error: "Invalid action" }, 400, headers);
  } catch (error) {
    return errorResponse(error, headers);
  }
}
