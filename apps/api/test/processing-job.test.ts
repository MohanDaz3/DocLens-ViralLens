import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PipelineDeps } from "../src/modules/documents/document-pipeline";
import type { PublicDocument } from "../src/modules/documents/documents.types";
import { canRetry, outcomeFromError, retryDelayMs, userProcessingLabel } from "../src/modules/processing/processing-job.logic";
import { runProcessingTick, type WorkerDeps } from "../src/modules/processing/processing-worker";
import type { JobPatch, PublicProcessingJob } from "../src/modules/processing/processing-job.store";
import { HttpError } from "../src/utils/http-error";

const documentId = "a".repeat(24);
const ownerId = "b".repeat(24);

describe("durable processing jobs", () => {
  it("checkpoints extraction and queues chunking without repeating the stage", async () => {
    const store = memoryJob(queued("extract"));
    const tick = await runProcessingTick(worker(store, "extract"));
    assert.equal(tick.outcome, "continued");
    assert.equal(store.job.status, "queued");
    assert.equal(store.job.stage, "chunk");
    assert.deepEqual(store.job.stagesCompleted, ["extract"]);
    assert.equal(store.extracts, 1);
  });

  it("does not let a second worker claim an active lease", async () => {
    const store = memoryJob({ ...queued("embed"), status: "processing", leaseToken: "held" });
    const tick = await runProcessingTick(worker(store, "extract"));
    assert.equal(tick.claimed, false);
    assert.equal(store.job.leaseToken, "held");
    assert.equal(store.extracts, 0);
  });

  it("stops quota retries and completes when the overview fails after embeddings are ready", async () => {
    const quota = memoryJob(queued("embed"));
    const stopped = await runProcessingTick(worker(quota, "quota"));
    assert.equal(stopped.outcome, "failed");
    assert.equal(quota.job.failureCategory, "resource_exhausted");
    assert.equal(canRetry("resource_exhausted", 0, 3), false);
    const overview = memoryJob(queued("overview"));
    const done = await runProcessingTick(worker(overview, "overview"));
    assert.equal(done.outcome, "completed");
    assert.equal(overview.job.status, "completed");
    assert.equal(overview.extracts, 0);
  });

  it("rejects a stale lease completion and keeps a deleted document from being retried", async () => {
    const store = memoryJob(queued("chunk"));
    store.finishToken = "someone-else";
    const tick = await runProcessingTick(worker(store, "conflict"));
    assert.equal(tick.outcome, "stale");
    assert.equal(store.job.status, "processing");
    assert.equal(store.job.failureCategory, null);
    const missing = memoryJob(queued("extract"));
    const deleted = await runProcessingTick(worker(missing, "missing"));
    assert.equal(deleted.outcome, "failed");
    assert.equal(missing.job.failureCategory, "document_deleted");
    assert.equal(canRetry("document_deleted", 0, 3), false);
    assert.equal(retryDelayMs(1, () => 0), 5_000);
    assert.equal(retryDelayMs(3, () => 0), 45_000);
    const removed = outcomeFromError({ statusCode: 404, category: null, attempt: 0, maxAttempts: 3, random: () => 0 });
    assert.equal(removed.type, "fail");
  });

  it("uses visitor labels for queued, embedding, retry, OCR, and ready documents", () => {
    assert.equal(userProcessingLabel({ documentStatus: "uploaded", chatReady: false, jobStatus: "queued", jobStage: "extract" }), "Waiting to process");
    assert.equal(userProcessingLabel({ documentStatus: "ready", chatReady: false, jobStatus: "processing", jobStage: "embed" }), "Generating embeddings");
    assert.equal(userProcessingLabel({ documentStatus: "ready", chatReady: true, jobStatus: "retry_wait", jobStage: "overview" }), "Retry scheduled");
    assert.equal(userProcessingLabel({ documentStatus: "ocr_required", chatReady: false, jobStatus: "failed", jobStage: "extract" }), "OCR required");
    assert.equal(userProcessingLabel({ documentStatus: "ready", chatReady: true, overviewStatus: "failed", jobStatus: "completed", jobStage: "finalize" }), "Ready");
  });
});

function worker(store: ReturnType<typeof memoryJob>, mode: "extract" | "quota" | "overview" | "conflict" | "missing"): WorkerDeps {
  const uploaded = document("uploaded");
  const extracted = document("ready");
  const ready = document("ready", true);
  const pipeline: PipelineDeps = {
    async load() {
      if (mode === "missing") return null;
      if (mode === "overview") return ready;
      return uploaded;
    },
    async extract() {
      store.extracts += 1;
      if (mode === "quota") throw new HttpError(429, "Embedding quota was exhausted.");
      if (mode === "conflict") throw new HttpError(409, "Processing is already running.");
      return extracted;
    },
    async chunk(id) { return this.extract(id); },
    async embed(id) { return { document: await this.extract(id) }; },
    async pages() { return []; },
    async claimOverview() { return "ready"; },
    async saveOverview() { return ready; },
    generator: {
      model: "test",
      assertConfigured() {},
      async generate() {
        return { answer: "", insufficientContext: false, citationIds: [], model: "test", usage: null };
      },
    },
  };
  return {
    now: () => new Date(0),
    leaseMs: 60_000,
    random: () => 0,
    pipeline: () => pipeline,
    jobs: {
      async requeueExpired() { return 0; },
      async claim() { return store.claim(); },
      async finish(id, token, patch) { return store.finish(id, token, patch); },
    },
  };
}

function memoryJob(initial: PublicProcessingJob) {
  const state = {
    job: initial,
    extracts: 0,
    finishToken: "lease-1",
    claim(): PublicProcessingJob | null {
      if (state.job.status !== "queued" && state.job.status !== "retry_wait") return null;
      state.job = { ...state.job, status: "processing", leaseToken: "lease-1" };
      return state.job;
    },
    finish(id: string, token: string, patch: JobPatch): PublicProcessingJob | null {
      if (id !== state.job.id || token !== state.finishToken || state.job.leaseToken !== token) return null;
      state.job = {
        ...state.job,
        status: patch.status,
        stage: patch.stage ?? state.job.stage,
        stagesCompleted: patch.stagesCompleted ?? state.job.stagesCompleted,
        attempt: patch.attempt ?? state.job.attempt,
        failureCategory: patch.failureCategory ?? null,
        message: patch.message ?? null,
        leaseToken: null,
      };
      return state.job;
    },
  };
  return state;
}

function queued(stage: PublicProcessingJob["stage"]): PublicProcessingJob {
  return {
    id: "c".repeat(24),
    documentId,
    ownerId,
    type: "document_processing",
    stage,
    status: "queued",
    attempt: 0,
    maxAttempts: 3,
    startedAt: null,
    completedAt: null,
    nextRunAt: new Date(0).toISOString(),
    failureCategory: null,
    message: null,
    version: "job-v1",
    stagesCompleted: [],
    recoveryCount: 0,
    recovered: false,
    leaseToken: null,
    leaseExpiresAt: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function document(status: PublicDocument["status"], embedded = false): PublicDocument {
  return {
    id: documentId,
    originalName: "manual.pdf",
    mimeType: "application/pdf",
    size: 10,
    status,
    pageCount: 1,
    processing: null,
    chunking: embedded ? {
      status: "ready",
      chunkCount: 1,
      totalTokens: 10,
      pagesChunked: 1,
      pagesSkipped: 0,
      chunkingVersion: "1",
      encoding: "cl100k",
      targetTokens: 500,
      overlapTokens: 50,
      message: null,
    } : null,
    embedding: embedded ? {
      status: "ready",
      totalChunks: 1,
      embeddedChunks: 1,
      failedChunks: 0,
      pendingChunks: 0,
      model: "gemini-embedding-001",
      dimensions: 768,
      embeddingVersion: "1",
      embeddedAt: null,
      message: null,
    } : null,
    overview: embedded ? {
      status: "failed",
      summary: null,
      keywords: ["Battery"],
      version: "overview-v1",
      message: "The document overview could not be created.",
      errorCategory: "unknown",
    } : null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}
