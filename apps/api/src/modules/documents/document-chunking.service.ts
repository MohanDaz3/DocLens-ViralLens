import { randomBytes } from "node:crypto";
import type { TiktokenEncoding } from "js-tiktoken";
import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import type { ChunkDocuments, ChunkPageSource, ChunkRepository, ChunkSourcePage, NewChunk } from "./chunking.types";
import { toPublicDocument } from "./documents.service";
import type { ChunkingSummary, PublicDocument } from "./documents.types";
import { CHUNKING_VERSION, chunkPageText, type ChunkConfig } from "./text-chunker";
import { countTokens } from "./tokenizer";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

export type ChunkingOptions = ChunkConfig & {
  encoding: TiktokenEncoding;
  countTokens?: (text: string, encoding: TiktokenEncoding) => number;
};

export type ChunkingDeps = {
  documents: ChunkDocuments;
  pages: ChunkPageSource;
  chunks: ChunkRepository;
  options: ChunkingOptions;
};

// A future worker calls chunkDocument with a document id.
// The HTTP route checks ownership before calling it. No Express objects are used here.
export async function chunkDocument(documentId: string, deps: ChunkingDeps): Promise<PublicDocument> {
  if (!OBJECT_ID.test(documentId)) {
    throw new HttpError(400, "Invalid document ID.");
  }

  const existing = await deps.documents.findById(documentId);
  if (!existing) throw new HttpError(404, "Document not found.");
  assertEligible(existing.status, existing.chunking?.status);

  const attemptId = randomBytes(12).toString("hex");
  const claimed = await deps.documents.claim(documentId, attemptId, processingSummary(deps.options));
  if (!claimed) {
    const current = await deps.documents.findById(documentId);
    if (!current) throw new HttpError(404, "Document not found.");
    if (current.chunking?.status === "processing" || current.status === "processing") {
      throw new HttpError(409, "Sections are already being prepared.");
    }
    throw new HttpError(409, "Extract the PDF before preparing sections.");
  }

  try {
    return await completeChunking(claimed.ownerId, documentId, attemptId, deps);
  } catch (error: unknown) {
    if (error instanceof HttpError && error.statusCode === 409) throw error;
    logger.error({ reason: error instanceof Error ? error.name : "Error" }, "Document chunking failed");
    return failAttempt(claimed.ownerId, documentId, attemptId, deps, "Text sections could not be prepared.");
  }
}

export function chunkingMessage(chunking: ChunkingSummary | null): string {
  if (chunking?.status === "ready") return "Sections prepared";
  if (chunking?.status === "failed") return "Section preparation failed";
  if (chunking?.status === "processing") return "Sections are being prepared";
  return "Chunking status";
}

function assertEligible(status: PublicDocument["status"], chunkingStatus: ChunkingSummary["status"] | undefined): void {
  if (status === "processing") {
    throw new HttpError(409, "This document is still being read.");
  }
  if (chunkingStatus === "processing") {
    throw new HttpError(409, "Sections are already being prepared.");
  }
  if (status !== "ready" && status !== "ocr_required") {
    throw new HttpError(409, "Extract the PDF before preparing sections.");
  }
}

async function completeChunking(
  ownerId: string,
  documentId: string,
  attemptId: string,
  deps: ChunkingDeps,
): Promise<PublicDocument> {
  const pages = await deps.pages.listAll(ownerId, documentId);
  const built = buildChunks(pages, deps.options);
  if (built.chunks.length === 0) {
    return failAttempt(ownerId, documentId, attemptId, deps, "This document has no extractable text to prepare.");
  }

  try {
    await deps.chunks.replace(ownerId, documentId, attemptId, built.chunks);
    const savedCount = await deps.chunks.countAttempt(ownerId, documentId, attemptId);
    if (savedCount !== built.chunks.length) {
      return failAttempt(ownerId, documentId, attemptId, deps, "Text sections could not be saved.");
    }
  } catch (error: unknown) {
    logger.error({ reason: error instanceof Error ? error.name : "Error" }, "Document chunk save failed");
    return failAttempt(ownerId, documentId, attemptId, deps, "Text sections could not be saved.");
  }

  const saved = await deps.documents.finish(documentId, attemptId, built.summary);
  if (!saved) {
    await deps.chunks.deleteAttempt(ownerId, documentId, attemptId);
    throw new HttpError(409, "Chunking was superseded.");
  }
  return toPublicDocument(saved);
}

async function failAttempt(
  ownerId: string,
  documentId: string,
  attemptId: string,
  deps: ChunkingDeps,
  message: string,
): Promise<PublicDocument> {
  await deps.chunks.deleteAttempt(ownerId, documentId, attemptId);
  const saved = await deps.documents.finish(documentId, attemptId, failedSummary(deps.options, message));
  if (!saved) throw new HttpError(409, "Chunking was superseded.");
  return toPublicDocument(saved);
}

export function buildChunks(
  pages: readonly ChunkSourcePage[],
  options: ChunkingOptions,
): { chunks: NewChunk[]; summary: ChunkingSummary } {
  const count = options.countTokens ?? countTokens;
  const chunks: NewChunk[] = [];
  let pagesChunked = 0;
  let pagesSkipped = 0;

  for (const page of [...pages].sort((left, right) => left.pageNumber - right.pageNumber)) {
    if (!page.hasExtractableText || page.text.trim().length === 0) {
      pagesSkipped += 1;
      continue;
    }
    const parts = chunkPageText(page.text, options, (value) => count(value, options.encoding));
    if (parts.length === 0) {
      pagesSkipped += 1;
      continue;
    }
    pagesChunked += 1;
    parts.forEach((part, chunkIndex) => {
      chunks.push({
        pageNumber: page.pageNumber,
        chunkIndex,
        text: part.text,
        characterCount: part.characterCount,
        tokenCount: part.tokenCount,
        extractionVersion: page.extractionVersion,
        chunkingVersion: CHUNKING_VERSION,
      });
    });
  }

  return {
    chunks,
    summary: {
      status: "ready",
      chunkCount: chunks.length,
      totalTokens: chunks.reduce((sum, chunk) => sum + chunk.tokenCount, 0),
      pagesChunked,
      pagesSkipped,
      chunkingVersion: CHUNKING_VERSION,
      encoding: options.encoding,
      targetTokens: options.targetTokens,
      overlapTokens: options.overlapTokens,
      message: pagesSkipped > 0 ? "Some pages had no extractable text and were skipped." : null,
    },
  };
}

function processingSummary(options: ChunkingOptions): ChunkingSummary {
  return {
    status: "processing",
    chunkCount: 0,
    totalTokens: 0,
    pagesChunked: 0,
    pagesSkipped: 0,
    chunkingVersion: CHUNKING_VERSION,
    encoding: options.encoding,
    targetTokens: options.targetTokens,
    overlapTokens: options.overlapTokens,
    message: null,
  };
}

function failedSummary(options: ChunkingOptions, message: string): ChunkingSummary {
  return {
    ...processingSummary(options),
    status: "failed",
    message,
  };
}
