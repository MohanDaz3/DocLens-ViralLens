import type { DocumentStorage } from "../../storage/document-storage";
import { StorageError } from "../../storage/document-storage";
import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import { mongooseDocumentStore, type DocumentStore } from "./documents.store";
import type { DocumentPage as DocumentList, IncomingPdf, PublicDocument, StoredDocument } from "./documents.types";
import type { ChunkRepository } from "./chunking.types";
import type { PageRepository } from "./extraction.types";
import { openPdfStream, sanitizeOriginalName } from "./documents.validation";

export type DocumentDeps = {
  storage: DocumentStorage;
  store: DocumentStore;
  maxBytes: number;
};

export function toPublicDocument(document: StoredDocument): PublicDocument {
  return {
    id: document.id,
    originalName: document.originalName,
    mimeType: document.mimeType,
    size: document.size,
    status: document.status,
    pageCount: document.pageCount,
    processing: document.processing,
    chunking: document.chunking,
    embedding: document.embedding,
    overview: document.overview ?? null,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export async function uploadDocument(
  ownerId: string,
  file: IncomingPdf,
  deps: DocumentDeps,
): Promise<PublicDocument> {
  if (file.mimetype !== "application/pdf") {
    file.stream.resume();
    throw new HttpError(415, "Only PDF files can be uploaded.");
  }

  const originalName = sanitizeOriginalName(file.originalname);
  const existing = await deps.store.findByName(ownerId, originalName);
  if (existing) {
    file.stream.resume();
    throw new HttpError(409, "A document with this name is already in your library.");
  }
  let source: Awaited<ReturnType<typeof openPdfStream>>;
  try {
    source = await openPdfStream(file.stream, deps.maxBytes);
  } catch (error: unknown) {
    file.stream.destroy();
    throw error;
  }

  let saved: { storageKey: string; storedName: string; size: number } | undefined;
  try {
    saved = await deps.storage.save({
      stream: source,
      filename: originalName,
      contentType: "application/pdf",
    });
  } catch (error: unknown) {
    if (error instanceof HttpError) throw error;
    logStorageFailure(error);
    throw new HttpError(500, "The document could not be stored.");
  }

  if (file.exceededLimit() || saved.size > deps.maxBytes) {
    await removeStoredFile(deps, saved.storageKey);
    throw new HttpError(413, "This PDF is larger than the upload limit.");
  }
  if (saved.size <= 0) {
    await removeStoredFile(deps, saved.storageKey);
    throw new HttpError(400, "The PDF is empty.");
  }

  try {
    const record = await deps.store.create({
      ownerId,
      originalName,
      storedName: saved.storedName,
      mimeType: "application/pdf",
      size: saved.size,
      storageKey: saved.storageKey,
      storageProvider: deps.storage.provider,
    });
    return toPublicDocument(record);
  } catch (error: unknown) {
    try {
      await deps.storage.delete(saved.storageKey);
    } catch (cleanup: unknown) {
      logger.error({ storageKey: saved.storageKey }, "Stored file cleanup failed");
      logStorageFailure(cleanup);
    }
    if (error instanceof HttpError) throw error;
    throw new HttpError(500, "The document could not be saved.");
  }
}

export async function listDocuments(
  ownerId: string,
  page: number,
  limit: number,
  store: DocumentStore = mongooseDocumentStore,
): Promise<DocumentList> {
  const result = await store.list(ownerId, page, limit);
  return {
    documents: result.items.map((item) => toPublicDocument(item)),
    page,
    limit,
    total: result.total,
  };
}

export async function getDocument(
  ownerId: string,
  documentId: string,
  store: DocumentStore = mongooseDocumentStore,
): Promise<PublicDocument> {
  const document = await store.findOwned(ownerId, documentId);
  if (!document) {
    throw new HttpError(404, "Document not found.");
  }
  return toPublicDocument(document);
}

export async function deleteDocument(
  ownerId: string,
  documentId: string,
  deps: Pick<DocumentDeps, "storage" | "store"> & {
    pages: Pick<PageRepository, "deleteOwned">;
    chunks: Pick<ChunkRepository, "deleteOwned">;
  },
): Promise<PublicDocument> {
  const document = await deps.store.findOwned(ownerId, documentId);
  if (!document) {
    throw new HttpError(404, "Document not found.");
  }
  if (document.storageProvider !== "gridfs") {
    throw new HttpError(
      409,
      "This document is still stored as a local file and has not been migrated to GridFS.",
    );
  }

  try {
    await deps.storage.delete(document.storageKey);
  } catch (error: unknown) {
    if (!(error instanceof StorageError && error.code === "not_found")) {
      logStorageFailure(error);
      throw new HttpError(502, "The file could not be deleted. The library record was kept.");
    }
  }

  try {
    await deps.chunks.deleteOwned(ownerId, documentId);
  } catch (error: unknown) {
    logStorageFailure(error);
    throw new HttpError(500, "The file was removed, but the text sections could not be deleted.");
  }

  try {
    await deps.pages.deleteOwned(ownerId, documentId);
  } catch (error: unknown) {
    logStorageFailure(error);
    throw new HttpError(500, "The file was removed, but the extracted pages could not be deleted.");
  }

  try {
    const removed = await deps.store.removeOwned(ownerId, documentId);
    if (!removed) {
      throw new HttpError(404, "Document not found.");
    }
  } catch (error: unknown) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(500, "The file was removed, but the library record could not be deleted.");
  }

  return toPublicDocument(document);
}

async function removeStoredFile(deps: Pick<DocumentDeps, "storage">, storageKey: string): Promise<void> {
  try {
    await deps.storage.delete(storageKey);
  } catch (cleanup: unknown) {
    logger.error({ storageKey }, "Stored file cleanup failed");
    logStorageFailure(cleanup);
  }
}

function logStorageFailure(error: unknown): void {
  const reason = error instanceof Error ? error.name : "StorageError";
  logger.error({ reason }, "Document storage operation failed");
}
