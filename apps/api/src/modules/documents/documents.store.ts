import mongoose from "mongoose";
import { DocumentModel, type DocumentStatus, type StorageProvider } from "../../models/document.model";
import type { ChunkingSummary, CreateDocumentInput, DocumentOverview, EmbeddingSummary, ProcessingSummary, StoredDocument } from "./documents.types";

export interface DocumentStore {
  create(input: CreateDocumentInput): Promise<StoredDocument>;
  list(ownerId: string, page: number, limit: number): Promise<{ items: StoredDocument[]; total: number }>;
  findOwned(ownerId: string, documentId: string): Promise<StoredDocument | null>;
  findByName(ownerId: string, originalName: string): Promise<StoredDocument | null>;
  removeOwned(ownerId: string, documentId: string): Promise<StoredDocument | null>;
}

export const mongooseDocumentStore: DocumentStore = {
  async create(input) {
    const document = await DocumentModel.create({
      owner: input.ownerId,
      originalName: input.originalName,
      storedName: input.storedName,
      mimeType: input.mimeType,
      size: input.size,
      storageKey: input.storageKey,
      storageProvider: input.storageProvider,
    });
    return toStoredDocument(document);
  },

  async list(ownerId, page, limit) {
    const filter = { owner: ownerId };
    const [items, total] = await Promise.all([
      DocumentModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      DocumentModel.countDocuments(filter),
    ]);
    return { items: items.map((item) => toStoredDocument(item)), total };
  },

  async findOwned(ownerId, documentId) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOne({ _id: documentId, owner: ownerId });
    return document ? toStoredDocument(document) : null;
  },

  async findByName(ownerId, originalName) {
    const document = await DocumentModel.findOne({ owner: ownerId, originalName });
    return document ? toStoredDocument(document) : null;
  },

  async removeOwned(ownerId, documentId) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOneAndDelete({ _id: documentId, owner: ownerId });
    return document ? toStoredDocument(document) : null;
  },
};

export function toStoredDocument(document: {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  status: DocumentStatus;
  pageCount?: number | null;
  processing?: unknown;
  chunking?: unknown;
  embedding?: unknown;
  overview?: unknown;
  createdAt: Date;
  updatedAt: Date;
  owner: { toString(): string };
  storedName: string;
  storageKey: string;
  storageProvider: StorageProvider;
  get?(path: string): unknown;
}): StoredDocument {
  const pageCount = readPageCount(document);
  return {
    id: document.id,
    ownerId: document.owner.toString(),
    originalName: document.originalName,
    storedName: document.storedName,
    mimeType: document.mimeType,
    size: document.size,
    storageKey: document.storageKey,
    storageProvider: document.storageProvider,
    status: document.status,
    pageCount,
    processing: readProcessing(document),
    chunking: readChunking(document),
    embedding: readEmbedding(document),
    overview: readOverview(document),
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

function readPageCount(document: { pageCount?: number | null; get?(path: string): unknown }): number | null {
  const value = document.get ? document.get("pageCount") : document.pageCount;
  return typeof value === "number" ? value : null;
}

function readProcessing(document: {
  processing?: unknown;
  get?(path: string): unknown;
}): ProcessingSummary | null {
  const value = document.get ? document.get("processing") : document.processing;
  if (!value || typeof value !== "object") return null;
  const source =
    "toObject" in value && typeof value.toObject === "function"
      ? (value.toObject() as Record<string, unknown>)
      : (value as Record<string, unknown>);
  if (typeof source.totalPages !== "number") return null;
  const pagesRequiringOcr = Array.isArray(source.pagesRequiringOcr)
    ? source.pagesRequiringOcr.filter((page): page is number => typeof page === "number")
    : [];
  return {
    totalPages: source.totalPages,
    pagesWithText: typeof source.pagesWithText === "number" ? source.pagesWithText : 0,
    pagesWithoutText: typeof source.pagesWithoutText === "number" ? source.pagesWithoutText : 0,
    totalCharacters: typeof source.totalCharacters === "number" ? source.totalCharacters : 0,
    extractionVersion: typeof source.extractionVersion === "string" ? source.extractionVersion : "",
    pagesRequiringOcr,
    message: typeof source.message === "string" ? source.message : null,
  };
}

function readChunking(document: {
  chunking?: unknown;
  get?(path: string): unknown;
}): ChunkingSummary | null {
  const value = document.get ? document.get("chunking") : document.chunking;
  if (!value || typeof value !== "object") return null;
  const source =
    "toObject" in value && typeof value.toObject === "function"
      ? (value.toObject() as Record<string, unknown>)
      : (value as Record<string, unknown>);
  if (typeof source.status !== "string" || typeof source.chunkCount !== "number") return null;
  return {
    status: source.status as ChunkingSummary["status"],
    chunkCount: source.chunkCount,
    totalTokens: typeof source.totalTokens === "number" ? source.totalTokens : 0,
    pagesChunked: typeof source.pagesChunked === "number" ? source.pagesChunked : 0,
    pagesSkipped: typeof source.pagesSkipped === "number" ? source.pagesSkipped : 0,
    chunkingVersion: typeof source.chunkingVersion === "string" ? source.chunkingVersion : "",
    encoding: typeof source.encoding === "string" ? source.encoding : "",
    targetTokens: typeof source.targetTokens === "number" ? source.targetTokens : 0,
    overlapTokens: typeof source.overlapTokens === "number" ? source.overlapTokens : 0,
    message: typeof source.message === "string" ? source.message : null,
  };
}

function readEmbedding(document: {
  embedding?: unknown;
  get?(path: string): unknown;
}): EmbeddingSummary | null {
  const value = document.get ? document.get("embedding") : document.embedding;
  if (!value || typeof value !== "object") return null;
  const source =
    "toObject" in value && typeof value.toObject === "function"
      ? (value.toObject() as Record<string, unknown>)
      : (value as Record<string, unknown>);
  if (typeof source.status !== "string" || typeof source.totalChunks !== "number") return null;
  return {
    status: source.status as EmbeddingSummary["status"],
    totalChunks: source.totalChunks,
    embeddedChunks: typeof source.embeddedChunks === "number" ? source.embeddedChunks : 0,
    failedChunks: typeof source.failedChunks === "number" ? source.failedChunks : 0,
    pendingChunks: typeof source.pendingChunks === "number" ? source.pendingChunks : 0,
    model: typeof source.model === "string" ? source.model : "",
    dimensions: typeof source.dimensions === "number" ? source.dimensions : 0,
    embeddingVersion: typeof source.embeddingVersion === "string" ? source.embeddingVersion : "",
    embeddedAt: readTimestamp(source.embeddedAt),
    message: typeof source.message === "string" ? source.message : null,
  };
}

function readOverview(document: {
  overview?: unknown;
  get?(path: string): unknown;
}): DocumentOverview | null {
  const value = document.get ? document.get("overview") : document.overview;
  if (!value || typeof value !== "object") return null;
  const source =
    "toObject" in value && typeof value.toObject === "function"
      ? (value.toObject() as Record<string, unknown>)
      : (value as Record<string, unknown>);
  if (typeof source.status !== "string" || typeof source.version !== "string") return null;
  const keywords = Array.isArray(source.keywords) ? source.keywords.filter((item): item is string => typeof item === "string") : [];
  return {
    status: source.status as DocumentOverview["status"],
    summary: typeof source.summary === "string" ? source.summary : null,
    keywords,
    version: source.version,
    message: typeof source.message === "string" ? source.message : null,
    errorCategory: typeof source.errorCategory === "string" ? source.errorCategory : null,
  };
}

function readTimestamp(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return null;
}
