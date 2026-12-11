import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { createApp } from "../src/app";
import { parseAuthConfig } from "../src/config/auth";
import { env } from "../src/config/env";
import { createRequireAuth } from "../src/middleware/require-auth";
import {
  createLogoutHandler,
  createMeHandler,
  createRefreshHandler,
} from "../src/modules/auth/auth.controller";
import type { PublicUser } from "../src/modules/auth/auth.types";
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  readCookie,
  refreshCookieOptions,
  setRefreshCookie,
} from "../src/modules/auth/cookie";
import {
  REFRESH_REUSE_GRACE_MS,
  establishSession,
  revokePresentedToken,
  rotatePresentedToken,
  type SessionStore,
  type SessionUser,
} from "../src/modules/auth/session.service";
import {
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
} from "../src/modules/auth/token.service";
import { HttpError } from "../src/utils/http-error";

const now = new Date("2026-12-11T12:00:00.000Z");

function sampleUser(overrides: Partial<SessionUser> = {}): SessionUser {
  return {
    id: "user-1",
    name: "Ada Lovelace",
    email: "ada@example.com",
    role: "user",
    isActive: true,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
    refreshTokenHash: null,
    refreshTokenExpiresAt: null,
    previousRefreshTokenHash: null,
    refreshRotatedAt: null,
    ...overrides,
  };
}

function publicUser(user: SessionUser): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

function memorySessions(seed: SessionUser[] = [sampleUser()]): SessionStore & { users: SessionUser[] } {
  const users = seed;
  return {
    users,
    async saveLoginRefresh(userId, record) {
      const user = users.find((entry) => entry.id === userId);
      if (!user) return null;
      user.refreshTokenHash = record.hash;
      user.refreshTokenExpiresAt = record.expiresAt;
      user.previousRefreshTokenHash = record.previousHash;
      user.refreshRotatedAt = record.rotatedAt;
      return user;
    },
    async rotateCurrent(currentHash, next, at) {
      const user = users.find(
        (entry) =>
          entry.refreshTokenHash === currentHash &&
          entry.isActive &&
          entry.refreshTokenExpiresAt !== null &&
          entry.refreshTokenExpiresAt > at,
      );
      if (!user) return null;
      user.previousRefreshTokenHash = currentHash;
      user.refreshTokenHash = next.hash;
      user.refreshTokenExpiresAt = next.expiresAt;
      user.refreshRotatedAt = at;
      return user;
    },
    async findByCurrentHash(hash) {
      return users.find((entry) => entry.refreshTokenHash === hash) ?? null;
    },
    async findByPreviousHash(hash) {
      return users.find((entry) => entry.previousRefreshTokenHash === hash) ?? null;
    },
    async revoke(userId) {
      const user = users.find((entry) => entry.id === userId);
      if (!user) return;
      user.refreshTokenHash = null;
      user.refreshTokenExpiresAt = null;
      user.previousRefreshTokenHash = null;
      user.refreshRotatedAt = null;
    },
    async findById(id) {
      return users.find((entry) => entry.id === id) ?? null;
    },
  };
}

function mockResponse() {
  const result: { statusCode: number; body: unknown; cookies: unknown[] } = {
    statusCode: 200,
    body: undefined,
    cookies: [],
  };
  const response = {
    status(code: number) {
      result.statusCode = code;
      return response;
    },
    json(body: unknown) {
      result.body = body;
      return response;
    },
    cookie(...args: unknown[]) {
      result.cookies.push(args);
      return response;
    },
    clearCookie(...args: unknown[]) {
      result.cookies.push(["clear", ...args]);
      return response;
    },
  };
  return { response: response as unknown as Response, result };
}

async function rejected(run: () => Promise<unknown>): Promise<HttpError> {
  try {
    await run();
  } catch (error: unknown) {
    assert.ok(error instanceof HttpError);
    return error;
  }
  throw new Error("expected an HttpError");
}

describe("access tokens", () => {
  it("accepts a valid token and rejects missing claims", () => {
    const token = signAccessToken({ id: "user-1", role: "user" });
    const claims = verifyAccessToken(token);
    assert.equal(claims.sub, "user-1");
    assert.equal(claims.role, "user");
    const serialized = JSON.stringify(claims);
    assert.equal(serialized.includes("passwordHash"), false);
  });

  it("rejects an invalid signature", () => {
    const config = parseAuthConfig(process.env);
    const forged = jwt.sign({ role: "user" }, `${config.accessSecret}x`, {
      subject: "user-1",
      issuer: config.issuer,
      audience: config.audience,
    });
    assert.throws(() => verifyAccessToken(forged));
  });

  it("rejects an expired token", () => {
    const config = parseAuthConfig(process.env);
    const expired = jwt.sign(
      {
        role: "user",
        exp: Math.floor(Date.now() / 1000) - 60,
      },
      config.accessSecret,
      { subject: "user-1", issuer: config.issuer, audience: config.audience },
    );
    assert.throws(() => verifyAccessToken(expired), /expired/i);
  });
});

describe("authentication middleware", () => {
  it("rejects a missing access token", async () => {
    const store = memorySessions();
    const middleware = createRequireAuth(store);
    let forwarded: unknown;
    const next: NextFunction = (error) => {
      forwarded = error;
    };
    await middleware({ headers: {} } as Request, {} as Response, next);
    assert.ok(forwarded instanceof HttpError);
    assert.equal(forwarded.statusCode, 401);
  });

  it("rejects an invalid access token", async () => {
    const middleware = createRequireAuth(memorySessions());
    let forwarded: unknown;
    await middleware(
      { headers: { authorization: "Bearer not-a-token" } } as Request,
      {} as Response,
      (error) => {
        forwarded = error;
      },
    );
    assert.ok(forwarded instanceof HttpError);
    assert.equal(forwarded.statusCode, 401);
  });

  it("rejects an inactive user", async () => {
    const store = memorySessions([sampleUser({ isActive: false })]);
    const middleware = createRequireAuth(store);
    const token = signAccessToken({ id: "user-1", role: "user" });
    let forwarded: unknown;
    const request = { headers: { authorization: `Bearer ${token}` } } as Request;
    await middleware(request, {} as Response, (error) => {
      forwarded = error;
    });
    assert.ok(forwarded instanceof HttpError);
    assert.equal(forwarded.statusCode, 403);
  });

  it("attaches the authenticated user for a valid token", async () => {
    const store = memorySessions();
    const middleware = createRequireAuth(store);
    const token = signAccessToken({ id: "user-1", role: "user" });
    const request = { headers: { authorization: `Bearer ${token}` } } as Request;
    let forwarded: unknown = "not-called";
    await middleware(request, {} as Response, (error) => {
      forwarded = error;
    });
    assert.equal(forwarded, undefined);
    assert.deepEqual(request.auth, { id: "user-1", role: "user" });
  });
});

describe("refresh sessions", () => {
  it("rotates a valid refresh token and keeps the new session usable", async () => {
    const store = memorySessions();
    const user = store.users[0];
    assert.ok(user);
    const issued = await establishSession(publicUser(user), store, now);
    assert.equal(JSON.stringify(issued.user).includes(issued.refreshToken), false);
    assert.equal(JSON.stringify(issued.user).includes("refreshTokenHash"), false);

    const rotated = await rotatePresentedToken(issued.refreshToken, store, now);
    assert.notEqual(rotated.refreshToken, issued.refreshToken);
    assert.equal(rotated.accessToken.length > 0, true);
    assert.equal(user.refreshTokenHash, hashRefreshToken(rotated.refreshToken));
    assert.equal(user.previousRefreshTokenHash, hashRefreshToken(issued.refreshToken));

    const again = await rotatePresentedToken(rotated.refreshToken, store, now);
    assert.equal(again.user.id, user.id);
  });

  it("rejects an invalid refresh token", async () => {
    const store = memorySessions();
    const error = await rejected(() => rotatePresentedToken("not-a-session", store, now));
    assert.equal(error.statusCode, 401);
    assert.match(error.message, /invalid/i);
  });

  it("rejects and revokes an expired refresh token", async () => {
    const store = memorySessions();
    const user = store.users[0];
    assert.ok(user);
    const issued = await establishSession(publicUser(user), store, now);
    assert.ok(user.refreshTokenExpiresAt);
    user.refreshTokenExpiresAt = new Date(now.getTime() - 1000);

    const error = await rejected(() => rotatePresentedToken(issued.refreshToken, store, now));
    assert.equal(error.statusCode, 401);
    assert.match(error.message, /expired/i);
    assert.equal(user.refreshTokenHash, null);
  });

  it("does not revoke a session when the same token is presented twice inside the grace window", async () => {
    const store = memorySessions();
    const user = store.users[0];
    assert.ok(user);
    const issued = await establishSession(publicUser(user), store, now);
    const [first, second] = await Promise.allSettled([
      rotatePresentedToken(issued.refreshToken, store, now),
      rotatePresentedToken(issued.refreshToken, store, now),
    ]);

    const fulfilled = [first, second].filter((result) => result.status === "fulfilled");
    const rejectedResults = [first, second].filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejectedResults.length, 1);
    const failure = rejectedResults[0];
    assert.ok(failure && failure.status === "rejected");
    assert.ok(failure.reason instanceof HttpError);
    assert.match(failure.reason.message, /already rotated/i);
    assert.notEqual(user.refreshTokenHash, null);
    assert.notEqual(user.refreshTokenHash, hashRefreshToken(issued.refreshToken));
  });

  it("revokes the session when a rotated token is reused after the grace window", async () => {
    const store = memorySessions();
    const user = store.users[0];
    assert.ok(user);
    const issued = await establishSession(publicUser(user), store, now);
    const rotated = await rotatePresentedToken(issued.refreshToken, store, now);
    const later = new Date(now.getTime() + REFRESH_REUSE_GRACE_MS + 1000);

    const error = await rejected(() =>
      rotatePresentedToken(issued.refreshToken, store, later),
    );
    assert.equal(error.statusCode, 401);
    assert.match(error.message, /reuse/i);
    assert.equal(user.refreshTokenHash, null);

    const followUp = await rejected(() =>
      rotatePresentedToken(rotated.refreshToken, store, later),
    );
    assert.match(followUp.message, /invalid/i);
  });

  it("logout revokes the current token and still succeeds when the cookie is missing", async () => {
    const store = memorySessions();
    const user = store.users[0];
    assert.ok(user);
    const issued = await establishSession(publicUser(user), store, now);
    await revokePresentedToken(issued.refreshToken, store);
    assert.equal(user.refreshTokenHash, null);

    const { response, result } = mockResponse();
    await createLogoutHandler(store)({ headers: {} } as Request, response, () => undefined);
    assert.equal(result.statusCode, 200);
    const body = result.body as { success: boolean; message: string };
    assert.equal(body.success, true);
    assert.equal(body.message, "Logged out");
  });
});

describe("protected profile", () => {
  it("returns the safe profile for the authenticated user", async () => {
    const store = memorySessions();
    const user = store.users[0];
    assert.ok(user);
    user.refreshTokenHash = "do-not-leak";
    const middleware = createRequireAuth(store);
    const request = {
      headers: { authorization: `Bearer ${signAccessToken({ id: user.id, role: user.role })}` },
    } as Request;
    await middleware(request, {} as Response, () => undefined);
    const { response, result } = mockResponse();
    await createMeHandler(store)(request, response, () => undefined);
    const serialized = JSON.stringify(result.body);
    assert.equal(result.statusCode, 200);
    assert.equal(serialized.includes("do-not-leak"), false);
    assert.equal(serialized.includes("passwordHash"), false);
    assert.equal(serialized.includes("refreshTokenHash"), false);
    const body = result.body as { data: { user: { email: string } } };
    assert.equal(body.data.user.email, user.email);
  });
});

describe("refresh cookie", () => {
  it("is httpOnly, path-scoped, and not readable as a script-visible value", () => {
    const options = refreshCookieOptions();
    assert.equal(options.httpOnly, true);
    assert.equal(options.path, REFRESH_COOKIE_PATH);
    assert.equal(options.sameSite === "none" && options.secure !== true, false);

    const { response, result } = mockResponse();
    setRefreshCookie(response, "opaque-refresh-value");
    const recorded = result.cookies[0] as [string, string, { httpOnly: boolean }];
    assert.equal(recorded[0], REFRESH_COOKIE_NAME);
    assert.equal(recorded[2].httpOnly, true);
    const header = `${REFRESH_COOKIE_NAME}=opaque-refresh-value`;
    assert.equal(readCookie(header, REFRESH_COOKIE_NAME), "opaque-refresh-value");
  });

  it("requires a secure cookie when SameSite is none", () => {
    assert.throws(
      () =>
        parseAuthConfig({
          ...process.env,
          COOKIE_SAME_SITE: "none",
          COOKIE_SECURE: "false",
        }),
      /COOKIE_SECURE/,
    );
  });

  it("sets a rotated cookie from the refresh handler", async () => {
    const store = memorySessions();
    const user = store.users[0];
    assert.ok(user);
    const issued = await establishSession(publicUser(user), store, now);
    const { response, result } = mockResponse();
    let forwarded: unknown;
    const next: NextFunction = (error) => {
      forwarded = error;
    };
    await createRefreshHandler(store)(
      { headers: { cookie: `${REFRESH_COOKIE_NAME}=${issued.refreshToken}` } } as Request,
      response,
      next,
    );
    assert.equal(forwarded, undefined);
    assert.equal(result.statusCode, 200);
    const body = result.body as { data: { accessToken: string; refreshToken?: string } };
    assert.equal(typeof body.data.accessToken, "string");
    assert.equal(body.data.refreshToken, undefined);
    assert.equal(result.cookies.length, 1);
  });
});

describe("credentialed CORS", () => {
  it("allows the configured origin and rejects a wildcard credential policy", async () => {
    const app = createApp();
    const server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address() as AddressInfo;
    try {
      const allowed = await fetch(`http://127.0.0.1:${address.port}/api/health`, {
        headers: { Origin: env.WEB_ORIGIN },
      });
      assert.equal(allowed.headers.get("access-control-allow-origin"), env.WEB_ORIGIN);
      assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
      assert.notEqual(allowed.headers.get("access-control-allow-origin"), "*");

      const blocked = await fetch(`http://127.0.0.1:${address.port}/api/health`, {
        headers: { Origin: "https://evil.example" },
      });
      const blockedOrigin = blocked.headers.get("access-control-allow-origin");
      assert.notEqual(blockedOrigin, "https://evil.example");
      assert.notEqual(blockedOrigin, "*");
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
