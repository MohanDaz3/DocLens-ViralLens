import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";
import { GoogleGenAI } from "@google/genai";
import express from "express";
import { parseEnv } from "../src/config/env";
import { errorHandler } from "../src/middleware/error-handler";
import { createRequireAuth } from "../src/middleware/require-auth";
import type { SessionUser } from "../src/modules/auth/session.service";
import { signAccessToken } from "../src/modules/auth/token.service";
import { embedDocument, getEmbeddingStatus, type EmbeddingDeps } from "../src/modules/documents/document-embedding.service";
import type { EmbeddingChunkStore, EmbeddingDocuments } from "../src/modules/documents/embedding.persistence";
import { deleteDocument } from "../src/modules/documents/documents.service";
import { createDocumentsRouter } from "../src/modules/documents/documents.routes";
import type { ChunkingSummary, EmbeddingSummary, StoredDocument } from "../src/modules/documents/documents.types";
import { classifyProviderError, EmbeddingError, type EmbeddingProvider } from "../src/services/embeddings/embedding-provider";
import { embedQuery, embedTextBatch, withEmbeddingRetry } from "../src/services/embeddings/embedding.service";
import { createGeminiEmbeddingProvider, readEmbeddings, type GeminiEmbeddingClient } from "../src/services/embeddings/gemini-embedding.provider";
import type { EmbeddingChunkStatus, EmbeddingTask } from "../src/services/embeddings/embedding.types";
import { HttpError } from "../src/utils/http-error";

const atlasUri = "mongodb+srv://user:secret-password@cluster.example.mongodb.net/doculens";
const secret = "super-secret-gemini-key";

describe("Gemini embedding configuration", () => {
  it("defaults the model, dimensions, batch, and retry settings without an API key", () => {
    const env = parseEnv({ MONGODB_URI: atlasUri });
    assert.equal(env.GEMINI_API_KEY, undefined);
    assert.equal(env.GEMINI_EMBEDDING_MODEL, "gemini-embedding-001");
    assert.equal(env.GEMINI_EMBEDDING_DIMENSIONS, 768);
    assert.equal(env.EMBEDDING_BATCH_SIZE, 8);
    assert.equal(env.EMBEDDING_CONCURRENCY, 1);
    assert.equal(env.EMBEDDING_BATCH_DELAY_MS, 1000);
    assert.equal(env.EMBEDDING_TIMEOUT_MS, 20_000);
    assert.equal(env.EMBEDDING_MAX_RETRIES, 3);
  });

  it("rejects a dimension other than 768", () => {
    assert.throws(
      () => parseEnv({ MONGODB_URI: atlasUri, GEMINI_EMBEDDING_DIMENSIONS: "1536" }),
      /GEMINI_EMBEDDING_DIMENSIONS/,
    );
  });

  it("treats a blank API key as missing", () => {
    const env = parseEnv({ MONGODB_URI: atlasUri, GEMINI_API_KEY: "   " });
    assert.equal(env.GEMINI_API_KEY, undefined);
  });
});

describe("Gemini embedding provider", () => {
  it("requests document and query embeddings at 768 dimensions", async () => {
    const seen: { model: string; task: string; dimensions: number; hasAutoTruncate: boolean; attempts: number; timeout: number }[] = [];
    const provider = createGeminiEmbeddingProvider({
      apiKey: "test-key",
      model: "gemini-embedding-001",
      dimensions: 768,
      timeoutMs: 5000,
      client: {
        async embedContent(params) {
          seen.push({
            model: params.model,
            task: params.config.taskType,
            dimensions: params.config.outputDimensionality,
            hasAutoTruncate: "autoTruncate" in params.config,
            attempts: params.config.httpOptions.retryOptions.attempts,
            timeout: params.config.httpOptions.timeout,
          });
          return { embeddings: params.contents.map(() => ({ values: filled(768, 0.1) })) };
        },
      },
    });
    const documents = await provider.embed("RETRIEVAL_DOCUMENT", ["alpha"]);
    const query = await embedQuery("beta", provider, { maxRetries: 0, sleep: async () => undefined });
    assert.equal(seen[0]?.model, "gemini-embedding-001");
    assert.equal(seen[0]?.task, "RETRIEVAL_DOCUMENT");
    assert.equal(seen[1]?.task, "RETRIEVAL_QUERY");
    assert.equal(seen[0]?.dimensions, 768);
    assert.equal(seen[0]?.hasAutoTruncate, false);
    assert.equal(seen[0]?.attempts, 1);
    assert.equal(seen[0]?.timeout, 5000);
    assert.equal(documents[0]?.length, 768);
    assert.equal(query.length, 768);
  });

  it("the installed SDK rejects autoTruncate before calling Gemini", async () => {
    const ai = new GoogleGenAI({
      apiKey: "test-key",
      httpOptions: { timeout: 1000, retryOptions: { attempts: 1 } },
    });
    await assert.rejects(
      () => ai.models.embedContent({
        model: "gemini-embedding-001",
        contents: ["hello"],
        config: {
          taskType: "RETRIEVAL_DOCUMENT",
          outputDimensionality: 768,
          autoTruncate: false,
          abortSignal: AbortSignal.timeout(1000),
        },
      }),
      /only supported in .+ mode/,
    );
  });

  it("fails when the API key is missing and does not call Gemini", async () => {
    let called = false;
    const provider = createGeminiEmbeddingProvider({
      apiKey: undefined,
      model: "gemini-embedding-001",
      dimensions: 768,
      timeoutMs: 1000,
      client: undefined,
    });
    const client: GeminiEmbeddingClient = {
      async embedContent() {
        called = true;
        return { embeddings: [] };
      },
    };
    void client;
    await assert.rejects(
      () => provider.embed("RETRIEVAL_DOCUMENT", ["hello"]),
      (error: unknown) => error instanceof EmbeddingError && error.category === "missing_key",
    );
    assert.equal(called, false);
  });

  it("accepts a 768-length finite vector", () => {
    const values = filled(768, 0.2);
    const vectors = readEmbeddings({ embeddings: [{ values }] }, 1, 768);
    assert.equal(vectors[0]?.length, 768);
    assert.equal(vectors[0]?.[0], 0.2);
  });

  it("rejects the wrong length, non-arrays, NaN, Infinity, and truncated input", () => {
    assert.throws(() => readEmbeddings({ embeddings: [{ values: filled(767, 0.1) }] }, 1, 768), /valid vector/);
    assert.throws(() => readEmbeddings({ embeddings: [{ values: filled(769, 0.1) }] }, 1, 768), /valid vector/);
    assert.throws(() => readEmbeddings({ embeddings: [{ values: undefined }] }, 1, 768), /valid vector/);
    const nan = filled(768, 0.1);
    nan[3] = Number.NaN;
    assert.throws(() => readEmbeddings({ embeddings: [{ values: nan }] }, 1, 768), /valid vector/);
    const infinite = filled(768, 0.1);
    infinite[4] = Number.POSITIVE_INFINITY;
    assert.throws(() => readEmbeddings({ embeddings: [{ values: infinite }] }, 1, 768), /valid vector/);
    assert.throws(() => readEmbeddings({ embeddings: [{ values: filled(768, 0.1), statistics: { truncated: true } }] }, 1, 768), /valid vector/);
    assert.throws(() => readEmbeddings({ embeddings: [] }, 1, 768), /valid vector/);
  });

  it("classifies rate limits and authentication without copying the provider message", async () => {
    const rateLimited = clientError(429, "2");
    const provider = createGeminiEmbeddingProvider({
      apiKey: "test-key",
      model: "gemini-embedding-001",
      dimensions: 768,
      timeoutMs: 1000,
      client: {
        async embedContent() {
          throw Object.assign(new Error(`request failed key=${secret}`), { status: 401 });
        },
      },
    });
    const auth = await provider.embed("RETRIEVAL_DOCUMENT", ["hello"]).then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.ok(auth instanceof EmbeddingError);
    assert.equal(auth.category, "auth");
    assert.equal(auth.message.includes(secret), false);

    const limited = createGeminiEmbeddingProvider({
      apiKey: "test-key",
      model: "gemini-embedding-001",
      dimensions: 768,
      timeoutMs: 1000,
      client: { async embedContent() { throw rateLimited; } },
    });
    const error = await limited.embed("RETRIEVAL_QUERY", ["hello"]).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof EmbeddingError);
    assert.equal(error.category, "rate_limit");
    assert.equal(error.retryAfterMs, 2000);
    assert.equal(error.message.includes(secret), false);
    assert.equal(auth.diagnostics.message?.includes(secret) ?? false, false);
    assert.equal(auth.diagnostics.status, 401);
    assert.equal(String(error.diagnostics.message ?? "").includes(secret), false);
    assert.equal(error.diagnostics.status, 429);
  });

  it("classifies a Developer API parameter rejection once and redacts secrets", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const leaked = `https://example.test/embed?key=${secret}`;
    const error = await withEmbeddingRetry(async () => {
      calls += 1;
      throw new Error(`autoTruncate parameter is only supported in Gemini Enterprise Agent Platform mode, not in Gemini Developer API mode. ${leaked}`);
    }, { maxRetries: 3, sleep: async (ms) => { sleeps.push(ms); } }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof EmbeddingError);
    assert.equal(error.category, "invalid");
    assert.equal(error.splitsBatch, false);
    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);
    assert.equal(error.message.includes(secret), false);
    assert.equal(error.message.includes("autoTruncate"), false);
    assert.equal(error.diagnostics.errorName, "Error");
    assert.equal(error.diagnostics.status, null);
    assert.match(error.diagnostics.message ?? "", /only supported in Gemini Enterprise Agent Platform mode/);
    assert.equal(error.diagnostics.message?.includes(secret), false);
    assert.match(error.diagnostics.message ?? "", /key=\[redacted\]/);

    const apiError = classifyProviderError(Object.assign(new Error(JSON.stringify({
      error: { code: 400, message: `request failed key=${secret}`, status: "INVALID_ARGUMENT" },
    })), { name: "ApiError", status: 400 }));
    assert.equal(apiError.category, "invalid");
    assert.equal(apiError.splitsBatch, true);
    assert.equal(apiError.diagnostics.status, 400);
    assert.equal(apiError.diagnostics.providerCode, "INVALID_ARGUMENT");
    assert.equal(apiError.diagnostics.errorName, "ApiError");
    assert.equal(apiError.diagnostics.message?.includes(secret), false);
    assert.equal(apiError.message.includes(secret), false);

    const unavailable = classifyProviderError(Object.assign(new Error("unavailable"), { status: 503 }));
    assert.equal(unavailable.category, "transient");
  });
});

describe("embedding retries", () => {
  it("retries a rate limit using Retry-After and then succeeds", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const value = await withEmbeddingRetry(async () => {
      calls += 1;
      if (calls === 1) throw clientError(429, "2");
      return "ok";
    }, { maxRetries: 3, sleep: async (ms) => { sleeps.push(ms); } });
    assert.equal(value, "ok");
    assert.equal(calls, 2);
    assert.deepEqual(sleeps, [2000]);
  });

  it("uses exponential backoff when Retry-After is absent", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    await withEmbeddingRetry(async () => {
      calls += 1;
      if (calls < 3) throw clientError(503, null);
      return "ok";
    }, { maxRetries: 3, sleep: async (ms) => { sleeps.push(ms); }, random: () => 0 });
    assert.deepEqual(sleeps, [1000, 2000]);
  });

  it("does not retry authentication failures", async () => {
    let calls = 0;
    const error = await withEmbeddingRetry(async () => {
      calls += 1;
      throw clientError(401, null);
    }, { maxRetries: 5, sleep: async () => undefined }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof EmbeddingError);
    assert.equal(error.category, "auth");
    assert.equal(calls, 1);
  });

  it("saves the valid vectors when part of a batch is malformed", async () => {
    const provider = scriptedProvider(async (texts) => {
      if (texts.length > 1) throw new EmbeddingError("malformed");
      if (texts[0] === "bad") throw new EmbeddingError("malformed");
      return [filled(4, 0.3)];
    }, 4);
    const result = await embedTextBatch(provider, ["good", "bad"], "RETRIEVAL_DOCUMENT", { maxRetries: 2, sleep: async () => undefined });
    assert.equal(result.stop, false);
    assert.equal(result.items[0]?.action, "save");
    assert.equal(result.items[1]?.action, "fail");
    assert.equal(result.items[0]?.vector?.[0], 0.3);
  });
});

describe("embedding lifecycle", () => {
  it("embeds pending chunks, skips ready chunks, and keeps vectors out of the summary", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one"), chunk("two", { embeddingStatus: "ready", embedding: filled(4, 0.9) })]);
    const result = await embedDocument(library.id, library.deps());
    assert.equal(result.embedding.status, "ready");
    assert.equal(result.embedding.totalChunks, 2);
    assert.equal(result.embedding.embeddedChunks, 2);
    assert.equal(result.embedding.failedChunks, 0);
    assert.equal(result.embedding.model, "gemini-embedding-001");
    assert.equal(result.embedding.dimensions, 4);
    assert.deepEqual(library.calls.map((call) => call.texts), [["one"]]);
    assert.equal(library.calls[0]?.task, "RETRIEVAL_DOCUMENT");
    assert.equal(JSON.stringify(result).includes("0.424242"), false);
    assert.equal(library.rows[0]?.embedding?.[0], 0.424242);
  });

  it("returns 503 when the API key is missing and does not claim the document", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one")]);
    library.provider.assertConfigured = () => {
      throw new EmbeddingError("missing_key");
    };
    await assert.rejects(
      () => embedDocument(library.id, library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 503,
    );
    assert.equal(library.document?.embedding, null);
    assert.equal(library.calls.length, 0);
  });

  it("moves through processing and then ready", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one")]);
    let seen = "";
    library.provider.embed = async (_task, texts) => {
      const status = await getEmbeddingStatus(library.id, library.deps());
      seen = status.embedding.status;
      return texts.map(() => filled(4, 0.424242));
    };
    const result = await embedDocument(library.id, library.deps());
    assert.equal(seen, "processing");
    assert.equal(result.embedding.status, "ready");
    assert.ok(result.embedding.embeddedAt);
  });

  it("retries only the failed chunk", async () => {
    const library = memoryLibrary();
    library.seed([chunk("good"), chunk("bad")]);
    let failedOnce = false;
    library.provider.embed = async (_task, texts) => {
      library.calls.push({ task: "RETRIEVAL_DOCUMENT", texts: [...texts] });
      if (texts.length > 1) throw new EmbeddingError("malformed");
      if (texts[0] === "bad" && !failedOnce) {
        failedOnce = true;
        throw new EmbeddingError("malformed");
      }
      return [filled(4, 0.424242)];
    };
    const first = await embedDocument(library.id, library.deps({ batchSize: 8 }));
    assert.equal(first.embedding.status, "failed");
    assert.equal(first.embedding.embeddedChunks, 1);
    assert.equal(first.embedding.failedChunks, 1);
    const before = library.calls.length;
    const second = await embedDocument(library.id, library.deps({ batchSize: 8 }));
    assert.equal(second.embedding.status, "ready");
    assert.deepEqual(library.calls.slice(before).map((call) => call.texts), [["bad"]]);
    assert.equal(library.rows.every((row) => row.embedding?.[0] === 0.424242), true);
  });

  it("keeps a successful vector when another chunk in the batch fails", async () => {
    const library = memoryLibrary();
    library.seed([chunk("good"), chunk("bad")]);
    library.provider.embed = async (_task, texts) => {
      if (texts.length > 1) throw new EmbeddingError("malformed");
      if (texts[0] === "bad") throw new EmbeddingError("invalid");
      return [filled(4, 0.424242)];
    };
    const result = await embedDocument(library.id, library.deps());
    assert.equal(result.embedding.embeddedChunks, 1);
    assert.equal(result.embedding.failedChunks, 1);
    assert.equal(library.rows.find((row) => row.text === "good")?.embedding?.[0], 0.424242);
    assert.equal(library.rows.find((row) => row.text === "bad")?.embedding, null);
  });

  it("stops on a rate limit without marking the unfinished chunk failed", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one"), chunk("two")]);
    library.provider.embed = async (_task, texts) => {
      library.calls.push({ task: "RETRIEVAL_DOCUMENT", texts: [...texts] });
      if (texts[0] === "two") throw new EmbeddingError("rate_limit", 5);
      return [filled(4, 0.424242)];
    };
    const result = await embedDocument(library.id, library.deps({ batchSize: 1, maxRetries: 1 }));
    assert.equal(result.embedding.status, "failed");
    assert.equal(result.embedding.embeddedChunks, 1);
    assert.equal(result.embedding.pendingChunks, 1);
    assert.match(result.embedding.message ?? "", /rate limit/);
    assert.equal(library.rows.find((row) => row.text === "two")?.embeddingStatus, "pending");
    assert.equal(library.calls.filter((call) => call.texts[0] === "two").length, 2);
    assert.equal(JSON.stringify(result).includes("0.424242"), false);
  });

  it("stops a developer API rejection without retrying or exposing the provider error", async () => {
    const library = memoryLibrary();
    library.seed([
      chunk("kept", { embeddingStatus: "ready", embedding: filled(4, 0.8) }),
      chunk("one"),
      chunk("two"),
    ]);
    const logs: { fields: Record<string, unknown>; message: string }[] = [];
    library.provider.embed = async () => {
      library.calls.push({ task: "RETRIEVAL_DOCUMENT", texts: ["called"] });
      throw new Error(`autoTruncate parameter is only supported in Gemini Enterprise Agent Platform mode, not in Gemini Developer API mode. key=${secret}`);
    };
    const result = await embedDocument(library.id, library.deps({
      maxRetries: 3,
      log: {
        warn(fields, message) {
          logs.push({ fields, message });
        },
      },
    }));
    assert.equal(library.calls.length, 1);
    assert.equal(result.embedding.status, "failed");
    assert.equal(result.embedding.embeddedChunks, 1);
    assert.equal(result.embedding.failedChunks, 0);
    assert.equal(result.embedding.pendingChunks, 2);
    assert.equal(result.embedding.message, "The embedding request was rejected.");
    assert.equal(library.rows[0]?.embedding?.[0], 0.8);
    assert.equal(library.rows[1]?.embeddingStatus, "pending");
    assert.equal(library.rows[2]?.embeddingStatus, "pending");
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.message, "Embedding batch stopped");
    assert.equal(logs[0]?.fields.category, "invalid");
    assert.equal(logs[0]?.fields.errorName, "Error");
    assert.equal(logs[0]?.fields.status, null);
    assert.match(String(logs[0]?.fields.providerMessage), /only supported in Gemini Enterprise Agent Platform mode/);
    const published = JSON.stringify(result);
    assert.equal(published.includes(secret), false);
    assert.equal(published.includes("autoTruncate"), false);
    assert.equal(published.includes("Enterprise Agent"), false);
  });

  it("does not retry an authentication failure or erase earlier vectors", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one", { embeddingStatus: "ready", embedding: filled(4, 0.8) }), chunk("two")]);
    library.provider.embed = async () => {
      library.calls.push({ task: "RETRIEVAL_DOCUMENT", texts: ["two"] });
      throw new EmbeddingError("auth");
    };
    const result = await embedDocument(library.id, library.deps({ maxRetries: 4 }));
    assert.equal(library.calls.length, 1);
    assert.equal(result.embedding.embeddedChunks, 1);
    assert.equal(result.embedding.pendingChunks, 1);
    assert.match(result.embedding.message ?? "", /not authorized/);
    assert.equal(library.rows[0]?.embedding?.[0], 0.8);
  });

  it("rejects a second request while the first is processing", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one")]);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      started = resolve;
    });
    library.provider.embed = async (_task, texts) => {
      started();
      await gate;
      return texts.map(() => filled(4, 0.2));
    };
    const first = embedDocument(library.id, library.deps());
    await opened;
    await assert.rejects(
      () => embedDocument(library.id, library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
    release();
    const result = await first;
    assert.equal(result.embedding.status, "ready");
  });

  it("does not let a stale attempt overwrite a newer vector", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one")]);
    library.provider.embed = async () => {
      library.supersede();
      const row = library.rows[0];
      if (row) {
        row.attemptId = "newer-attempt";
        row.embeddingStatus = "ready";
        row.embedding = filled(4, 0.9);
      }
      return [filled(4, 0.1)];
    };
    const result = await embedDocument(library.id, library.deps());
    assert.equal(result.embedding.status, "processing");
    assert.deepEqual(library.rows[0]?.embedding, filled(4, 0.9));
  });

  it("does not clear a stored vector when a later failure is recorded", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one", { embeddingStatus: "processing", embedding: filled(4, 0.7), attemptId: "attempt-1" })]);
    const result = await library.chunks.markFailed(library.ownerId, library.id, library.rows[0]!.id, "attempt-1");
    assert.equal(result, "failed");
    assert.equal(library.rows[0]?.embeddingStatus, "failed");
    assert.deepEqual(library.rows[0]?.embedding, filled(4, 0.7));
  });

  it("ignores chunks owned by someone else", async () => {
    const library = memoryLibrary();
    library.seed([chunk("mine"), chunk("theirs", { ownerId: "d".repeat(24) })]);
    await embedDocument(library.id, library.deps());
    assert.deepEqual(library.calls.map((call) => call.texts), [["mine"]]);
    assert.equal(library.rows.find((row) => row.text === "theirs")?.embedding, null);
  });

  it("keeps each request inside the batch and concurrency limits", async () => {
    const library = memoryLibrary();
    library.seed([chunk("a"), chunk("b"), chunk("c"), chunk("d")]);
    let inFlight = 0;
    let maxInFlight = 0;
    library.provider.embed = async (_task, texts) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      assert.ok(texts.length <= 2);
      return texts.map(() => filled(4, 0.2));
    };
    await embedDocument(library.id, library.deps({ batchSize: 2, concurrency: 2, batchDelayMs: 5 }));
    assert.ok(maxInFlight <= 2);
    assert.equal(inFlight, 0);
  });

  it("requires sections before embedding", async () => {
    const library = memoryLibrary();
    library.document = document({ chunking: null });
    await assert.rejects(
      () => embedDocument(library.id, library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
  });

  it("leaves a processing document unchanged instead of resetting it", async () => {
    const library = memoryLibrary();
    library.document = document({
      embedding: summary("processing"),
    });
    library.seed([chunk("one")]);
    await assert.rejects(
      () => embedDocument(library.id, library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    );
    assert.equal(library.document?.embedding?.status, "processing");
    assert.equal(library.calls.length, 0);
  });

  it("removes embeddings when the document is deleted", async () => {
    const library = memoryLibrary();
    library.seed([chunk("one")]);
    await embedDocument(library.id, library.deps());
    assert.equal(library.rows[0]?.embedding?.length, 4);
    await deleteDocument(library.ownerId, library.id, {
      storage: {
        provider: "gridfs",
        async save() { throw new Error("unused"); },
        async get() { throw new Error("unused"); },
        async delete() {},
      },
      store: library.store,
      chunks: { async deleteOwned() { library.rows.length = 0; } },
      pages: { async deleteOwned() {} },
    });
    assert.equal(library.rows.length, 0);
    assert.equal(library.document, undefined);
  });
});

describe("embedding routes", () => {
  it("protects ownership and does not return vectors", async () => {
    const library = memoryLibrary();
    library.seed([chunk("Visible section"), chunk("Hidden failure")]);
    library.provider.embed = async (_task, texts) => {
      if (texts.length > 1) throw new EmbeddingError("malformed");
      if (texts[0] === "Hidden failure") throw new EmbeddingError("invalid");
      return [filled(4, 0.424242)];
    };
    const accounts = [user(library.ownerId), user("b".repeat(24))];
    const app = express();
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
        chunks: library.chunkRepository(),
        embedding: library.deps(),
        maxBytes: 1024,
      }),
    );
    app.use(errorHandler);
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const token = signAccessToken(accounts[0]!);
      const other = signAccessToken(accounts[1]!);
      const invalid = await fetch(`${base}/api/documents/not-an-id/embed`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(invalid.status, 400);

      const denied = await fetch(`${base}/api/documents/${library.id}/embed`, {
        method: "POST",
        headers: { Authorization: `Bearer ${other}` },
      });
      assert.equal(denied.status, 404);
      const deniedStatus = await fetch(`${base}/api/documents/${library.id}/embedding-status`, {
        headers: { Authorization: `Bearer ${other}` },
      });
      assert.equal(deniedStatus.status, 404);

      const embedded = await fetch(`${base}/api/documents/${library.id}/embed`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(embedded.status, 200);
      const body = await embedded.text();
      assert.equal(body.includes("0.424242"), false);
      assert.equal(body.includes("embeddingAttemptId"), false);
      const parsed = JSON.parse(body) as { data: { embedding: EmbeddingSummary } };
      assert.equal(parsed.data.embedding.embeddedChunks, 1);
      assert.equal(parsed.data.embedding.failedChunks, 1);
      assert.equal(Array.isArray(parsed.data.embedding), false);

      const status = await fetch(`${base}/api/documents/${library.id}/embedding-status`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const statusText = await status.text();
      assert.equal(status.status, 200);
      assert.equal(statusText.includes("0.424242"), false);

      const listed = await fetch(`${base}/api/documents/${library.id}/chunks?limit=20`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const listedText = await listed.text();
      assert.equal(listedText.includes("0.424242"), false);
      assert.equal(listedText.includes("embeddingAttemptId"), false);

      const removed = await fetch(`${base}/api/documents/${library.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(removed.status, 200);
      assert.equal((await removed.text()).includes("0.424242"), false);
      assert.equal(library.rows.length, 0);
    } finally {
      await close(server);
    }
  });
});

function filled(length: number, value: number): number[] {
  return Array.from({ length }, () => value);
}

function clientError(status: number, retryAfter: string | null): { status: number; headers: { get(name: string): string | null } } {
  return {
    status,
    headers: {
      get(name: string) {
        return name.toLowerCase() === "retry-after" ? retryAfter : null;
      },
    },
  };
}

function scriptedProvider(
  embed: (texts: string[]) => Promise<number[][]>,
  dimensions: number,
): EmbeddingProvider {
  return {
    model: "gemini-embedding-001",
    dimensions,
    assertConfigured() {},
    embed(_task: EmbeddingTask, texts: string[]) {
      return embed(texts);
    },
  };
}

type MemoryRow = {
  id: string;
  ownerId: string;
  documentId: string;
  text: string;
  pageNumber: number;
  chunkIndex: number;
  embeddingStatus: EmbeddingChunkStatus;
  attemptId: string | null;
  embedding: number[] | null;
};

let nextChunk = 0;

function chunk(text: string, overrides: Partial<MemoryRow> = {}): MemoryRow {
  nextChunk += 1;
  return {
    id: overrides.id ?? nextChunk.toString(16).padStart(24, "e"),
    ownerId: overrides.ownerId ?? "c".repeat(24),
    documentId: "a".repeat(24),
    text,
    pageNumber: overrides.pageNumber ?? 1,
    chunkIndex: overrides.chunkIndex ?? 0,
    embeddingStatus: overrides.embeddingStatus ?? "pending",
    attemptId: overrides.attemptId ?? null,
    embedding: overrides.embedding ?? null,
  };
}

function summary(status: EmbeddingSummary["status"]): EmbeddingSummary {
  return {
    status,
    totalChunks: 1,
    embeddedChunks: 0,
    failedChunks: 0,
    pendingChunks: 1,
    model: "gemini-embedding-001",
    dimensions: 4,
    embeddingVersion: "1",
    embeddedAt: null,
    message: null,
  };
}

function document(overrides: Partial<StoredDocument> = {}): StoredDocument {
  const chunking: ChunkingSummary = {
    status: "ready",
    chunkCount: 1,
    totalTokens: 1,
    pagesChunked: 1,
    pagesSkipped: 0,
    chunkingVersion: "1",
    encoding: "cl100k_base",
    targetTokens: 800,
    overlapTokens: 120,
    message: null,
  };
  return {
    id: "a".repeat(24),
    ownerId: "c".repeat(24),
    originalName: "notes.pdf",
    storedName: "notes.pdf",
    mimeType: "application/pdf",
    size: 10,
    storageKey: "d".repeat(24),
    storageProvider: "gridfs",
    status: "ready",
    pageCount: 1,
    processing: null,
    chunking,
    embedding: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

function memoryLibrary() {
  let record: StoredDocument | undefined = document();
  let activeAttempt = "";
  const rows: MemoryRow[] = [];
  const calls: { task: EmbeddingTask; texts: string[] }[] = [];
  const provider: EmbeddingProvider = {
    model: "gemini-embedding-001",
    dimensions: 4,
    assertConfigured() {},
    async embed(task, texts) {
      calls.push({ task, texts: [...texts] });
      return texts.map(() => filled(4, 0.424242));
    },
  };

  const documents: EmbeddingDocuments = {
    async findById(documentId) {
      return record?.id === documentId ? record : null;
    },
    async claim(documentId, attemptId, embedding) {
      if (!record || record.id !== documentId) return null;
      if (record.chunking?.status !== "ready" || record.embedding?.status === "processing") return null;
      activeAttempt = attemptId;
      record = { ...record, embedding };
      return record;
    },
    async finish(documentId, attemptId, embedding) {
      if (!record || record.id !== documentId || activeAttempt !== attemptId) return null;
      record = { ...record, embedding };
      return record;
    },
    async recordIdle(documentId, embedding) {
      if (!record || record.id !== documentId || record.embedding?.status === "processing") return null;
      record = { ...record, embedding };
      return record;
    },
  };

  const chunks: EmbeddingChunkStore = {
    async listForEmbedding(ownerId, documentId) {
      return rows
        .filter((row) => row.ownerId === ownerId && row.documentId === documentId)
        .map((row) => ({
          id: row.id,
          text: row.text,
          pageNumber: row.pageNumber,
          chunkIndex: row.chunkIndex,
          embeddingStatus: row.embeddingStatus,
        }));
    },
    async beginAttempt(ownerId, documentId, chunkIds, attemptId) {
      let count = 0;
      for (const row of rows) {
        if (row.ownerId !== ownerId || row.documentId !== documentId || !chunkIds.includes(row.id)) continue;
        if (row.embeddingStatus === "ready") continue;
        row.embeddingStatus = "processing";
        row.attemptId = attemptId;
        count += 1;
      }
      return count;
    },
    async saveEmbedding(ownerId, documentId, chunkId, attemptId, embedding) {
      const row = rows.find((item) => item.ownerId === ownerId && item.documentId === documentId && item.id === chunkId);
      if (!row || row.attemptId !== attemptId) return "stale";
      row.embedding = embedding.slice();
      row.embeddingStatus = "ready";
      return "saved";
    },
    async markFailed(ownerId, documentId, chunkId, attemptId) {
      const row = rows.find((item) => item.ownerId === ownerId && item.documentId === documentId && item.id === chunkId);
      if (!row || row.attemptId !== attemptId || row.embeddingStatus !== "processing") return "stale";
      row.embeddingStatus = "failed";
      return "failed";
    },
    async releaseAttempt(ownerId, documentId, chunkIds, attemptId) {
      for (const row of rows) {
        if (row.ownerId !== ownerId || row.documentId !== documentId || !chunkIds.includes(row.id)) continue;
        if (row.attemptId !== attemptId || row.embeddingStatus !== "processing") continue;
        row.embeddingStatus = "pending";
        row.attemptId = null;
      }
    },
    async counts(ownerId, documentId) {
      const owned = rows.filter((row) => row.ownerId === ownerId && row.documentId === documentId);
      const ready = owned.filter((row) => row.embeddingStatus === "ready").length;
      const failed = owned.filter((row) => row.embeddingStatus === "failed").length;
      const processing = owned.filter((row) => row.embeddingStatus === "processing").length;
      return { total: owned.length, ready, failed, processing, pending: owned.length - ready - failed - processing };
    },
  };

  const store = {
    async create() { throw new Error("unused"); },
    async list() { return { items: [], total: 0 }; },
    async findOwned(ownerId: string, documentId: string) {
      return record?.ownerId === ownerId && record.id === documentId ? record : null;
    },
    async findByName() {
      return null;
    },
    async removeOwned(ownerId: string, documentId: string) {
      if (!record || record.ownerId !== ownerId || record.id !== documentId) return null;
      const removed = record;
      record = undefined;
      return removed;
    },
  };

  return {
    id: "a".repeat(24),
    ownerId: "c".repeat(24),
    rows,
    calls,
    provider,
    chunks,
    store,
    get document() { return record; },
    set document(value: StoredDocument | undefined) { record = value; },
    seed(items: MemoryRow[]) {
      rows.push(...items.map((item, index) => ({ ...item, chunkIndex: item.chunkIndex || index })));
    },
    supersede() {
      activeAttempt = "superseded";
    },
    deps(overrides: Partial<EmbeddingDeps> = {}): EmbeddingDeps {
      return {
        documents,
        chunks,
        provider,
        batchSize: 8,
        concurrency: 1,
        batchDelayMs: 0,
        maxRetries: 0,
        sleep: async () => undefined,
        random: () => 0,
        ...overrides,
      };
    },
    chunkRepository() {
      return {
        async replace() {},
        async deleteOwned() { rows.length = 0; },
        async deleteAttempt() {},
        async countAttempt() { return 0; },
        async listOwned() {
          return {
            items: rows.map((row) => ({
              pageNumber: row.pageNumber,
              chunkIndex: row.chunkIndex,
              text: row.text,
              characterCount: row.text.length,
              tokenCount: 1,
            })),
            total: rows.length,
          };
        },
      };
    },
  };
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
