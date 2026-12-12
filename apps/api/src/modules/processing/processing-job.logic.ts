import type { PipelineResult } from "../documents/document-pipeline";

export const JOB_VERSION = "job-v1";
export const JOB_STATUSES = ["queued", "processing", "retry_wait", "completed", "failed", "cancelled"] as const;
export const JOB_STAGES = ["extract", "chunk", "embed", "overview", "finalize"] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];
export type JobStage = (typeof JOB_STAGES)[number];

export type StageOutcome =
  | { type: "continue"; stageCompleted: JobStage; nextStage: JobStage }
  | { type: "complete"; stageCompleted: JobStage | null }
  | { type: "retry"; category: string; message: string; delayMs: number }
  | { type: "fail"; category: string; message: string };

const PERMANENT = new Set(["resource_exhausted", "ocr_required", "invalid_pdf", "document_deleted", "ownership_invalid"]);

export function retryDelayMs(attempt: number, random: () => number): number {
  const base = Math.min(120_000, 5_000 * 3 ** Math.max(0, attempt - 1));
  return base + Math.floor(Math.max(0, Math.min(0.999, random())) * 1_000);
}

export function canRetry(category: string, attempt: number, maxAttempts: number): boolean {
  if (PERMANENT.has(category)) return false;
  return attempt < maxAttempts;
}

export function outcomeFromAdvance(input: {
  result: PipelineResult;
  attempt: number;
  maxAttempts: number;
  random?: () => number;
}): StageOutcome {
  const { result, attempt, maxAttempts } = input;
  const random = input.random ?? Math.random;
  if (result.halted === "quota") {
    return { type: "fail", category: "resource_exhausted", message: "Embedding paused because the provider quota was exhausted." };
  }
  if (result.document.status === "ocr_required") {
    return { type: "fail", category: "ocr_required", message: "This PDF needs OCR before it can be processed." };
  }
  if (result.chatReady && !result.continue) {
    return { type: "complete", stageCompleted: result.action === "stop" ? null : result.action };
  }
  if (result.continue && result.action !== "stop") {
    return { type: "continue", stageCompleted: result.action, nextStage: nextStage(result.action) };
  }
  if (result.halted === "conflict") {
    return retryOrFail("processing_timeout", "Processing was interrupted and can be retried.", attempt, maxAttempts, random);
  }
  if (result.document.status === "failed") {
    return { type: "fail", category: "invalid_pdf", message: result.document.processing?.message ?? "This PDF could not be read." };
  }
  if (result.document.chunking?.status === "failed") {
    return retryOrFail("chunking_failed", "Text sections could not be prepared.", attempt, maxAttempts, random);
  }
  if (result.document.embedding?.status === "failed") {
    const quota = (result.document.embedding.message ?? "").toLowerCase().includes("rate limit");
    if (quota) return { type: "fail", category: "resource_exhausted", message: "Embedding paused because the provider quota was exhausted." };
    return retryOrFail("embedding_provider_error", "Embeddings could not be generated.", attempt, maxAttempts, random);
  }
  if (result.document.overview?.status === "failed" && result.chatReady) {
    return { type: "complete", stageCompleted: "overview" };
  }
  return retryOrFail("extraction_failed", "Document processing could not continue.", attempt, maxAttempts, random);
}

export function outcomeFromError(input: {
  statusCode: number | null;
  category: string | null;
  attempt: number;
  maxAttempts: number;
  random?: () => number;
}): StageOutcome {
  const random = input.random ?? Math.random;
  if (input.statusCode === 404) return { type: "fail", category: "document_deleted", message: "The document is no longer available." };
  if (input.statusCode === 429 || input.category === "resource_exhausted") {
    return { type: "fail", category: "resource_exhausted", message: "The provider quota was exhausted." };
  }
  if (input.statusCode === 503) return retryOrFail("database_unavailable", "Processing could not reach a required service.", input.attempt, input.maxAttempts, random);
  return retryOrFail(input.category ?? "extraction_failed", "Document processing could not continue.", input.attempt, input.maxAttempts, random);
}

export function userProcessingLabel(input: {
  documentStatus: string;
  chatReady: boolean;
  overviewStatus?: string | null;
  jobStatus?: string | null;
  jobStage?: string | null;
}): string {
  if (input.documentStatus === "ocr_required") return "OCR required";
  if (input.jobStatus === "retry_wait") return "Retry scheduled";
  if (input.jobStatus === "failed" || input.jobStatus === "cancelled") return "Processing failed";
  if (input.jobStatus === "queued") return "Waiting to process";
  if (input.jobStage === "overview" && input.jobStatus !== "completed") return "Preparing overview";
  if (input.chatReady) return "Ready";
  if (input.jobStage === "chunk") return "Creating chunks";
  if (input.jobStage === "embed") return "Generating embeddings";
  if (input.jobStage === "extract" || input.documentStatus === "processing") return "Extracting text";
  if (input.jobStatus === "queued" || input.documentStatus === "uploaded") return "Waiting to process";
  return "Waiting to process";
}

function nextStage(action: "extract" | "chunk" | "embed" | "overview"): JobStage {
  if (action === "extract") return "chunk";
  if (action === "chunk") return "embed";
  if (action === "embed") return "overview";
  return "finalize";
}

function retryOrFail(category: string, message: string, attempt: number, maxAttempts: number, random: () => number): StageOutcome {
  if (!canRetry(category, attempt, maxAttempts)) return { type: "fail", category, message };
  return { type: "retry", category, message, delayMs: retryDelayMs(attempt + 1, random) };
}
