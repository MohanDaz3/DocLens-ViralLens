import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const documentPageSchema = new Schema(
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
    text: {
      type: String,
      default: "",
      validate: {
        validator(value: unknown) {
          return typeof value === "string";
        },
        message: "Page text is required.",
      },
    },
    characterCount: {
      type: Number,
      required: true,
      min: 0,
    },
    hasExtractableText: {
      type: Boolean,
      required: true,
    },
    extractionVersion: {
      type: String,
      required: true,
    },
    extractionAttemptId: {
      type: String,
      required: true,
    },
  },
  {
    timestamps: true,
    collection: "documentPages",
  },
);

documentPageSchema.index({ documentId: 1, pageNumber: 1 }, { unique: true });
documentPageSchema.index({ owner: 1, documentId: 1 });

documentPageSchema.set("toJSON", {
  transform(_document, record) {
    const output = record as Record<string, unknown>;
    delete output.owner;
    delete output.extractionAttemptId;
    return output;
  },
});

export type DocumentPageRecord = InferSchemaType<typeof documentPageSchema>;

export const DocumentPageModel: Model<DocumentPageRecord> =
  (mongoose.models.DocumentPage as Model<DocumentPageRecord> | undefined) ??
  mongoose.model<DocumentPageRecord>("DocumentPage", documentPageSchema);
