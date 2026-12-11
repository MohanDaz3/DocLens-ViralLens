import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../../utils/http-error";
import type { DocumentDeps } from "./documents.service";
import { deleteDocument, getDocument, listDocuments, uploadDocument } from "./documents.service";
import { readUploadedFile } from "./documents.upload";
import type { ChunkRepository } from "./chunking.types";
import { chunkDocument, chunkingMessage, type ChunkingDeps } from "./document-chunking.service";
import { embedDocument, getEmbeddingStatus, type EmbeddingDeps } from "./document-embedding.service";
import type { PageRepository } from "./extraction.types";
import { extractDocument, processingMessage, type ExtractionDeps } from "./pdf-extraction.service";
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
        const document = await uploadDocument(ownerId(req), file, deps);
        res.status(201).json({
          success: true,
          message: "Document uploaded",
          data: { document },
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
      const document = await deleteDocument(ownerId(req), id, deps);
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
