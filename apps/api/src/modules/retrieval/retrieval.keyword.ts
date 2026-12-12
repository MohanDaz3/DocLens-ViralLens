import { Types, type PipelineStage } from "mongoose";
import { DocumentChunkModel } from "../../models/document-chunk.model";
import { HttpError } from "../../utils/http-error";
import { logger } from "../../utils/logger";
import { mapVectorHit, vectorSearchOptions } from "./retrieval.persistence";
import type { RetrievalHit } from "./retrieval.types";

export const KEYWORD_SEARCH_INDEX = "documentChunks_text";

export type KeywordSearchRequest = {
  ownerId: string;
  documentId: string;
  query: string;
  limit: number;
};

export interface KeywordSearchStore {
  search(request: KeywordSearchRequest): Promise<RetrievalHit[]>;
}

export type KeywordSearchStage = {
  $search: {
    index: string;
    compound: {
      filter: Array<{ equals: { path: "owner" | "documentId"; value: Types.ObjectId } }>;
      should: Array<Record<string, unknown>>;
      minimumShouldMatch: 1;
    };
  };
};

export type KeywordSearchPipeline = [
  KeywordSearchStage,
  { $match: { embeddingStatus: "ready" } },
  { $limit: number },
  {
    $project: {
      _id: 1;
      documentId: 1;
      pageNumber: 1;
      chunkIndex: 1;
      text: 1;
      tokenCount: 1;
      score: { $meta: "searchScore" };
    };
  },
];

export function keywordIndexDefinition(indexName = KEYWORD_SEARCH_INDEX): { name: string; definition: Record<string, unknown> } {
  return {
    name: indexName,
    definition: {
      mappings: {
        dynamic: false,
        fields: {
          text: { type: "string", analyzer: "lucene.standard" },
          owner: { type: "objectId" },
          documentId: { type: "objectId" },
        },
      },
    },
  };
}

export function buildKeywordSearchPipeline(input: {
  indexName: string;
  ownerId: string;
  documentId: string;
  query: string;
  limit: number;
}): KeywordSearchPipeline {
  const limit = Math.min(20, Math.max(1, Math.floor(input.limit)));
  return [
    {
      $search: {
        index: input.indexName,
        compound: {
          filter: [
            { equals: { path: "owner", value: new Types.ObjectId(input.ownerId) } },
            { equals: { path: "documentId", value: new Types.ObjectId(input.documentId) } },
          ],
          should: [
            { phrase: { query: input.query, path: "text", slop: 0, score: { boost: { value: 5 } } } },
            { text: { query: input.query, path: "text" } },
          ],
          minimumShouldMatch: 1,
        },
      },
    },
    { $match: { embeddingStatus: "ready" } },
    { $limit: limit },
    {
      $project: {
        _id: 1,
        documentId: 1,
        pageNumber: 1,
        chunkIndex: 1,
        text: 1,
        tokenCount: 1,
        score: { $meta: "searchScore" },
      },
    },
  ];
}

export function classifyKeywordSearchFailure(error: unknown, indexName: string): "missing_index" | "timeout" | "database" {
  const code = readCode(error);
  const codeName = readCodeName(error);
  const message = readMessage(error).toLowerCase();
  const index = indexName.toLowerCase();
  if (code === 50 || codeName === "MaxTimeMSExpired" || message.includes("maxtimemsexpired")) return "timeout";
  const namesIndex = message.includes(index) && (message.includes("does not exist") || message.includes("not found") || message.includes("not a valid"));
  const searchOnly = message.includes("$search") && (message.includes("only allowed") || message.includes("not allowed"));
  if (code === 27 || codeName === "IndexNotFound" || namesIndex || searchOnly) return "missing_index";
  return "database";
}

export function missingKeywordIndexMessage(indexName: string): string {
  return `Keyword search is not available. Create an Atlas Search index named ${indexName} on doculens.documentChunks. Map text as a string, and owner and documentId as objectId. Wait until the index status is Active. Questions continue with semantic retrieval until then.`;
}

export function keywordSearchHttpError(category: "missing_index" | "timeout" | "database", indexName: string): HttpError {
  if (category === "missing_index") return new HttpError(503, missingKeywordIndexMessage(indexName));
  if (category === "timeout") return new HttpError(504, "Search timed out. Try again.");
  return new HttpError(502, "Search could not be completed.");
}

export function createKeywordSearchStore(options: {
  indexName: string;
  timeoutMs: number;
  aggregate?: (pipeline: KeywordSearchPipeline, timeoutMs: number) => Promise<unknown[]>;
}): KeywordSearchStore {
  const aggregate = options.aggregate ?? aggregateKeywordSearch;
  return {
    async search(request) {
      const pipeline = buildKeywordSearchPipeline({
        indexName: options.indexName,
        ownerId: request.ownerId,
        documentId: request.documentId,
        query: request.query,
        limit: request.limit,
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
        const category = classifyKeywordSearchFailure(error, options.indexName);
        logger.warn({ documentId: request.documentId, category }, "Keyword search failed");
        throw keywordSearchHttpError(category, options.indexName);
      }
    },
  };
}

async function aggregateKeywordSearch(pipeline: KeywordSearchPipeline, timeoutMs: number): Promise<unknown[]> {
  const cursor = DocumentChunkModel.aggregate(pipeline as unknown as PipelineStage[]);
  cursor.option(vectorSearchOptions(timeoutMs));
  return cursor.exec();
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
