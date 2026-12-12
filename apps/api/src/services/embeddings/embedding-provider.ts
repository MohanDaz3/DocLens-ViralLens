import type { EmbeddingErrorCategory, EmbeddingTask } from "./embedding.types";

const messages: Record<EmbeddingErrorCategory, string> = {
  missing_key: "Embeddings are not configured.",
  auth: "Embeddings are not authorized.",
  rate_limit: "Embedding requests are being rate limited.",
  transient: "The embedding service is temporarily unavailable.",
  invalid: "The embedding request was rejected.",
  malformed: "The embedding response was not a valid vector.",
};

export type ProviderErrorDiagnostics = {
  errorName: string | null;
  status: number | null;
  providerCode: string | null;
  message: string | null;
};

const EMPTY_DIAGNOSTICS: ProviderErrorDiagnostics = {
  errorName: null,
  status: null,
  providerCode: null,
  message: null,
};

export class EmbeddingError extends Error {
  readonly category: EmbeddingErrorCategory;
  readonly retryAfterMs?: number;
  readonly diagnostics: ProviderErrorDiagnostics;
  readonly splitsBatch: boolean;

  constructor(
    category: EmbeddingErrorCategory,
    retryAfterMs?: number,
    diagnostics: ProviderErrorDiagnostics = EMPTY_DIAGNOSTICS,
    splitsBatch = true,
  ) {
    super(messages[category]);
    this.name = "EmbeddingError";
    this.category = category;
    this.retryAfterMs = retryAfterMs;
    this.diagnostics = diagnostics;
    this.splitsBatch = splitsBatch;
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
  const diagnostics = readProviderErrorDiagnostics(error);
  const status = diagnostics.status ?? undefined;
  const retryAfterMs = readRetryAfter(error);
  const classified = (category: EmbeddingErrorCategory, splitsBatch = true) =>
    new EmbeddingError(category, retryAfterMs, diagnostics, splitsBatch);
  if (status === 401 || status === 403) return classified("auth");
  if (status === 429) return classified("rate_limit");
  if (status === 400 || status === 404) return classified("invalid");
  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529
  ) {
    return classified("transient");
  }
  if (isTransientFailure(error)) return classified("transient");
  if (isClientRequestRejection(error)) return classified("invalid", false);
  return classified("transient");
}

export function readProviderErrorDiagnostics(error: unknown): ProviderErrorDiagnostics {
  if (error instanceof EmbeddingError) return error.diagnostics;
  if (!error || typeof error !== "object") return EMPTY_DIAGNOSTICS;
  const record = error as { name?: unknown; code?: unknown; message?: unknown; error?: unknown };
  const errorName = typeof record.name === "string" && record.name.length <= 80 ? record.name : null;
  const parsed = providerDetails(record.message, record.error, record.code);
  return {
    errorName,
    status: readStatus(error) ?? null,
    providerCode: parsed.code,
    message: sanitizeProviderMessage(parsed.text),
  };
}

export function embeddingFailureFields(
  category: EmbeddingErrorCategory | null,
  diagnostics: ProviderErrorDiagnostics | null,
): {
  category: EmbeddingErrorCategory | null;
  errorName: string | null;
  status: number | null;
  providerCode: string | null;
  providerMessage: string | null;
} {
  return {
    category,
    errorName: diagnostics?.errorName ?? null,
    status: diagnostics?.status ?? null,
    providerCode: diagnostics?.providerCode ?? null,
    providerMessage: diagnostics?.message ?? null,
  };
}

export function sanitizeProviderMessage(message: string | null): string | null {
  if (!message) return null;
  let text = message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/((?:api[_-]?key|key|token|authorization)=)[^\s&]+/gi, "$1[redacted]")
    .replace(/\bAIza[0-9A-Za-z\-_]{8,}\b/g, "[redacted]")
    .replace(/\bAQ\.[0-9A-Za-z\-_]{8,}\b/g, "[redacted]");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length > 240) text = `${text.slice(0, 237)}...`;
  return text.length > 0 ? text : null;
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

function isClientRequestRejection(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("message" in error)) return false;
  if (readStatus(error) !== undefined) return false;
  return typeof error.message === "string" && /only supported in .+ mode/i.test(error.message);
}

function providerDetails(
  message: unknown,
  nested: unknown,
  code: unknown,
): { code: string | null; text: string | null } {
  const parsed = typeof message === "string" ? parseErrorBody(message) : null;
  const fromNested = nested && typeof nested === "object" ? bodyFields(nested) : null;
  const directCode = shortCode(code);
  return {
    code: fromNested?.code ?? parsed?.code ?? directCode,
    text: fromNested?.text ?? parsed?.text ?? (typeof message === "string" ? message : null),
  };
}

function parseErrorBody(message: string): { code: string | null; text: string | null } | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const body = "error" in parsed && parsed.error && typeof parsed.error === "object" ? parsed.error : parsed;
    return bodyFields(body);
  } catch {
    return null;
  }
}

function bodyFields(value: object): { code: string | null; text: string | null } {
  const record = value as { message?: unknown; status?: unknown; code?: unknown };
  const statusText = typeof record.status === "string" ? shortCode(record.status) : null;
  return {
    code: statusText ?? shortCode(record.code),
    text: typeof record.message === "string" ? record.message : null,
  };
}

function shortCode(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return trimmed;
}
