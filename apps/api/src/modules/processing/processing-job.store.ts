import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { DocumentModel } from "../../models/document.model";
import { ProcessingJobModel } from "../../models/processing-job.model";
import { logger } from "../../utils/logger";
import { JOB_VERSION, type JobStage, type JobStatus } from "./processing-job.logic";

export type PublicProcessingJob = {
  id: string;
  documentId: string;
  ownerId: string;
  type: "document_processing";
  stage: JobStage;
  status: JobStatus;
  attempt: number;
  maxAttempts: number;
  startedAt: string | null;
  completedAt: string | null;
  nextRunAt: string;
  failureCategory: string | null;
  message: string | null;
  version: string;
  stagesCompleted: string[];
  recoveryCount: number;
  recovered: boolean;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type JobPatch = {
  status: JobStatus;
  stage?: JobStage;
  stagesCompleted?: string[];
  nextRunAt?: Date;
  failureCategory?: string | null;
  message?: string | null;
  completedAt?: Date | null;
  attempt?: number;
};

function databaseReady(): boolean {
  return mongoose.connection.readyState === 1;
}

export async function enqueueDocumentJob(ownerId: string, documentId: string, maxAttempts: number, now = new Date()): Promise<PublicProcessingJob | null> {
  if (!databaseReady() || !mongoose.isValidObjectId(ownerId) || !mongoose.isValidObjectId(documentId)) return null;
  const active = await ProcessingJobModel.findOne({
    documentId,
    owner: ownerId,
    status: { $in: ["queued", "processing", "retry_wait"] },
  });
  if (active) return toPublicJob(active);
  try {
    const created = await ProcessingJobModel.create({
      owner: ownerId,
      documentId,
      type: "document_processing",
      stage: "extract",
      status: "queued",
      attempt: 0,
      maxAttempts,
      nextRunAt: now,
      version: JOB_VERSION,
      stagesCompleted: [],
      recoveryCount: 0,
      recovered: false,
    });
    logger.info({ jobId: created.id, documentId, count: 0, durationMs: 0 }, "job_created");
    return toPublicJob(created);
  } catch (error: unknown) {
    if (!isDuplicate(error)) throw error;
    const existing = await ProcessingJobModel.findOne({
      documentId,
      owner: ownerId,
      status: { $in: ["queued", "processing", "retry_wait"] },
    });
    return existing ? toPublicJob(existing) : null;
  }
}

export async function requeueExpiredJobs(now: Date): Promise<number> {
  if (!databaseReady()) return 0;
  const expired = await ProcessingJobModel.updateMany(
    { status: "processing", leaseExpiresAt: { $lte: now }, $expr: { $lt: ["$attempt", "$maxAttempts"] } },
    {
      $set: {
        status: "queued",
        nextRunAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
        recovered: true,
        message: "Recovered an expired processing lease.",
      },
      $inc: { attempt: 1, recoveryCount: 1 },
    },
  );
  const exhausted = await ProcessingJobModel.updateMany(
    { status: "processing", leaseExpiresAt: { $lte: now }, $expr: { $gte: ["$attempt", "$maxAttempts"] } },
    {
      $set: {
        status: "failed",
        leaseToken: null,
        leaseExpiresAt: null,
        completedAt: now,
        failureCategory: "processing_timeout",
        message: "Processing stopped after the lease expired.",
      },
    },
  );
  return expired.modifiedCount + exhausted.modifiedCount;
}

export async function claimNextJob(now: Date, leaseMs: number): Promise<PublicProcessingJob | null> {
  if (!databaseReady()) return null;
  const token = randomBytes(16).toString("hex");
  const expires = new Date(now.getTime() + leaseMs);
  const claimed = await ProcessingJobModel.findOneAndUpdate(
    { status: { $in: ["queued", "retry_wait"] }, nextRunAt: { $lte: now } },
    [{
      $set: {
        status: "processing",
        leaseToken: token,
        leaseExpiresAt: expires,
        heartbeatAt: now,
        startedAt: { $ifNull: ["$startedAt", now] },
      },
    }],
    { sort: { nextRunAt: 1, createdAt: 1 }, new: true },
  );
  return claimed ? toPublicJob(claimed) : null;
}

export async function finishJob(id: string, leaseToken: string, patch: JobPatch, now: Date): Promise<PublicProcessingJob | null> {
  if (!databaseReady() || !mongoose.isValidObjectId(id) || leaseToken.length === 0) return null;
  const updated = await ProcessingJobModel.findOneAndUpdate(
    { _id: id, leaseToken, status: "processing" },
    {
      $set: {
        status: patch.status,
        stage: patch.stage,
        stagesCompleted: patch.stagesCompleted,
        nextRunAt: patch.nextRunAt ?? now,
        failureCategory: patch.failureCategory ?? null,
        message: patch.message ?? null,
        completedAt: patch.completedAt === undefined ? null : patch.completedAt,
        attempt: patch.attempt,
        leaseToken: null,
        leaseExpiresAt: null,
        recovered: false,
        heartbeatAt: now,
      },
    },
    { new: true },
  );
  return updated ? toPublicJob(updated) : null;
}

export async function listOwnerJobs(ownerId: string): Promise<PublicProcessingJob[]> {
  if (!databaseReady() || !mongoose.isValidObjectId(ownerId)) return [];
  const jobs = await ProcessingJobModel.find({ owner: ownerId }).sort({ updatedAt: -1 }).limit(50);
  return jobs.map((job) => toPublicJob(job));
}

export async function findDocumentJob(ownerId: string, documentId: string): Promise<PublicProcessingJob | null> {
  if (!databaseReady() || !mongoose.isValidObjectId(ownerId) || !mongoose.isValidObjectId(documentId)) return null;
  const job = await ProcessingJobModel.findOne({ owner: ownerId, documentId }).sort({ updatedAt: -1 });
  return job ? toPublicJob(job) : null;
}

export async function retryDocumentJob(ownerId: string, documentId: string, now: Date): Promise<PublicProcessingJob | null> {
  if (!databaseReady()) return null;
  const updated = await ProcessingJobModel.findOneAndUpdate(
    {
      owner: ownerId,
      documentId,
      status: { $in: ["failed", "retry_wait", "cancelled"] },
      failureCategory: { $nin: ["resource_exhausted", "ocr_required", "invalid_pdf", "document_deleted", "ownership_invalid"] },
    },
    {
      $set: {
        status: "queued",
        nextRunAt: now,
        leaseToken: null,
        leaseExpiresAt: null,
        failureCategory: null,
        message: null,
        completedAt: null,
      },
    },
    { new: true },
  );
  return updated ? toPublicJob(updated) : null;
}

export async function retryOverviewJob(ownerId: string, documentId: string, maxAttempts: number, now: Date): Promise<PublicProcessingJob | null> {
  if (!databaseReady() || !mongoose.isValidObjectId(ownerId) || !mongoose.isValidObjectId(documentId)) return null;
  const active = await ProcessingJobModel.exists({
    owner: ownerId,
    documentId,
    status: { $in: ["queued", "processing", "retry_wait"] },
  });
  if (active) return null;
  const reset = await DocumentModel.updateOne(
    { _id: documentId, owner: ownerId, "overview.status": "failed" },
    { $set: { "overview.status": "pending", "overview.message": null, "overview.errorCategory": null } },
  );
  if (reset.modifiedCount !== 1) return null;
  const requeued = await ProcessingJobModel.findOneAndUpdate(
    { owner: ownerId, documentId, status: "completed" },
    {
      $set: {
        status: "queued",
        stage: "overview",
        nextRunAt: now,
        completedAt: null,
        failureCategory: null,
        message: null,
        leaseToken: null,
        leaseExpiresAt: null,
        recovered: false,
      },
    },
    { sort: { updatedAt: -1 }, new: true },
  );
  if (requeued) return toPublicJob(requeued);
  return enqueueDocumentJob(ownerId, documentId, maxAttempts, now);
}

export async function cancelJobsForDeletedDocument(ownerId: string, documentId: string, now = new Date()): Promise<void> {
  if (!databaseReady() || !mongoose.isValidObjectId(ownerId) || !mongoose.isValidObjectId(documentId)) return;
  await ProcessingJobModel.updateMany(
    { owner: ownerId, documentId, status: { $in: ["queued", "processing", "retry_wait"] } },
    { $set: { status: "cancelled", completedAt: now, leaseToken: null, leaseExpiresAt: null, message: "The document was deleted.", failureCategory: "document_deleted" } },
  );
}

export async function cancelDocumentJob(ownerId: string, documentId: string, now: Date): Promise<PublicProcessingJob | null> {
  if (!databaseReady()) return null;
  const updated = await ProcessingJobModel.findOneAndUpdate(
    { owner: ownerId, documentId, status: { $in: ["queued", "retry_wait"] } },
    { $set: { status: "cancelled", completedAt: now, leaseToken: null, leaseExpiresAt: null, message: "Processing was cancelled." } },
    { new: true },
  );
  return updated ? toPublicJob(updated) : null;
}

export function publicJobView(job: PublicProcessingJob) {
  return {
    id: job.id,
    documentId: job.documentId,
    stage: job.stage,
    status: job.status,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    stagesCompleted: job.stagesCompleted,
    failureCategory: job.failureCategory,
    message: job.message,
    nextRunAt: job.nextRunAt,
    updatedAt: job.updatedAt,
    recoveryCount: job.recoveryCount,
  };
}

function toPublicJob(job: {
  id: string;
  documentId: { toString(): string };
  owner: { toString(): string };
  stage: string;
  status: string;
  attempt: number;
  maxAttempts: number;
  startedAt?: Date | null;
  completedAt?: Date | null;
  nextRunAt: Date;
  failureCategory?: string | null;
  message?: string | null;
  version: string;
  stagesCompleted?: string[] | null;
  recoveryCount?: number;
  recovered?: boolean;
  leaseToken?: string | null;
  leaseExpiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): PublicProcessingJob {
  return {
    id: job.id,
    documentId: job.documentId.toString(),
    ownerId: job.owner.toString(),
    type: "document_processing",
    stage: job.stage as JobStage,
    status: job.status as JobStatus,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    startedAt: job.startedAt ? job.startedAt.toISOString() : null,
    completedAt: job.completedAt ? job.completedAt.toISOString() : null,
    nextRunAt: job.nextRunAt.toISOString(),
    failureCategory: job.failureCategory ?? null,
    message: job.message ?? null,
    version: job.version,
    stagesCompleted: job.stagesCompleted ?? [],
    recoveryCount: job.recoveryCount ?? 0,
    recovered: job.recovered ?? false,
    leaseToken: job.leaseToken ?? null,
    leaseExpiresAt: job.leaseExpiresAt ? job.leaseExpiresAt.toISOString() : null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

function isDuplicate(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
}
