import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const documentChunkSchema = new Schema(
  {
    documentId: {
      type: Schema.Types.ObjectId,
      ref: "Document",
      required: true,
    },
    owner: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    pageNumber: {
      type: Number,
      required: true,
      min: 1,
    },
    chunkIndex: {
      type: Number,
      required: true,
      min: 0,
    },
    text: {
      type: String,
      required: true,
      validate: {
        validator(value: unknown) {
          return typeof value === "string" && value.trim().length > 0;
        },
        message: "Chunk text is required.",
      },
    },
    characterCount: {
      type: Number,
      required: true,
      min: 1,
    },
    tokenCount: {
      type: Number,
      required: true,
      min: 1,
    },
    extractionVersion: {
      type: String,
      required: true,
    },
    chunkingVersion: {
      type: String,
      required: true,
    },
    chunkingAttemptId: {
      type: String,
      required: true,
    },
    embedding: {
      type: [Number],
      required: false,
      select: false,
    },
    embeddingStatus: {
      type: String,
      enum: ["pending", "processing", "ready", "failed"],
      required: false,
      default: "pending",
    },
    embeddingModel: {
      type: String,
      required: false,
    },
    embeddingDimensions: {
      type: Number,
      required: false,
      min: 1,
    },
    embeddingVersion: {
      type: String,
      required: false,
    },
    embeddedAt: {
      type: Date,
      required: false,
    },
    embeddingAttemptId: {
      type: String,
      required: false,
      select: false,
    },
  },
  {
    timestamps: true,
    collection: "documentChunks",
  },
);

documentChunkSchema.index({ documentId: 1, pageNumber: 1, chunkIndex: 1 }, { unique: true });
documentChunkSchema.index({ documentId: 1, pageNumber: 1 });
documentChunkSchema.index({ owner: 1, documentId: 1 });

documentChunkSchema.set("toJSON", {
  transform(_document, record) {
    const output = record as Record<string, unknown>;
    delete output.owner;
    delete output.chunkingAttemptId;
    delete output.embedding;
    delete output.embeddingAttemptId;
    return output;
  },
});

export type DocumentChunkRecord = InferSchemaType<typeof documentChunkSchema>;

export const DocumentChunkModel: Model<DocumentChunkRecord> =
  (mongoose.models.DocumentChunk as Model<DocumentChunkRecord> | undefined) ??
  mongoose.model<DocumentChunkRecord>("DocumentChunk", documentChunkSchema);
