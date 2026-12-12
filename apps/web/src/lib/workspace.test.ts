import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LibraryDocument } from "./documents";
import {
  answerBlocks,
  canAskRetry,
  chatEnabled,
  citationHref,
  composerAction,
  messageAlign,
  processingLabel,
  summaryView,
  maxPdfBytes,
  uploadRejection,
  workspaceColumns,
} from "./workspace";

describe("document workspace", () => {
  it("uses a split layout on a desktop width and stacks on a narrow width", () => {
    assert.equal(workspaceColumns(1280), "split");
    assert.equal(workspaceColumns(390), "stacked");
  });

  it("rejects an empty file, a non-PDF, and an oversized PDF", () => {
    assert.equal(uploadRejection({ name: "notes.pdf", type: "application/pdf", size: 0 }), "The PDF is empty.");
    assert.equal(uploadRejection({ name: "notes.txt", type: "text/plain", size: 20 }), "Only PDF files can be uploaded.");
    assert.equal(uploadRejection({ name: "notes.pdf", type: "application/pdf", size: 21 * 1024 * 1024 }), "This PDF is larger than the upload limit.");
    assert.equal(uploadRejection({ name: "notes.pdf", type: "application/pdf", size: 1200 }), null);
    assert.equal(maxPdfBytes("http://localhost:4000"), 20 * 1024 * 1024);
    assert.equal(maxPdfBytes("https://doc-lens-viral-lens.vercel.app"), 4 * 1024 * 1024);
    assert.equal(
      uploadRejection({ name: "notes.pdf", type: "application/pdf", size: 5 * 1024 * 1024 }, "https://doc-lens-viral-lens.vercel.app"),
      "This PDF is larger than the upload limit.",
    );
  });

  it("shows processing stages, a summary, and keyword pills", () => {
    assert.equal(processingLabel(sample({ status: "processing" })), "Extracting text");
    assert.equal(processingLabel(sample({ status: "uploaded" }), {
      id: "job",
      documentId: "a".repeat(24),
      stage: "extract",
      status: "queued",
      attempt: 0,
      maxAttempts: 3,
      stagesCompleted: [],
      failureCategory: null,
      message: null,
      nextRunAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      recoveryCount: 0,
    }), "Waiting to process");
    assert.equal(processingLabel(sample({ status: "ready" })), "Generating embeddings");
    assert.equal(processingLabel(sample({ status: "ocr_required" })), "OCR required");
    const ready = sample({
      status: "ready",
      embeddingReady: true,
      overview: { status: "ready", summary: "Mileage is reimbursed.", keywords: ["Mileage", "Lodging"] },
    });
    assert.equal(processingLabel(ready), "Ready");
    assert.equal(chatEnabled(ready), true);
    assert.equal(chatEnabled(sample({ status: "ocr_required", embeddingReady: true })), false);
    const view = summaryView(ready);
    assert.equal(view.body, "Mileage is reimbursed.");
    assert.deepEqual(view.keywords, ["Mileage", "Lodging"]);
    assert.equal(summaryView(sample({ status: "ready", embeddingReady: true })).retry, true);
    assert.equal(summaryView(sample({ status: "ready", embeddingReady: true, overview: { status: "failed", summary: null, keywords: ["Mileage"] } })).failed, true);
    const queued = {
      id: "job",
      documentId: "a".repeat(24),
      stage: "extract",
      status: "failed",
      attempt: 1,
      maxAttempts: 3,
      stagesCompleted: [],
      failureCategory: "resource_exhausted",
      message: null,
      nextRunAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
      recoveryCount: 0,
    };
    assert.equal(canAskRetry(queued, false), false);
    assert.equal(canAskRetry({ ...queued, failureCategory: "embedding_provider_error" }, false), true);
  });

  it("places messages, citations, and the composer keyboard actions", () => {
    assert.equal(messageAlign("user"), "end");
    assert.equal(messageAlign("assistant"), "start");
    assert.equal(citationHref(3), "#document-page-3");
    assert.equal(composerAction("Enter", false), "send");
    assert.equal(composerAction("Enter", true), "break");
    assert.equal(composerAction("a", false), "none");
    assert.deepEqual(answerBlocks("Meals are limited.\n\n- Receipts are required\n- Book by the deadline"), [
      { kind: "paragraph", text: "Meals are limited." },
      { kind: "item", text: "Receipts are required" },
      { kind: "item", text: "Book by the deadline" },
    ]);
  });

  it("keeps chat closed while a document is failed", () => {
    const failed = sample({ status: "failed" });
    assert.equal(chatEnabled(failed), false);
    assert.equal(processingLabel(failed), "Processing failed");
    assert.equal(summaryView(failed).body, null);
  });
});

function sample(input: {
  status: LibraryDocument["status"];
  embeddingReady?: boolean;
  overview?: { status: "ready" | "failed"; summary: string | null; keywords: string[] };
}): LibraryDocument {
  return {
    id: "a".repeat(24),
    originalName: "policy.pdf",
    mimeType: "application/pdf",
    size: 100,
    status: input.status,
    pageCount: 2,
    processing: null,
    chunking: input.status === "ready" ? {
      status: "ready",
      chunkCount: 2,
      totalTokens: 20,
      pagesChunked: 2,
      pagesSkipped: 0,
      chunkingVersion: "1",
      encoding: "cl100k_base",
      targetTokens: 800,
      overlapTokens: 120,
      message: null,
    } : null,
    embedding: input.embeddingReady ? {
      status: "ready",
      totalChunks: 2,
      embeddedChunks: 2,
      failedChunks: 0,
      pendingChunks: 0,
      model: "gemini-embedding-001",
      dimensions: 768,
      embeddingVersion: "1",
      embeddedAt: null,
      message: null,
    } : null,
    overview: input.overview ? {
      status: input.overview.status,
      summary: input.overview.summary,
      keywords: input.overview.keywords,
      version: "overview-v1",
      message: input.overview.status === "failed" ? "The document overview could not be created." : null,
      errorCategory: input.overview.status === "failed" ? "resource_exhausted" : null,
    } : null,
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
  };
}
