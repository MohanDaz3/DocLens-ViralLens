import { canRefreshRequest } from "@/lib/auth-policy";
import { clearSession, writeSession } from "@/lib/session";
import type { PublicUser } from "@/lib/user";

export const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type { PublicUser } from "@/lib/user";

type FieldError = {
  path: string;
  message: string;
};

type ApiSuccess<T> = {
  success: true;
  message: string;
  data: T;
};

type ApiFailure = {
  success: false;
  message: string;
  errors?: FieldError[];
};

let accessToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

async function parsePayload<T>(response: Response): Promise<ApiSuccess<T> | ApiFailure> {
  const payload = (await response.json().catch(() => null)) as
    | ApiSuccess<T>
    | ApiFailure
    | null;
  if (!payload || typeof payload.success !== "boolean") {
    return { success: false, message: "Unexpected response from the DocsLens API." };
  }
  return payload;
}

export async function refreshAccessToken(): Promise<boolean> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const response = await fetch(`${apiUrl}/api/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
      });
      const payload = await parsePayload<{ user: PublicUser; accessToken: string }>(response);
      if (!payload.success || !payload.data.accessToken) {
        setAccessToken(null);
        return false;
      }
      setAccessToken(payload.data.accessToken);
      writeSession(payload.data.user);
      return true;
    } catch {
      setAccessToken(null);
      return false;
    }
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  attempt = 0,
): Promise<ApiSuccess<T> | ApiFailure> {
  const headers = new Headers(init.headers);
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(`${apiUrl}${path}`, {
      ...init,
      headers,
      credentials: "include",
    });
  } catch {
    return { success: false, message: "Could not reach the DocsLens API." };
  }

  if (canRefreshRequest(path, response.status, attempt)) {
    const refreshed = await refreshAccessToken();
    if (refreshed) return apiRequest<T>(path, init, attempt + 1);
  }

  return parsePayload<T>(response);
}

export function postJson<T>(path: string, body: unknown): Promise<ApiSuccess<T> | ApiFailure> {
  return apiRequest<T>(path, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function ensureAuthenticated(): Promise<PublicUser | null> {
  if (!getAccessToken()) {
    const refreshed = await refreshAccessToken();
    if (!refreshed) return null;
  }

  const profile = await apiRequest<{ user: PublicUser }>("/api/auth/me", { method: "GET" });
  if (!profile.success) {
    setAccessToken(null);
    clearSession();
    return null;
  }

  writeSession(profile.data.user);
  return profile.data.user;
}

export async function logoutRequest(): Promise<void> {
  await postJson("/api/auth/logout", {});
  setAccessToken(null);
  clearSession();
}

export function uploadPdf<T>(
  path: string,
  file: File,
  onProgress?: (ratio: number) => void,
  attempt = 0,
): Promise<ApiSuccess<T> | ApiFailure> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${apiUrl}${path}`);
    xhr.withCredentials = true;
    const token = getAccessToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      void (async () => {
        const payload = parseXhr<T>(xhr);
        if (canRefreshRequest(path, xhr.status, attempt)) {
          const refreshed = await refreshAccessToken();
          if (refreshed) {
            resolve(uploadPdf<T>(path, file, onProgress, attempt + 1));
            return;
          }
        }
        resolve(payload);
      })();
    };
    xhr.onerror = () => {
      resolve({ success: false, message: "Could not reach the DocsLens API." });
    };
    const body = new FormData();
    body.append("file", file);
    xhr.send(body);
  });
}

function parseXhr<T>(xhr: XMLHttpRequest): ApiSuccess<T> | ApiFailure {
  try {
    const payload = JSON.parse(xhr.responseText || "null") as ApiSuccess<T> | ApiFailure | null;
    if (!payload || typeof payload.success !== "boolean") {
      return { success: false, message: "Unexpected response from the DocsLens API." };
    }
    return payload;
  } catch {
    return { success: false, message: "Unexpected response from the DocsLens API." };
  }
}
