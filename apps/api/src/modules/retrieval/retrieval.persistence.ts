import { Types, type PipelineStage } from "mongoose";
import { DocumentChunkModel } from "../../models/document-chunk.model";
import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import {
  MAX_VECTOR_CANDIDATES,
  MAX_VECTOR_RESULTS,
  type RetrievalHit,
  type VectorSearchFailure,
  type VectorSearchRequest,
  type VectorSearchStore,
} from "./retrieval.types";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;

export type VectorSearchStage = {
  $vectorSearch: {
    index: string;
    path: "embedding";
    queryVector: number[];
    numCandidates: number;
    limit: number;
    filter: {
      owner: Types.ObjectId;
      documentId: Types.ObjectId;
    };
  };
};

export type VectorSearchPipeline = [
  VectorSearchStage,
  { $match: { embeddingStatus: "ready" } },
  {
    $project: {
      _id: 1;
      documentId: 1;
      pageNumber: 1;
      chunkIndex: 1;
      text: 1;
      tokenCount: 1;
      score: { $meta: "vectorSearchScore" };
    };
  },
];

export type VectorAggregate = (pipeline: VectorSearchPipeline, timeoutMs: number) => Promise<unknown[]>;

export function clampSearchWindow(limit: number, numCandidates: number): { limit: number; numCandidates: number } {
  const boundedLimit = Math.min(MAX_VECTOR_RESULTS, Math.max(1, Math.floor(limit)));
  const boundedCandidates = Math.min(
    MAX_VECTOR_CANDIDATES,
    Math.max(boundedLimit, Math.floor(numCandidates)),
  );
  return { limit: boundedLimit, numCandidates: boundedCandidates };
}

export function vectorSearchOptions(timeoutMs: number): { maxTimeMS: number } {
  return { maxTimeMS: timeoutMs };
}

// owner and documentId are BSON ObjectIds on documentChunks. The Atlas filter must use that type.
export function buildVectorSearchPipeline(input: {
  indexName: string;
  ownerId: string;
  documentId: string;
  queryVector: number[];
  limit: number;
  numCandidates: number;
}): VectorSearchPipeline {
  const window = clampSearchWindow(input.limit, input.numCandidates);
  return [
    {
      $vectorSearch: {
        index: input.indexName,
        path: "embedding",
        queryVector: input.queryVector,
        numCandidates: window.numCandidates,
        limit: window.limit,
        filter: {
          owner: new Types.ObjectId(input.ownerId),
          documentId: new Types.ObjectId(input.documentId),
        },
      },
    },
    { $match: { embeddingStatus: "ready" } },
    {
      $project: {
        _id: 1,
        documentId: 1,
        pageNumber: 1,
        chunkIndex: 1,
        text: 1,
        tokenCount: 1,
        score: { $meta: "vectorSearchScore" },
      },
    },
  ];
}

export function mapVectorHit(row: unknown, documentId: string): RetrievalHit | null {
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const id = readId(record._id);
  const rowDocumentId = readId(record.documentId);
  if (!id || !rowDocumentId || rowDocumentId.toLowerCase() !== documentId.toLowerCase()) return null;
  if (typeof record.text !== "string" || record.text.trim().length === 0) return null;
  if (!isWholeNumber(record.pageNumber) || record.pageNumber < 1) return null;
  if (!isWholeNumber(record.chunkIndex) || record.chunkIndex < 0) return null;
  if (typeof record.tokenCount !== "number" || !Number.isFinite(record.tokenCount) || record.tokenCount < 1) return null;
  if (typeof record.score !== "number" || !Number.isFinite(record.score)) return null;
  return {
    id,
    documentId: rowDocumentId,
    pageNumber: record.pageNumber,
    chunkIndex: record.chunkIndex,
    text: record.text,
    tokenCount: record.tokenCount,
    score: record.score,
  };
}

export function classifyVectorSearchFailure(error: unknown, indexName: string): VectorSearchFailure {
  const code = readCode(error);
  const codeName = readCodeName(error);
  const message = readMessage(error).toLowerCase();
  const index = indexName.toLowerCase();
  if (code === 50 || codeName === "MaxTimeMSExpired" || message.includes("maxtimemsexpired")) return "timeout";
  const namesIndex =
    message.includes(index) &&
    (message.includes("does not exist") || message.includes("not found") || message.includes("not a valid"));
  const atlasOnly = message.includes("$vectorsearch") && (message.includes("only allowed") || message.includes("not allowed"));
  if (code === 27 || codeName === "IndexNotFound" || namesIndex || atlasOnly) return "missing_index";
  return "database";
}

export function missingVectorIndexMessage(indexName: string): string {
  return `Vector search is not available. Create an Atlas Vector Search index named ${indexName} on the doculens.documentChunks collection. The index needs a 768-dimension cosine vector on embedding and filter fields for owner and documentId. Wait until the index status is Active.`;
}

export function vectorSearchHttpError(category: VectorSearchFailure, indexName: string): HttpError {
  if (category === "missing_index") return new HttpError(503, missingVectorIndexMessage(indexName));
  if (category === "timeout") return new HttpError(504, "Search timed out. Try again.");
  return new HttpError(502, "Search could not be completed.");
}

export async function aggregateVectorSearch(pipeline: VectorSearchPipeline, timeoutMs: number): Promise<unknown[]> {
  const cursor = DocumentChunkModel.aggregate(pipeline as unknown as PipelineStage[]);
  cursor.option(vectorSearchOptions(timeoutMs));
  return cursor.exec();
}

export function createVectorSearchStore(options: {
  indexName: string;
  timeoutMs: number;
  aggregate?: VectorAggregate;
}): VectorSearchStore {
  const aggregate = options.aggregate ?? aggregateVectorSearch;
  return {
    async search(request: VectorSearchRequest) {
      const pipeline = buildVectorSearchPipeline({
        indexName: options.indexName,
        ownerId: request.ownerId,
        documentId: request.documentId,
        queryVector: request.queryVector,
        limit: request.limit,
        numCandidates: request.numCandidates,
      });
      try {
        const rows = await aggregate(pipeline, options.timeoutMs);
        const hits: RetrievalHit[] = [];
        for (const row of rows) {
          const hit = mapVectorHit(row, request.documentId);
          if (hit) hits.push(hit);
        }
        return hits;
      } catch (error: unknown) {
        const category = classifyVectorSearchFailure(error, options.indexName);
        logger.warn({ documentId: request.documentId, category }, "Vector search failed");
        throw vectorSearchHttpError(category, options.indexName);
      }
    },
  };
}

export const mongooseRetrievalReadiness = {
  async countEmbedded(ownerId: string, documentId: string): Promise<number> {
    if (!OBJECT_ID.test(ownerId) || !OBJECT_ID.test(documentId)) return 0;
    return DocumentChunkModel.countDocuments({
      owner: new Types.ObjectId(ownerId),
      documentId: new Types.ObjectId(documentId),
      embeddingStatus: "ready",
    });
  },
};

function readId(value: unknown): string | null {
  if (typeof value === "string" && OBJECT_ID.test(value)) return value;
  if (value && typeof value === "object" && "toHexString" in value) {
    const toHexString = (value as { toHexString?: unknown }).toHexString;
    if (typeof toHexString !== "function") return null;
    const hex = toHexString.call(value);
    return typeof hex === "string" && OBJECT_ID.test(hex) ? hex : null;
  }
  return null;
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function readCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "number" ? code : undefined;
}

function readCodeName(error: unknown): string {
  if (!error || typeof error !== "object" || !("codeName" in error)) return "";
  const codeName = (error as { codeName?: unknown }).codeName;
  return typeof codeName === "string" ? codeName : "";
}

function readMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (!error || typeof error !== "object" || !("message" in error)) return "";
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}
