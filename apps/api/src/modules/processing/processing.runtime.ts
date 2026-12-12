import mongoose from "mongoose";
import { DocumentModel } from "../../models/document.model";
import { env } from "../../config/env";
import { createGeminiEmbeddingProvider } from "../../services/embeddings/gemini-embedding.provider";
import { createGeminiGenerationProvider } from "../../services/generation/gemini-generation.provider";
import { mongooseChunkDocuments, mongooseChunkPages, mongooseChunkRepository } from "../documents/chunking.persistence";
import type { PipelineDeps } from "../documents/document-pipeline";
import { mongooseEmbeddingChunks, mongooseEmbeddingDocuments } from "../documents/embedding.persistence";
import { mongooseExtractionDocuments, mongoosePageRepository } from "../documents/extraction.persistence";
import { claimDocumentOverview, saveDocumentOverview } from "../documents/overview.persistence";
import { chunkDocument } from "../documents/document-chunking.service";
import { embedDocument } from "../documents/document-embedding.service";
import { extractDocument } from "../documents/pdf-extraction.service";
import { createDocumentStorage } from "../../storage/create-storage";
import { logger } from "../../utils/logger";
import { runProcessingTick, type WorkerDeps } from "./processing-worker";

export function processingWorkerDeps(): WorkerDeps {
  return {
    now: () => new Date(),
    leaseMs: env.PROCESSING_JOB_LEASE_MS,
    releaseAbandoned,
    pipeline: (job) => pipelineFor(job.ownerId),
    log: (event, fields) => logger.info(fields, event),
  };
}

export async function runProductionTick() {
  return runProcessingTick(processingWorkerDeps());
}

async function releaseAbandoned(documentId: string): Promise<void> {
  if (!mongoose.isValidObjectId(documentId)) return;
  await DocumentModel.updateOne({ _id: documentId, status: "processing" }, { $set: { status: "uploaded" } });
  await DocumentModel.updateOne({ _id: documentId, "chunking.status": "processing" }, { $set: { "chunking.status": "pending" } });
  await DocumentModel.updateOne(
    { _id: documentId, "embedding.status": "processing" },
    { $set: { "embedding.status": "pending", "embedding.message": "Embedding will resume." } },
  );
}

function pipelineFor(ownerId: string): PipelineDeps {
  const storage = createDocumentStorage(env);
  const provider = createGeminiEmbeddingProvider({
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_EMBEDDING_MODEL,
    dimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
    timeoutMs: env.EMBEDDING_TIMEOUT_MS,
  });
  const generator = createGeminiGenerationProvider({
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_GENERATION_MODEL,
    timeoutMs: env.GEMINI_GENERATION_TIMEOUT_MS,
    thinkingBudget: env.GEMINI_THINKING_BUDGET,
    includeThoughts: env.GEMINI_INCLUDE_THOUGHTS,
    maxAttempts: env.GEMINI_GENERATION_MAX_ATTEMPTS,
  });
  return {
    load: async (documentId) => {
      const document = await mongooseExtractionDocuments.findById(documentId);
      if (!document || document.ownerId !== ownerId) return null;
      return document;
    },
    extract: (documentId) => extractDocument(documentId, {
      storage,
      documents: mongooseExtractionDocuments,
      pages: mongoosePageRepository,
      maxBytes: env.MAX_DOCUMENT_SIZE_MB * 1024 * 1024,
    }),
    chunk: (documentId) => chunkDocument(documentId, {
      documents: mongooseChunkDocuments,
      pages: mongooseChunkPages,
      chunks: mongooseChunkRepository,
      options: {
        targetTokens: env.CHUNK_TARGET_TOKENS,
        overlapTokens: env.CHUNK_OVERLAP_TOKENS,
        minTokens: env.CHUNK_MIN_TOKENS,
        encoding: env.CHUNK_ENCODING,
      },
    }),
    embed: (documentId) => embedDocument(documentId, {
      documents: mongooseEmbeddingDocuments,
      chunks: mongooseEmbeddingChunks,
      provider,
      batchSize: env.EMBEDDING_BATCH_SIZE,
      concurrency: env.EMBEDDING_CONCURRENCY,
      batchDelayMs: env.EMBEDDING_BATCH_DELAY_MS,
      maxRetries: env.EMBEDDING_MAX_RETRIES,
    }),
    pages: async (documentId) => (await mongoosePageRepository.listOwned(ownerId, documentId, 1, 12)).items,
    claimOverview: (documentId) => claimDocumentOverview(ownerId, documentId),
    saveOverview: (documentId, overview) => saveDocumentOverview(ownerId, documentId, overview),
    generator,
  };
}
