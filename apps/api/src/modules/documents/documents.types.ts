import type { Readable } from "node:stream";
import type { DocumentStatus, StorageProvider } from "../../models/document.model";
import type { EmbeddingSummary } from "../../services/embeddings/embedding.types";

export type { EmbeddingSummary };

export type PublicDocument = {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  status: DocumentStatus;
  pageCount: number | null;
  processing: ProcessingSummary | null;
  chunking: ChunkingSummary | null;
  embedding: EmbeddingSummary | null;
  overview?: DocumentOverview | null;
  createdAt: string;
  updatedAt: string;
};

export type StoredDocument = PublicDocument & {
  ownerId: string;
  storedName: string;
  storageKey: string;
  storageProvider: StorageProvider;
};

export type CreateDocumentInput = {
  ownerId: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  storageKey: string;
  storageProvider: StorageProvider;
  createdAt?: Date;
};

export type DocumentPage = {
  documents: PublicDocument[];
  page: number;
  limit: number;
  total: number;
};

export type IncomingPdf = {
  stream: Readable;
  mimetype: string;
  originalname: string;
  exceededLimit: () => boolean;
};

export type ProcessingSummary = {
  totalPages: number;
  pagesWithText: number;
  pagesWithoutText: number;
  totalCharacters: number;
  extractionVersion: string;
  pagesRequiringOcr: number[];
  message: string | null;
};

export type ChunkingStatus = "pending" | "processing" | "ready" | "failed" | "skipped";

export type ChunkingSummary = {
  status: ChunkingStatus;
  chunkCount: number;
  totalTokens: number;
  pagesChunked: number;
  pagesSkipped: number;
  chunkingVersion: string;
  encoding: string;
  targetTokens: number;
  overlapTokens: number;
  message: string | null;
};

export type OverviewStatus = "pending" | "processing" | "ready" | "failed";

export type DocumentOverview = {
  status: OverviewStatus;
  summary: string | null;
  keywords: string[];
  version: string;
  message: string | null;
  errorCategory: string | null;
};

export type ExtractedPage = {
  pageNumber: number;
  text: string;
  characterCount: number;
  hasExtractableText: boolean;
};
