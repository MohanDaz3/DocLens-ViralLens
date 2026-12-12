import { randomBytes } from "node:crypto";
import { embedTextBatch, type BatchResult, type EmbedRetryOptions } from "../../services/embeddings/embedding.service";
import { embeddingFailureFields, EmbeddingError, type EmbeddingProvider } from "../../services/embeddings/embedding-provider";
import {
  EMBEDDING_VERSION,
  type EmbeddingCounts,
  type EmbeddingErrorCategory,
  type EmbeddingSummary,
  type EmbeddingWorkItem,
} from "../../services/embeddings/embedding.types";
import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import type { EmbeddingChunkStore, EmbeddingDocuments } from "./embedding.persistence";
import { toPublicDocument } from "./documents.service";
import type { PublicDocument } from "./documents.types";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

export type EmbeddingDeps = {
  documents: EmbeddingDocuments;
  chunks: EmbeddingChunkStore;
  provider: EmbeddingProvider;
  batchSize: number;
  concurrency: number;
  batchDelayMs: number;
  maxRetries: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => Date;
  log?: { warn: (fields: Record<string, unknown>, message: string) => void };
};

export type EmbeddingResult = {
  document: PublicDocument;
  embedding: EmbeddingSummary;
};

// A future worker calls embedDocument with a document id.
// The HTTP route checks ownership before calling it. No Express objects are used here.
// A request killed while status is processing stays processing. This service does not reset that row.
export async function embedDocument(documentId: string, deps: EmbeddingDeps): Promise<EmbeddingResult> {
  if (!OBJECT_ID.test(documentId)) throw new HttpError(400, "Invalid document ID.");
  const existing = await deps.documents.findById(documentId);
  if (!existing?.ownerId) throw new HttpError(404, "Document not found.");
  if (existing.chunking?.status !== "ready") {
    throw new HttpError(409, "Prepare sections before generating embeddings.");
  }
  if (existing.embedding?.status === "processing") {
    throw new HttpError(409, "Embeddings are already being generated.");
  }

  try {
    deps.provider.assertConfigured();
  } catch (error: unknown) {
    if (error instanceof EmbeddingError && error.category === "missing_key") {
      throw new HttpError(503, "Embeddings are not configured.");
    }
    throw error;
  }

  const ownerId = existing.ownerId;
  const rows = await deps.chunks.listForEmbedding(ownerId, documentId);
  const needs = rows.filter((row) => row.embeddingStatus !== "ready");
  if (needs.length === 0) {
    const counts = await deps.chunks.counts(ownerId, documentId);
    const summary = buildSummary(counts, deps, null, deps.now?.() ?? new Date());
    const saved = await deps.documents.recordIdle(documentId, summary);
    if (!saved) throw new HttpError(409, "Embeddings are already being generated.");
    return present(saved, summary);
  }

  const attemptId = randomBytes(12).toString("hex");
  const processing = processingSummary(deps, rows.length);
  const claimed = await deps.documents.claim(documentId, attemptId, processing);
  if (!claimed) throw new HttpError(409, "Embeddings are already being generated.");

  await deps.chunks.beginAttempt(ownerId, documentId, needs.map((row) => row.id), attemptId);
  const stopCategory = await embedInBatches(needs, attemptId, ownerId, documentId, deps);
  const counts = await deps.chunks.counts(ownerId, documentId);
  const summary = buildSummary(counts, deps, stopCategory, deps.now?.() ?? new Date());
  const finished = await deps.documents.finish(documentId, attemptId, summary);
  if (!finished) {
    const current = await deps.documents.findById(documentId);
    if (!current) throw new HttpError(404, "Document not found.");
    const live = presentEmbedding(current.embedding, counts, deps.provider.model, deps.provider.dimensions);
    return present(current, live);
  }
  return present(finished, summary);
}

export async function getEmbeddingStatus(documentId: string, deps: Pick<EmbeddingDeps, "documents" | "chunks" | "provider">): Promise<EmbeddingResult> {
  if (!OBJECT_ID.test(documentId)) throw new HttpError(400, "Invalid document ID.");
  const existing = await deps.documents.findById(documentId);
  if (!existing?.ownerId) throw new HttpError(404, "Document not found.");
  const counts = await deps.chunks.counts(existing.ownerId, documentId);
  const embedding = presentEmbedding(existing.embedding, counts, deps.provider.model, deps.provider.dimensions);
  return present(existing, embedding);
}

export function presentEmbedding(
  stored: EmbeddingSummary | null,
  counts: EmbeddingCounts,
  model: string,
  dimensions: number,
): EmbeddingSummary {
  return {
    status: stored?.status ?? "pending",
    totalChunks: counts.total,
    embeddedChunks: counts.ready,
    failedChunks: counts.failed,
    pendingChunks: counts.pending + counts.processing,
    model: stored?.model || model,
    dimensions: stored?.dimensions || dimensions,
    embeddingVersion: stored?.embeddingVersion || EMBEDDING_VERSION,
    embeddedAt: stored?.embeddedAt ?? null,
    message: stored?.message ?? null,
  };
}

async function embedInBatches(
  needs: EmbeddingWorkItem[],
  attemptId: string,
  ownerId: string,
  documentId: string,
  deps: EmbeddingDeps,
): Promise<EmbeddingErrorCategory | null> {
  const batchSize = Math.max(1, deps.batchSize);
  const concurrency = Math.max(1, deps.concurrency);
  const batches = chunkArray(needs, batchSize);
  const retry: EmbedRetryOptions = { maxRetries: deps.maxRetries, sleep: deps.sleep, random: deps.random };
  const warn = deps.log?.warn ?? ((fields, message) => logger.warn(fields, message));
  let stopCategory: EmbeddingErrorCategory | null = null;

  for (let index = 0; index < batches.length; index += concurrency) {
    if (stopCategory) {
      await releaseRows(deps, ownerId, documentId, attemptId, batches.slice(index).flat());
      break;
    }
    const slice = batches.slice(index, index + concurrency);
    const results = await Promise.all(
      slice.map((batch) => embedTextBatch(deps.provider, batch.map((row) => row.text), "RETRIEVAL_DOCUMENT", retry)),
    );
    for (let batchIndex = 0; batchIndex < slice.length; batchIndex += 1) {
      const batch = slice[batchIndex] ?? [];
      const result = results[batchIndex];
      if (!result) continue;
      await applyBatch(batch, result.items, attemptId, ownerId, documentId, deps);
      if (result.stop && result.category) {
        stopCategory = result.category;
        warn({ documentId, ...embeddingFailureFields(result.category, result.diagnostics) }, "Embedding batch stopped");
      } else if (hasProviderDetail(result)) {
        warn({ documentId, ...embeddingFailureFields(result.category, result.diagnostics) }, "Embedding batch failed");
      }
    }
    const more = index + concurrency < batches.length;
    if (!stopCategory && more && deps.batchDelayMs > 0) {
      await (deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms))))(deps.batchDelayMs);
    }
  }
  return stopCategory;
}

async function applyBatch(
  batch: EmbeddingWorkItem[],
  items: { vector: number[] | null; action: "save" | "fail" | "release" }[],
  attemptId: string,
  ownerId: string,
  documentId: string,
  deps: EmbeddingDeps,
): Promise<void> {
  const embeddedAt = deps.now?.() ?? new Date();
  for (let index = 0; index < batch.length; index += 1) {
    const row = batch[index];
    const item = items[index];
    if (!row || !item) continue;
    if (item.action === "save" && item.vector) {
      const saved = await deps.chunks.saveEmbedding(ownerId, documentId, row.id, attemptId, item.vector, {
        model: deps.provider.model,
        dimensions: deps.provider.dimensions,
        embeddingVersion: EMBEDDING_VERSION,
        embeddedAt,
      });
      if (saved === "stale") continue;
      continue;
    }
    if (item.action === "fail") {
      await deps.chunks.markFailed(ownerId, documentId, row.id, attemptId);
      continue;
    }
    await deps.chunks.releaseAttempt(ownerId, documentId, [row.id], attemptId);
  }
}

async function releaseRows(
  deps: EmbeddingDeps,
  ownerId: string,
  documentId: string,
  attemptId: string,
  rows: EmbeddingWorkItem[],
): Promise<void> {
  await deps.chunks.releaseAttempt(ownerId, documentId, rows.map((row) => row.id), attemptId);
}

function processingSummary(deps: EmbeddingDeps, total: number): EmbeddingSummary {
  return {
    status: "processing",
    totalChunks: total,
    embeddedChunks: 0,
    failedChunks: 0,
    pendingChunks: total,
    model: deps.provider.model,
    dimensions: deps.provider.dimensions,
    embeddingVersion: EMBEDDING_VERSION,
    embeddedAt: null,
    message: "Generating embeddings…",
  };
}

function buildSummary(
  counts: EmbeddingCounts,
  deps: EmbeddingDeps,
  stopped: EmbeddingErrorCategory | null,
  now: Date,
): EmbeddingSummary {
  const pending = counts.pending + counts.processing;
  let status: EmbeddingSummary["status"] = "ready";
  let message = "Embeddings are ready.";
  if (counts.total === 0) {
    message = "No sections to embed.";
  } else if (pending > 0) {
    status = "failed";
    message = pauseMessage(stopped);
  } else if (counts.failed > 0 && counts.ready > 0) {
    status = "failed";
    message = "Some sections could not be embedded.";
  } else if (counts.failed > 0) {
    status = "failed";
    message = "Embeddings could not be generated.";
  }
  return {
    status,
    totalChunks: counts.total,
    embeddedChunks: counts.ready,
    failedChunks: counts.failed,
    pendingChunks: pending,
    model: deps.provider.model,
    dimensions: deps.provider.dimensions,
    embeddingVersion: EMBEDDING_VERSION,
    embeddedAt: status === "ready" || status === "failed" ? now.toISOString() : null,
    message,
  };
}

function pauseMessage(stopped: EmbeddingErrorCategory | null): string {
  if (stopped === "auth" || stopped === "missing_key") return "Embeddings are not authorized.";
  if (stopped === "rate_limit") return "Embedding paused because the provider rate limit was reached.";
  if (stopped === "transient") return "The embedding service is temporarily unavailable.";
  if (stopped === "invalid" || stopped === "malformed") return "The embedding request was rejected.";
  return "Embedding paused before every section was embedded.";
}

function hasProviderDetail(result: BatchResult): boolean {
  if (!result.items.some((item) => item.action === "fail")) return false;
  const fields = embeddingFailureFields(result.category, result.diagnostics);
  return Boolean(fields.errorName || fields.status !== null || fields.providerCode || fields.providerMessage);
}

function present(document: Parameters<typeof toPublicDocument>[0], embedding: EmbeddingSummary): EmbeddingResult {
  return {
    document: { ...toPublicDocument(document), embedding },
    embedding,
  };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}
