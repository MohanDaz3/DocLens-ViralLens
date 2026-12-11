import type { EmbeddingErrorCategory, EmbeddingTask } from "./embedding.types";

const messages: Record<EmbeddingErrorCategory, string> = {
  missing_key: "Embeddings are not configured.",
  auth: "Embeddings are not authorized.",
  rate_limit: "Embedding requests are being rate limited.",
  transient: "The embedding service is temporarily unavailable.",
  invalid: "The embedding request was rejected.",
  malformed: "The embedding response was not a valid vector.",
};

export class EmbeddingError extends Error {
  readonly category: EmbeddingErrorCategory;
  readonly retryAfterMs?: number;

  constructor(category: EmbeddingErrorCategory, retryAfterMs?: number) {
    super(messages[category]);
    this.name = "EmbeddingError";
    this.category = category;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  assertConfigured(): void;
  embed(task: EmbeddingTask, texts: string[]): Promise<number[][]>;
}

export function assertEmbeddingVector(value: unknown, dimensions: number): number[] {
  if (!Array.isArray(value) || value.length !== dimensions) {
    throw new EmbeddingError("malformed");
  }
  const vector: number[] = [];
  for (const item of value) {
    if (typeof item !== "number" || !Number.isFinite(item)) {
      throw new EmbeddingError("malformed");
    }
    vector.push(item);
  }
  return vector;
}

export function classifyProviderError(error: unknown): EmbeddingError {
  if (error instanceof EmbeddingError) return error;
  const status = readStatus(error);
  const retryAfterMs = readRetryAfter(error);
  if (status === 401 || status === 403) return new EmbeddingError("auth");
  if (status === 429) return new EmbeddingError("rate_limit", retryAfterMs);
  if (status === 400 || status === 404) return new EmbeddingError("invalid");
  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529
  ) {
    return new EmbeddingError("transient", retryAfterMs);
  }
  if (isTransientFailure(error)) return new EmbeddingError("transient", retryAfterMs);
  return new EmbeddingError("transient");
}

function readStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { status?: unknown; statusCode?: unknown };
  if (typeof record.status === "number") return record.status;
  if (typeof record.statusCode === "number") return record.statusCode;
  return undefined;
}

function readRetryAfter(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("headers" in error)) return undefined;
  const headers = (error as { headers?: unknown }).headers;
  if (!headers || typeof headers !== "object" || !("get" in headers)) return undefined;
  const get = (headers as { get?: unknown }).get;
  if (typeof get !== "function") return undefined;
  const raw = get.call(headers, "retry-after");
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.min(Math.max(0, seconds * 1000), 60_000);
  const date = Date.parse(raw);
  if (Number.isNaN(date)) return undefined;
  return Math.min(Math.max(0, date - Date.now()), 60_000);
}

function isTransientFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError" || name === "APIConnectionError") return true;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  return code === "ECONNRESET" || code === "ETIMEDOUT" || code === "ECONNREFUSED" || code === "ENOTFOUND";
}
