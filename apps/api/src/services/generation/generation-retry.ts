import type { GenerationErrorCategory } from "./generation.types";

/** Installed @google/genai generateContent uses p-retry. Its default status list includes 504, and that path does not read Retry-After. Generation keeps SDK attempts at 1 and applies the policy in this file instead. */
export const GENERATION_RETRY_DELAY_MS = 1_000;
export const GENERATION_MIN_ATTEMPT_MS = 1_000;

const RETRYABLE: ReadonlySet<GenerationErrorCategory> = new Set([
  "rate_limit",
  "resource_exhausted",
  "unavailable",
]);

export type RetryAfterInput = {
  retryAfter?: string | null;
  retryAfterMs?: string | null;
  nowMs: number;
};

export type GenerationRetryInput = {
  category: GenerationErrorCategory;
  attempt: number;
  maxAttempts: number;
  remainingMs: number;
  retryAfterMs: number | null;
};

export function parseRetryAfter(input: RetryAfterInput): number | null {
  const milliseconds = finiteDelay(input.retryAfterMs);
  if (milliseconds !== null) return milliseconds;
  const header = input.retryAfter?.trim() ?? "";
  if (header.length === 0) return null;
  if (/^\d+(\.\d+)?$/.test(header)) return Math.ceil(Number(header) * 1000);
  const date = Date.parse(header);
  if (!Number.isFinite(date)) return null;
  return Math.max(0, Math.ceil(date - input.nowMs));
}

export function decideGenerationRetry(input: GenerationRetryInput): { retry: boolean; delayMs: number } {
  if (!RETRYABLE.has(input.category)) return { retry: false, delayMs: 0 };
  if (input.attempt >= input.maxAttempts) return { retry: false, delayMs: 0 };
  const delayMs = input.retryAfterMs ?? GENERATION_RETRY_DELAY_MS;
  if (!Number.isFinite(delayMs) || delayMs < 0) return { retry: false, delayMs: 0 };
  if (delayMs >= input.remainingMs) return { retry: false, delayMs: 0 };
  if (input.remainingMs - delayMs < GENERATION_MIN_ATTEMPT_MS) return { retry: false, delayMs: 0 };
  return { retry: true, delayMs };
}

export function retryAfterFromError(error: unknown): { retryAfter: string | null; retryAfterMs: string | null } {
  if (!error || typeof error !== "object") return { retryAfter: null, retryAfterMs: null };
  const record = error as { headers?: unknown; retryAfter?: unknown; retryAfterMs?: unknown };
  const headers = headerValues(record.headers);
  return {
    retryAfter: text(record.retryAfter) ?? headers.retryAfter,
    retryAfterMs: text(record.retryAfterMs) ?? headers.retryAfterMs,
  };
}

function finiteDelay(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.ceil(parsed);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function headerValues(headers: unknown): { retryAfter: string | null; retryAfterMs: string | null } {
  if (!headers) return { retryAfter: null, retryAfterMs: null };
  if (typeof headers === "object" && headers !== null && "get" in headers && typeof headers.get === "function") {
    const read = headers.get as (name: string) => unknown;
    return {
      retryAfter: text(read.call(headers, "retry-after")),
      retryAfterMs: text(read.call(headers, "retry-after-ms")),
    };
  }
  if (typeof headers !== "object") return { retryAfter: null, retryAfterMs: null };
  const record = headers as Record<string, unknown>;
  return {
    retryAfter: text(record["retry-after"] ?? record["Retry-After"]),
    retryAfterMs: text(record["retry-after-ms"] ?? record["Retry-After-Ms"]),
  };
}
