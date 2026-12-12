export type DocumentStatus = "uploaded" | "processing" | "ready" | "failed" | "ocr_required";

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

export type EmbeddingStatus = "pending" | "processing" | "ready" | "failed";

export type EmbeddingSummary = {
  status: EmbeddingStatus;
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

export type EmbeddingStatusPayload = {
  document: LibraryDocument;
  embedding: EmbeddingSummary;
};

export type TextChunk = {
  pageNumber: number;
  chunkIndex: number;
  text: string;
  characterCount: number;
  tokenCount: number;
};

export type TextChunkList = {
  document: LibraryDocument;
  chunks: TextChunk[];
  page: number;
  limit: number;
  total: number;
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

export type ProcessingJobView = {
  id: string;
  documentId: string;
  stage: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  stagesCompleted: string[];
  failureCategory: string | null;
  message: string | null;
  nextRunAt: string;
  updatedAt: string;
  recoveryCount: number;
};

export type PrepareResult = {
  document: LibraryDocument;
  action: string;
  continue: boolean;
  chatReady: boolean;
};

export type LibraryDocument = {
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

export type ExtractedPage = {
  pageNumber: number;
  text: string;
  characterCount: number;
  hasExtractableText: boolean;
};

export type ExtractedPageList = {
  document: LibraryDocument;
  pages: ExtractedPage[];
  page: number;
  limit: number;
  total: number;
};

export type DocumentPage = {
  documents: LibraryDocument[];
  page: number;
  limit: number;
  total: number;
};

const statusLabels: Record<DocumentStatus, string> = {
  uploaded: "Uploaded",
  processing: "Processing",
  ready: "Ready",
  failed: "Failed",
  ocr_required: "Needs OCR",
};

export function documentStatusLabel(status: DocumentStatus): string {
  return statusLabels[status];
}

export function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatUploadDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const month = months[date.getMonth()] ?? "Jan";
  return `${date.getDate()} ${month} ${date.getFullYear()}`;
}
