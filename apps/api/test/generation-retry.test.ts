import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decideGenerationRetry,
  GENERATION_MIN_ATTEMPT_MS,
  parseRetryAfter,
  retryAfterFromError,
} from "../src/services/generation/generation-retry";

describe("generation retry policy", () => {
  it("parses Retry-After seconds, milliseconds, and HTTP dates", () => {
    const nowMs = Date.parse("2026-12-11T12:00:00.000Z");
    assert.equal(parseRetryAfter({ retryAfter: "2", nowMs }), 2_000);
    assert.equal(parseRetryAfter({ retryAfterMs: "250", nowMs }), 250);
    assert.equal(parseRetryAfter({ retryAfter: "5", retryAfterMs: "250", nowMs }), 250);
    assert.equal(parseRetryAfter({ retryAfter: "Thu, 11 Dec 2026 12:00:03 GMT", nowMs }), 3_000);
    assert.equal(parseRetryAfter({ retryAfter: "not-a-delay", nowMs }), null);
    assert.equal(parseRetryAfter({ retryAfter: null, nowMs }), null);
    const headers = new Headers({ "retry-after": "4", "retry-after-ms": "25" });
    assert.deepEqual(retryAfterFromError({ headers }), { retryAfter: "4", retryAfterMs: "25" });
  });

  it("retries only 429 and 503 when the delay fits the remaining deadline and the attempt bound", () => {
    assert.deepEqual(decideGenerationRetry({
      category: "unavailable",
      attempt: 1,
      maxAttempts: 2,
      remainingMs: 5_000,
      retryAfterMs: 1_000,
    }), { retry: true, delayMs: 1_000 });
    assert.deepEqual(decideGenerationRetry({
      category: "resource_exhausted",
      attempt: 2,
      maxAttempts: 2,
      remainingMs: 20_000,
      retryAfterMs: 0,
    }), { retry: false, delayMs: 0 });
    assert.deepEqual(decideGenerationRetry({
      category: "timeout",
      attempt: 1,
      maxAttempts: 3,
      remainingMs: 20_000,
      retryAfterMs: 0,
    }), { retry: false, delayMs: 0 });
    assert.deepEqual(decideGenerationRetry({
      category: "auth",
      attempt: 1,
      maxAttempts: 3,
      remainingMs: 20_000,
      retryAfterMs: 0,
    }), { retry: false, delayMs: 0 });
    assert.deepEqual(decideGenerationRetry({
      category: "malformed",
      attempt: 1,
      maxAttempts: 3,
      remainingMs: 20_000,
      retryAfterMs: null,
    }), { retry: false, delayMs: 0 });
    assert.deepEqual(decideGenerationRetry({
      category: "unavailable",
      attempt: 1,
      maxAttempts: 2,
      remainingMs: GENERATION_MIN_ATTEMPT_MS - 1,
      retryAfterMs: 0,
    }), { retry: false, delayMs: 0 });
    assert.deepEqual(decideGenerationRetry({
      category: "rate_limit",
      attempt: 1,
      maxAttempts: 2,
      remainingMs: 4_000,
      retryAfterMs: 4_000,
    }), { retry: false, delayMs: 0 });
  });
});
