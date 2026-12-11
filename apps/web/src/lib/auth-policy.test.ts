import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canRefreshRequest, unauthenticatedHomeRedirect } from "./auth-policy";

describe("frontend refresh policy", () => {
  it("retries one failed authenticated request after a refresh", () => {
    assert.equal(canRefreshRequest("/api/auth/me", 401, 0), true);
    assert.equal(canRefreshRequest("/api/auth/me", 401, 1), false);
  });

  it("does not refresh login, logout, or refresh calls", () => {
    assert.equal(canRefreshRequest("/api/auth/login", 401, 0), false);
    assert.equal(canRefreshRequest("/api/auth/refresh", 401, 0), false);
    assert.equal(canRefreshRequest("/api/auth/logout", 401, 0), false);
    assert.equal(canRefreshRequest("/api/auth/me", 500, 0), false);
  });

  it("sends an anonymous visitor away from the library", () => {
    assert.equal(unauthenticatedHomeRedirect("loading"), null);
    assert.equal(unauthenticatedHomeRedirect("authenticated"), null);
    assert.equal(unauthenticatedHomeRedirect("anonymous"), "/login");
  });
});
