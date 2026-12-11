const refreshPaths = new Set([
  "/api/auth/login",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/auth/register",
]);

export function canRefreshRequest(path: string, status: number, attempt: number): boolean {
  return status === 401 && attempt === 0 && !refreshPaths.has(path);
}

export function unauthenticatedHomeRedirect(
  status: "loading" | "anonymous" | "authenticated",
): "/login" | null {
  return status === "anonymous" ? "/login" : null;
}
