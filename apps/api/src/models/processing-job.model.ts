import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";
import { JOB_STAGES, JOB_STATUSES } from "../modules/processing/processing-job.logic";

const processingJobSchema = new Schema(
  {
    owner: { type: Schema.Types.ObjectId, ref: "User", required: true },
    documentId: { type: Schema.Types.ObjectId, ref: "Document", required: true },
    type: { type: String, enum: ["document_processing"], required: true, default: "document_processing" },
    stage: { type: String, enum: JOB_STAGES, required: true },
    status: { type: String, enum: JOB_STATUSES, required: true },
    attempt: { type: Number, required: true, min: 0, default: 0 },
    maxAttempts: { type: Number, required: true, min: 1 },
    leaseToken: { type: String, required: false, default: null },
    leaseExpiresAt: { type: Date, required: false, default: null },
    heartbeatAt: { type: Date, required: false, default: null },
    startedAt: { type: Date, required: false, default: null },
    completedAt: { type: Date, required: false, default: null },
    nextRunAt: { type: Date, required: true },
    failureCategory: { type: String, required: false, default: null },
    message: { type: String, required: false, default: null },
    version: { type: String, required: true },
    stagesCompleted: { type: [String], required: true, default: [] },
    recoveryCount: { type: Number, required: true, min: 0, default: 0 },
    recovered: { type: Boolean, required: true, default: false },
  },
  { timestamps: true },
);

processingJobSchema.index(
  { documentId: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["queued", "processing", "retry_wait"] } } },
);
processingJobSchema.index({ status: 1, nextRunAt: 1 });
processingJobSchema.index({ owner: 1, updatedAt: -1 });

export type ProcessingJobRecord = InferSchemaType<typeof processingJobSchema>;

export const ProcessingJobModel: Model<ProcessingJobRecord> =
  (mongoose.models.ProcessingJob as Model<ProcessingJobRecord> | undefined) ??
  mongoose.model<ProcessingJobRecord>("ProcessingJob", processingJobSchema);
