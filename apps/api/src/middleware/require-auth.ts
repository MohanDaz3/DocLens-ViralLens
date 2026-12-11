import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../utils/http-error";
import type { UserRole } from "../models/user.model";
import { mongooseSessionStore, type SessionStore } from "../modules/auth/session.service";
import { verifyAccessToken } from "../modules/auth/token.service";

export type AuthContext = {
  id: string;
  role: UserRole;
};

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthContext;
  }
}

export function createRequireAuth(store: Pick<SessionStore, "findById"> = mongooseSessionStore) {
  return async function requireAuth(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (!token) {
      next(new HttpError(401, "Authentication required."));
      return;
    }

    try {
      const claims = verifyAccessToken(token);
      const user = await store.findById(claims.sub);
      if (!user) {
        next(new HttpError(401, "Authentication required."));
        return;
      }
      if (!user.isActive) {
        next(new HttpError(403, "This account is inactive."));
        return;
      }
      req.auth = { id: user.id, role: user.role };
      next();
    } catch {
      next(new HttpError(401, "Authentication required."));
    }
  };
}

export const requireAuth = createRequireAuth();
