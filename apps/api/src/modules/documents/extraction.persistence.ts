import mongoose from "mongoose";
import { DocumentPageModel } from "../../models/document-page.model";
import { DocumentModel } from "../../models/document.model";
import { toStoredDocument } from "./documents.store";
import type { ExtractedPage } from "./documents.types";
import type { ExtractionDocuments, ExtractionUpdate, NewExtractedPage, PageRepository } from "./extraction.types";

function ownedFilter(ownerId: string, documentId: string): { owner: string; documentId: string } | null {
  if (!mongoose.isValidObjectId(ownerId) || !mongoose.isValidObjectId(documentId)) return null;
  return { owner: ownerId, documentId };
}

export const mongoosePageRepository: PageRepository = {
  async replace(ownerId, documentId, attemptId, pages) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return;
    await DocumentPageModel.deleteMany(filter);
    if (pages.length === 0) return;
    await DocumentPageModel.insertMany(pages.map((page) => toPageDocument(filter, attemptId, page)));
  },

  async deleteOwned(ownerId, documentId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return;
    await DocumentPageModel.deleteMany(filter);
  },

  async deleteAttempt(ownerId, documentId, attemptId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return;
    await DocumentPageModel.deleteMany({ ...filter, extractionAttemptId: attemptId });
  },

  async countAttempt(ownerId, documentId, attemptId) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return 0;
    return DocumentPageModel.countDocuments({ ...filter, extractionAttemptId: attemptId });
  },

  async listOwned(ownerId, documentId, page, limit) {
    const filter = ownedFilter(ownerId, documentId);
    if (!filter) return { items: [], total: 0 };
    const [items, total] = await Promise.all([
      DocumentPageModel.find(filter)
        .sort({ pageNumber: 1 })
        .skip((page - 1) * limit)
        .limit(limit),
      DocumentPageModel.countDocuments(filter),
    ]);
    return {
      items: items.map((item) => toExtractedPage(item)),
      total,
    };
  },
};

export const mongooseExtractionDocuments: ExtractionDocuments = {
  async findById(documentId) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findById(documentId);
    return document ? toStoredDocument(document) : null;
  },

  async claim(documentId, attemptId) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const document = await DocumentModel.findOneAndUpdate(
      { _id: documentId, status: { $in: ["uploaded", "failed", "ocr_required"] } },
      { $set: { status: "processing", extractionAttemptId: attemptId } },
      { returnDocument: "after" },
    );
    return document ? toStoredDocument(document) : null;
  },

  async finish(documentId, attemptId, update) {
    if (!mongoose.isValidObjectId(documentId)) return null;
    const set: Record<string, unknown> = {
      status: update.status,
      processing: update.processing,
    };
    const unset: Record<string, 1> = {};
    if (update.pageCount === null) unset.pageCount = 1;
    else set.pageCount = update.pageCount;
    const document = await DocumentModel.findOneAndUpdate(
      { _id: documentId, extractionAttemptId: attemptId },
      { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
      { returnDocument: "after" },
    );
    return document ? toStoredDocument(document) : null;
  },
};

function toPageDocument(
  filter: { owner: string; documentId: string },
  attemptId: string,
  page: NewExtractedPage,
): NewExtractedPage & { owner: string; documentId: string; extractionAttemptId: string } {
  return {
    documentId: filter.documentId,
    owner: filter.owner,
    pageNumber: page.pageNumber,
    text: page.text,
    characterCount: page.characterCount,
    hasExtractableText: page.hasExtractableText,
    extractionVersion: page.extractionVersion,
    extractionAttemptId: attemptId,
  };
}

function toExtractedPage(page: {
  pageNumber: number;
  text?: string | null;
  characterCount: number;
  hasExtractableText: boolean;
}): ExtractedPage {
  const text = page.text ?? "";
  return {
    pageNumber: page.pageNumber,
    text,
    characterCount: page.characterCount,
    hasExtractableText: page.hasExtractableText,
  };
}

export type { ExtractionUpdate };
