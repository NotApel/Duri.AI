import { clearOfflineData, readResponse, saveResponse } from "./offlineStore";
// Production must explicitly target the HTTPS backend API; localhost remains convenient in development.
if (import.meta.env?.PROD) {
  try {
    const url = new URL(import.meta.env.VITE_API_URL);
    const local = ["localhost", "127.0.0.1", "[::1]"];
    const localPreview =
      local.includes(window.location.hostname) &&
      local.includes(url.hostname) &&
      url.protocol === "http:";
    if (
      (local.includes(url.hostname) &&
        !local.includes(window.location.hostname)) ||
      (!localPreview && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.pathname.endsWith("/api")
    )
      throw new Error();
  } catch {
    throw new Error(
      "Set VITE_API_URL to the HTTPS backend URL ending in /api before building for production.",
    );
  }
}
export const API_URL = (
  import.meta.env?.VITE_API_URL || `http://${window.location.hostname}:3000/api`
).replace(/\/$/, "");

function readToken() {
  try {
    return localStorage.getItem("token");
  } catch {
    throw new Error(
      "Browser storage is unavailable. Allow storage before logging in.",
    );
  }
}

function clearCredentials() {
  localStorage.removeItem("token");
  localStorage.removeItem("farmer");
}

// Reads that are saved on the phone for offline use. Login/registration and
// anything that changes data are never served from the saved copy.
const OFFLINE_SKIP = /^\/(auth\/(login|register|forgot-password|reset-password|logout)|health)/;
function offlineReadable(path, options) {
  return (
    (options.method || "GET").toUpperCase() === "GET" &&
    !OFFLINE_SKIP.test(path)
  );
}
// Which saved copy is on screen right now (for the "offline" banner).
let showingSaved = null;
export function savedDataInUse() {
  return showingSaved;
}
function markSaved(value) {
  const changed = (showingSaved?.savedAt || null) !== (value?.savedAt || null);
  showingSaved = value;
  if (changed) window.dispatchEvent(new Event("duriai:offline-changed"));
}
async function fromSaved(path, error) {
  const saved = await readResponse(path);
  if (!saved) {
    const offlineError = new Error(
      navigator.onLine === false
        ? "You’re offline, and this page hasn’t been saved on this phone yet. Open it once with internet to keep a copy."
        : error.message,
      { cause: error },
    );
    offlineError.offline = true;
    throw offlineError;
  }
  markSaved({ savedAt: saved.savedAt });
  return saved.body;
}

export async function apiRequest(path, options = {}) {
  const offlineRead = offlineReadable(path, options);
  // No signal at all: answer from the saved copy at once instead of waiting
  // for a timeout.
  if (offlineRead && navigator.onLine === false)
    return fromSaved(path, new Error("Unable to reach the server."));

  const publicAuth = [
    "/auth/login",
    "/auth/register",
    "/auth/forgot-password",
    "/auth/reset-password",
  ].includes(path);

  const headers = new Headers(options.headers);
  const token = publicAuth ? null : readToken();

  if (token) headers.set("Authorization", `Bearer ${token}`);

  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...options,
      headers,
      credentials: "include",
      signal: options.signal || AbortSignal.timeout(180000),
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    const networkError = new Error(
      "Unable to reach the server. Please check your connection and try again.",
      { cause: error },
    );
    if (offlineRead) return fromSaved(path, networkError);
    throw networkError;
  }

  const body =
    response.status === 204
      ? null
      : await response.json().catch(() => {
          if (response.ok)
            throw new Error("The server returned an invalid response.");
          return {};
        });

  // Server down or restarting (e.g. Render 502/503): use the saved copy too.
  if (!response.ok && response.status >= 500 && offlineRead) {
    const saved = await readResponse(path);
    if (saved) {
      markSaved({ savedAt: saved.savedAt });
      return saved.body;
    }
  }
  if (!response.ok) {
    if (
      response.status === 401 &&
      (path === "/auth/session" || !path.startsWith("/auth/"))
    ) {
      try {
        clearCredentials();
      } catch {
        /* The server has already rejected this token. */
      }
      window.dispatchEvent(new Event("duriai:unauthorized"));
    }
    const error = new Error(
      body?.error || "The request could not be completed. Please try again.",
    );
    error.status = response.status;
    throw error;
  }
  if (offlineRead) {
    saveResponse(path, body);
    markSaved(null);
  }
  return body;
}

const post = (path, body) =>
  apiRequest(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

// ==========================================
// AUTHENTICATION FUNCTIONS
// ==========================================
export const fetchAlerts = () => apiRequest("/detections");
export const fetchStats = () => apiRequest("/analytics/stats");
export const fetchHealth = () => apiRequest("/health");

export async function loginFarmer(username, password) {
  const response = await post("/auth/login", { username, password });
  if (
    typeof response?.token !== "string" ||
    !response.token ||
    !/^\d+$/.test(String(response.farmer?.farmer_id))
  )
    throw new Error(
      "The server did not return a valid login. Please try again.",
    );
  try {
    localStorage.setItem("token", response.token);
    localStorage.setItem("farmer", JSON.stringify(response.farmer));
  } catch {
    try {
      clearCredentials();
    } catch {
      /* Storage is blocked. */
    }
    throw new Error(
      "Unable to store your login. Allow browser storage and try again.",
    );
  }
  return response;
}

export const registerFarmer = (farmer) => post("/auth/register", farmer);

const recoveryPost = (path, body) =>
  apiRequest(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
export const requestPasswordReset = (email) =>
  recoveryPost("/auth/forgot-password", { email });
export async function resetPassword(token, password) {
  const result = await recoveryPost("/auth/reset-password", {
    token,
    new_password: password,
  });
  // The backend has revoked the account's sessions. Never auto-login after reset.
  try {
    clearCredentials();
  } catch {
    /* Expired server sessions remain unusable. */
  }
  window.dispatchEvent(new Event("duriai:unauthorized"));
  return result;
}

export async function getSession() {
  if (!readToken()) return { farmer: null };
  const response = await apiRequest("/auth/session");
  if (!/^\d+$/.test(String(response?.farmer?.farmer_id)))
    throw new Error(
      "The server returned an invalid session. Please try again.",
    );
  return response;
}

export async function logoutFarmer() {
  if (readToken()) {
    try {
      await post("/auth/logout", {});
    } catch (error) {
      if (error.status !== 401) throw error;
    }
  }
  clearCredentials();
  // Logging out removes everything saved on this phone. (An expired session
  // does not, so feedback waiting offline is not lost; it is kept per farmer.)
  await clearOfflineData();
}

// ==========================================
// AI TRAINING FUNCTIONS (Damia's Code)
// ==========================================
export const fetchTraining = (options = {}) =>
  apiRequest("/analytics/training", {
    ...options,
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
export const retrain = () =>
  apiRequest("/analytics/retrain", { method: "POST" });

export const getCurrentFarmer = async () => {
  try {
    const session = await apiRequest("/auth/session");
    return { farmer_id: session.farmer_id || session.farmer?.farmer_id };
  } catch (err) {
    console.error("Failed to get current farmer:", err);
    return { farmer_id: null };
  }
};

export const clearFarmer = () => {
  clearCredentials();
};
