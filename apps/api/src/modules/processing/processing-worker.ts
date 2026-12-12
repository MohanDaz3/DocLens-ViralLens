import type { PipelineDeps, PipelineResult } from "../documents/document-pipeline";
import { advanceDocument } from "../documents/document-pipeline";
import { outcomeFromAdvance, outcomeFromError, type JobStage } from "./processing-job.logic";
import {
  claimNextJob,
  finishJob,
  requeueExpiredJobs,
  type JobPatch,
  type PublicProcessingJob,
} from "./processing-job.store";

export type WorkerDeps = {
  now: () => Date;
  leaseMs: number;
  random?: () => number;
  pipeline: (job: PublicProcessingJob) => PipelineDeps;
  releaseAbandoned?: (documentId: string) => Promise<void>;
  log?: (event: string, fields: Record<string, string | number | null>) => void;
  jobs?: {
    requeueExpired: typeof requeueExpiredJobs;
    claim: typeof claimNextJob;
    finish: typeof finishJob;
  };
};

export type TickResult = {
  claimed: boolean;
  outcome: "idle" | "continued" | "completed" | "retry" | "failed" | "stale";
  jobId: string | null;
  documentId: string | null;
  durationMs: number;
};

export async function runProcessingTick(deps: WorkerDeps): Promise<TickResult> {
  const jobs = deps.jobs ?? { requeueExpired: requeueExpiredJobs, claim: claimNextJob, finish: finishJob };
  const started = deps.now();
  const recovered = await jobs.requeueExpired(started);
  if (recovered > 0) deps.log?.("jobs_recovered", { count: recovered, documentId: null, jobId: null, durationMs: 0 });
  const job = await jobs.claim(started, deps.leaseMs);
  if (!job?.leaseToken) {
    return { claimed: false, outcome: "idle", jobId: null, documentId: null, durationMs: 0 };
  }
  deps.log?.("job_claimed", { jobId: job.id, documentId: job.documentId, count: job.attempt, durationMs: 0 });
  if (job.recovered && deps.releaseAbandoned) await deps.releaseAbandoned(job.documentId);
  let outcome;
  try {
    const advanced = await advanceDocument(job.documentId, deps.pipeline(job), true);
    outcome = outcomeFromAdvance({ result: advanced, attempt: job.attempt, maxAttempts: job.maxAttempts, random: deps.random });
  } catch (error: unknown) {
    const statusCode = typeof error === "object" && error !== null && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : null;
    const category = typeof error === "object" && error !== null && "category" in error && typeof error.category === "string" ? error.category : null;
    outcome = outcomeFromError({ statusCode, category, attempt: job.attempt, maxAttempts: job.maxAttempts, random: deps.random });
  }
  const patch = patchFor(job, outcome, deps.now());
  const saved = await jobs.finish(job.id, job.leaseToken, patch, deps.now());
  const durationMs = Math.max(0, deps.now().getTime() - started.getTime());
  if (!saved) {
    deps.log?.("job_stale", { jobId: job.id, documentId: job.documentId, count: job.attempt, durationMs });
    return { claimed: true, outcome: "stale", jobId: job.id, documentId: job.documentId, durationMs };
  }
  const name = outcome.type === "continue" ? "continued" : outcome.type === "complete" ? "completed" : outcome.type === "retry" ? "retry" : "failed";
  deps.log?.(name === "completed" ? "job_completed" : name === "failed" ? "job_failed" : "job_updated", {
    jobId: job.id,
    documentId: job.documentId,
    count: saved.attempt,
    durationMs,
  });
  return { claimed: true, outcome: name, jobId: job.id, documentId: job.documentId, durationMs };
}

function patchFor(job: PublicProcessingJob, outcome: ReturnType<typeof outcomeFromAdvance>, now: Date): JobPatch {
  if (outcome.type === "continue") {
    return {
      status: "queued",
      stage: outcome.nextStage,
      stagesCompleted: [...job.stagesCompleted, outcome.stageCompleted],
      nextRunAt: now,
      failureCategory: null,
      message: null,
      completedAt: null,
      attempt: job.attempt,
    };
  }
  if (outcome.type === "complete") {
    const stages = outcome.stageCompleted ? [...job.stagesCompleted, outcome.stageCompleted] : job.stagesCompleted;
    return {
      status: "completed",
      stage: "finalize",
      stagesCompleted: stages.includes("finalize") ? stages : [...stages, "finalize"],
      nextRunAt: now,
      failureCategory: null,
      message: null,
      completedAt: now,
      attempt: job.attempt,
    };
  }
  if (outcome.type === "retry") {
    return {
      status: "retry_wait",
      stage: job.stage,
      stagesCompleted: job.stagesCompleted,
      nextRunAt: new Date(now.getTime() + outcome.delayMs),
      failureCategory: outcome.category,
      message: outcome.message,
      completedAt: null,
      attempt: job.attempt + 1,
    };
  }
  return {
    status: "failed",
    stage: job.stage,
    stagesCompleted: job.stagesCompleted,
    nextRunAt: now,
    failureCategory: outcome.category,
    message: outcome.message,
    completedAt: now,
    attempt: job.attempt,
  };
}

export type { JobStage, PipelineResult };
