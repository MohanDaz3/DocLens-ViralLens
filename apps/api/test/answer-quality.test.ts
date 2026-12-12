import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyProviderFailure,
  evaluateAnswerQuality,
  keepSuccessfulRecords,
  remainingQuestionIds,
  stopsEvaluation,
  type AnswerEvalCase,
  type AnswerObservation,
} from "../src/evaluation/answer-quality";
import { INSUFFICIENT_ANSWER } from "../src/services/generation/generation.types";
import { numbersSupported } from "../src/modules/conversations/conversation.context";
import { casesMatchFixture, NORTHSTAR_ANSWER_CASES, northstarPages } from "./fixtures/northstar-answers";
import { answerDocumentQuestion, type QaDeps } from "../src/modules/qa/qa.service";
import type { RetrievalHit } from "../src/modules/retrieval/retrieval.types";
import { HttpError } from "../src/utils/http-error";

const pages = northstarPages();
const meal = caseById("meal-limit");
const dinner = caseById("client-dinner-comparison");
const deadline = caseById("conference-deadline");
const mileage = caseById("mileage-rate");
const flights = caseById("flights-and-receipts");
const lodging = caseById("meals-and-lodging");

describe("Northstar answer dataset", () => {
  it("derives expected facts from the fixture pages and labels", () => {
    assert.deepEqual(casesMatchFixture(), []);
    assert.equal(NORTHSTAR_ANSWER_CASES.length, 10);
    assert.equal(NORTHSTAR_ANSWER_CASES.filter((item) => item.expectAbstention).map((item) => item.id).join(","), "pet-allowance,capital-of-france");
  });
});

describe("answer quality scoring", () => {
  it("accepts a supported answer with the right page", () => {
    const score = evaluateAnswerQuality(meal, observation("Daily meal claims are limited to 45 dollars.", [1]), pages);
    assert.equal(score.overall, "correct");
    assert.equal(score.claims[0]?.support, "fully_supported");
    assert.equal(score.numericGrounded, true);
    assert.equal(score.citationPrecision, 1);
    assert.equal(score.citationRecall, 1);
  });

  it("rejects an incorrect numeric value", () => {
    const score = evaluateAnswerQuality(meal, observation("Daily meal claims are limited to 50 dollars.", [1]), pages);
    assert.equal(score.claims[0]?.support, "contradicted");
    assert.equal(score.numericGrounded, false);
    assert.notEqual(score.overall, "correct");
  });

  it("rejects an incorrect date", () => {
    const score = evaluateAnswerQuality(deadline, observation("Conference travel must be booked by 15 March 2026.", [2]), pages);
    assert.notEqual(score.claims[0]?.support, "fully_supported");
    assert.equal(score.factual, false);
  });

  it("rejects an incorrect unit", () => {
    const score = evaluateAnswerQuality(mileage, observation("Mileage is reimbursed at 67 dollars per mile.", [3]), pages);
    assert.notEqual(score.claims[0]?.support, "fully_supported");
    assert.equal(score.factual, false);
  });

  it("rejects a missing required condition", () => {
    const score = evaluateAnswerQuality(dinner, observation("Client dinners may be claimed up to 80 dollars. Daily meals are 45 dollars.", [1]), pages);
    assert.equal(score.claims[0]?.support, "partially_supported");
    assert.equal(score.complete, false);
  });

  it("rejects an unsupported factual claim", () => {
    const score = evaluateAnswerQuality(meal, observation("Daily meal claims are limited to 45 dollars and the pet allowance is 10 dollars.", [1]), pages);
    assert.equal(score.faithful, false);
    assert.ok(score.unsupportedClaims > 0);
  });

  it("rejects a correct claim cited to the wrong page", () => {
    const score = evaluateAnswerQuality(meal, observation("Daily meal claims are limited to 45 dollars.", [3]), pages);
    assert.equal(score.claims[0]?.citationPageCorrect, false);
    assert.equal(score.claims[0]?.support, "partially_supported");
    assert.equal(score.citationPrecision, 0);
  });

  it("rejects a fabricated citation excerpt", () => {
    const score = evaluateAnswerQuality(meal, {
      answer: "Daily meal claims are limited to 45 dollars.",
      insufficientContext: false,
      citations: [{ pageNumber: 1, excerpt: "Daily meal claims are limited to 450 dollars." }],
      geminiCalled: true,
      evidenceDecision: "sufficient",
    }, pages);
    assert.equal(score.claims[0]?.pageSupportsClaim, false);
    assert.notEqual(score.overall, "correct");
  });

  it("rejects malformed generation that does not answer", () => {
    const score = evaluateAnswerQuality(meal, observation("", []), pages);
    assert.equal(score.overall, "incorrect");
    assert.equal(score.factual, false);
    assert.equal(score.citationRecall, 0);
  });

  it("rejects a missing citation", () => {
    const score = evaluateAnswerQuality(meal, observation("Daily meal claims are limited to 45 dollars.", []), pages);
    assert.equal(score.claims[0]?.citationPage, null);
    assert.equal(score.citationRecall, 0);
    assert.notEqual(score.overall, "correct");
  });

  it("scores multiple claims against their own pages", () => {
    const score = evaluateAnswerQuality(flights, observation(
      "International flights require a written comparison of two fares. Receipts are required for expenses over 25 dollars.",
      [3, 4],
    ), pages);
    assert.equal(score.overall, "correct");
    assert.equal(score.claims.length, 2);
    assert.deepEqual(score.claims.map((claim) => claim.support), ["fully_supported", "fully_supported"]);
  });

  it("requires every page for multi-page evidence", () => {
    const score = evaluateAnswerQuality(lodging, observation("Daily meal claims are limited to 45 dollars. Lodging is 180 dollars per night.", [1]), pages);
    assert.equal(score.citationRecall, 0.5);
    assert.equal(score.complete, false);
  });

  it("scores an unsupported question as valid abstention only when Gemini was not called", () => {
    const pet = caseById("pet-allowance");
    const valid = evaluateAnswerQuality(pet, {
      answer: INSUFFICIENT_ANSWER,
      insufficientContext: true,
      citations: [],
      geminiCalled: false,
      evidenceDecision: "insufficient",
    }, pages);
    assert.equal(valid.overall, "abstained");
    assert.equal(valid.abstentionValid, true);
    const called = evaluateAnswerQuality(pet, {
      answer: INSUFFICIENT_ANSWER,
      insufficientContext: true,
      citations: [],
      geminiCalled: true,
      evidenceDecision: "insufficient",
    }, pages);
    assert.equal(called.overall, "incorrect");
  });

  it("does not treat a provider failure as a scored answer", () => {
    assert.equal(classifyProviderFailure(429, "RESOURCE_EXHAUSTED"), "quota");
    assert.equal(stopsEvaluation("quota"), true);
    assert.equal(classifyProviderFailure(504, "DEADLINE_EXCEEDED"), "timeout");
    assert.equal(stopsEvaluation("timeout"), false);
    assert.equal(classifyProviderFailure(502, null), "malformed");
    const saved = keepSuccessfulRecords([{ id: "meal-limit", status: "scored", score: evaluateAnswerQuality(meal, observation("Daily meal claims are limited to 45 dollars.", [1]), pages) }], null);
    assert.equal(saved.length, 1);
    assert.deepEqual(remainingQuestionIds(["meal-limit", "mileage-rate"], saved), ["mileage-rate"]);
  });

  it("does not use prior conversation text as source evidence", () => {
    assert.equal(numbersSupported("The bonus is 999 dollars.", "Daily meal claims are limited to 45 dollars."), false);
    const score = evaluateAnswerQuality(meal, observation("The earlier reply said 999 dollars, but meals are 45 dollars.", [1]), pages);
    assert.equal(score.numericGrounded, false);
    assert.equal(score.faithful, false);
  });

  it("keeps a successful record when a later attempt has no score", () => {
    const success = { id: "meal-limit", status: "scored" as const, score: evaluateAnswerQuality(meal, observation("Daily meal claims are limited to 45 dollars.", [1]), pages) };
    const kept = keepSuccessfulRecords([success], null);
    assert.equal(kept[0]?.score.overall, "correct");
    assert.deepEqual(remainingQuestionIds(["meal-limit"], kept), []);
  });
});

describe("abstention does not call Gemini", () => {
  it("does not generate for an unsupported question, a clarification, or a conflict", async () => {
    const library = harness();
    library.hits = [hit("meal", "Daily meal claims are limited to 45 dollars.", 0.9)];
    const unsupported = await answerDocumentQuestion(library.ask("What is the capital of France?"), library.deps());
    assert.equal(unsupported.evidence.decision, "insufficient");
    assert.equal(library.generations, 0);
    library.hits = [hit("meal", "Daily meal claims are limited for staff.", 0.9)];
    const clarification = await answerDocumentQuestion(library.ask("What is the daily meal limit?"), library.deps());
    assert.equal(clarification.clarification, true);
    assert.equal(library.generations, 0);
    library.hits = [
      hit("low", "Daily meal claims are limited to 45 dollars.", 0.9),
      hit("high", "Daily meal claims are limited to 90 dollars.", 0.88),
    ];
    const conflict = await answerDocumentQuestion(library.ask("What is the daily meal limit?"), library.deps());
    assert.equal(conflict.evidence.decision, "conflicting");
    assert.equal(library.generations, 0);
    await assert.rejects(() => answerDocumentQuestion({ ownerId: "c".repeat(24), documentId, question: "What is the daily meal limit?" }, library.deps()), (error: unknown) => {
      assert.equal(error instanceof HttpError && error.statusCode, 404);
      return true;
    });
    assert.equal(library.generations, 0);
  });
});

function caseById(id: string): AnswerEvalCase {
  const item = NORTHSTAR_ANSWER_CASES.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`Missing case ${id}.`);
  return item;
}

function observation(answer: string, citedPages: number[]): AnswerObservation {
  return {
    answer,
    insufficientContext: false,
    citations: citedPages.map((pageNumber) => ({
      pageNumber,
      excerpt: pages.find((page) => page.pageNumber === pageNumber)?.text ?? "",
    })),
    geminiCalled: true,
    evidenceDecision: "sufficient",
  };
}

const documentId = "a".repeat(24);
const ownerId = "b".repeat(24);

function harness() {
  const state = {
    hits: [] as RetrievalHit[],
    generations: 0,
    ask(question: string) {
      return { ownerId, documentId, question };
    },
    deps(): QaDeps {
      return {
        retrieval: {
          documents: { async findOwned(userId, id) { return userId === ownerId && id === documentId ? document() : null; } },
          readiness: { async countEmbedded() { return 1; } },
          provider: {
            model: "gemini-embedding-001",
            dimensions: 768,
            assertConfigured() {},
            async embed() { return [Array.from({ length: 768 }, () => 0.1)]; },
          },
          vectors: { async search() { return state.hits; } },
          maxRetries: 0,
          defaultLimit: 4,
          maxLimit: 8,
          numCandidates: 20,
          indexName: "documentChunks_vector",
        },
        generator: {
          model: "gemini-3.5-flash",
          assertConfigured() {},
          async generate() {
            state.generations += 1;
            return { answer: "unused", insufficientContext: false, citationIds: [], model: "gemini-3.5-flash", usage: null };
          },
        },
        maxChunks: 4,
        minScore: 0.5,
        maxContextChars: 4000,
        maxQuestionChars: 2000,
        excerptChars: 120,
        numCandidates: 20,
        temperature: 0,
        maxOutputTokens: 256,
      };
    },
  };
  return state;
}

function hit(id: string, text: string, score: number): RetrievalHit {
  return { id, documentId, pageNumber: 1, chunkIndex: 0, text, tokenCount: 12, score };
}

function document() {
  return {
    id: documentId,
    ownerId,
    originalName: "policy.pdf",
    storedName: "policy.pdf",
    mimeType: "application/pdf",
    size: 10,
    storageKey: "d".repeat(24),
    storageProvider: "gridfs" as const,
    status: "ready" as const,
    pageCount: 4,
    processing: null,
    chunking: {
      status: "ready" as const,
      chunkCount: 4,
      totalTokens: 40,
      pagesChunked: 4,
      pagesSkipped: 0,
      chunkingVersion: "1",
      encoding: "cl100k_base",
      targetTokens: 800,
      overlapTokens: 120,
      message: null,
    },
    embedding: {
      status: "ready" as const,
      totalChunks: 4,
      embeddedChunks: 4,
      failedChunks: 0,
      pendingChunks: 0,
      model: "gemini-embedding-001",
      dimensions: 768,
      embeddingVersion: "1",
      embeddedAt: null,
      message: null,
    },
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  };
}
