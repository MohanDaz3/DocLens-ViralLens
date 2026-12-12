import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareRetrievalStrategies } from "../src/evaluation/hybrid-metrics";
import { inspectHybridRetrieval, inspectKeywordIndex } from "../src/diagnostics/readiness";
import { answerDocumentQuestion, type QaDeps } from "../src/modules/qa/qa.service";
import { searchDocumentChunksHybrid, type HybridDeps } from "../src/modules/retrieval/retrieval.hybrid";
import {
  buildKeywordSearchPipeline,
  classifyKeywordSearchFailure,
  createKeywordSearchStore,
} from "../src/modules/retrieval/retrieval.keyword";
import { reciprocalRankFusion } from "../src/modules/retrieval/retrieval.rrf";
import type { RetrievalDeps } from "../src/modules/retrieval/retrieval.service";
import type { RetrievalHit } from "../src/modules/retrieval/retrieval.types";
import type { StoredDocument } from "../src/modules/documents/documents.types";
import { HttpError } from "../src/utils/http-error";

const ownerId = "c".repeat(24);
const otherOwnerId = "b".repeat(24);
const documentId = "a".repeat(24);
const mealId = "e".repeat(24);
const codeId = "d".repeat(24);

function hit(id: string, text: string, score: number, pageNumber = 1): RetrievalHit {
  return { id, documentId, pageNumber, chunkIndex: 0, text, tokenCount: 8, score };
}

describe("reciprocal rank fusion", () => {
  it("ranks a chunk found by both methods above a single-method chunk and does not pad", () => {
    const both = hit(mealId, "Daily meals are 45 dollars.", 0.9);
    const semanticOnly = hit(codeId, "Policy NW-14 applies to travel.", 0.8);
    const keywordOnly = hit("f".repeat(24), "The deadline is 30 June 2026.", 12, 3);
    const fused = reciprocalRankFusion([both, semanticOnly], [keywordOnly, both], { k: 60, limit: 4 });
    assert.equal(fused[0]?.id, mealId);
    assert.equal(fused[0]?.semanticRank, 1);
    assert.equal(fused[0]?.keywordRank, 2);
    assert.ok((fused[0]?.combinedScore ?? 0) > (fused[1]?.combinedScore ?? 0));
    assert.equal(new Set(fused.map((item) => item.id)).size, fused.length);
    assert.equal(fused.length, 3);
    const tied = reciprocalRankFusion([hit(codeId, "b", 0.5)], [hit(mealId, "a", 4)], { k: 60, limit: 2 });
    assert.deepEqual(tied.map((item) => item.id), [codeId, mealId]);
  });
});

describe("keyword search", () => {
  it("filters by owner and document and searches the chunk text", () => {
    const pipeline = buildKeywordSearchPipeline({
      indexName: "documentChunks_text",
      ownerId,
      documentId,
      query: "NW-14",
      limit: 20,
    });
    assert.equal(Object.keys(pipeline[0] ?? {})[0], "$search");
    const search = pipeline[0].$search;
    assert.equal(search.index, "documentChunks_text");
    assert.equal(search.compound.minimumShouldMatch, 1);
    assert.equal(search.compound.filter[0]?.equals.path, "owner");
    assert.equal(search.compound.filter[0]?.equals.value.equals(ownerId), true);
    assert.equal(search.compound.filter[1]?.equals.value.equals(documentId), true);
    assert.equal(pipeline[1].$match.embeddingStatus, "ready");
    const should = search.compound.should;
    assert.equal("phrase" in (should[0] ?? {}), true);
    assert.equal("text" in (should[1] ?? {}), true);
  });

  it("reports a missing keyword index and does not scan the collection", async () => {
    assert.equal(classifyKeywordSearchFailure(new Error("$search stage is only allowed on MongoDB Atlas"), "documentChunks_text"), "missing_index");
    let called = false;
    const store = createKeywordSearchStore({
      indexName: "documentChunks_text",
      timeoutMs: 1000,
      aggregate: async () => {
        called = true;
        throw new Error("index documentChunks_text does not exist");
      },
    });
    await assert.rejects(
      () => store.search({ ownerId, documentId, query: "45 dollars", limit: 5 }),
      (error: unknown) => error instanceof HttpError && error.statusCode === 503 && error.message.includes("documentChunks_text"),
    );
    assert.equal(called, true);
  });
});

describe("hybrid retrieval", () => {
  it("uses semantic retrieval when hybrid is disabled and when the keyword index is missing", async () => {
    const library = harness();
    const disabled = await searchDocumentChunksHybrid(library.input(), { ...library.hybrid(), enabled: false });
    assert.equal(disabled.strategy, "semantic");
    assert.equal(disabled.keywordStatus, "disabled");
    assert.equal(library.keywordCalls, 0);
    assert.equal(disabled.results[0]?.score, 0.2);
    library.keywordError = new HttpError(503, "Keyword search is not available.");
    const fallback = await searchDocumentChunksHybrid(library.input(), library.hybrid());
    assert.equal(fallback.strategy, "semantic");
    assert.equal(fallback.keywordStatus, "unavailable");
    assert.equal(fallback.results[0]?.score, 0.2);
  });

  it("merges both lists for a question and rejects another user's document", async () => {
    const library = harness();
    library.keywordHits = [hit(codeId, "Policy identifier NW-14 covers travel.", 9, 2)];
    const merged = await searchDocumentChunksHybrid(library.input(), library.hybrid());
    assert.equal(merged.strategy, "hybrid");
    assert.equal(merged.results.some((item) => item.id === codeId), true);
    assert.equal(merged.results.some((item) => item.id === mealId), true);
    assert.equal(library.keywordOwners[0], ownerId);
    await assert.rejects(
      () => searchDocumentChunksHybrid(library.input(otherOwnerId), library.hybrid()),
      (error: unknown) => error instanceof HttpError && error.statusCode === 404,
    );
  });

  it("lets question answering use a keyword match that semantic score would drop", async () => {
    const library = harness();
    library.keywordHits = [hit(codeId, "Policy identifier NW-14 covers travel.", 9, 2)];
    library.semanticHits = [hit(mealId, "Daily meals are 45 dollars.", 0.2)];
    const hybridAnswer = await answerDocumentQuestion({
      ownerId,
      documentId,
      question: "What does NW-14 cover?",
    }, library.qa(true));
    assert.equal(hybridAnswer.sources.some((source) => source.chunkId === codeId), true);
    const semanticAnswer = await answerDocumentQuestion({
      ownerId,
      documentId,
      question: "What does NW-14 cover?",
    }, library.qa(false));
    assert.equal(semanticAnswer.sources.length, 0);
    assert.equal(semanticAnswer.insufficientContext, true);
  });
});

describe("retrieval comparison", () => {
  it("keeps unlabeled questions null and reports a hybrid recall change only when labels exist", () => {
    const sections = {
      semantic: [{ id: mealId, pageNumber: 1, text: "45 dollars", score: 0.8 }],
      keyword: [{ id: codeId, pageNumber: 2, text: "NW-14", score: 8 }],
      hybrid: [
        { id: mealId, pageNumber: 1, text: "45 dollars", score: 0.03 },
        { id: codeId, pageNumber: 2, text: "NW-14", score: 0.02 },
      ],
    };
    const labeled = compareRetrievalStrategies({ expectedPages: [2], k: 4, ...sections });
    assert.equal(labeled.semantic.recallAtK, 0);
    assert.equal(labeled.keyword.recallAtK, 1);
    assert.equal(labeled.hybrid.recallAtK, 1);
    assert.equal(labeled.hybridRecallDelta, 1);
    assert.equal(labeled.overlap, 0);
    const unlabeled = compareRetrievalStrategies({ expectedPages: [], k: 4, ...sections });
    assert.equal(unlabeled.hybrid.recallAtK, null);
    assert.equal(unlabeled.hybridRecallDelta, null);
  });

  it("describes keyword readiness without calling it hybrid when the index is missing", () => {
    const keyword = inspectKeywordIndex([], "documentChunks_text");
    const vector = {
      status: "ready" as const,
      name: "documentChunks_vector",
      existence: "verified" as const,
      active: "verified" as const,
      definition: "verified" as const,
      detail: "ready",
    };
    const hybrid = inspectHybridRetrieval({ enabled: true, vector, keyword });
    assert.equal(inspectHybridRetrieval({
      enabled: true,
      vector: { ...vector, status: "not_checked" },
      keyword: { ...keyword, status: "not_checked" },
    }).detail, "Retrieval indexes were not inspected.");
    assert.equal(hybrid.strategy, "semantic");
    assert.equal(hybrid.status, "unavailable");
    const ready = inspectKeywordIndex([{
      name: "documentChunks_text",
      status: "READY",
      latestDefinition: {
        mappings: {
          fields: {
            text: { type: "string" },
            owner: { type: "objectId" },
            documentId: { type: "objectId" },
          },
        },
      },
    }], "documentChunks_text");
    assert.equal(ready.status, "ready");
    assert.equal(inspectHybridRetrieval({ enabled: true, vector, keyword: ready }).strategy, "hybrid");
  });
});

function harness() {
  const state = {
    semanticHits: [hit(mealId, "Daily meals are 45 dollars.", 0.2)] as RetrievalHit[],
    keywordHits: [] as RetrievalHit[],
    keywordCalls: 0,
    keywordOwners: [] as string[],
    keywordError: null as HttpError | null,
    generations: 0,
  };
  return Object.assign(state, {
    input(userId = ownerId) {
      return { ownerId: userId, documentId, query: "What does NW-14 cover?", limit: 4 };
    },
    hybrid(): HybridDeps {
      return {
        retrieval: retrieval(state),
        keywords: {
          async search(request) {
            state.keywordCalls += 1;
            state.keywordOwners.push(request.ownerId);
            if (state.keywordError) throw state.keywordError;
            return state.keywordHits;
          },
        },
        enabled: true,
        semanticCandidates: 20,
        keywordCandidates: 20,
        rrfK: 60,
      };
    },
    qa(enabled: boolean): QaDeps {
      const hybrid = this.hybrid();
      hybrid.enabled = enabled;
      return {
        retrieval: retrieval(state),
        hybrid,
        generator: {
          model: "gemini-3.5-flash",
          assertConfigured() {},
          async generate() {
            state.generations += 1;
            return {
              answer: "Policy NW-14 covers travel.",
              insufficientContext: false,
              citationIds: [codeId],
              model: "gemini-3.5-flash",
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
  });
}

function retrieval(state: { semanticHits: RetrievalHit[] }): RetrievalDeps {
  return {
    documents: { async findOwned(userId, id) { return userId === ownerId && id === documentId ? readyDocument() : null; } },
    readiness: { async countEmbedded() { return 1; } },
    provider: {
      model: "gemini-embedding-001",
      dimensions: 768,
      assertConfigured() {},
      async embed() { return [Array.from({ length: 768 }, () => 0.1)]; },
    },
    vectors: { async search() { return state.semanticHits; } },
    maxRetries: 0,
    defaultLimit: 4,
    maxLimit: 10,
    numCandidates: 20,
    indexName: "documentChunks_vector",
  };
}

function readyDocument(): StoredDocument {
  return {
    id: documentId,
    ownerId,
    originalName: "policy.pdf",
    storedName: "policy.pdf",
    mimeType: "application/pdf",
    size: 10,
    storageKey: "d".repeat(24),
    storageProvider: "gridfs",
    status: "ready",
    pageCount: 2,
    processing: null,
    chunking: {
      status: "ready",
      chunkCount: 2,
      totalTokens: 16,
      pagesChunked: 2,
      pagesSkipped: 0,
      chunkingVersion: "1",
      encoding: "cl100k_base",
      targetTokens: 800,
      overlapTokens: 120,
      message: null,
    },
    embedding: {
      status: "ready",
      totalChunks: 2,
      embeddedChunks: 2,
      failedChunks: 0,
      pendingChunks: 0,
      model: "gemini-embedding-001",
      dimensions: 768,
      embeddingVersion: "1",
      embeddedAt: null,
      message: null,
    },
    createdAt: "2026-12-11T12:00:00.000Z",
    updatedAt: "2026-12-11T12:00:00.000Z",
  };
}
