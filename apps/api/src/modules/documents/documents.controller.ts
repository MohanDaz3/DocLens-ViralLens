import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../../utils/http-error";
import type { DocumentDeps } from "./documents.service";
import { deleteDocument, getDocument, listDocuments, uploadDocument } from "./documents.service";
import { readUploadedFile } from "./documents.upload";
import type { ChunkRepository } from "./chunking.types";
import { chunkDocument, chunkingMessage, type ChunkingDeps } from "./document-chunking.service";
import { embedDocument, getEmbeddingStatus, type EmbeddingDeps } from "./document-embedding.service";
import { searchDocumentChunks, type RetrievalDeps } from "../retrieval/retrieval.service";
import { parseSearchBody } from "../retrieval/retrieval.validation";
import type { PageRepository } from "./extraction.types";
import { extractDocument, processingMessage, type ExtractionDeps } from "./pdf-extraction.service";
import { env } from "../../config/env";
import { isVercelRuntime } from "../../config/serverless";
import { logger } from "../../utils/logger";
import { runProductionTick } from "../processing/processing.runtime";
import { prepareOwnedDocument, workspaceStage, type PipelineDeps } from "./document-pipeline";
import { enqueueDocumentJob, publicJobView, findDocumentJob, listOwnerJobs, retryDocumentJob, retryOverviewJob, cancelDocumentJob, cancelJobsForDeletedDocument } from "../processing/processing-job.store";
import { claimDocumentOverview, saveDocumentOverview } from "./overview.persistence";
import type { GenerationProvider } from "../../services/generation/generation-provider";
import { parseDocumentId, parseListQuery } from "./documents.validation";

function routeParam(req: Request, name: string): string {
  const value = req.params[name];
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function ownerId(req: Request): string {
  const id = req.auth?.id;
  if (!id) {
    throw new HttpError(401, "Authentication required.");
  }
  return id;
}

export function createUploadHandler(deps: DocumentDeps) {
  return async function upload(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const file = readUploadedFile(req);
      if (!file) {
        throw new HttpError(400, "Choose a PDF to upload.");
      }
      try {
        const userId = ownerId(req);
        const document = await uploadDocument(userId, file, deps);
        let job = null;
        try {
          const created = await enqueueDocumentJob(userId, document.id, env.PROCESSING_JOB_MAX_ATTEMPTS);
          job = created ? publicJobView(created) : null;
        } catch (error: unknown) {
          logger.error({ documentId: document.id, reason: error instanceof Error ? error.name : "Error" }, "Processing job was not created");
        }
        res.status(201).json({
          success: true,
          message: "Document uploaded",
          data: { document, job },
        });
      } catch (error: unknown) {
        file.stream.destroy();
        throw error;
      }
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createListHandler(deps: Pick<DocumentDeps, "store">) {
  return async function list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = parseListQuery(req.query);
      const page = await listDocuments(ownerId(req), query.page, query.limit, deps.store);
      res.status(200).json({
        success: true,
        message: "Documents loaded",
        data: page,
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createDetailHandler(deps: Pick<DocumentDeps, "store">) {
  return async function detail(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const document = await getDocument(ownerId(req), id, deps.store);
      res.status(200).json({
        success: true,
        message: "Document loaded",
        data: { document },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createDeleteHandler(
  deps: Pick<DocumentDeps, "storage" | "store"> & {
    pages: Pick<PageRepository, "deleteOwned">;
    chunks: Pick<ChunkRepository, "deleteOwned">;
  },
) {
  return async function remove(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const userId = ownerId(req);
      const document = await deleteDocument(userId, id, deps);
      try {
        await cancelJobsForDeletedDocument(userId, id);
      } catch (error: unknown) {
        logger.error({ documentId: id, reason: error instanceof Error ? error.name : "Error" }, "Processing job was not cancelled");
      }
      res.status(200).json({
        success: true,
        message: "Document deleted",
        data: { document },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createProcessHandler(store: Pick<DocumentDeps, "store">["store"], extraction: ExtractionDeps) {
  return async function processDocument(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const owned = await store.findOwned(ownerId(req), id);
      if (!owned) {
        throw new HttpError(404, "Document not found.");
      }
      const document = await extractDocument(id, extraction);
      res.status(200).json({
        success: true,
        message: processingMessage(document.status),
        data: { document },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createPagesHandler(store: Pick<DocumentDeps, "store">["store"], pages: PageRepository) {
  return async function listPages(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const userId = ownerId(req);
      const document = await getDocument(userId, id, store);
      const query = parseListQuery(req.query);
      const listed = await pages.listOwned(userId, id, query.page, query.limit);
      res.status(200).json({
        success: true,
        message: "Pages loaded",
        data: {
          document,
          pages: listed.items,
          page: query.page,
          limit: query.limit,
          total: listed.total,
        },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createProcessingJobsHandler() {
  return async function listJobs(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (isVercelRuntime()) {
        try {
          await runProductionTick();
        } catch (error: unknown) {
          logger.error({ reason: error instanceof Error ? error.name : "Error" }, "Processing tick failed");
        }
      }
      const jobs = await listOwnerJobs(ownerId(req));
      res.status(200).json({ success: true, message: "Processing jobs", data: { jobs: jobs.map(publicJobView) } });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createProcessingJobHandler(store: Pick<DocumentDeps, "store">["store"]) {
  return async function jobStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const userId = ownerId(req);
      const owned = await store.findOwned(userId, id);
      if (!owned) throw new HttpError(404, "Document not found.");
      const job = await findDocumentJob(userId, id);
      res.status(200).json({ success: true, message: "Processing status", data: { job: job ? publicJobView(job) : null } });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createRetryProcessingHandler(store: Pick<DocumentDeps, "store">["store"]) {
  return async function retry(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const userId = ownerId(req);
      const owned = await store.findOwned(userId, id);
      if (!owned) throw new HttpError(404, "Document not found.");
      const now = new Date();
      const job = await retryDocumentJob(userId, id, now) ?? await retryOverviewJob(userId, id, env.PROCESSING_JOB_MAX_ATTEMPTS, now);
      if (!job) throw new HttpError(409, "This document cannot be retried.");
      res.status(200).json({ success: true, message: "Processing queued", data: { job: publicJobView(job) } });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createCancelProcessingHandler(store: Pick<DocumentDeps, "store">["store"]) {
  return async function cancel(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const userId = ownerId(req);
      const owned = await store.findOwned(userId, id);
      if (!owned) throw new HttpError(404, "Document not found.");
      const job = await cancelDocumentJob(userId, id, new Date());
      if (!job) throw new HttpError(409, "This processing job cannot be cancelled.");
      res.status(200).json({ success: true, message: "Processing cancelled", data: { job: publicJobView(job) } });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createPrepareHandler(
  store: Pick<DocumentDeps, "store">["store"],
  stages: {
    extraction: ExtractionDeps;
    chunking: ChunkingDeps;
    embedding: EmbeddingDeps;
    pages: PageRepository;
    generator: GenerationProvider;
  },
) {
  return async function prepare(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const userId = ownerId(req);
      const retry = req.body?.retry === true;
      const deps: PipelineDeps = {
        load: async (documentId) => store.findOwned(userId, documentId),
        extract: (documentId) => extractDocument(documentId, stages.extraction),
        chunk: (documentId) => chunkDocument(documentId, stages.chunking),
        embed: (documentId) => embedDocument(documentId, stages.embedding),
        pages: async (documentId) => (await stages.pages.listOwned(userId, documentId, 1, 12)).items,
        claimOverview: (documentId) => claimDocumentOverview(userId, documentId),
        saveOverview: (documentId, overview) => saveDocumentOverview(userId, documentId, overview),
        generator: stages.generator,
      };
      const result = await prepareOwnedDocument(userId, id, store.findOwned, deps, retry);
      res.status(200).json({
        success: true,
        message: workspaceStage(result.document),
        data: result,
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createEmbedHandler(store: Pick<DocumentDeps, "store">["store"], embedding: EmbeddingDeps) {
  return async function embed(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const owned = await store.findOwned(ownerId(req), id);
      if (!owned) throw new HttpError(404, "Document not found.");
      const result = await embedDocument(id, embedding);
      res.status(200).json({
        success: true,
        message: result.embedding.message ?? "Embeddings updated",
        data: result,
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createEmbeddingStatusHandler(store: Pick<DocumentDeps, "store">["store"], embedding: EmbeddingDeps) {
  return async function embeddingStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const owned = await store.findOwned(ownerId(req), id);
      if (!owned) throw new HttpError(404, "Document not found.");
      const result = await getEmbeddingStatus(id, embedding);
      res.status(200).json({
        success: true,
        message: "Embedding status",
        data: result,
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createSearchHandler(retrieval: RetrievalDeps) {
  return async function search(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const body = parseSearchBody(req.body, {
        defaultLimit: retrieval.defaultLimit,
        maxLimit: retrieval.maxLimit,
      });
      const result = await searchDocumentChunks(
        {
          ownerId: ownerId(req),
          documentId: id,
          query: body.query,
          limit: body.limit,
        },
        retrieval,
      );
      res.status(200).json({
        success: true,
        message: result.count === 0 ? "No matching sections" : "Matching sections",
        data: result,
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createChunkHandler(store: Pick<DocumentDeps, "store">["store"], chunking: ChunkingDeps) {
  return async function chunk(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const owned = await store.findOwned(ownerId(req), id);
      if (!owned) throw new HttpError(404, "Document not found.");
      const document = await chunkDocument(id, chunking);
      res.status(200).json({
        success: true,
        message: chunkingMessage(document.chunking),
        data: { document },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createChunksHandler(store: Pick<DocumentDeps, "store">["store"], chunks: ChunkRepository) {
  return async function listChunks(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const userId = ownerId(req);
      const document = await getDocument(userId, id, store);
      const query = parseListQuery(req.query);
      const listed = await chunks.listOwned(userId, id, query.page, query.limit);
      res.status(200).json({
        success: true,
        message: "Sections loaded",
        data: {
          document,
          chunks: listed.items,
          page: query.page,
          limit: query.limit,
          total: listed.total,
        },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createChunkingStatusHandler(store: Pick<DocumentDeps, "store">["store"]) {
  return async function chunkingStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const document = await getDocument(ownerId(req), id, store);
      res.status(200).json({
        success: true,
        message: "Chunking status",
        data: {
          document,
          chunking: document.chunking,
        },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}

export function createProcessingStatusHandler(store: Pick<DocumentDeps, "store">["store"]) {
  return async function processingStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = parseDocumentId(routeParam(req, "id"));
      const document = await getDocument(ownerId(req), id, store);
      res.status(200).json({
        success: true,
        message: "Processing status",
        data: { document },
      });
    } catch (error: unknown) {
      next(error);
    }
  };
}
