import { EmbeddingError, type EmbeddingProvider } from "../../services/embeddings/embedding-provider";
import { embedQuery, type EmbedRetryOptions } from "../../services/embeddings/embedding.service";
import { HttpError } from "../../utils/http-error";
import type { DocumentStore } from "../documents/documents.store";
import type { StoredDocument } from "../documents/documents.types";
import { parseSearchBody } from "./retrieval.validation";
import type { RetrievalResult, VectorSearchStore } from "./retrieval.types";
import { VECTOR_DIMENSIONS } from "./retrieval.types";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

export type RetrievalReadiness = {
  countEmbedded(ownerId: string, documentId: string): Promise<number>;
};

export type RetrievalDeps = {
  documents: Pick<DocumentStore, "findOwned">;
  readiness: RetrievalReadiness;
  provider: EmbeddingProvider;
  vectors: VectorSearchStore;
  maxRetries: number;
  defaultLimit: number;
  maxLimit: number;
  numCandidates: number;
  indexName: string;
  sleep?: EmbedRetryOptions["sleep"];
  random?: EmbedRetryOptions["random"];
};

export type SearchInput = {
  ownerId: string;
  documentId: string;
  query: string;
  limit?: number;
};

// A later answer step can call searchDocumentChunks with an owner id and a document id.
// This function does not read an Express request. The owner id must come from the authenticated user.
export async function searchDocumentChunks(input: SearchInput, deps: RetrievalDeps): Promise<RetrievalResult> {
  if (!OBJECT_ID.test(input.documentId)) throw new HttpError(400, "Invalid document ID.");
  if (!OBJECT_ID.test(input.ownerId)) throw new HttpError(401, "Authentication required.");
  const parsed = parseSearchBody(
    { query: input.query, ...(input.limit === undefined ? {} : { limit: input.limit }) },
    { defaultLimit: deps.defaultLimit, maxLimit: deps.maxLimit },
  );

  const document = await deps.documents.findOwned(input.ownerId, input.documentId);
  if (!document) throw new HttpError(404, "Document not found.");
  const readiness = assertSearchable(document);
  const embedded = await deps.readiness.countEmbedded(input.ownerId, input.documentId);
  if (embedded < 1) throw new HttpError(409, "Generate embeddings before searching this document.");

  if (deps.provider.dimensions !== VECTOR_DIMENSIONS) {
    throw new HttpError(503, "Embeddings are not configured.");
  }
  const vector = await embedSearchQuery(parsed.query, deps);
  if (vector.length !== VECTOR_DIMENSIONS || vector.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
    throw new HttpError(502, "The query could not be embedded.");
  }

  const results = await deps.vectors.search({
    ownerId: input.ownerId,
    documentId: input.documentId,
    queryVector: vector,
    limit: parsed.limit,
    numCandidates: Math.max(deps.numCandidates, parsed.limit),
  });

  return {
    documentId: input.documentId,
    query: parsed.query,
    count: results.length,
    partial: readiness.partial,
    message: readiness.message,
    results,
  };
}

async function embedSearchQuery(query: string, deps: RetrievalDeps): Promise<number[]> {
  try {
    return await embedQuery(query, deps.provider, {
      maxRetries: deps.maxRetries,
      sleep: deps.sleep,
      random: deps.random,
    });
  } catch (error: unknown) {
    throw embeddingHttpError(error);
  }
}

function assertSearchable(document: StoredDocument): { partial: boolean; message: string | null } {
  if (document.status !== "ready" && document.status !== "ocr_required") {
    throw new HttpError(409, "Extract the PDF before searching it.");
  }
  if (document.chunking?.status !== "ready") {
    throw new HttpError(409, "Prepare sections before searching this document.");
  }
  if (document.chunking.chunkCount < 1) {
    throw new HttpError(409, "This document has no sections to search.");
  }
  const embedding = document.embedding;
  const embedded = embedding?.embeddedChunks ?? 0;
  const partial = embedding?.status === "failed" && embedded > 0;
  const ready = embedding?.status === "ready" || partial;
  if (!ready) throw new HttpError(409, "Generate embeddings before searching this document.");
  if (partial) {
    return {
      partial: true,
      message: "Some sections are not embedded yet. Results use the sections that are ready.",
    };
  }
  return { partial: false, message: null };
}

function embeddingHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (!(error instanceof EmbeddingError)) return new HttpError(502, "The query could not be embedded.");
  if (error.category === "missing_key") return new HttpError(503, "Embeddings are not configured.");
  if (error.category === "auth") return new HttpError(503, "Embeddings are not authorized.");
  if (error.category === "rate_limit" || error.category === "transient") {
    return new HttpError(503, "The embedding service is temporarily unavailable.");
  }
  return new HttpError(502, "The query could not be embedded.");
}
