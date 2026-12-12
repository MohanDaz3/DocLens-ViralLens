export type RetrievalHit = {
  id: string;
  documentId: string;
  pageNumber: number;
  chunkIndex: number;
  text: string;
  tokenCount: number;
  score: number;
};

export type RetrievalResult = {
  documentId: string;
  query: string;
  count: number;
  partial: boolean;
  message: string | null;
  results: RetrievalHit[];
};

export type VectorSearchRequest = {
  ownerId: string;
  documentId: string;
  queryVector: number[];
  limit: number;
  numCandidates: number;
};

export interface VectorSearchStore {
  search(request: VectorSearchRequest): Promise<RetrievalHit[]>;
}

export type VectorSearchFailure = "missing_index" | "timeout" | "database";

export const VECTOR_SEARCH_INDEX = "documentChunks_vector";
export const VECTOR_DIMENSIONS = 768;
export const MAX_QUERY_CHARACTERS = 2000;
export const MAX_VECTOR_CANDIDATES = 1000;
export const MAX_VECTOR_RESULTS = 20;
