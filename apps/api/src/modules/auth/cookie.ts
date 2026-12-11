import type { CookieOptions, Response } from "express";
import { authConfig } from "../../config/auth";
import { durationToMs } from "./token.service";

export const REFRESH_COOKIE_NAME = "doculens_refresh";
export const REFRESH_COOKIE_PATH = "/api/auth";

export function refreshCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: authConfig.cookieSecure,
    sameSite: authConfig.cookieSameSite,
    path: REFRESH_COOKIE_PATH,
    maxAge: durationToMs(authConfig.refreshExpiresIn),
    domain: authConfig.cookieDomain,
  };
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;

  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    if (trimmed.slice(0, separator) !== name) continue;
    try {
      return decodeURIComponent(trimmed.slice(separator + 1));
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function setRefreshCookie(res: Response, token: string): void {
  res.cookie(REFRESH_COOKIE_NAME, token, refreshCookieOptions());
}

export function clearRefreshCookie(res: Response): void {
  const options = refreshCookieOptions();
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: options.httpOnly,
    secure: options.secure,
    sameSite: options.sameSite,
    path: options.path,
    domain: options.domain,
  });
}
