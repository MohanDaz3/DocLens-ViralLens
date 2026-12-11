import type { DocumentStatus } from "../../models/document.model";
import type { ExtractedPage, ProcessingSummary, StoredDocument } from "./documents.types";

export type NewExtractedPage = ExtractedPage & {
  extractionVersion: string;
};

export type StoredExtractedPage = ExtractedPage;

export interface PageRepository {
  replace(ownerId: string, documentId: string, attemptId: string, pages: NewExtractedPage[]): Promise<void>;
  deleteOwned(ownerId: string, documentId: string): Promise<void>;
  deleteAttempt(ownerId: string, documentId: string, attemptId: string): Promise<void>;
  countAttempt(ownerId: string, documentId: string, attemptId: string): Promise<number>;
  listOwned(
    ownerId: string,
    documentId: string,
    page: number,
    limit: number,
  ): Promise<{ items: StoredExtractedPage[]; total: number }>;
}

export type ExtractionUpdate = {
  status: DocumentStatus;
  pageCount: number | null;
  processing: ProcessingSummary;
};

export interface ExtractionDocuments {
  findById(documentId: string): Promise<StoredDocument | null>;
  claim(documentId: string, attemptId: string): Promise<StoredDocument | null>;
  finish(documentId: string, attemptId: string, update: ExtractionUpdate): Promise<StoredDocument | null>;
}
