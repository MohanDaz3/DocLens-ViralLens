import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";
import express from "express";
import { Types } from "mongoose";
import { parseEnv } from "../src/config/env";
import { errorHandler } from "../src/middleware/error-handler";
import { createRequireAuth } from "../src/middleware/require-auth";
import type { SessionUser } from "../src/modules/auth/session.service";
import { signAccessToken } from "../src/modules/auth/token.service";
import { createDocumentsRouter } from "../src/modules/documents/documents.routes";
import type { ChunkingSummary, EmbeddingSummary, StoredDocument } from "../src/modules/documents/documents.types";
import {
  buildVectorSearchPipeline,
  classifyVectorSearchFailure,
  createVectorSearchStore,
  type VectorSearchPipeline,
} from "../src/modules/retrieval/retrieval.persistence";
import { searchDocumentChunks, type RetrievalDeps } from "../src/modules/retrieval/retrieval.service";
import { parseSearchBody } from "../src/modules/retrieval/retrieval.validation";
import type { EmbeddingProvider } from "../src/services/embeddings/embedding-provider";
import {
  createGeminiEmbeddingProvider,
  type GeminiEmbeddingRequest,
} from "../src/services/embeddings/gemini-embedding.provider";
import type { EmbeddingTask } from "../src/services/embeddings/embedding.types";
import { HttpError } from "../src/utils/http-error";

const atlasUri = "mongodb+srv://user:secret-password@cluster.example.mongodb.net/doculens";
const ownerId = "c".repeat(24);
const documentId = "a".repeat(24);
const otherOwnerId = "b".repeat(24);

describe("retrieval configuration", () => {
  it("defaults the Atlas index, candidate cap, and result limits", () => {
    const env = parseEnv({ MONGODB_URI: atlasUri });
    assert.equal(env.VECTOR_SEARCH_INDEX, "documentChunks_vector");
    assert.equal(env.VECTOR_SEARCH_NUM_CANDIDATES, 150);
    assert.equal(env.VECTOR_SEARCH_DEFAULT_LIMIT, 5);
    assert.equal(env.VECTOR_SEARCH_MAX_LIMIT, 10);
    assert.equal(env.VECTOR_SEARCH_TIMEOUT_MS, 10_000);
  });

  it("rejects an unbounded candidate count", () => {
    assert.throws(
      () => parseEnv({ MONGODB_URI: atlasUri, VECTOR_SEARCH_NUM_CANDIDATES: "10000" }),
      /VECTOR_SEARCH_NUM_CANDIDATES/,
    );
    assert.throws(
      () => parseEnv({ MONGODB_URI: atlasUri, VECTOR_SEARCH_NUM_CANDIDATES: "5" }),
      /VECTOR_SEARCH_NUM_CANDIDATES/,
    );
  });
});

describe("query embeddings", () => {
  it("uses gemini-embedding-001, RETRIEVAL_QUERY, and 768 dimensions", async () => {
    const seen: GeminiEmbeddingRequest[] = [];
    const library = fixture({
      provider: createGeminiEmbeddingProvider({
        apiKey: "test-key",
        model: "gemini-embedding-001",
        dimensions: 768,
        timeoutMs: 1000,
        client: {
          async embedContent(params) {
            seen.push(params);
            return { embeddings: [{ values: filled(768, 0.424242) }] };
          },
        },
      }),
    });
    const result = await searchDocumentChunks(library.input(), library.deps());
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.model, "gemini-embedding-001");
    assert.equal(seen[0]?.config.taskType, "RETRIEVAL_QUERY");
    assert.equal(seen[0]?.config.outputDimensionality, 768);
    assert.equal("autoTruncate" in (seen[0]?.config ?? {}), false);
    assert.equal(seen[0]?.contents[0], "Where is the refund policy?");
    assert.equal(library.searches[0]?.queryVector.length, 768);
    assert.equal(result.results[0]?.text, "Refunds are allowed within 30 days.");
    assert.equal(JSON.stringify(result).includes("0.424242"), false);
  });

  it("rejects a vector that is not 768 finite numbers", async () => {
    const library = fixture();
    library.provider.embed = async () => [filled(3, 0.2)];
    await assert.rejects(
      () => searchDocumentChunks(library.input(), library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 502,
    );
    assert.equal(library.searches.length, 0);
  });

  it("rejects a missing API key before search", async () => {
    const library = fixture({
      provider: createGeminiEmbeddingProvider({
        apiKey: undefined,
        model: "gemini-embedding-001",
        dimensions: 768,
        timeoutMs: 1000,
      }),
    });
    await assert.rejects(
      () => searchDocumentChunks(library.input(), library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 503 && error.message === "Embeddings are not configured.",
    );
    assert.equal(library.searches.length, 0);
  });

  it("does not return a provider secret when embedding fails", async () => {
    const library = fixture();
    library.provider.embed = async () => {
      throw new Error("request failed for key sk-live-secret");
    };
    await assert.rejects(
      () => searchDocumentChunks(library.input(), library.deps()),
      (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.message.includes("sk-live-secret"), false);
        return true;
      },
    );
  });
});

describe("retrieval readiness and ownership", () => {
  it("returns 404 for another user's document and does not embed or search", async () => {
    const library = fixture();
    await assert.rejects(
      () => searchDocumentChunks(library.input(otherOwnerId), library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 404,
    );
    assert.equal(library.calls.length, 0);
    assert.equal(library.searches.length, 0);
  });

  it("returns 400 for an invalid document id", async () => {
    const library = fixture();
    await assert.rejects(
      () => searchDocumentChunks({ ...library.input(), documentId: "not-an-id" }, library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 400,
    );
    assert.equal(library.calls.length, 0);
  });

  it("requires extraction, sections, and embeddings", async () => {
    const library = fixture();
    library.document = readyDocument({ status: "uploaded" });
    await expectStatus(library, 409, "Extract the PDF");

    library.document = readyDocument({ chunking: chunking("pending") });
    await expectStatus(library, 409, "Prepare sections");

    library.document = readyDocument({ chunking: chunking("ready", 0) });
    await expectStatus(library, 409, "no sections");

    library.document = readyDocument({ embedding: embedding("pending", 0) });
    await expectStatus(library, 409, "Generate embeddings");

    library.document = readyDocument({ embedding: embedding("processing", 1) });
    await expectStatus(library, 409, "Generate embeddings");

    library.document = readyDocument();
    library.embeddedCount = 0;
    await expectStatus(library, 409, "Generate embeddings");
    assert.equal(library.calls.length, 0);
    assert.equal(library.searches.length, 0);
  });

  it("searches the embedded sections when embedding is only partial", async () => {
    const library = fixture();
    library.document = readyDocument({
      embedding: embedding("failed", 1, 1),
    });
    library.embeddedCount = 1;
    const result = await searchDocumentChunks(library.input(), library.deps());
    assert.equal(result.partial, true);
    assert.match(result.message ?? "", /not embedded yet/);
    assert.equal(result.count, 1);
    assert.equal(library.searches.length, 1);
  });
});

describe("Atlas vector search", () => {
  it("filters by owner and document inside the first stage", async () => {
    let pipeline: VectorSearchPipeline | null = null;
    let timeout = 0;
    const store = createVectorSearchStore({
      indexName: "documentChunks_vector",
      timeoutMs: 4321,
      aggregate: async (stages, timeoutMs) => {
        pipeline = stages;
        timeout = timeoutMs;
        return [
          rawHit(documentId, 0.91),
          { ...rawHit(documentId, 0.2), documentId: "d".repeat(24) },
          { ...rawHit(documentId, Number.NaN), _id: "1".repeat(24) },
        ];
      },
    });
    const library = fixture();
    const result = await searchDocumentChunks(library.input(), library.deps({ vectors: store, numCandidates: 150 }));
    assert.ok(pipeline);
    const stages: VectorSearchPipeline = pipeline;
    assert.equal(timeout, 4321);
    assert.equal(Object.keys(stages[0] ?? {})[0], "$vectorSearch");
    assert.equal(stages[0].$vectorSearch.index, "documentChunks_vector");
    assert.equal(stages[0].$vectorSearch.path, "embedding");
    assert.equal(stages[0].$vectorSearch.limit, 5);
    assert.equal(stages[0].$vectorSearch.numCandidates, 150);
    assert.equal(stages[0].$vectorSearch.queryVector.length, 768);
    assert.equal(stages[0].$vectorSearch.filter.owner.equals(ownerId), true);
    assert.equal(stages[0].$vectorSearch.filter.documentId.equals(documentId), true);
    assert.deepEqual(stages[1], { $match: { embeddingStatus: "ready" } });
    assert.deepEqual(stages[2].$project.score, { $meta: "vectorSearchScore" });
    assert.equal(Object.hasOwn(stages[2].$project, "embedding"), false);
    assert.equal(JSON.stringify(stages).includes('"$text"'), false);
    assert.equal(result.count, 1);
    assert.equal(result.results[0]?.pageNumber, 2);
    assert.equal(result.results[0]?.chunkIndex, 1);
    assert.equal(result.results[0]?.tokenCount, 40);
    assert.equal(result.results[0]?.score, 0.91);
    assert.equal(Object.hasOwn(result.results[0] ?? {}, "embedding"), false);
    assert.equal(Object.hasOwn(result.results[0] ?? {}, "owner"), false);
    assert.equal(JSON.stringify(result).includes("0.424242"), false);
    assert.equal(JSON.stringify(result).includes("embed-attempt"), false);
  });

  it("caps the candidate and result window", () => {
    const pipeline = buildVectorSearchPipeline({
      indexName: "documentChunks_vector",
      ownerId,
      documentId,
      queryVector: filled(768, 0.1),
      limit: 5000,
      numCandidates: 50_000,
    });
    assert.equal(pipeline[0].$vectorSearch.limit, 20);
    assert.equal(pipeline[0].$vectorSearch.numCandidates, 1000);
    assert.ok(pipeline[0].$vectorSearch.filter.owner instanceof Types.ObjectId);
  });

  it("returns an empty list when Atlas finds nothing", async () => {
    const store = createVectorSearchStore({
      indexName: "documentChunks_vector",
      timeoutMs: 1000,
      aggregate: async () => [],
    });
    const library = fixture();
    const result = await searchDocumentChunks(library.input(), library.deps({ vectors: store }));
    assert.deepEqual(result.results, []);
    assert.equal(result.count, 0);
  });

  it("returns an actionable error when the vector index is missing", async () => {
    const library = fixture();
    const store = failingStore(new Error("index documentChunks_vector does not exist SECRET-DETAIL"));
    await assert.rejects(
      () => searchDocumentChunks(library.input(), library.deps({ vectors: store })),
      (error: unknown) => {
        assert.ok(error instanceof HttpError);
        assert.equal(error.statusCode, 503);
        assert.match(error.message, /documentChunks_vector/);
        assert.match(error.message, /Active/);
        assert.equal(error.message.includes("SECRET-DETAIL"), false);
        return true;
      },
    );
    assert.equal(classifyVectorSearchFailure(new Error("$vectorSearch stage is only allowed on MongoDB Atlas"), "documentChunks_vector"), "missing_index");
    assert.equal(classifyVectorSearchFailure({ code: 27, codeName: "IndexNotFound", message: "SECRET-DETAIL" }, "documentChunks_vector"), "missing_index");
  });

  it("hides database failures and timeouts", async () => {
    const library = fixture();
    await assert.rejects(
      () => searchDocumentChunks(library.input(), library.deps({ vectors: failingStore(new Error("ECONNRESET SECRET-DETAIL")) })),
      (error: unknown) => error instanceof HttpError && error.statusCode === 502 && error.message === "Search could not be completed." && !error.message.includes("SECRET-DETAIL"),
    );
    await assert.rejects(
      () => searchDocumentChunks(library.input(), library.deps({
        vectors: failingStore({ code: 50, codeName: "MaxTimeMSExpired", message: "SECRET-DETAIL" }),
      })),
      (error: unknown) => error instanceof HttpError && error.statusCode === 504 && error.message === "Search timed out. Try again.",
    );
  });
});

describe("search routes", () => {
  it("searches for the authenticated owner and rejects unsafe input", async () => {
    const library = fixture();
    const accounts = [user(ownerId), user(otherOwnerId)];
    const app = express();
    app.use(express.json());
    app.use(
      "/api/documents",
      createDocumentsRouter({
        requireAuth: createRequireAuth({
          async findById(id) {
            return accounts.find((account) => account.id === id) ?? null;
          },
        }),
        storage: {
          provider: "gridfs",
          async save() { throw new Error("unused"); },
          async get() { throw new Error("unused"); },
          async delete() {},
        },
        store: library.store,
        pages: {
          async replace() {},
          async deleteOwned() {},
          async deleteAttempt() {},
          async countAttempt() { return 0; },
          async listOwned() { return { items: [], total: 0 }; },
        },
        maxBytes: 1024,
        retrieval: library.deps(),
      }),
    );
    app.use(errorHandler);
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const token = signAccessToken(accounts[0]!);
      const other = signAccessToken(accounts[1]!);
      const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

      const invalid = await fetch(`${base}/api/documents/not-an-id/search`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "refunds" }),
      });
      assert.equal(invalid.status, 400);

      const denied = await fetch(`${base}/api/documents/${documentId}/search`, {
        method: "POST",
        headers: { Authorization: `Bearer ${other}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query: "refunds" }),
      });
      assert.equal(denied.status, 404);

      const anonymous = await fetch(`${base}/api/documents/${documentId}/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "refunds" }),
      });
      assert.equal(anonymous.status, 401);

      const empty = await fetch(`${base}/api/documents/${documentId}/search`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "   " }),
      });
      assert.equal(empty.status, 400);

      const unsafe = await fetch(`${base}/api/documents/${documentId}/search`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          query: "refunds",
          ownerId: otherOwnerId,
          queryVector: filled(4, 0.424242),
          pipeline: [{ $match: { owner: otherOwnerId } }],
          index: "other_index",
        }),
      });
      assert.equal(unsafe.status, 400);
      assert.equal(library.searches.length, 0);

      const found = await fetch(`${base}/api/documents/${documentId}/search`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "Where is the refund policy?" }),
      });
      const body = await found.text();
      assert.equal(found.status, 200);
      assert.equal(body.includes("0.424242"), false);
      assert.equal(body.includes("embeddingAttemptId"), false);
      assert.equal(body.includes("\"owner\""), false);
      const parsed = JSON.parse(body) as {
        success: boolean;
        data: { documentId: string; query: string; count: number; results: { text: string; score: number }[] };
      };
      assert.equal(parsed.success, true);
      assert.equal(parsed.data.documentId, documentId);
      assert.equal(parsed.data.query, "Where is the refund policy?");
      assert.equal(parsed.data.count, 1);
      assert.equal(parsed.data.results[0]?.text, "Refunds are allowed within 30 days.");
      assert.equal(library.searches[0]?.ownerId, ownerId);
      assert.equal(library.searches[0]?.documentId, documentId);
      assert.equal(library.calls[0]?.task, "RETRIEVAL_QUERY");
    } finally {
      await close(server);
    }
  });

  it("rejects a limit above the configured maximum", () => {
    assert.throws(
      () => parseSearchBody({ query: "refunds", limit: 11 }, { defaultLimit: 5, maxLimit: 10 }),
      (error: unknown) => error instanceof HttpError && error.statusCode === 400,
    );
    const parsed = parseSearchBody({ query: "  refunds  " }, { defaultLimit: 5, maxLimit: 10 });
    assert.deepEqual(parsed, { query: "refunds", limit: 5 });
  });
});

function filled(length: number, value: number): number[] {
  return Array.from({ length }, () => value);
}

function chunking(status: ChunkingSummary["status"], chunkCount = 2): ChunkingSummary {
  return {
    status,
    chunkCount,
    totalTokens: 20,
    pagesChunked: 1,
    pagesSkipped: 0,
    chunkingVersion: "1",
    encoding: "cl100k_base",
    targetTokens: 800,
    overlapTokens: 120,
    message: null,
  };
}

function embedding(status: EmbeddingSummary["status"], embeddedChunks: number, failedChunks = 0): EmbeddingSummary {
  return {
    status,
    totalChunks: 2,
    embeddedChunks,
    failedChunks,
    pendingChunks: Math.max(0, 2 - embeddedChunks - failedChunks),
    model: "gemini-embedding-001",
    dimensions: 768,
    embeddingVersion: "1",
    embeddedAt: null,
    message: null,
  };
}

function readyDocument(overrides: Partial<StoredDocument> = {}): StoredDocument {
  return {
    id: documentId,
    ownerId,
    originalName: "notes.pdf",
    storedName: "notes.pdf",
    mimeType: "application/pdf",
    size: 10,
    storageKey: "d".repeat(24),
    storageProvider: "gridfs",
    status: "ready",
    pageCount: 2,
    processing: null,
    chunking: chunking("ready"),
    embedding: embedding("ready", 2),
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

function rawHit(id: string, score: number) {
  return {
    _id: "e".repeat(24),
    documentId: id,
    pageNumber: 2,
    chunkIndex: 1,
    text: "Refunds are allowed within 30 days.",
    tokenCount: 40,
    score,
    embedding: filled(8, 0.424242),
    owner: ownerId,
    embeddingAttemptId: "embed-attempt",
  };
}

type RecordedSearch = {
  ownerId: string;
  documentId: string;
  queryVector: number[];
  limit: number;
  numCandidates: number;
};

function fixture(options: { provider?: EmbeddingProvider } = {}) {
  let record = readyDocument();
  const calls: { task: EmbeddingTask; texts: string[] }[] = [];
  const searches: RecordedSearch[] = [];
  const provider = options.provider ?? {
    model: "gemini-embedding-001",
    dimensions: 768,
    assertConfigured() {},
    async embed(_task, texts) {
      return texts.map(() => filled(768, 0.424242));
    },
  };
  const wrapped: EmbeddingProvider = {
    model: provider.model,
    dimensions: provider.dimensions,
    assertConfigured: () => provider.assertConfigured(),
    async embed(task, texts) {
      calls.push({ task, texts: [...texts] });
      return provider.embed(task, texts);
    },
  };
  const state = {
    calls,
    searches,
    provider: wrapped,
    embeddedCount: 1,
    get document() { return record; },
    set document(value: StoredDocument) { record = value; },
    store: {
      async create() { throw new Error("unused"); },
      async list() { return { items: [], total: 0 }; },
      async findOwned(userId: string, id: string) {
        return record.ownerId === userId && record.id === id ? record : null;
      },
      async findByName() { return null; },
      async removeOwned() { return null; },
    },
    input(userId = ownerId) {
      return { ownerId: userId, documentId, query: "Where is the refund policy?" };
    },
    deps(overrides: Partial<RetrievalDeps> = {}): RetrievalDeps {
      return {
        documents: this.store,
        readiness: { async countEmbedded() { return state.embeddedCount; } },
        provider: wrapped,
        vectors: {
          async search(request) {
            searches.push(request);
            return [
              {
                id: "e".repeat(24),
                documentId,
                pageNumber: 2,
                chunkIndex: 1,
                text: "Refunds are allowed within 30 days.",
                tokenCount: 40,
                score: 0.91,
              },
            ];
          },
        },
        maxRetries: 0,
        defaultLimit: 5,
        maxLimit: 10,
        numCandidates: 150,
        indexName: "documentChunks_vector",
        sleep: async () => undefined,
        random: () => 0,
        ...overrides,
      };
    },
  };
  return state;
}

function failingStore(error: unknown) {
  return createVectorSearchStore({
    indexName: "documentChunks_vector",
    timeoutMs: 1000,
    aggregate: async () => {
      throw error;
    },
  });
}

async function expectStatus(library: ReturnType<typeof fixture>, statusCode: number, message: string) {
  await assert.rejects(
    () => searchDocumentChunks(library.input(), library.deps()),
    (error: unknown) => error instanceof HttpError && error.statusCode === statusCode && error.message.includes(message),
  );
}

function user(id: string): SessionUser {
  const now = new Date(0);
  return {
    id,
    name: "Reader",
    email: `${id}@example.com`,
    role: "user",
    isActive: true,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
    refreshTokenHash: null,
    refreshTokenExpiresAt: null,
    previousRefreshTokenHash: null,
    refreshRotatedAt: null,
  };
}

type AddressInfo = { port: number };

async function listen(app: express.Express): Promise<Server> {
  const server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return server;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
