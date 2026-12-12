import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProcessingJobModel } from "../src/models/processing-job.model";
import type { PipelineDeps } from "../src/modules/documents/document-pipeline";
import { chatReady } from "../src/modules/documents/document-pipeline";
import type { PublicDocument } from "../src/modules/documents/documents.types";
import { runProcessingTick, type WorkerDeps } from "../src/modules/processing/processing-worker";
import type { JobPatch, PublicProcessingJob } from "../src/modules/processing/processing-job.store";
import { GenerationError } from "../src/services/generation/generation-provider";
import { HttpError } from "../src/utils/http-error";

const documentId = "a".repeat(24);
const ownerId = "b".repeat(24);

describe("processing worker lifecycle", () => {
  it("keeps one active job per document and walks each stage once", async () => {
    const queue = jobQueue();
    const first = queue.enqueue(documentId);
    const second = queue.enqueue(documentId);
    assert.equal(first.id, second.id);
    assert.equal(queue.activeCount(documentId), 1);
    const world = pipelineWorld();
    const clock = { time: 0 };
    const outcomes = [];
    for (let step = 0; step < 4; step += 1) {
      outcomes.push(await runProcessingTick(deps(queue, world, clock)));
    }
    assert.deepEqual(outcomes.map((item) => item.outcome), ["continued", "continued", "continued", "completed"]);
    assert.equal(world.calls.extract, 1);
    assert.equal(world.calls.chunk, 1);
    assert.equal(world.calls.embed, 1);
    assert.equal(world.calls.overview, 1);
    assert.equal(queue.only(documentId).status, "completed");
    assert.deepEqual(queue.only(documentId).stagesCompleted, ["extract", "chunk", "embed", "overview", "finalize"]);
    assert.equal(world.document.embedding?.status, "ready");
    assert.equal(world.document.overview?.status, "ready");
    assert.equal(chatReady(world.document), true);
    const idle = await runProcessingTick(deps(queue, world, clock));
    assert.equal(idle.claimed, false);
    assert.equal(world.calls.extract, 1);
  });

  it("retries a failed embedding after the backoff and does not retry quota", async () => {
    const queue = jobQueue();
    queue.enqueue(documentId);
    const world = pipelineWorld();
    world.failNextEmbed = true;
    const clock = { time: 0 };
    for (let step = 0; step < 4 && queue.only(documentId).status !== "retry_wait"; step += 1) {
      await runProcessingTick(deps(queue, world, clock));
    }
    assert.equal(queue.only(documentId).status, "retry_wait");
    assert.equal(queue.only(documentId).failureCategory, "embedding_provider_error");
    assert.equal(world.calls.embed, 1);
    const early = await runProcessingTick(deps(queue, world, clock));
    assert.equal(early.claimed, false);
    clock.time = 10_000;
    const resumed = await runProcessingTick(deps(queue, world, clock));
    assert.equal(resumed.outcome, "continued");
    assert.equal(world.calls.embed, 2);
    const quota = jobQueue();
    quota.enqueue(documentId);
    const blocked = pipelineWorld();
    blocked.quota = true;
    blocked.document = { ...blocked.document, status: "ready", chunking: readyChunking() };
    const stopped = await runProcessingTick(deps(quota, blocked, clock));
    assert.equal(stopped.outcome, "failed");
    assert.equal(quota.only(documentId).failureCategory, "resource_exhausted");
    const again = await runProcessingTick(deps(quota, blocked, clock));
    assert.equal(again.claimed, false);
    assert.equal(blocked.calls.embed, 1);
  });

  it("recovers an expired lease, rejects a stale finish, and cancels a deleted document", async () => {
    const queue = jobQueue();
    const job = queue.enqueue(documentId);
    queue.expire(job.id, new Date(0));
    const world = pipelineWorld();
    world.document = { ...world.document, status: "processing" };
    const clock = { time: 1_000 };
    let released = 0;
    const recovered = await runProcessingTick({
      ...deps(queue, world, clock),
      releaseAbandoned: async () => {
        released += 1;
        if (world.document.status === "processing") world.document = { ...world.document, status: "uploaded" };
      },
    });
    assert.equal(recovered.claimed, true);
    assert.equal(released, 1);
    assert.equal(queue.only(documentId).attempt, 1);
    assert.equal(queue.only(documentId).recoveryCount, 1);
    const held = jobQueue();
    held.enqueue(documentId);
    const adapter = held.adapter();
    const stale = await runProcessingTick({
      ...deps(held, pipelineWorld(), { time: 0 }),
      jobs: {
        ...adapter,
        async finish(id, token, patch, now) {
          held.steal(id);
          return adapter.finish(id, token, patch, now);
        },
      },
    });
    assert.equal(stale.outcome, "stale");
    assert.equal(held.only(documentId).status, "processing");
    assert.equal(held.only(documentId).leaseToken, "newer-worker");
    const firstClaim = await adapter.claim(new Date(0), 60_000);
    const secondClaim = await adapter.claim(new Date(0), 60_000);
    assert.equal(firstClaim, null);
    assert.equal(secondClaim, null);
    const open = jobQueue();
    const claimed = await open.adapter().claim(new Date(0), 60_000);
    open.enqueue(documentId);
    const owner = await open.adapter().claim(new Date(0), 60_000);
    const rival = await open.adapter().claim(new Date(0), 60_000);
    assert.ok(owner?.leaseToken);
    assert.equal(rival, null);
    assert.equal(claimed, null);
    open.cancel(documentId);
    const afterDelete = await runProcessingTick(deps(open, pipelineWorld(), { time: 0 }));
    assert.equal(afterDelete.claimed, false);
    assert.equal(open.only(documentId).status, "cancelled");
    assert.equal(open.activeCount(documentId), 0);
    const exhausted = jobQueue();
    const expired = exhausted.enqueue(documentId);
    exhausted.expire(expired.id, new Date(0));
    exhausted.only(documentId).attempt = 3;
    const stopped = await runProcessingTick(deps(exhausted, pipelineWorld(), { time: 1_000 }));
    assert.equal(stopped.claimed, false);
    assert.equal(exhausted.only(documentId).status, "failed");
    assert.equal(exhausted.only(documentId).failureCategory, "processing_timeout");
  });

  it("completes when the overview fails and leaves embeddings ready", async () => {
    const queue = jobQueue();
    queue.enqueue(documentId);
    const world = pipelineWorld();
    world.overviewFails = true;
    const clock = { time: 0 };
    const outcomes = [];
    for (let step = 0; step < 4; step += 1) outcomes.push(await runProcessingTick(deps(queue, world, clock)));
    assert.equal(outcomes[3]?.outcome, "completed");
    assert.equal(world.document.embedding?.status, "ready");
    assert.equal(world.document.overview?.status, "failed");
    assert.equal(chatReady(world.document), true);
  });

  it("declares one active job per document in the Mongo model", () => {
    const unique = ProcessingJobModel.schema.indexes().find((entry) => {
      const [fields, options] = entry;
      const partial = options?.partialFilterExpression as { status?: { $in?: string[] } } | undefined;
      return fields.documentId === 1 && options?.unique === true && partial?.status?.$in?.includes("processing");
    });
    assert.ok(unique);
  });
});

function deps(queue: ReturnType<typeof jobQueue>, world: ReturnType<typeof pipelineWorld>, clock: { time: number }): WorkerDeps {
  return {
    now: () => new Date(clock.time),
    leaseMs: 60_000,
    random: () => 0,
    pipeline: () => world.pipeline,
    jobs: queue.adapter(),
  };
}

function jobQueue() {
  const jobs: PublicProcessingJob[] = [];
  let issued = 0;
  const state = {
    enqueue(targetDocumentId: string): PublicProcessingJob {
      const active = jobs.find((job) => job.documentId === targetDocumentId && ["queued", "processing", "retry_wait"].includes(job.status));
      if (active) return clone(active);
      issued += 1;
      const created = blank(targetDocumentId, `job-${issued}`);
      jobs.push(created);
      return clone(created);
    },
    only(targetDocumentId: string): PublicProcessingJob {
      const job = jobs.find((item) => item.documentId === targetDocumentId);
      if (!job) throw new Error("missing job");
      return job;
    },
    activeCount(targetDocumentId: string): number {
      return jobs.filter((job) => job.documentId === targetDocumentId && ["queued", "processing", "retry_wait"].includes(job.status)).length;
    },
    expire(id: string, at: Date) {
      const job = jobs.find((item) => item.id === id);
      if (!job) return;
      job.status = "processing";
      job.leaseToken = "expired-worker";
      job.leaseExpiresAt = at.toISOString();
    },
    steal(id: string) {
      const job = jobs.find((item) => item.id === id);
      if (!job) return;
      job.leaseToken = "newer-worker";
    },
    cancel(targetDocumentId: string) {
      for (const job of jobs) {
        if (job.documentId === targetDocumentId && ["queued", "processing", "retry_wait"].includes(job.status)) {
          job.status = "cancelled";
          job.leaseToken = null;
          job.failureCategory = "document_deleted";
        }
      }
    },
    adapter() {
      return {
        async requeueExpired(now: Date) {
          let count = 0;
          for (const job of jobs) {
            if (job.status !== "processing" || !job.leaseExpiresAt || new Date(job.leaseExpiresAt) > now) continue;
            count += 1;
            job.leaseToken = null;
            job.leaseExpiresAt = null;
            if (job.attempt < job.maxAttempts) {
              job.status = "queued";
              job.recovered = true;
              job.attempt += 1;
              job.recoveryCount += 1;
              job.nextRunAt = now.toISOString();
            } else {
              job.status = "failed";
              job.failureCategory = "processing_timeout";
            }
          }
          return count;
        },
        async claim(now: Date, leaseMs: number) {
          const due = jobs
            .filter((job) => (job.status === "queued" || job.status === "retry_wait") && new Date(job.nextRunAt) <= now)
            .sort((left, right) => left.nextRunAt.localeCompare(right.nextRunAt));
          const job = due[0];
          if (!job) return null;
          job.status = "processing";
          job.leaseToken = `lease-${issued}-${job.attempt}`;
          job.leaseExpiresAt = new Date(now.getTime() + leaseMs).toISOString();
          return clone(job);
        },
        async finish(id: string, token: string, patch: JobPatch, _now?: Date) {
          const job = jobs.find((item) => item.id === id);
          if (!job || job.status !== "processing" || job.leaseToken !== token) return null;
          job.status = patch.status;
          job.stage = patch.stage ?? job.stage;
          job.stagesCompleted = patch.stagesCompleted ?? job.stagesCompleted;
          job.attempt = patch.attempt ?? job.attempt;
          job.failureCategory = patch.failureCategory ?? null;
          job.message = patch.message ?? null;
          job.nextRunAt = (patch.nextRunAt ?? nowOrNull())?.toISOString() ?? job.nextRunAt;
          job.leaseToken = null;
          job.leaseExpiresAt = null;
          job.recovered = false;
          return clone(job);
        },
      };
    },
  };
  return state;
}

function pipelineWorld() {
  const world: {
    document: PublicDocument;
    calls: { extract: number; chunk: number; embed: number; overview: number };
    failNextEmbed: boolean;
    quota: boolean;
    overviewFails: boolean;
    pipeline: PipelineDeps;
  } = {
    document: blankDocument(),
    calls: { extract: 0, chunk: 0, embed: 0, overview: 0 },
    failNextEmbed: false,
    quota: false,
    overviewFails: false,
    pipeline: {
      async load() {
        return world.document;
      },
      async extract() {
        world.calls.extract += 1;
        world.document = { ...world.document, status: "ready" };
        return world.document;
      },
      async chunk() {
        world.calls.chunk += 1;
        world.document = { ...world.document, chunking: readyChunking() };
        return world.document;
      },
      async embed() {
        world.calls.embed += 1;
        if (world.quota) throw new HttpError(429, "Embedding quota was exhausted.");
        if (world.failNextEmbed) {
          world.failNextEmbed = false;
          world.document = { ...world.document, embedding: { ...readyEmbedding(), status: "failed", message: "temporary" } };
          return { document: world.document };
        }
        world.document = { ...world.document, embedding: readyEmbedding() };
        return { document: world.document };
      },
      async pages() {
        return [{ text: "Mileage reimbursement rules for travel." }];
      },
      async claimOverview() {
        return "claimed";
      },
      async saveOverview(_id, overview) {
        world.calls.overview += 1;
        world.document = { ...world.document, overview };
        return world.document;
      },
      generator: {
        model: "test",
        assertConfigured() {},
        async generate() {
          if (world.overviewFails) throw new GenerationError("empty");
          return { answer: "Mileage reimbursement rules.", insufficientContext: false, citationIds: [], model: "test", usage: null };
        },
      },
    },
  };
  return world;
}

function blank(targetDocumentId: string, id: string): PublicProcessingJob {
  return {
    id,
    documentId: targetDocumentId,
    ownerId,
    type: "document_processing",
    stage: "extract",
    status: "queued",
    attempt: 0,
    maxAttempts: 3,
    startedAt: null,
    completedAt: null,
    nextRunAt: new Date(0).toISOString(),
    failureCategory: null,
    message: null,
    version: "job-v1",
    stagesCompleted: [],
    recoveryCount: 0,
    recovered: false,
    leaseToken: null,
    leaseExpiresAt: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function blankDocument(): PublicDocument {
  return {
    id: documentId,
    originalName: "manual.pdf",
    mimeType: "application/pdf",
    size: 10,
    status: "uploaded",
    pageCount: 1,
    processing: null,
    chunking: null,
    embedding: null,
    overview: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}

function readyChunking(): NonNullable<PublicDocument["chunking"]> {
  return {
    status: "ready",
    chunkCount: 1,
    totalTokens: 10,
    pagesChunked: 1,
    pagesSkipped: 0,
    chunkingVersion: "1",
    encoding: "cl100k",
    targetTokens: 500,
    overlapTokens: 50,
    message: null,
  };
}

function readyEmbedding(): NonNullable<PublicDocument["embedding"]> {
  return {
    status: "ready",
    totalChunks: 1,
    embeddedChunks: 1,
    failedChunks: 0,
    pendingChunks: 0,
    model: "gemini-embedding-001",
    dimensions: 768,
    embeddingVersion: "1",
    embeddedAt: null,
    message: null,
  };
}

function clone(job: PublicProcessingJob): PublicProcessingJob {
  return { ...job, stagesCompleted: [...job.stagesCompleted] };
}

function nowOrNull(): Date {
  return new Date(0);
}
