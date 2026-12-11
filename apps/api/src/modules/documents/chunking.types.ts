import type { ChunkingSummary, ExtractedPage, StoredDocument } from "./documents.types";

export type StoredChunk = {
  pageNumber: number;
  chunkIndex: number;
  text: string;
  characterCount: number;
  tokenCount: number;
};

export type NewChunk = StoredChunk & {
  extractionVersion: string;
  chunkingVersion: string;
};

export interface ChunkRepository {
  replace(ownerId: string, documentId: string, attemptId: string, chunks: NewChunk[]): Promise<void>;
  deleteOwned(ownerId: string, documentId: string): Promise<void>;
  deleteAttempt(ownerId: string, documentId: string, attemptId: string): Promise<void>;
  countAttempt(ownerId: string, documentId: string, attemptId: string): Promise<number>;
  listOwned(
    ownerId: string,
    documentId: string,
    page: number,
    limit: number,
  ): Promise<{ items: StoredChunk[]; total: number }>;
}

export type ChunkSourcePage = ExtractedPage & {
  extractionVersion: string;
};

export interface ChunkPageSource {
  listAll(ownerId: string, documentId: string): Promise<ChunkSourcePage[]>;
}

export interface ChunkDocuments {
  findById(documentId: string): Promise<StoredDocument | null>;
  claim(documentId: string, attemptId: string, chunking: ChunkingSummary): Promise<StoredDocument | null>;
  finish(documentId: string, attemptId: string, chunking: ChunkingSummary): Promise<StoredDocument | null>;
}
