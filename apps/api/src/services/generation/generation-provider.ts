import type { GenerationErrorCategory, GenerationRequest, GeneratedAnswer } from "./generation.types";

const messages: Record<GenerationErrorCategory, string> = {
  missing_key: "Answer generation is not configured.",
  auth: "Answer generation is not authorized.",
  rate_limit: "Answer generation is being rate limited. Try again shortly.",
  resource_exhausted: "Answer generation is being rate limited. Try again shortly.",
  unavailable: "The answer could not be generated.",
  timeout: "The answer timed out. Try again.",
  safety: "This question could not be answered.",
  malformed: "The answer could not be read.",
  empty: "The answer could not be read.",
  transient: "The answer could not be generated.",
};

export type GenerationDiagnostics = {
  errorName: string | null;
  status: number | null;
  providerCode: string | null;
  message: string | null;
  finishReason: string | null;
  candidateCount: number | null;
};

const EMPTY_DIAGNOSTICS: GenerationDiagnostics = {
  errorName: null,
  status: null,
  providerCode: null,
  message: null,
  finishReason: null,
  candidateCount: null,
};

export class GenerationError extends Error {
  readonly category: GenerationErrorCategory;
  readonly diagnostics: GenerationDiagnostics;

  constructor(category: GenerationErrorCategory, diagnostics: GenerationDiagnostics = EMPTY_DIAGNOSTICS) {
    super(messages[category]);
    this.name = "GenerationError";
    this.category = category;
    this.diagnostics = diagnostics;
  }
}

export interface GenerationProvider {
  readonly model: string;
  assertConfigured(): void;
  generate(request: GenerationRequest): Promise<GeneratedAnswer>;
}

export function classifyGenerationError(error: unknown): GenerationError {
  if (error instanceof GenerationError) return error;
  const diagnostics = readGenerationDiagnostics(error);
  const status = diagnostics.status ?? undefined;
  const name = diagnostics.errorName ?? "";
  const classified = (category: GenerationErrorCategory) => new GenerationError(category, diagnostics);
  if (status === 401 || status === 403) return classified("auth");
  if (status === 408 || status === 504 || diagnostics.providerCode === "DEADLINE_EXCEEDED" || name === "TimeoutError" || name === "AbortError") {
    return classified("timeout");
  }
  if (status === 429 && diagnostics.providerCode === "RESOURCE_EXHAUSTED") return classified("resource_exhausted");
  if (status === 429) return classified("rate_limit");
  if (status === 503 || diagnostics.providerCode === "UNAVAILABLE") return classified("unavailable");
  return classified("transient");
}

export function readGenerationDiagnostics(error: unknown): GenerationDiagnostics {
  if (error instanceof GenerationError) return error.diagnostics;
  if (!error || typeof error !== "object") return EMPTY_DIAGNOSTICS;
  const record = error as {
    name?: unknown;
    message?: unknown;
    code?: unknown;
    finishReason?: unknown;
    candidateCount?: unknown;
  };
  const parsed = providerDetails(record.message, record.code);
  return {
    errorName: typeof record.name === "string" && record.name.length <= 80 ? record.name : null,
    status: readStatus(error) ?? null,
    providerCode: parsed.code,
    message: sanitizeProviderMessage(parsed.text),
    finishReason: typeof record.finishReason === "string" && record.finishReason.length <= 80 ? record.finishReason : null,
    candidateCount: typeof record.candidateCount === "number" && Number.isFinite(record.candidateCount) ? record.candidateCount : null,
  };
}

export function generationFailureFields(error: GenerationError): {
  category: GenerationError["category"];
  errorName: string | null;
  status: number | null;
  providerCode: string | null;
  providerMessage: string | null;
  finishReason: string | null;
  candidateCount: number | null;
} {
  return {
    category: error.category,
    errorName: error.diagnostics.errorName,
    status: error.diagnostics.status,
    providerCode: error.diagnostics.providerCode,
    providerMessage: error.diagnostics.message,
    finishReason: error.diagnostics.finishReason,
    candidateCount: error.diagnostics.candidateCount,
  };
}

export function sanitizeProviderMessage(message: string | null): string | null {
  if (!message) return null;
  const text = message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/((?:api[_-]?key|key|token|authorization)=)[^\s&]+/gi, "$1[redacted]")
    .replace(/\bAIza[0-9A-Za-z\-_]{8,}\b/g, "[redacted]")
    .replace(/\bAQ\.[0-9A-Za-z\-_]{8,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length === 0) return null;
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function readStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { status?: unknown; statusCode?: unknown };
  if (typeof record.status === "number") return record.status;
  if (typeof record.statusCode === "number") return record.statusCode;
  return undefined;
}

function providerDetails(message: unknown, code: unknown): { code: string | null; text: string | null } {
  const direct = shortCode(code);
  if (typeof message !== "string") return { code: direct, text: null };
  const trimmed = message.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object") {
        const body = "error" in parsed && parsed.error && typeof parsed.error === "object" ? parsed.error : parsed;
        const record = body as { message?: unknown; status?: unknown; code?: unknown };
        const statusText = typeof record.status === "string" ? shortCode(record.status) : null;
        return {
          code: statusText ?? shortCode(record.code) ?? direct,
          text: typeof record.message === "string" ? record.message : trimmed,
        };
      }
    } catch {
      return { code: direct, text: message };
    }
  }
  return { code: direct, text: message };
}

function shortCode(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return trimmed;
}
