import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractKeywords } from "../src/modules/documents/document-overview";
import { advanceDocument, chatReady, nextPipelineAction, prepareOwnedDocument, type PipelineDeps } from "../src/modules/documents/document-pipeline";
import type { PublicDocument } from "../src/modules/documents/documents.types";
import { GenerationError } from "../src/services/generation/generation-provider";
import { HttpError } from "../src/utils/http-error";

const documentId = "a".repeat(24);

describe("document pipeline", () => {
  it("runs extraction, chunking, embeddings, and one summary in order", async () => {
    const state = document({ status: "uploaded" });
    const harness = pipeline(state);
    const extracted = await advanceDocument(documentId, harness.deps);
    assert.deepEqual(harness.calls, ["extract"]);
    assert.equal(extracted.continue, true);
    const chunked = await advanceDocument(documentId, harness.deps);
    assert.deepEqual(harness.calls, ["extract", "chunk"]);
    assert.equal(chunked.continue, true);
    const embedded = await advanceDocument(documentId, harness.deps);
    assert.deepEqual(harness.calls, ["extract", "chunk", "embed"]);
    assert.equal(embedded.chatReady, true);
    assert.equal(embedded.continue, true);
    const overview = await advanceDocument(documentId, harness.deps);
    assert.deepEqual(harness.calls, ["extract", "chunk", "embed", "summarize"]);
    assert.equal(overview.document.overview?.status, "ready");
    assert.equal(overview.document.overview?.summary, "Daily meals are limited.");
    assert.equal(overview.document.overview?.keywords.includes("Mileage"), true);
    assert.equal(harness.historyPassed, false);
    assert.equal(harness.outputTokens, 180);
    const again = await advanceDocument(documentId, harness.deps);
    assert.equal(again.action, "stop");
    assert.deepEqual(harness.calls, ["extract", "chunk", "embed", "summarize"]);
  });

  it("does not reprocess a completed document", async () => {
    const harness = pipeline(document({
      status: "ready",
      chunking: { status: "ready" },
      embedding: { status: "ready" },
      overview: { status: "ready", summary: "Stored overview.", keywords: ["Mileage"] },
    }));
    const result = await advanceDocument(documentId, harness.deps);
    assert.equal(result.action, "stop");
    assert.deepEqual(harness.calls, []);
    assert.equal(result.chatReady, true);
  });

  it("stops on quota exhaustion and keeps a summary failure off the embedding result", async () => {
    const quota = pipeline(document({ status: "ready", chunking: { status: "ready" } }), { embedError: new HttpError(429, "Embedding paused because the provider rate limit was reached.") });
    const paused = await advanceDocument(documentId, quota.deps);
    assert.equal(paused.continue, false);
    assert.equal(quota.calls.includes("summarize"), false);
    const summary = pipeline(document({
      status: "ready",
      chunking: { status: "ready" },
      embedding: { status: "ready" },
    }), { summaryError: new GenerationError("resource_exhausted") });
    const failed = await advanceDocument(documentId, summary.deps);
    assert.equal(failed.document.embedding?.status, "ready");
    assert.equal(failed.document.overview?.status, "failed");
    assert.equal(failed.document.overview?.errorCategory, "resource_exhausted");
    assert.equal(failed.chatReady, true);
    assert.equal(failed.continue, false);
    const retried = await advanceDocument(documentId, summary.deps);
    assert.equal(summary.calls.filter((call) => call === "summarize").length, 1);
    assert.equal(retried.action, "stop");
  });

  it("rejects another owner and does not extract an OCR or busy document", async () => {
    const harness = pipeline(document({ status: "uploaded" }));
    await assert.rejects(() => prepareOwnedDocument("b".repeat(24), documentId, async () => null, harness.deps), (error: unknown) => error instanceof HttpError && error.statusCode === 404);
    assert.deepEqual(harness.calls, []);
    const ocr = document({ status: "ocr_required" });
    assert.equal(nextPipelineAction(ocr, false), "stop");
    assert.equal(chatReady(ocr), false);
    const busy = document({ status: "processing" });
    assert.equal(nextPipelineAction(busy, false), "stop");
  });

  it("extracts keywords from the document text", () => {
    const keywords = extractKeywords("Mileage is reimbursed. Mileage claims need receipts. Lodging is separate.");
    assert.equal(keywords[0], "Mileage");
    assert.equal(keywords.includes("Lodging"), true);
  });
});

function pipeline(initial: PublicDocument, options: { embedError?: Error; summaryError?: Error } = {}) {
  let current = initial;
  const calls: string[] = [];
  let historyPassed = false;
  let outputTokens = 0;
  const deps: PipelineDeps = {
    async load() { return current; },
    async extract() {
      calls.push("extract");
      current = { ...current, status: "ready", pageCount: 1 };
      return current;
    },
    async chunk() {
      calls.push("chunk");
      current = { ...current, chunking: readyChunking() };
      return current;
    },
    async embed() {
      calls.push("embed");
      if (options.embedError) throw options.embedError;
      current = { ...current, embedding: readyEmbedding() };
      return { document: current };
    },
    async pages() {
      return [{ text: "Mileage is reimbursed at 67 cents per mile. Lodging is separate." }];
    },
    async claimOverview() {
      if (current.overview?.status === "ready" || current.overview?.status === "processing") return current.overview.status === "ready" ? "ready" : "busy";
      current = { ...current, overview: { status: "processing", summary: null, keywords: [], version: "overview-v1", message: null, errorCategory: null } };
      return "claimed";
    },
    async saveOverview(_id, overview) {
      current = { ...current, overview };
      return current;
    },
    generator: {
      model: "gemini-3.5-flash",
      assertConfigured() {},
      async generate(request) {
        calls.push("summarize");
        historyPassed = request.history !== undefined;
        outputTokens = request.maxOutputTokens;
        if (options.summaryError) throw options.summaryError;
        return { answer: "Daily meals are limited.", insufficientContext: false, citationIds: [], model: "gemini-3.5-flash", usage: null };
      },
    },
  };
  return { deps, calls, get historyPassed() { return historyPassed; }, get outputTokens() { return outputTokens; } };
}

function readyChunking(): NonNullable<PublicDocument["chunking"]> {
  return {
    status: "ready",
    chunkCount: 1,
    totalTokens: 10,
    pagesChunked: 1,
    pagesSkipped: 0,
    chunkingVersion: "1",
    encoding: "cl100k_base",
    targetTokens: 800,
    overlapTokens: 120,
    message: null,
  };
}

function readyEmbedding(): NonNullable<PublicDocument["embedding"]> {
  return {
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
  };
}

function document(overrides: {
  status: PublicDocument["status"];
  chunking?: { status: "ready" };
  embedding?: { status: "ready" };
  overview?: { status: "ready" | "failed"; summary: string; keywords: string[] };
}): PublicDocument {
  return {
    id: documentId,
    originalName: "policy.pdf",
    mimeType: "application/pdf",
    size: 10,
    status: overrides.status,
    pageCount: overrides.status === "uploaded" ? null : 1,
    processing: null,
    chunking: overrides.chunking ? {
      status: overrides.chunking.status,
      chunkCount: 1,
      totalTokens: 10,
      pagesChunked: 1,
      pagesSkipped: 0,
      chunkingVersion: "1",
      encoding: "cl100k_base",
      targetTokens: 800,
      overlapTokens: 120,
      message: null,
    } : null,
    embedding: overrides.embedding ? {
      status: overrides.embedding.status,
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
    overview: overrides.overview ? {
      status: overrides.overview.status,
      summary: overrides.overview.summary,
      keywords: overrides.overview.keywords,
      version: "overview-v1",
      message: null,
      errorCategory: null,
    } : null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}
