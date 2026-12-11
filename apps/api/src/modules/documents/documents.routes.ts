import { Router, type RequestHandler } from "express";
import { env } from "../../config/env";
import { requireAuth } from "../../middleware/require-auth";
import { createDocumentStorage } from "../../storage/create-storage";
import type { DocumentStorage } from "../../storage/document-storage";
import { createGeminiEmbeddingProvider } from "../../services/embeddings/gemini-embedding.provider";
import { mongooseChunkDocuments, mongooseChunkPages, mongooseChunkRepository } from "./chunking.persistence";
import type { ChunkRepository } from "./chunking.types";
import { type ChunkingDeps } from "./document-chunking.service";
import { type EmbeddingDeps } from "./document-embedding.service";
import { mongooseEmbeddingChunks, mongooseEmbeddingDocuments } from "./embedding.persistence";
import {
  createChunkHandler,
  createEmbedHandler,
  createEmbeddingStatusHandler,
  createChunkingStatusHandler,
  createChunksHandler,
  createDeleteHandler,
  createDetailHandler,
  createListHandler,
  createPagesHandler,
  createProcessHandler,
  createProcessingStatusHandler,
  createUploadHandler,
} from "./documents.controller";
import { mongooseExtractionDocuments, mongoosePageRepository } from "./extraction.persistence";
import type { ExtractionDeps } from "./pdf-extraction.service";
import type { PageRepository } from "./extraction.types";
import { mongooseDocumentStore, type DocumentStore } from "./documents.store";
import { createPdfUpload } from "./documents.upload";

export type DocumentsRouterDeps = {
  requireAuth: RequestHandler;
  storage: DocumentStorage;
  store: DocumentStore;
  maxBytes: number;
  pages?: PageRepository;
  extraction?: ExtractionDeps;
  chunks?: ChunkRepository;
  chunking?: ChunkingDeps;
  embedding?: EmbeddingDeps;
};

export function createDocumentsRouter(deps?: Partial<DocumentsRouterDeps>): Router {
  const resolved: DocumentsRouterDeps = {
    requireAuth: deps?.requireAuth ?? requireAuth,
    storage: deps?.storage ?? createDocumentStorage(env),
    store: deps?.store ?? mongooseDocumentStore,
    maxBytes: deps?.maxBytes ?? env.MAX_DOCUMENT_SIZE_MB * 1024 * 1024,
  };
  const pages = deps?.pages ?? mongoosePageRepository;
  const chunks = deps?.chunks ?? mongooseChunkRepository;
  const extraction: ExtractionDeps = deps?.extraction ?? {
    storage: resolved.storage,
    documents: mongooseExtractionDocuments,
    pages,
    maxBytes: resolved.maxBytes,
  };
  const embedding: EmbeddingDeps = deps?.embedding ?? {
    documents: mongooseEmbeddingDocuments,
    chunks: mongooseEmbeddingChunks,
    provider: createGeminiEmbeddingProvider({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_EMBEDDING_MODEL,
      dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
      timeoutMs: env.EMBEDDING_TIMEOUT_MS,
    }),
    batchSize: env.EMBEDDING_BATCH_SIZE,
    concurrency: env.EMBEDDING_CONCURRENCY,
    batchDelayMs: env.EMBEDDING_BATCH_DELAY_MS,
    maxRetries: env.EMBEDDING_MAX_RETRIES,
  };
  const chunking: ChunkingDeps = deps?.chunking ?? {
    documents: mongooseChunkDocuments,
    pages: mongooseChunkPages,
    chunks,
    options: {
      targetTokens: env.CHUNK_TARGET_TOKENS,
      overlapTokens: env.CHUNK_OVERLAP_TOKENS,
      minTokens: env.CHUNK_MIN_TOKENS,
      encoding: env.CHUNK_ENCODING,
    },
  };
  const router = Router();
  const documents = { storage: resolved.storage, store: resolved.store, maxBytes: resolved.maxBytes, pages, chunks };

  router.post("/", resolved.requireAuth, createPdfUpload(resolved.maxBytes), createUploadHandler(documents));
  router.get("/", resolved.requireAuth, createListHandler(documents));
  router.post("/:id/process", resolved.requireAuth, createProcessHandler(resolved.store, extraction));
  router.get("/:id/pages", resolved.requireAuth, createPagesHandler(resolved.store, pages));
  router.get("/:id/processing-status", resolved.requireAuth, createProcessingStatusHandler(resolved.store));
  router.post("/:id/embed", resolved.requireAuth, createEmbedHandler(resolved.store, embedding));
  router.get("/:id/embedding-status", resolved.requireAuth, createEmbeddingStatusHandler(resolved.store, embedding));
  router.post("/:id/chunk", resolved.requireAuth, createChunkHandler(resolved.store, chunking));
  router.get("/:id/chunks", resolved.requireAuth, createChunksHandler(resolved.store, chunks));
  router.get("/:id/chunking-status", resolved.requireAuth, createChunkingStatusHandler(resolved.store));
  router.get("/:id", resolved.requireAuth, createDetailHandler(documents));
  router.delete("/:id", resolved.requireAuth, createDeleteHandler(documents));

  return router;
}

export const documentsRouter = createDocumentsRouter();
