export const EMBEDDING_VERSION = "1";

export type EmbeddingTask = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

export type EmbeddingChunkStatus = "pending" | "processing" | "ready" | "failed";

export type EmbeddingJobStatus = EmbeddingChunkStatus;

export type EmbeddingErrorCategory =
  | "missing_key"
  | "auth"
  | "rate_limit"
  | "transient"
  | "invalid"
  | "malformed";

export type EmbeddingSummary = {
  status: EmbeddingJobStatus;
  totalChunks: number;
  embeddedChunks: number;
  failedChunks: number;
  pendingChunks: number;
  model: string;
  dimensions: number;
  embeddingVersion: string;
  embeddedAt: string | null;
  message: string | null;
};

export type EmbeddingWorkItem = {
  id: string;
  text: string;
  pageNumber: number;
  chunkIndex: number;
  embeddingStatus: EmbeddingChunkStatus;
};

export type EmbeddingCounts = {
  total: number;
  ready: number;
  failed: number;
  pending: number;
  processing: number;
};
