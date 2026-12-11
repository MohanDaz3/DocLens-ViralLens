import { randomBytes } from "node:crypto";
import type { DocumentStorage } from "../../storage/document-storage";
import { StorageError } from "../../storage/document-storage";
import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import { toPublicDocument } from "./documents.service";
import type { ExtractedPage, ProcessingSummary, PublicDocument } from "./documents.types";
import type { ExtractionDocuments, PageRepository } from "./extraction.types";
import { readBoundedStream } from "./pdf-bytes";
import { EXTRACTION_VERSION, readPdfDocument, type ReadPdfPage } from "./pdf-text";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

const OCR_MESSAGE =
  "No extractable text was found. This PDF may be scanned and needs OCR, which is not available yet.";
const MIXED_MESSAGE = "Some pages have no extractable text and may need OCR.";
const UNREADABLE_MESSAGE = "This PDF could not be read.";

export type PdfReader = (bytes: Uint8Array) => Promise<{ pages: ReadPdfPage[] }>;

export type ExtractionDeps = {
  storage: DocumentStorage;
  documents: ExtractionDocuments;
  pages: PageRepository;
  maxBytes: number;
  readPdf?: PdfReader;
};

// A future worker calls extractDocument with a document id.
// The HTTP route checks ownership before calling it. No Express objects are used here.
export async function extractDocument(documentId: string, deps: ExtractionDeps): Promise<PublicDocument> {
  if (!OBJECT_ID.test(documentId)) {
    throw new HttpError(400, "Invalid document ID.");
  }

  const existing = await deps.documents.findById(documentId);
  if (!existing) {
    throw new HttpError(404, "Document not found.");
  }
  if (existing.storageProvider !== "gridfs") {
    throw new HttpError(
      409,
      "This document is still stored as a local file and has not been migrated to GridFS.",
    );
  }
  if (existing.status === "processing") {
    throw new HttpError(409, "This document is already being processed.");
  }
  if (existing.status === "ready") {
    return toPublicDocument(existing);
  }

  const attemptId = randomBytes(12).toString("hex");
  const claimed = await deps.documents.claim(documentId, attemptId);
  if (!claimed) {
    const current = await deps.documents.findById(documentId);
    if (!current) throw new HttpError(404, "Document not found.");
    if (current.status === "ready") return toPublicDocument(current);
    throw new HttpError(409, "This document is already being processed.");
  }

  try {
    return await completeExtraction(claimed.ownerId, documentId, claimed.storageKey, attemptId, deps);
  } catch (error: unknown) {
    if (error instanceof HttpError && error.statusCode === 409) throw error;
    const message = error instanceof HttpError ? error.message : UNREADABLE_MESSAGE;
    const failed = await failAttempt(claimed.ownerId, documentId, attemptId, deps, message);
    if (error instanceof HttpError && (error.statusCode === 404 || error.statusCode === 413)) {
      throw error;
    }
    logger.error({ reason: error instanceof Error ? error.name : "Error" }, "PDF extraction failed");
    return failed;
  }
}

export function processingMessage(status: PublicDocument["status"]): string {
  if (status === "ocr_required") return "Document needs OCR";
  if (status === "failed") return "Document processing failed";
  if (status === "ready") return "Document processed";
  return "Processing status";
}

async function completeExtraction(
  ownerId: string,
  documentId: string,
  storageKey: string,
  attemptId: string,
  deps: ExtractionDeps,
): Promise<PublicDocument> {
  let stream: Awaited<ReturnType<DocumentStorage["get"]>>;
  try {
    stream = await deps.storage.get(storageKey);
  } catch (error: unknown) {
    if (error instanceof StorageError && error.code === "not_found") {
      throw new HttpError(404, "The original PDF could not be found.");
    }
    throw new HttpError(500, UNREADABLE_MESSAGE);
  }

  const bytes = await readBoundedStream(stream, deps.maxBytes);
  const extracted = await (deps.readPdf ?? readPdfDocument)(bytes);
  const pages = normalizePages(extracted.pages);
  if (pages.length === 0) {
    return failAttempt(ownerId, documentId, attemptId, deps, "This PDF has no pages.");
  }

  const summary = summarize(pages);
  try {
    await deps.pages.replace(
      ownerId,
      documentId,
      attemptId,
      pages.map((page) => ({ ...page, extractionVersion: EXTRACTION_VERSION })),
    );
    const savedCount = await deps.pages.countAttempt(ownerId, documentId, attemptId);
    if (savedCount !== pages.length) {
      return failAttempt(ownerId, documentId, attemptId, deps, "The extracted pages could not be saved.");
    }
  } catch (error: unknown) {
    logger.error({ reason: error instanceof Error ? error.name : "Error" }, "PDF page save failed");
    return failAttempt(ownerId, documentId, attemptId, deps, "The extracted pages could not be saved.");
  }

  const saved = await deps.documents.finish(documentId, attemptId, {
    status: summary.status,
    pageCount: summary.processing.totalPages,
    processing: summary.processing,
  });
  if (!saved) {
    await deps.pages.deleteAttempt(ownerId, documentId, attemptId);
    throw new HttpError(409, "Processing was superseded.");
  }
  return toPublicDocument(saved);
}

async function failAttempt(
  ownerId: string,
  documentId: string,
  attemptId: string,
  deps: ExtractionDeps,
  message: string,
): Promise<PublicDocument> {
  await deps.pages.deleteAttempt(ownerId, documentId, attemptId);
  const saved = await deps.documents.finish(documentId, attemptId, {
    status: "failed",
    pageCount: null,
    processing: emptySummary(message),
  });
  if (!saved) {
    throw new HttpError(409, "Processing was superseded.");
  }
  return toPublicDocument(saved);
}

function normalizePages(pages: ReadPdfPage[]): ExtractedPage[] {
  const ordered = [...pages].sort((left, right) => left.pageNumber - right.pageNumber);
  return ordered.map((page, index) => {
    if (page.pageNumber !== index + 1) {
      throw new HttpError(500, UNREADABLE_MESSAGE);
    }
    const text = page.text.trim();
    return {
      pageNumber: page.pageNumber,
      text,
      characterCount: text.length,
      hasExtractableText: text.length > 0,
    };
  });
}

function summarize(pages: ExtractedPage[]): {
  status: "ready" | "ocr_required";
  processing: ProcessingSummary;
} {
  const pagesWithText = pages.filter((page) => page.hasExtractableText).length;
  const pagesRequiringOcr = pages.filter((page) => !page.hasExtractableText).map((page) => page.pageNumber);
  const processing: ProcessingSummary = {
    totalPages: pages.length,
    pagesWithText,
    pagesWithoutText: pages.length - pagesWithText,
    totalCharacters: pages.reduce((total, page) => total + page.characterCount, 0),
    extractionVersion: EXTRACTION_VERSION,
    pagesRequiringOcr,
    message: null,
  };
  if (pagesWithText === 0) {
    processing.message = OCR_MESSAGE;
    return { status: "ocr_required", processing };
  }
  if (pagesRequiringOcr.length > 0) {
    processing.message = MIXED_MESSAGE;
  }
  return { status: "ready", processing };
}

function emptySummary(message: string): ProcessingSummary {
  return {
    totalPages: 0,
    pagesWithText: 0,
    pagesWithoutText: 0,
    totalCharacters: 0,
    extractionVersion: EXTRACTION_VERSION,
    pagesRequiringOcr: [],
    message,
  };
}
