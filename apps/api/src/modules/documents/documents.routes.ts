import { Router, type RequestHandler } from "express";
import { env } from "../../config/env";
import { vercelUploadBytes } from "../../config/serverless";
import { requireAuth } from "../../middleware/require-auth";
import { createDocumentStorage } from "../../storage/create-storage";
import type { DocumentStorage } from "../../storage/document-storage";
import { createGeminiEmbeddingProvider } from "../../services/embeddings/gemini-embedding.provider";
import { createGeminiGenerationProvider } from "../../services/generation/gemini-generation.provider";
import { createConversationHandlers } from "../conversations/conversation.controller";
import { conversationDeps, createConversationRouter } from "../conversations/conversation.routes";
import { createAskHandler } from "../qa/qa.controller";
import type { QaDeps } from "../qa/qa.service";
import { createKeywordSearchStore } from "../retrieval/retrieval.keyword";
import { createVectorSearchStore, mongooseRetrievalReadiness } from "../retrieval/retrieval.persistence";
import { type RetrievalDeps } from "../retrieval/retrieval.service";
import type { EmbeddingProvider } from "../../services/embeddings/embedding-provider";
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
  createPrepareHandler,
  createProcessingJobHandler,
  createProcessingJobsHandler,
  createProcessHandler,
  createRetryProcessingHandler,
  createCancelProcessingHandler,
  createProcessingStatusHandler,
  createSearchHandler,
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
  retrieval?: RetrievalDeps;
  qa?: QaDeps;
};

export function createDocumentsRouter(deps?: Partial<DocumentsRouterDeps>): Router {
  const resolved: DocumentsRouterDeps = {
    requireAuth: deps?.requireAuth ?? requireAuth,
    storage: deps?.storage ?? createDocumentStorage(env),
    store: deps?.store ?? mongooseDocumentStore,
    maxBytes: deps?.maxBytes ?? vercelUploadBytes(env.MAX_DOCUMENT_SIZE_MB * 1024 * 1024),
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
  const retrieval: RetrievalDeps = deps?.retrieval ?? defaultRetrieval(resolved.store, embedding.provider);
  const qa: QaDeps = deps?.qa ?? defaultQa(retrieval);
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
  router.get("/processing-jobs", resolved.requireAuth, createProcessingJobsHandler());
  router.post("/:id/process", resolved.requireAuth, createProcessHandler(resolved.store, extraction));
  router.post("/:id/prepare", resolved.requireAuth, createPrepareHandler(resolved.store, {
    extraction,
    chunking,
    embedding,
    pages,
    generator: qa.generator,
  }));
  router.get("/:id/pages", resolved.requireAuth, createPagesHandler(resolved.store, pages));
  router.get("/:id/processing-status", resolved.requireAuth, createProcessingStatusHandler(resolved.store));
  router.post("/:id/embed", resolved.requireAuth, createEmbedHandler(resolved.store, embedding));
  router.post("/:id/search", resolved.requireAuth, createSearchHandler(retrieval));
  router.post("/:id/ask", resolved.requireAuth, createAskHandler(qa));
  const conversations = createConversationHandlers({ ...conversationDeps(qa), documents: resolved.store });
  router.post("/:id/conversations", resolved.requireAuth, conversations.create);
  router.get("/:id/conversations", resolved.requireAuth, conversations.list);
  router.get("/:id/embedding-status", resolved.requireAuth, createEmbeddingStatusHandler(resolved.store, embedding));
  router.post("/:id/chunk", resolved.requireAuth, createChunkHandler(resolved.store, chunking));
  router.get("/:id/chunks", resolved.requireAuth, createChunksHandler(resolved.store, chunks));
  router.get("/:id/chunking-status", resolved.requireAuth, createChunkingStatusHandler(resolved.store));
  router.get("/:id/processing-job", resolved.requireAuth, createProcessingJobHandler(resolved.store));
  router.post("/:id/processing-job/retry", resolved.requireAuth, createRetryProcessingHandler(resolved.store));
  router.post("/:id/processing-job/cancel", resolved.requireAuth, createCancelProcessingHandler(resolved.store));
  router.get("/:id", resolved.requireAuth, createDetailHandler(documents));
  router.delete("/:id", resolved.requireAuth, createDeleteHandler(documents));

  return router;
}

export function defaultQa(retrieval: RetrievalDeps): QaDeps {
  return {
    retrieval,
    generator: createGeminiGenerationProvider({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_GENERATION_MODEL,
      timeoutMs: env.GEMINI_GENERATION_TIMEOUT_MS,
      thinkingBudget: env.GEMINI_THINKING_BUDGET,
      includeThoughts: env.GEMINI_INCLUDE_THOUGHTS,
      maxAttempts: env.GEMINI_GENERATION_MAX_ATTEMPTS,
    }),
    maxChunks: env.RAG_MAX_CHUNKS,
    minScore: env.RAG_MIN_SCORE,
    maxContextChars: env.RAG_MAX_CONTEXT_CHARS,
    maxQuestionChars: env.RAG_MAX_QUESTION_CHARS,
    excerptChars: env.RAG_EXCERPT_CHARS,
    numCandidates: env.RAG_NUM_CANDIDATES,
    temperature: env.GEMINI_GENERATION_TEMPERATURE,
    maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
    hybrid: {
      retrieval,
      keywords: createKeywordSearchStore({
        indexName: env.KEYWORD_SEARCH_INDEX,
        timeoutMs: env.VECTOR_SEARCH_TIMEOUT_MS,
      }),
      enabled: env.HYBRID_SEARCH_ENABLED,
      semanticCandidates: env.HYBRID_SEMANTIC_CANDIDATES,
      keywordCandidates: env.HYBRID_KEYWORD_CANDIDATES,
      rrfK: env.HYBRID_RRF_K,
    },
  };
}

function defaultRetrieval(store: DocumentsRouterDeps["store"], provider: EmbeddingProvider): RetrievalDeps {
  return {
    documents: store,
    readiness: mongooseRetrievalReadiness,
    provider,
    vectors: createVectorSearchStore({
      indexName: env.VECTOR_SEARCH_INDEX,
      timeoutMs: env.VECTOR_SEARCH_TIMEOUT_MS,
    }),
    maxRetries: env.EMBEDDING_MAX_RETRIES,
    defaultLimit: env.VECTOR_SEARCH_DEFAULT_LIMIT,
    maxLimit: env.VECTOR_SEARCH_MAX_LIMIT,
    numCandidates: env.VECTOR_SEARCH_NUM_CANDIDATES,
    indexName: env.VECTOR_SEARCH_INDEX,
  };
}

export const documentsRouter = createDocumentsRouter();

export const conversationRouter = createConversationRouter(conversationDeps(defaultQa(defaultRetrieval(
  mongooseDocumentStore,
  createGeminiEmbeddingProvider({
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_EMBEDDING_MODEL,
    dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
    timeoutMs: env.EMBEDDING_TIMEOUT_MS,
  }),
))));
