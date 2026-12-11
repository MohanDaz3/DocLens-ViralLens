import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../../utils/http-error";
import { clearRefreshCookie, readCookie, REFRESH_COOKIE_NAME, setRefreshCookie } from "./cookie";
import { loginUser, registerUser, toPublicUser } from "./auth.service";
import { parseLogin, parseRegistration } from "./auth.validation";
import {
  establishSession,
  mongooseSessionStore,
  revokePresentedToken,
  rotatePresentedToken,
  type SessionStore,
} from "./session.service";

export async function register(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = parseRegistration(req.body);
    if (!parsed.success) {
      throw new HttpError(400, "Validation failed", parsed.errors);
    }

    const user = await registerUser(parsed.data);
    res.status(201).json({
      success: true,
      message: "Registration successful",
      data: { user },
    });
  } catch (error: unknown) {
    next(error);
  }
}

export async function login(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = parseLogin(req.body);
    if (!parsed.success) {
      throw new HttpError(400, "Validation failed", parsed.errors);
    }

    const user = await loginUser(parsed.data);
    const session = await establishSession(user);
    setRefreshCookie(res, session.refreshToken);
    res.status(200).json({
      success: true,
      message: "Login successful",
      data: { user: session.user, accessToken: session.accessToken },
    });
  } catch (error: unknown) {
    next(error);
  }
}

export function createRefreshHandler(store: SessionStore = mongooseSessionStore) {
  return async function refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const token = readCookie(req.headers.cookie, REFRESH_COOKIE_NAME);
      if (!token) {
        throw new HttpError(401, "Refresh token is missing.");
      }
      const session = await rotatePresentedToken(token, store);
      setRefreshCookie(res, session.refreshToken);
      res.status(200).json({
        success: true,
        message: "Token refreshed",
        data: { user: session.user, accessToken: session.accessToken },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createLogoutHandler(store: SessionStore = mongooseSessionStore) {
  return async function logout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const token = readCookie(req.headers.cookie, REFRESH_COOKIE_NAME);
      if (token) {
        await revokePresentedToken(token, store);
      }
      clearRefreshCookie(res);
      res.status(200).json({
        success: true,
        message: "Logged out",
        data: {},
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createMeHandler(store: SessionStore = mongooseSessionStore) {
  return async function me(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.auth) {
        throw new HttpError(401, "Authentication required.");
      }
      const user = await store.findById(req.auth.id);
      if (!user || !user.isActive) {
        throw new HttpError(401, "Authentication required.");
      }
      res.status(200).json({
        success: true,
        message: "Authenticated",
        data: { user: toPublicUser(user) },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export const refresh = createRefreshHandler();
export const logout = createLogoutHandler();
export const me = createMeHandler();
