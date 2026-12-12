import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NextFunction, Request, Response } from "express";
import { parseAuthConfig } from "../src/config/auth";
import { register } from "../src/modules/auth/auth.controller";
import {
  loginUser,
  registerUser,
  toPublicUser,
} from "../src/modules/auth/auth.service";
import { parseRegistration } from "../src/modules/auth/auth.validation";
import type { NewUser, StoredUser, UserStore } from "../src/modules/auth/auth.types";
import { comparePassword, hashPassword } from "../src/modules/auth/password.service";
import { HttpError } from "../src/utils/http-error";

const accessSecret = "a".repeat(40);
const refreshSecret = "b".repeat(40);

function memoryStore(seed: StoredUser[] = []): UserStore & { users: StoredUser[] } {
  const users = [...seed];
  return {
    users,
    async findByEmail(email) {
      return users.find((user) => user.email === email) ?? null;
    },
    async create(input: NewUser) {
      if (users.some((user) => user.email === input.email)) {
        const error = new Error("duplicate") as Error & { code: number };
        error.code = 11000;
        throw error;
      }
      const now = new Date("2026-12-11T00:00:00.000Z");
      const user: StoredUser = {
        id: `user-${users.length + 1}`,
        name: input.name,
        email: input.email,
        passwordHash: input.passwordHash,
        role: "user",
        isActive: true,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
      };
      users.push(user);
      return user;
    },
  };
}

const registration = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  password: "correct-horse-1",
  confirmPassword: "correct-horse-1",
};

describe("authentication configuration", () => {
  it("accepts distinct secrets and default lifetimes", () => {
    const config = parseAuthConfig({
      JWT_ACCESS_SECRET: accessSecret,
      JWT_REFRESH_SECRET: refreshSecret,
    });
    assert.equal(config.accessExpiresIn, "15m");
    assert.equal(config.refreshExpiresIn, "7d");
    assert.equal(config.cookieSameSite, "lax");
    assert.notEqual(config.accessSecret, config.refreshSecret);
  });

  it("uses a secure cross-site refresh cookie on Vercel when SameSite is unset", () => {
    const config = parseAuthConfig({
      JWT_ACCESS_SECRET: accessSecret,
      JWT_REFRESH_SECRET: refreshSecret,
      VERCEL: "1",
    });
    assert.equal(config.cookieSameSite, "none");
    assert.equal(config.cookieSecure, true);
  });

  it("rejects short, placeholder, or identical secrets", () => {
    assert.throws(
      () =>
        parseAuthConfig({
          JWT_ACCESS_SECRET: "short",
          JWT_REFRESH_SECRET: refreshSecret,
        }),
      /at least 32 characters/,
    );
    assert.throws(
      () =>
        parseAuthConfig({
          JWT_ACCESS_SECRET: "replace-with-a-long-random-string-value",
          JWT_REFRESH_SECRET: refreshSecret,
        }),
      /placeholder/,
    );
    assert.throws(
      () =>
        parseAuthConfig({
          JWT_ACCESS_SECRET: accessSecret,
          JWT_REFRESH_SECRET: accessSecret,
        }),
      /must be different/,
    );
  });
});

describe("password hashing", () => {
  it("hashes a password and verifies it without keeping the plaintext", async () => {
    const password = "correct-horse-1";
    const passwordHash = await hashPassword(password);
    assert.notEqual(passwordHash, password);
    assert.equal(await comparePassword(password, passwordHash), true);
    assert.equal(await comparePassword("wrong-password-1", passwordHash), false);
  });
});

describe("registration validation", () => {
  it("normalizes email and name", () => {
    const parsed = parseRegistration({
      ...registration,
      name: "  Ada Lovelace  ",
      email: "  Ada@Example.com  ",
    });
    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.email, "ada@example.com");
      assert.equal(parsed.data.name, "Ada Lovelace");
    }
  });

  it("rejects a weak password and a mismatched confirmation", () => {
    const parsed = parseRegistration({
      ...registration,
      password: "short",
      confirmPassword: "other",
    });
    assert.equal(parsed.success, false);
    if (!parsed.success) {
      assert.ok(parsed.errors.some((error) => error.path === "password"));
      assert.ok(parsed.errors.some((error) => error.path === "confirmPassword"));
    }
  });
});

describe("registration and login", () => {
  it("registers a user without assigning admin or returning secrets", async () => {
    const store = memoryStore();
    let created: NewUser | undefined;
    const recordingStore: UserStore = {
      findByEmail: (email) => store.findByEmail(email),
      async create(input) {
        created = input;
        return store.create(input);
      },
    };

    const user = await registerUser(registration, recordingStore);
    const serialized = JSON.stringify(user);

    assert.equal(user.email, "ada@example.com");
    assert.equal(user.role, "user");
    assert.equal("role" in (created ?? {}), false);
    assert.equal(serialized.includes("passwordHash"), false);
    assert.equal(serialized.includes("refreshTokenHash"), false);
    assert.equal(serialized.includes(registration.password), false);
    assert.equal(await comparePassword(registration.password, created?.passwordHash ?? ""), true);
  });

  it("rejects a duplicate email", async () => {
    const store = memoryStore();
    await registerUser(registration, store);
    await assert.rejects(
      () => registerUser(registration, store),
      (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.statusCode, 409);
        assert.match(error.message, /already exists/);
        return true;
      },
    );
  });

  it("logs in with the correct password", async () => {
    const store = memoryStore();
    const registered = await registerUser(registration, store);
    const loggedIn = await loginUser(
      { email: " Ada@Example.com ", password: registration.password },
      store,
    );
    assert.equal(loggedIn.id, registered.id);
    assert.equal(loggedIn.email, "ada@example.com");
  });

  it("uses the same error for an unknown email and a wrong password", async () => {
    const store = memoryStore();
    await registerUser(registration, store);

    const unknown = await loginFailure(store, {
      email: "missing@example.com",
      password: registration.password,
    });
    const wrong = await loginFailure(store, {
      email: registration.email,
      password: "incorrect-password-1",
    });

    assert.equal(unknown.statusCode, 401);
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.message, wrong.message);
    assert.equal(unknown.message, "Invalid email or password.");
  });

  it("rejects an inactive account only after the password matches", async () => {
    const store = memoryStore();
    const registered = await registerUser(registration, store);
    const stored = store.users[0];
    assert.ok(stored);
    stored.isActive = false;

    await assert.rejects(
      () =>
        loginUser(
          { email: registered.email, password: "incorrect-password-1" },
          store,
        ),
      (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.statusCode, 401);
        return true;
      },
    );

    await assert.rejects(
      () =>
        loginUser(
          { email: registered.email, password: registration.password },
          store,
        ),
      (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.statusCode, 403);
        assert.match(error.message, /inactive/);
        return true;
      },
    );
  });

  it("omits secret fields from a public profile", () => {
    const now = new Date("2026-12-11T00:00:00.000Z");
    const withSecrets: StoredUser = {
      id: "user-1",
      name: "Ada",
      email: "ada@example.com",
      passwordHash: "stored-hash",
      role: "user",
      isActive: true,
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    };
    const profile = toPublicUser(withSecrets);
    const serialized = JSON.stringify(profile);
    assert.equal(serialized.includes("stored-hash"), false);
    assert.equal(serialized.includes("refresh-hash"), false);
    assert.equal(serialized.includes("passwordHash"), false);
    assert.equal(serialized.includes("refreshTokenHash"), false);
  });
});

describe("register route validation", () => {
  it("returns field errors without echoing the password", async () => {
    const password = "distinct-password-value-1";
    let forwarded: unknown;
    const next: NextFunction = (error) => {
      forwarded = error;
    };
    const response = {
      status() {
        return response;
      },
      json() {
        return response;
      },
    };

    await register(
      { body: { name: "Ada", email: "not-an-email", password, confirmPassword: password } } as Request,
      response as unknown as Response,
      next,
    );

    assert.ok(forwarded instanceof HttpError);
    assert.equal(forwarded.statusCode, 400);
    const serialized = JSON.stringify({
      message: forwarded.message,
      errors: forwarded.errors,
    });
    assert.equal(serialized.includes(password), false);
    assert.ok(forwarded.errors.some((error) => error.path === "email"));
  });
});

async function loginFailure(
  store: UserStore,
  input: { email: string; password: string },
): Promise<HttpError> {
  try {
    await loginUser(input, store);
  } catch (error: unknown) {
    assert.ok(error instanceof HttpError);
    return error;
  }
  throw new Error("expected login to fail");
}
