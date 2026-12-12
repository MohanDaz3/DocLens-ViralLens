import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const storageProviders = ["gridfs", "local"] as const;
const documentStatuses = ["uploaded", "processing", "ready", "failed", "ocr_required"] as const;
const chunkingStatuses = ["pending", "processing", "ready", "failed", "skipped"] as const;
const embeddingStatuses = ["pending", "processing", "ready", "failed"] as const;
const overviewStatuses = ["pending", "processing", "ready", "failed"] as const;

const processingSchema = new Schema(
  {
    totalPages: { type: Number, required: true, min: 0 },
    pagesWithText: { type: Number, required: true, min: 0 },
    pagesWithoutText: { type: Number, required: true, min: 0 },
    totalCharacters: { type: Number, required: true, min: 0 },
    extractionVersion: { type: String, required: true },
    pagesRequiringOcr: { type: [Number], required: true, default: [] },
    message: { type: String, required: false, default: null },
  },
  { _id: false },
);

const embeddingSchema = new Schema(
  {
    status: { type: String, enum: embeddingStatuses, required: true },
    totalChunks: { type: Number, required: true, min: 0 },
    embeddedChunks: { type: Number, required: true, min: 0 },
    failedChunks: { type: Number, required: true, min: 0 },
    pendingChunks: { type: Number, required: true, min: 0 },
    model: { type: String, required: true },
    dimensions: { type: Number, required: true, min: 1 },
    embeddingVersion: { type: String, required: true },
    embeddedAt: { type: Date, required: false, default: null },
    message: { type: String, required: false, default: null },
  },
  { _id: false },
);

const chunkingSchema = new Schema(
  {
    status: { type: String, enum: chunkingStatuses, required: true },
    chunkCount: { type: Number, required: true, min: 0 },
    totalTokens: { type: Number, required: true, min: 0 },
    pagesChunked: { type: Number, required: true, min: 0 },
    pagesSkipped: { type: Number, required: true, min: 0 },
    chunkingVersion: { type: String, required: true },
    encoding: { type: String, required: true },
    targetTokens: { type: Number, required: true, min: 1 },
    overlapTokens: { type: Number, required: true, min: 0 },
    message: { type: String, required: false, default: null },
  },
  { _id: false },
);

const documentSchema = new Schema(
  {
    owner: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
    storedName: {
      type: String,
      required: true,
    },
    mimeType: {
      type: String,
      required: true,
    },
    size: {
      type: Number,
      required: true,
      min: 1,
    },
    storageKey: {
      type: String,
      required: true,
    },
    storageProvider: {
      type: String,
      enum: storageProviders,
      required: true,
    },
    status: {
      type: String,
      enum: documentStatuses,
      default: "uploaded",
      required: true,
    },
    pageCount: {
      type: Number,
      required: false,
      min: 0,
    },
    processing: {
      type: processingSchema,
      required: false,
    },
    extractionAttemptId: {
      type: String,
      required: false,
      select: false,
    },
    chunking: {
      type: chunkingSchema,
      required: false,
    },
    chunkingAttemptId: {
      type: String,
      required: false,
      select: false,
    },
    embedding: {
      type: embeddingSchema,
      required: false,
    },
    embeddingAttemptId: {
      type: String,
      required: false,
      select: false,
    },
    overview: {
      type: new Schema(
        {
          status: { type: String, enum: overviewStatuses, required: true },
          summary: { type: String, required: false, default: null },
          keywords: { type: [String], required: true, default: [] },
          version: { type: String, required: true },
          message: { type: String, required: false, default: null },
          errorCategory: { type: String, required: false, default: null },
        },
        { _id: false },
      ),
      required: false,
    },
  },
  {
    timestamps: true,
  },
);

documentSchema.index({ owner: 1, originalName: 1 });
documentSchema.index({ owner: 1, createdAt: -1 });
documentSchema.index({ owner: 1, status: 1, createdAt: -1 });

documentSchema.set("toJSON", {
  transform(_document, record) {
    const output = record as Record<string, unknown>;
    delete output.storageKey;
    delete output.storedName;
    delete output.storageProvider;
    delete output.extractionAttemptId;
    delete output.chunkingAttemptId;
    delete output.embeddingAttemptId;
    return output;
  },
});

export type DocumentStatus = (typeof documentStatuses)[number];
export type StorageProvider = (typeof storageProviders)[number];
export type LibraryDocument = InferSchemaType<typeof documentSchema>;
export type LibraryDocumentRecord = mongoose.HydratedDocument<LibraryDocument>;

export const DocumentModel: Model<LibraryDocument> =
  (mongoose.models.Document as Model<LibraryDocument> | undefined) ??
  mongoose.model<LibraryDocument>("Document", documentSchema);
