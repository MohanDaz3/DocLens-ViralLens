import mongoose from "mongoose";
import { DocumentChunkModel } from "../../models/document-chunk.model";
import { DocumentModel } from "../../models/document.model";
import type { EmbeddingChunkStatus, EmbeddingCounts, EmbeddingSummary, EmbeddingWorkItem } from "../../services/embeddings/embedding.types";
import { toStoredDocument } from "./documents.store";
import type { StoredDocument } from "./documents.types";

export interface EmbeddingDocuments {
  findById(documentId: string): Promise<StoredDocument | null>;
  claim(documentId: string, attemptId: string, embedding: EmbeddingSummary): Promise<StoredDocument | null>;
  finish(documentId: string, attemptId: string, embedding: EmbeddingSummary): Promise<StoredDocument | null>;
  recordIdle(documentId: string, embedding: EmbeddingSummary): Promise<StoredDocument | null>;
}

export interface EmbeddingChunkStore {
  listForEmbedding(ownerId: string, documentId: string): Promise<EmbeddingWorkItem[]>;
  beginAttempt(ownerId: string, documentId: string, chunkIds: string[], attemptId: string): Promise<number>;
  saveEmbedding(
    ownerId: string,
    documentId: string,
    chunkId: string,
    attemptId: string,
    embedding: number[],
    meta: { model: string; dimensions: number; embeddingVersion: string; embeddedAt: Date },
  ): Promise<"saved" | "stale">;
  markFailed(ownerId: string, documentId: string, chunkId: string, attemptId: string): Promise<"failed" | "stale">;
  releaseAttempt(ownerId: string, documentId: string, chunkIds: string[], attemptId: string): Promise<void>;
  counts(ownerId: string, documentId: string): Promise<EmbeddingCounts>;
}

function ownedFilter(ownerId: string, documentId: string): { owner: string; documentId: string } | null {
  if (!mongoose.isValidObjectId(ownerId) || !mongoose.isValidObjectId(documentId)) return null;
  return { owner: ownerId, documentId };
}

function objectIds(ids: string[]): mongoose.Types.ObjectId[] {
  return ids.filter((id) => mongoose.isValidObjectId(id)).map((id) => new mongoose.Types.ObjectId(id));
}

export const mongooseEmbeddingDocuments: EmbeddingDocuments = {
  async findById(documentId) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findById(documentId);
    return document ? toStoredDocument(document) : null;
  },

  async claim(documentId, attemptId, embedding) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOneAndUpdate(
      {
        _id: documentId,
        "chunking.status": "ready",
        "embedding.status": { $ne: "processing" },
      },
      { $set: { embedding, embeddingAttemptId: attemptId } },
      { returnDocument: "after" },
    );
    return document ? toStoredDocument(document) : null;
  },

  async finish(documentId, attemptId, embedding) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOneAndUpdate(
      { _id: documentId, embeddingAttemptId: attemptId },
      { $set: { embedding } },
      { returnDocument: "after" },
    );
    return document ? toStoredDocument(document) : null;
  },

  async recordIdle(documentId, embedding) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOneAndUpdate(
      { _id: documentId, "embedding.status": { $ne: "processing" } },
      { $set: { embedding }, $unset: { embeddingAttemptId: "" } },
      { returnDocument: "after" },
    );
    return document ? toStoredDocument(document) : null;
  },
};

export const mongooseEmbeddingChunks: EmbeddingChunkStore = {
  async listForEmbedding(ownerId, documentId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return [];
    const rows = await DocumentChunkModel.find(filter).sort({ pageNumber: 1, chunkIndex: 1 });
    return rows.map((row) => ({
      id: row.id,
      text: row.text,
      pageNumber: row.pageNumber,
      chunkIndex: row.chunkIndex,
      embeddingStatus: readStatus(row.get("embeddingStatus")),
    }));
  },

  async beginAttempt(ownerId, documentId, chunkIds, attemptId) {
    const filter = ownedFilter(ownerId, documentId);
    const ids = objectIds(chunkIds);
    if (!filter || ids.length === 0) return 0;
    const result = await DocumentChunkModel.updateMany(
      { ...filter, _id: { $in: ids }, embeddingStatus: { $ne: "ready" } },
      { $set: { embeddingStatus: "processing", embeddingAttemptId: attemptId } },
    );
    return result.modifiedCount;
  },

  async saveEmbedding(ownerId, documentId, chunkId, attemptId, embedding, meta) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter || !mongoose.isValidObjectId(chunkId)) return "stale";
    const updated = await DocumentChunkModel.findOneAndUpdate(
      { ...filter, _id: chunkId, embeddingAttemptId: attemptId },
      {
        $set: {
          embedding,
          embeddingStatus: "ready",
          embeddingModel: meta.model,
          embeddingDimensions: meta.dimensions,
          embeddingVersion: meta.embeddingVersion,
          embeddedAt: meta.embeddedAt,
        },
      },
      { returnDocument: "after" },
    );
    return updated ? "saved" : "stale";
  },

  async markFailed(ownerId, documentId, chunkId, attemptId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter || !mongoose.isValidObjectId(chunkId)) return "stale";
    const updated = await DocumentChunkModel.findOneAndUpdate(
      { ...filter, _id: chunkId, embeddingAttemptId: attemptId, embeddingStatus: "processing" },
      { $set: { embeddingStatus: "failed" } },
      { returnDocument: "after" },
    );
    return updated ? "failed" : "stale";
  },

  async releaseAttempt(ownerId, documentId, chunkIds, attemptId) {
    const filter = ownedFilter(ownerId, documentId);
    const ids = objectIds(chunkIds);
    if (!filter || ids.length === 0) return;
    await DocumentChunkModel.updateMany(
      { ...filter, _id: { $in: ids }, embeddingAttemptId: attemptId, embeddingStatus: "processing" },
      { $set: { embeddingStatus: "pending" }, $unset: { embeddingAttemptId: "" } },
    );
  },

  async counts(ownerId, documentId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return { total: 0, ready: 0, failed: 0, pending: 0, processing: 0 };
    const [total, ready, failed, processing] = await Promise.all([
      DocumentChunkModel.countDocuments(filter),
      DocumentChunkModel.countDocuments({ ...filter, embeddingStatus: "ready" }),
      DocumentChunkModel.countDocuments({ ...filter, embeddingStatus: "failed" }),
      DocumentChunkModel.countDocuments({ ...filter, embeddingStatus: "processing" }),
    ]);
    return {
      total,
      ready,
      failed,
      processing,
      pending: Math.max(0, total - ready - failed - processing),
    };
  },
};

function readStatus(value: unknown): EmbeddingChunkStatus {
  if (value === "pending" || value === "processing" || value === "ready" || value === "failed") return value;
  return "pending";
}
