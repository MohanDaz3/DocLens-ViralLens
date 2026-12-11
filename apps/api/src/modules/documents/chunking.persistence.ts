import mongoose from "mongoose";
import { DocumentChunkModel } from "../../models/document-chunk.model";
import { DocumentModel } from "../../models/document.model";
import { DocumentPageModel } from "../../models/document-page.model";
import type { ChunkDocuments, ChunkPageSource, ChunkRepository, NewChunk, StoredChunk } from "./chunking.types";
import { toStoredDocument } from "./documents.store";
import type { ExtractedPage } from "./documents.types";

function ownedFilter(ownerId: string, documentId: string): { owner: string; documentId: string } | null {
  if (!mongoose.isValidObjectId(ownerId) || !mongoose.isValidObjectId(documentId)) return null;
  return { owner: ownerId, documentId };
}

export const mongooseChunkRepository: ChunkRepository = {
  async replace(ownerId, documentId, attemptId, chunks) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return;
    await DocumentChunkModel.deleteMany(filter);
    await DocumentModel.updateOne(
      { _id: filter.documentId, owner: filter.owner },
      { $unset: { embedding: "", embeddingAttemptId: "" } },
    );
    if (chunks.length === 0) return;
    await DocumentChunkModel.insertMany(chunks.map((chunk) => toChunkDocument(filter, attemptId, chunk)));
  },

  async deleteOwned(ownerId, documentId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return;
    await DocumentChunkModel.deleteMany(filter);
  },

  async deleteAttempt(ownerId, documentId, attemptId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return;
    await DocumentChunkModel.deleteMany({ ...filter, chunkingAttemptId: attemptId });
  },

  async countAttempt(ownerId, documentId, attemptId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return 0;
    return DocumentChunkModel.countDocuments({ ...filter, chunkingAttemptId: attemptId });
  },

  async listOwned(ownerId, documentId, page, limit) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return { items: [], total: 0 };
    const [items, total] = await Promise.all([
      DocumentChunkModel.find(filter)
        .sort({ pageNumber: 1, chunkIndex: 1 })
        .skip((page - 1) * limit)
        .limit(limit),
      DocumentChunkModel.countDocuments(filter),
    ]);
    return { items: items.map((item) => toStoredChunk(item)), total };
  },
};

export const mongooseChunkPages: ChunkPageSource = {
  async listAll(ownerId, documentId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return [];
    const pages = await DocumentPageModel.find(filter).sort({ pageNumber: 1 });
    return pages.map((page) => ({
      ...toExtractedPage(page),
      extractionVersion: page.extractionVersion,
    }));
  },
};

export const mongooseChunkDocuments: ChunkDocuments = {
  async findById(documentId) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findById(documentId);
    return document ? toStoredDocument(document) : null;
  },

  async claim(documentId, attemptId, chunking) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOneAndUpdate(
      {
        _id: documentId,
        status: { $in: ["ready", "ocr_required"] },
        "chunking.status": { $ne: "processing" },
      },
      { $set: { chunking, chunkingAttemptId: attemptId } },
      { returnDocument: "after" },
    );
    return document ? toStoredDocument(document) : null;
  },

  async finish(documentId, attemptId, chunking) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOneAndUpdate(
      { _id: documentId, chunkingAttemptId: attemptId },
      { $set: { chunking } },
      { returnDocument: "after" },
    );
    return document ? toStoredDocument(document) : null;
  },
};

function toChunkDocument(
  filter: { owner: string; documentId: string },
  attemptId: string,
  chunk: NewChunk,
): NewChunk & { owner: string; documentId: string; chunkingAttemptId: string } {
  return {
    documentId: filter.documentId,
    owner: filter.owner,
    pageNumber: chunk.pageNumber,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    characterCount: chunk.characterCount,
    tokenCount: chunk.tokenCount,
    extractionVersion: chunk.extractionVersion,
    chunkingVersion: chunk.chunkingVersion,
    chunkingAttemptId: attemptId,
  };
}

function toStoredChunk(chunk: {
  pageNumber: number;
  chunkIndex: number;
  text: string;
  characterCount: number;
  tokenCount: number;
}): StoredChunk {
  return {
    pageNumber: chunk.pageNumber,
    chunkIndex: chunk.chunkIndex,
    text: chunk.text,
    characterCount: chunk.characterCount,
    tokenCount: chunk.tokenCount,
  };
}

function toExtractedPage(page: {
  pageNumber: number;
  text?: string | null;
  characterCount: number;
  hasExtractableText: boolean;
  extractionVersion: string;
}): ExtractedPage {
  const text = page.text ?? "";
  return {
    pageNumber: page.pageNumber,
    text,
    characterCount: page.characterCount,
    hasExtractableText: page.hasExtractableText,
  };
}

