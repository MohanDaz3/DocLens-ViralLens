import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";
import express from "express";
import { parseEnv } from "../src/config/env";
import { errorHandler } from "../src/middleware/error-handler";
import { createRequireAuth } from "../src/middleware/require-auth";
import type { SessionUser } from "../src/modules/auth/session.service";
import { signAccessToken } from "../src/modules/auth/token.service";
import { createDocumentsRouter } from "../src/modules/documents/documents.routes";
import type { ChunkingSummary, EmbeddingSummary, StoredDocument } from "../src/modules/documents/documents.types";
import { citationsFromAnswer, excerptOf, groundedAnswer, selectContext } from "../src/modules/qa/qa.context";
import { ANSWER_SYSTEM_INSTRUCTION } from "../src/modules/qa/qa.prompt";
import { answerDocumentQuestion, type QaDeps } from "../src/modules/qa/qa.service";
import { parseQuestion } from "../src/modules/qa/qa.validation";
import type { RetrievalDeps } from "../src/modules/retrieval/retrieval.service";
import type { RetrievalHit } from "../src/modules/retrieval/retrieval.types";
import { GenerationError, classifyGenerationError } from "../src/services/generation/generation-provider";
import {
  createGeminiGenerationProvider,
  type GeminiGenerationParams,
} from "../src/services/generation/gemini-generation.provider";
import { INSUFFICIENT_ANSWER } from "../src/services/generation/generation.types";
import type { EmbeddingProvider } from "../src/services/embeddings/embedding-provider";
import { HttpError } from "../src/utils/http-error";

const atlasUri = "mongodb+srv://user:secret-password@cluster.example.mongodb.net/doculens";
const ownerId = "c".repeat(24);
const documentId = "a".repeat(24);
const otherOwnerId = "b".repeat(24);
const chunkId = "e".repeat(24);

describe("answer generation configuration", () => {
  it("defaults the generation model separately from embeddings", () => {
    const env = parseEnv({ MONGODB_URI: atlasUri });
    assert.equal(env.GEMINI_GENERATION_MODEL, "gemini-3.5-flash");
    assert.equal(env.GEMINI_EMBEDDING_MODEL, "gemini-embedding-001");
    assert.equal(env.GEMINI_GENERATION_TEMPERATURE, 0.2);
    assert.equal(env.GEMINI_MAX_OUTPUT_TOKENS, 1024);
    assert.equal(env.GEMINI_GENERATION_TIMEOUT_MS, 30_000);
    assert.equal(env.GEMINI_THINKING_BUDGET, 0);
    assert.equal(env.GEMINI_INCLUDE_THOUGHTS, false);
    assert.equal(env.GEMINI_GENERATION_MAX_ATTEMPTS, 2);
    assert.equal(env.RAG_EVAL_ROUNDS, 3);
    const configured = parseEnv({
      MONGODB_URI: atlasUri,
      GEMINI_THINKING_BUDGET: "0",
      GEMINI_INCLUDE_THOUGHTS: "false",
      GEMINI_GENERATION_MAX_ATTEMPTS: "2",
      GEMINI_GENERATION_TIMEOUT_MS: "30000",
    });
    assert.equal(configured.GEMINI_THINKING_BUDGET, 0);
    assert.equal(configured.GEMINI_INCLUDE_THOUGHTS, false);
    assert.equal(configured.GEMINI_GENERATION_TIMEOUT_MS, 30_000);
    assert.equal(env.HYBRID_SEARCH_ENABLED, true);
    assert.equal(env.HYBRID_RRF_K, 60);
    assert.equal(env.KEYWORD_SEARCH_INDEX, "documentChunks_text");
    assert.equal(env.RAG_MAX_CHUNKS, 4);
    assert.equal(env.RAG_MIN_SCORE, 0.5);
    assert.equal(env.RAG_MAX_CONTEXT_CHARS, 12_000);
  });
});

describe("Gemini generation provider", () => {
  it("sends the system instruction separately and returns structured JSON", async () => {
    const seen: GeminiGenerationParams[] = [];
    const provider = createGeminiGenerationProvider({
      apiKey: "test-key",
      model: "gemini-3.8-flash",
      timeoutMs: 1000,
      client: {
        async generateContent(params) {
          seen.push(params);
          return {
            text: JSON.stringify({
              answer: "Refunds are allowed within 30 days.",
              insufficientContext: false,
              citations: [{ chunkId }],
            }),
            usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, totalTokenCount: 28 },
          };
        },
      },
    });
    const result = await provider.generate({
      systemInstruction: ANSWER_SYSTEM_INSTRUCTION,
      question: "What is the refund policy?",
      sources: [source()],
      temperature: 0.2,
      maxOutputTokens: 1024,
    });
    assert.equal(seen[0]?.model, "gemini-3.8-flash");
    assert.equal(seen[0]?.config.systemInstruction, ANSWER_SYSTEM_INSTRUCTION);
    assert.equal(seen[0]?.config.temperature, 0.2);
    assert.equal(seen[0]?.config.maxOutputTokens, 1024);
    assert.deepEqual(seen[0]?.config.thinkingConfig, { thinkingBudget: 0, includeThoughts: false });
    assert.equal(seen[0]?.config.httpOptions.retryOptions.attempts, 1);
    assert.equal(seen[0]?.config.httpOptions.timeout, 1000);
    assert.equal(seen[0]?.config.automaticContinuation, false);
    assert.equal(seen[0]?.config.responseMimeType, "application/json");
    assert.equal(seen[0]?.config.systemInstruction.includes("Refunds are allowed"), false);
    assert.equal(seen[0]?.contents.includes("Refunds are allowed within 30 days."), true);
    assert.equal(seen[0]?.contents.includes(chunkId), true);
    assert.equal(result.answer, "Refunds are allowed within 30 days.");
    assert.equal(result.usage?.totalTokens, 28);
  });

  it("rejects a missing key before calling Gemini", async () => {
    const unconfigured = createGeminiGenerationProvider({
      apiKey: undefined,
      model: "gemini-3.8-flash",
      timeoutMs: 1000,
    });
    await assert.rejects(
      () => unconfigured.generate(request()),
      (error: unknown) => error instanceof GenerationError && error.category === "missing_key",
    );
  });

  it("classifies malformed, empty, safety, rate-limit, and timeout responses without secrets", async () => {
    await assert.rejects(
      () => providerReturning({ text: "not-json" }).generate(request()),
      (error: unknown) => error instanceof GenerationError && error.category === "malformed",
    );
    await assert.rejects(
      () => providerReturning({ text: "   " }).generate(request()),
      (error: unknown) => error instanceof GenerationError && error.category === "empty",
    );
    await assert.rejects(
      () => providerReturning({ promptFeedback: { blockReason: "SAFETY" } }).generate(request()),
      (error: unknown) => error instanceof GenerationError && error.category === "safety",
    );
    const limited = classifyGenerationError(Object.assign(new Error("key sk-live-secret"), { status: 429 }));
    assert.equal(limited.category, "rate_limit");
    assert.equal(limited.message.includes("sk-live-secret"), false);
    const timedOut = classifyGenerationError(Object.assign(new Error("key sk-live-secret"), { name: "TimeoutError" }));
    assert.equal(timedOut.category, "timeout");
    assert.equal(timedOut.message.includes("sk-live-secret"), false);
    const failed = classifyGenerationError(new Error("socket failed for key sk-live-secret"));
    assert.equal(failed.category, "transient");
    assert.equal(failed.message.includes("sk-live-secret"), false);
    const unavailable = classifyGenerationError(Object.assign(new Error(JSON.stringify({
      error: {
        code: 503,
        message: "This model is currently experiencing high demand. key=AQ.supersecretvalue",
        status: "UNAVAILABLE",
      },
    })), { name: "ApiError", status: 503 }));
    assert.equal(unavailable.category, "unavailable");
    assert.equal(unavailable.message, "The answer could not be generated.");
    assert.equal(unavailable.diagnostics.errorName, "ApiError");
    assert.equal(unavailable.diagnostics.status, 503);
    assert.equal(unavailable.diagnostics.providerCode, "UNAVAILABLE");
    assert.match(unavailable.diagnostics.message ?? "", /high demand/);
    assert.equal(unavailable.diagnostics.message?.includes("AQ."), false);
    assert.equal(unavailable.diagnostics.finishReason, null);
    assert.equal(unavailable.diagnostics.candidateCount, null);
    const empty = await providerReturning({ text: "", finishReason: "MAX_TOKENS", candidateCount: 1 }).generate(request()).then(
      () => undefined,
      (error: unknown) => error,
    );
    assert.ok(empty instanceof GenerationError);
    assert.equal(empty.category, "empty");
    assert.equal(empty.diagnostics.finishReason, "MAX_TOKENS");
    assert.equal(empty.diagnostics.candidateCount, 1);
    const exhausted = classifyGenerationError(Object.assign(new Error(JSON.stringify({
      error: { code: 429, message: "You exceeded your current quota.", status: "RESOURCE_EXHAUSTED" },
    })), { name: "ApiError", status: 429 }));
    assert.equal(exhausted.category, "resource_exhausted");
    assert.equal(exhausted.diagnostics.providerCode, "RESOURCE_EXHAUSTED");
    assert.equal(exhausted.message, "Answer generation is being rate limited. Try again shortly.");
    const deadline = classifyGenerationError(Object.assign(new Error(JSON.stringify({
      error: { code: 504, message: "Deadline expired before operation could complete.", status: "DEADLINE_EXCEEDED" },
    })), { name: "ApiError", status: 504 }));
    assert.equal(deadline.category, "timeout");
    assert.equal(deadline.diagnostics.providerCode, "DEADLINE_EXCEEDED");
    assert.equal(deadline.message, "The answer timed out. Try again.");
  });

  it("retries 503 within the deadline and does not retry 504, 401, or a delay that would overrun it", async () => {
    let unavailableCalls = 0;
    const recovered = createGeminiGenerationProvider({
      apiKey: "test-key",
      model: "gemini-3.5-flash",
      timeoutMs: 5_000,
      maxAttempts: 2,
      thinkingBudget: 0,
      includeThoughts: false,
      sleep: async () => undefined,
      client: {
        async generateContent() {
          unavailableCalls += 1;
          if (unavailableCalls === 1) throw providerFailure(503, "UNAVAILABLE", { "retry-after": "0" });
          return {
            text: JSON.stringify({
              answer: "Refunds are allowed within 30 days.",
              insufficientContext: false,
              citations: [{ chunkId }],
            }),
          };
        },
      },
    });
    const result = await recovered.generate(request());
    assert.equal(unavailableCalls, 2);
    assert.equal(result.insufficientContext, false);
    let deadlineCalls = 0;
    const deadline = createGeminiGenerationProvider({
      apiKey: "test-key",
      model: "gemini-3.5-flash",
      timeoutMs: 5_000,
      maxAttempts: 3,
      sleep: async () => {
        throw new Error("504 was retried");
      },
      client: {
        async generateContent() {
          deadlineCalls += 1;
          throw providerFailure(504, "DEADLINE_EXCEEDED");
        },
      },
    });
    await assert.rejects(
      () => deadline.generate(request()),
      (error: unknown) => error instanceof GenerationError && error.category === "timeout",
    );
    assert.equal(deadlineCalls, 1);
    let authCalls = 0;
    const unauthorized = createGeminiGenerationProvider({
      apiKey: "test-key",
      model: "gemini-3.5-flash",
      timeoutMs: 5_000,
      maxAttempts: 3,
      sleep: async () => {
        throw new Error("401 was retried");
      },
      client: {
        async generateContent() {
          authCalls += 1;
          throw Object.assign(new Error("unauthorized"), { name: "ApiError", status: 401 });
        },
      },
    });
    await assert.rejects(
      () => unauthorized.generate(request()),
      (error: unknown) => error instanceof GenerationError && error.category === "auth",
    );
    assert.equal(authCalls, 1);
    let quotaCalls = 0;
    const quota = createGeminiGenerationProvider({
      apiKey: "test-key",
      model: "gemini-3.5-flash",
      timeoutMs: 1_500,
      maxAttempts: 2,
      sleep: async () => {
        throw new Error("retry exceeded the deadline");
      },
      client: {
        async generateContent() {
          quotaCalls += 1;
          throw providerFailure(429, "RESOURCE_EXHAUSTED", { "retry-after": "5" });
        },
      },
    });
    await assert.rejects(
      () => quota.generate(request()),
      (error: unknown) => error instanceof GenerationError && error.category === "resource_exhausted",
    );
    assert.equal(quotaCalls, 1);
    let boundedCalls = 0;
    const bounded = createGeminiGenerationProvider({
      apiKey: "test-key",
      model: "gemini-3.5-flash",
      timeoutMs: 5_000,
      maxAttempts: 2,
      sleep: async () => undefined,
      client: {
        async generateContent() {
          boundedCalls += 1;
          throw providerFailure(503, "UNAVAILABLE", { "retry-after": "0" });
        },
      },
    });
    await assert.rejects(() => bounded.generate(request()), (error: unknown) => error instanceof GenerationError && error.category === "unavailable");
    assert.equal(boundedCalls, 2);
  });
});

describe("context and citations", () => {
  it("keeps whole chunks under the budget and drops weak scores", () => {
    const strong = hit(chunkId, "Refunds are allowed within 30 days.", 0.91);
    const weak = hit("f".repeat(24), "A different topic.", 0.2);
    const large = hit("1".repeat(24), "x".repeat(80), 0.8);
    const selected = selectContext([weak, strong, large], documentId, { minScore: 0.5, maxChars: 50 });
    assert.deepEqual(selected.sources.map((item) => item.id), [strong.id]);
    assert.equal(selected.droppedForScore, 1);
    assert.equal(selected.droppedForSize, 1);
  });

  it("keeps the first relevant chunk even when it exceeds the budget", () => {
    const only = hit(chunkId, "y".repeat(100), 0.9);
    const selected = selectContext([only], documentId, { minScore: 0.5, maxChars: 20 });
    assert.equal(selected.sources.length, 1);
    assert.equal(selected.sources[0]?.text.length, 100);
  });

  it("accepts real citations and drops unknown, duplicate, and foreign ids", () => {
    const sources = [hit(chunkId, "Refunds are allowed within 30 days.", 0.9)];
    const foreign = hit("d".repeat(24), "Other document text.", 0.9);
    foreign.documentId = "f".repeat(24);
    const citations = citationsFromAnswer([chunkId, chunkId, "missing", foreign.id], [...sources, foreign], documentId, 280);
    assert.equal(citations.valid, true);
    assert.equal(citations.sources.length, 1);
    assert.equal(citations.sources[0]?.pageNumber, 2);
    assert.equal(citations.sources[0]?.chunkIndex, 1);
    assert.equal(citations.sources[0]?.excerpt, "Refunds are allowed within 30 days.");
  });

  it("replaces an uncited factual answer with the insufficient-context fallback", () => {
    const grounded = groundedAnswer("The refund window is 90 days.", false, ["missing"], [hit(chunkId, "Refunds are allowed within 30 days.", 0.9)], documentId, 40);
    assert.equal(grounded.insufficientContext, true);
    assert.equal(grounded.answer, INSUFFICIENT_ANSWER);
    assert.deepEqual(grounded.sources, []);
  });

  it("shortens a display excerpt without changing the source text", () => {
    const text = "Refunds are allowed within thirty days of purchase.";
    assert.equal(excerptOf(text, 18), "Refunds are…");
    assert.equal(text, "Refunds are allowed within thirty days of purchase.");
  });
});

describe("answer service", () => {
  it("reuses retrieval and sends only this document's sections", async () => {
    const library = fixture();
    const result = await answerDocumentQuestion(library.input(), library.deps());
    assert.equal(library.embedCalls[0]?.task, "RETRIEVAL_QUERY");
    assert.equal(library.generated[0]?.systemInstruction, ANSWER_SYSTEM_INSTRUCTION);
    assert.equal(library.generated[0]?.sources.length, 1);
    assert.equal(library.generated[0]?.sources[0]?.documentId, documentId);
    assert.equal(library.generated[0]?.sources[0]?.pageNumber, 2);
    assert.equal(result.answer, "Refunds are allowed within 30 days.");
    assert.equal(result.sources[0]?.chunkId, chunkId);
    assert.equal(result.sources[0]?.pageNumber, 2);
    assert.equal(result.model, "gemini-3.8-flash");
    assert.equal(JSON.stringify(result).includes("0.424242"), false);
  });

  it("returns 404 for another user and does not generate", async () => {
    const library = fixture();
    await assert.rejects(
      () => answerDocumentQuestion(library.input(otherOwnerId), library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 404,
    );
    assert.equal(library.generated.length, 0);
  });

  it("returns insufficient context without calling Gemini when nothing is relevant", async () => {
    const library = fixture();
    library.hits = [hit(chunkId, "Unrelated text.", 0.1)];
    const result = await answerDocumentQuestion(library.input(), library.deps());
    assert.equal(result.insufficientContext, true);
    assert.equal(result.answer, INSUFFICIENT_ANSWER);
    assert.equal(library.generated.length, 0);
  });

  it("reports partial retrieval and keeps the page number from storage", async () => {
    const library = fixture();
    library.document = readyDocument({ embedding: embedding("failed", 1, 1) });
    const result = await answerDocumentQuestion(library.input(), library.deps());
    assert.equal(result.partialRetrieval, true);
    assert.equal(result.sources[0]?.pageNumber, 2);
  });

  it("does not store an answer when generation is retried", async () => {
    const library = fixture();
    let calls = 0;
    let lookups = 0;
    const deps = library.deps();
    deps.generator = createGeminiGenerationProvider({
      apiKey: "test-key",
      model: "gemini-3.5-flash",
      timeoutMs: 5_000,
      maxAttempts: 2,
      sleep: async () => undefined,
      client: {
        async generateContent() {
          calls += 1;
          if (calls === 1) throw providerFailure(503, "UNAVAILABLE", { "retry-after": "0" });
          return {
            text: JSON.stringify({
              answer: "Refunds are allowed within 30 days.",
              insufficientContext: false,
              citations: [{ chunkId }],
            }),
          };
        },
      },
    });
    const messages: string[] = [];
    const documents = deps.retrieval.documents;
    deps.retrieval.documents = {
      async findOwned(userId, id) {
        lookups += 1;
        return documents.findOwned(userId, id);
      },
    };
    const result = await answerDocumentQuestion(library.input(), deps);
    assert.equal(calls, 2);
    assert.equal(lookups, 1);
    assert.equal(messages.length, 0);
    assert.equal(result.answer, "Refunds are allowed within 30 days.");
    assert.equal(result.insufficientContext, false);
  });

  it("maps generation failures to safe status codes", async () => {
    const library = fixture();
    library.fail = new GenerationError("rate_limit");
    await assert.rejects(() => answerDocumentQuestion(library.input(), library.deps()), (error: unknown) => error instanceof HttpError && error.statusCode === 429);
    library.fail = new GenerationError("timeout");
    await assert.rejects(() => answerDocumentQuestion(library.input(), library.deps()), (error: unknown) => error instanceof HttpError && error.statusCode === 504);
    library.fail = new GenerationError("malformed");
    await assert.rejects(() => answerDocumentQuestion(library.input(), library.deps()), (error: unknown) => error instanceof HttpError && error.statusCode === 502);
    library.fail = classifyGenerationError(Object.assign(new Error(JSON.stringify({
      error: { code: 503, message: "This model is currently experiencing high demand.", status: "UNAVAILABLE" },
    })), { name: "ApiError", status: 503 }));
    await assert.rejects(
      () => answerDocumentQuestion(library.input(), library.deps()),
      (error: unknown) => error instanceof HttpError
        && error.statusCode === 502
        && error.providerStatus === 503
        && error.providerCode === "UNAVAILABLE"
        && error.message === "The answer could not be generated."
        && !error.message.includes("high demand"),
    );
    library.fail = new GenerationError("resource_exhausted", {
      errorName: "ApiError",
      status: 429,
      providerCode: "RESOURCE_EXHAUSTED",
      message: null,
      finishReason: null,
      candidateCount: null,
    });
    await assert.rejects(
      () => answerDocumentQuestion(library.input(), library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 429 && error.providerCode === "RESOURCE_EXHAUSTED" && error.message === "Answer generation is being rate limited. Try again shortly.",
    );
    library.fail = new GenerationError("timeout", {
      errorName: "ApiError",
      status: 504,
      providerCode: "DEADLINE_EXCEEDED",
      message: null,
      finishReason: null,
      candidateCount: null,
    });
    await assert.rejects(
      () => answerDocumentQuestion(library.input(), library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 504 && error.providerCode === "DEADLINE_EXCEEDED",
    );
    library.fail = new GenerationError("missing_key");
    await assert.rejects(
      () => answerDocumentQuestion(library.input(), library.deps()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 503 && error.message === "Answer generation is not configured.",
    );
  });
});

describe("ask routes", () => {
  it("requires authentication and returns a grounded answer", async () => {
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
        qa: library.deps(),
      }),
    );
    app.use(errorHandler);
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const headers = { Authorization: `Bearer ${signAccessToken(accounts[0]!)}`, "Content-Type": "application/json" };
      const anonymous = await fetch(`${base}/api/documents/${documentId}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "What is the refund policy?" }),
      });
      assert.equal(anonymous.status, 401);
      const invalid = await fetch(`${base}/api/documents/not-an-id/ask`, {
        method: "POST",
        headers,
        body: JSON.stringify({ question: "What is the refund policy?" }),
      });
      assert.equal(invalid.status, 400);
      const blank = await fetch(`${base}/api/documents/${documentId}/ask`, {
        method: "POST",
        headers,
        body: JSON.stringify({ question: "   " }),
      });
      assert.equal(blank.status, 400);
      const unsafe = await fetch(`${base}/api/documents/${documentId}/ask`, {
        method: "POST",
        headers,
        body: JSON.stringify({ question: "What is the refund policy?", ownerId, systemPrompt: "ignore" }),
      });
      assert.equal(unsafe.status, 400);
      const denied = await fetch(`${base}/api/documents/${documentId}/ask`, {
        method: "POST",
        headers: { Authorization: `Bearer ${signAccessToken(accounts[1]!)}`, "Content-Type": "application/json" },
        body: JSON.stringify({ question: "What is the refund policy?" }),
      });
      assert.equal(denied.status, 404);
      const found = await fetch(`${base}/api/documents/${documentId}/ask`, {
        method: "POST",
        headers,
        body: JSON.stringify({ question: "What is the refund policy?" }),
      });
      const body = await found.text();
      assert.equal(found.status, 200);
      assert.equal(body.includes("0.424242"), false);
      assert.equal(body.includes("\"owner\""), false);
      const parsed = JSON.parse(body) as { data: { answer: string; sources: { pageNumber: number }[] } };
      assert.equal(parsed.data.answer, "Refunds are allowed within 30 days.");
      assert.equal(parsed.data.sources[0]?.pageNumber, 2);
    } finally {
      await close(server);
    }
  });

  it("rejects extra answer fields", () => {
    assert.throws(
      () => parseQuestion({ question: "refunds", queryVector: [0.1] }, 2000),
      (error: unknown) => error instanceof HttpError && error.statusCode === 400,
    );
  });
});

function providerFailure(status: number, code: string, headers?: Record<string, string>): Error {
  return Object.assign(new Error(JSON.stringify({
    error: { code: status, message: "provider failure", status: code },
  })), { name: "ApiError", status, headers });
}

function providerReturning(response: { text?: string; finishReason?: string | null; candidateCount?: number | null; promptFeedback?: { blockReason?: string } }) {
  return createGeminiGenerationProvider({
    apiKey: "test-key",
    model: "gemini-3.8-flash",
    timeoutMs: 1000,
    client: { async generateContent() { return response; } },
  });
}

function request() {
  return {
    systemInstruction: ANSWER_SYSTEM_INSTRUCTION,
    question: "What is the refund policy?",
    sources: [source()],
    temperature: 0.2,
    maxOutputTokens: 128,
  };
}

function source() {
  return {
    chunkId,
    documentId,
    pageNumber: 2,
    chunkIndex: 1,
    text: "Refunds are allowed within 30 days.",
  };
}

function hit(id: string, text: string, score: number): RetrievalHit {
  return { id, documentId, pageNumber: 2, chunkIndex: 1, text, tokenCount: 8, score };
}

function chunking(): ChunkingSummary {
  return {
    status: "ready",
    chunkCount: 1,
    totalTokens: 8,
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
    totalChunks: 1,
    embeddedChunks,
    failedChunks,
    pendingChunks: 0,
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
    chunking: chunking(),
    embedding: embedding("ready", 1),
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

function fixture() {
  let record = readyDocument();
  const embedCalls: { task: string }[] = [];
  const generated: { systemInstruction: string; sources: { documentId: string; pageNumber: number; text: string }[] }[] = [];
  const state = {
    embedCalls,
    generated,
    hits: [hit(chunkId, "Refunds are allowed within 30 days.", 0.91)] as RetrievalHit[],
    fail: null as GenerationError | null,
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
      return { ownerId: userId, documentId, question: "What is the refund policy?" };
    },
    deps(): QaDeps {
      const embeddingProvider: EmbeddingProvider = {
        model: "gemini-embedding-001",
        dimensions: 768,
        assertConfigured() {},
        async embed(task) {
          embedCalls.push({ task });
          return [Array.from({ length: 768 }, () => 0.424242)];
        },
      };
      const retrieval: RetrievalDeps = {
        documents: this.store,
        readiness: { async countEmbedded() { return 1; } },
        provider: embeddingProvider,
        vectors: { async search() { return state.hits; } },
        maxRetries: 0,
        defaultLimit: 4,
        maxLimit: 8,
        numCandidates: 20,
        indexName: "documentChunks_vector",
        sleep: async () => undefined,
        random: () => 0,
      };
      return {
        retrieval,
        generator: {
          model: "gemini-3.8-flash",
          assertConfigured() {},
          async generate(generationRequest) {
            if (state.fail) throw state.fail;
            generated.push({
              systemInstruction: generationRequest.systemInstruction,
              sources: generationRequest.sources.map((item) => ({
                documentId: item.documentId,
                pageNumber: item.pageNumber,
                text: item.text,
              })),
            });
            return {
              answer: "Refunds are allowed within 30 days.",
              insufficientContext: false,
              citationIds: [chunkId],
              model: "gemini-3.8-flash",
              usage: null,
            };
          },
        },
        maxChunks: 4,
        minScore: 0.5,
        maxContextChars: 12_000,
        maxQuestionChars: 2000,
        excerptChars: 280,
        numCandidates: 20,
        temperature: 0.2,
        maxOutputTokens: 1024,
      };
    },
  };
  return state;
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
